import { Application, Container, Graphics, Sprite, Text, type Texture } from 'pixi.js'
import { Employee, type EmployeeInfo, type EmployeeStatus } from './employee.ts'
import { TextureBank } from './textures.ts'
import { Particles } from './ambient.ts'
import {
  deskObstacle, staticObstacles, wanderTargets, roomWalls, STAND_POINTS,
  FACILITIES, MEETING_CHAIRS, WALL_BOTTOM, WORLD_H, WORLD_W, bossOfficeStrolls,
  ZONE_LOUNGE, ZONE_MEETING, ZONE_OFFICE, ZONE_PANTRY, ZONE_BOSS_OFFICE,
  type DeskSlot, type ZoneRect,
} from './officeLayout.ts'
import { computeSeatPlan, type SeatPlan } from './seatPlan.ts'
import { WalkGrid, findPath } from './pathfinding.ts'
import { hashString, mulberry32, ownerLook } from './palette.ts'
import { ownerName, subscribeNames } from '../names.ts'
import { subscribeOfficeLocale, translate } from '../i18n.ts'

/** 画面に流す指示/報告パケット（events.ts の OfficeEvent から OfficeCanvas が変換） */
export interface SceneEvent {
  key: string
  kind: 'instruction' | 'report' | 'start' | 'error' | 'approval-wait'
  fromId: string
  toId?: string
  /** パケットに出す短いラベル（例: 「指示 修正して」「報告 完了」） */
  label: string
}

/** 数据源：场景按秒轮询它拿员工清单 */
export interface EmployeeSource {
  list(): EmployeeInfo[]
  /** 直近の指示/報告イベント（時系列）。未指定なら演出しない */
  events?(): readonly SceneEvent[]
}

export interface OfficeSceneHooks {
  onSelect?(id: string): void
  /** 点击某员工的显示器屏幕时触发（仅工作中屏幕可点） */
  onSelectScreen?(id: string): void
  /** 点击老板（用户）时触发：弹出迷你输入条给老板发号施令 */
  onOwnerTap?(): void
  /** 指示/報告パケットをクリックしたとき（実内容のインスペクタを開く） */
  onEventTap?(eventKey: string): void
}

export interface SceneQuality {
  /** 低負荷: フレームレート制限 + 演出抑制 */
  lowLoad: boolean
  /** エフェクト削減: パーティクル/散歩/パケットの省略 */
  reducedEffects: boolean
  /** 非表示（タブ非アクティブ）時にレンダリングを止める */
  pauseWhenHidden: boolean
}

export interface OfficeScene {
  destroy(): void
  bossOrders(): void
  setQuality(q: SceneQuality): void
  /** 特定セッションへズーム（カメラ移動） */
  focusSession(id: string): void
  /** 部署（プロジェクト）の範囲へズーム */
  focusProject(projectId: string): void
  /** 全体表示に戻す */
  resetView(): void
  /** 内部状態（テスト・デバッグ用） */
  debugState(): { departments: number; seats: number; events: number }
}

interface Workstation {
  container: Container
  /** 椅子挂在世界层（不在工位容器内）：层级要压在坐着的员工之上 */
  chair: Sprite
  monitor: Sprite
  glow: Sprite
  /** 屏幕透明热区：仅工作中可点，触发 onSelectScreen */
  screenHit: Graphics
  /** 名牌（员工表示名） */
  namePlate: Text
  slot: DeskSlot
  scale: number
  ownerId: string | null
}

type WalkPurpose = 'desk' | 'wander'

interface Record_ {
  employee: Employee
  info: EmployeeInfo
  workstation: Workstation
  root: boolean
  status: EmployeeStatus
  statusSince: number
  detail: string | undefined
  lastDetail: string
  lastWander: number
  wanderLingerUntil: number
  wanderHint: string
  walkPurpose: WalkPurpose
  zzzAt: number
  pending: boolean
  pendingAt: number
}

const SYNC_INTERVAL = 1.0
/** 实时活动（对话/工具）刷新节流：多 agent 场景下降低遍历频率，避免持续扫描海量会话 */
const DETAIL_INTERVAL = 0.5
const IDLE_WANDER_DELAY = 4
const IDLE_SLEEP_AFTER = 150
/** 有待拍板交互时，头顶冒泡提醒的间隔（秒） */
const PENDING_NAG_INTERVAL = 7

const FONT = 'system-ui, "Microsoft YaHei", sans-serif'

/** 老板摸鱼语录的字典键（进入摸鱼时随机一句，按当前语言翻译） */
const OWNER_SLACK_KEYS = [
  'scene.ownerSlack.0',
  'scene.ownerSlack.1',
  'scene.ownerSlack.2',
  'scene.ownerSlack.3',
  'scene.ownerSlack.4',
]

export function createOfficeScene(
  app: Application,
  source: EmployeeSource,
  hooks: OfficeSceneHooks = {},
  initialQuality?: Partial<SceneQuality>,
): OfficeScene {
  const bank = new TextureBank(app.renderer)
  const world = new Container()
  world.sortableChildren = true
  app.stage.addChild(world)

  const particles = new Particles(world, app.renderer)

  const roomLabels = buildRoom(world, bank)

  // 部署エリア（部署ごとの床色 + ラベル）と親子リンク
  const deptLayer = new Container()
  deptLayer.zIndex = -40
  world.addChild(deptLayer)
  const linkLayer = new Container()
  linkLayer.zIndex = -30
  world.addChild(linkLayer)
  const packetLayer = new Container()
  packetLayer.zIndex = 4000
  world.addChild(packetLayer)

  const stations = new Map<string, Workstation>()
  const records = new Map<string, Record_>()
  const sceneRand = mulberry32(20260817)
  let elapsed = 0
  let syncTimer = SYNC_INTERVAL
  let detailTimer = DETAIL_INTERVAL
  let lastW = 0
  let lastH = 0
  let grid = new WalkGrid(WORLD_W, WORLD_H, staticObstacles())
  let lastPlanSig = ''
  let lastPlan: SeatPlan | undefined

  const quality: SceneQuality = {
    lowLoad: initialQuality?.lowLoad === true,
    reducedEffects: initialQuality?.reducedEffects === true,
    pauseWhenHidden: initialQuality?.pauseWhenHidden !== false,
  }

  // ---- 摄像机：自适应 fit + 交互（拖拽平移 / 滚轮缩放 / 双击复位） ----
  const MAX_SCALE = 3.5
  const camera = { scale: 1, x: 0, y: 0 }

  /** 完整视野的等比缩放（contain），也是缩放下限 */
  const containScale = (): number =>
    Math.min(app.screen.width / WORLD_W, app.screen.height / WORLD_H) * 0.97

  const applyCamera = (): void => {
    world.scale.set(camera.scale)
    world.position.set(camera.x, camera.y)
  }

  /** 平移 clamp：世界尽量不拖出视野；完整视野时锁定居中 */
  const clampCamera = (): void => {
    const w = WORLD_W * camera.scale
    const h = WORLD_H * camera.scale
    camera.x = Math.min(0, Math.max(app.screen.width - w, camera.x))
    camera.y = Math.min(0, Math.max(app.screen.height - h, camera.y))
    if (w <= app.screen.width) camera.x = (app.screen.width - w) / 2
    if (h <= app.screen.height) camera.y = (app.screen.height - h) / 2
  }

  /** 自适应 fit：contain 最远视角，整个办公室完整可见（展开面板即处于此视角） */
  const autoFit = (): void => {
    camera.scale = containScale()
    camera.x = (app.screen.width - WORLD_W * camera.scale) / 2
    camera.y = (app.screen.height - WORLD_H * camera.scale) / 2
    applyCamera()
  }

  const fitCamera = (): void => {
    if (app.screen.width === lastW && app.screen.height === lastH) return
    lastW = app.screen.width
    lastH = app.screen.height
    autoFit()
  }

  // 交互事件绑在 canvas 的 DOM 层：位移超过阈值才算拖拽，Pixi 的员工 tap
  // 只在原地触发，两者天然互斥，无需禁用 Pixi 事件
  const DRAG_THRESHOLD = 5
  let dragStart: { x: number; y: number; camX: number; camY: number } | null = null
  let dragging = false

  const onPointerDown = (e: PointerEvent): void => {
    dragStart = { x: e.clientX, y: e.clientY, camX: camera.x, camY: camera.y }
    dragging = false
    app.canvas.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent): void => {
    if (dragStart === null) return
    const dx = e.clientX - dragStart.x
    const dy = e.clientY - dragStart.y
    if (!dragging && Math.hypot(dx, dy) > DRAG_THRESHOLD) dragging = true
    if (!dragging) return
    app.canvas.style.cursor = 'grabbing'
    camera.x = dragStart.camX + dx
    camera.y = dragStart.camY + dy
    clampCamera()
    applyCamera()
  }
  const onPointerUp = (e: PointerEvent): void => {
    if (app.canvas.hasPointerCapture(e.pointerId)) app.canvas.releasePointerCapture(e.pointerId)
    dragStart = null
    dragging = false
    app.canvas.style.cursor = 'grab'
  }
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    const rect = app.canvas.getBoundingClientRect()
    // 以光标为锚点缩放：保持光标下的世界点不动
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top
    const factor = Math.exp(-e.deltaY * 0.0015)
    const next = Math.max(containScale(), Math.min(MAX_SCALE, camera.scale * factor))
    if (next === camera.scale) return
    const wx = (px - camera.x) / camera.scale
    const wy = (py - camera.y) / camera.scale
    camera.scale = next
    camera.x = px - wx * next
    camera.y = py - wy * next
    clampCamera()
    applyCamera()
  }
  const onDoubleClick = (): void => { autoFit() }

  app.canvas.addEventListener('pointerdown', onPointerDown)
  app.canvas.addEventListener('pointermove', onPointerMove)
  app.canvas.addEventListener('pointerup', onPointerUp)
  app.canvas.addEventListener('pointercancel', onPointerUp)
  app.canvas.addEventListener('wheel', onWheel, { passive: false })
  app.canvas.addEventListener('dblclick', onDoubleClick)
  app.canvas.style.cursor = 'grab'

  /** 寻路走固定路线；无路可达时兜底直走（正常布局不会发生） */
  const routeTo = (rec: Record_, target: { x: number; y: number }, purpose: WalkPurpose): void => {
    rec.walkPurpose = purpose
    const path = findPath(grid, { x: rec.employee.container.x, y: rec.employee.container.y }, target)
    if (path !== undefined && path.length > 0) rec.employee.startWalkPath(path)
    else rec.employee.startWalkTo(target)
  }

  const deskStandPoint = (slot: DeskSlot): { x: number; y: number } =>
    ({ x: slot.x, y: slot.y + 96 })

  const monOff = bank.monitorOff()
  const monFrames = bank.monitorFrames()

  const makeWorkstation = (slot: DeskSlot): Workstation => {
    const c = new Container()
    c.position.set(slot.x, slot.y)
    c.zIndex = slot.y
    c.sortableChildren = true

    // 工位容器（桌面 < 显示器 < 辉光 < 名牌）+ 独立椅背层
    const desk = new Sprite(bank.desk(slot.boss))
    desk.anchor.set(0.5, 0)
    desk.position.set(0, 0)
    desk.zIndex = 1
    c.addChild(desk)

    const namePlate = new Text({
      text: '',
      style: { fill: '#5A4A32', fontSize: 11, fontFamily: FONT, fontWeight: '600', align: 'center' },
    })
    namePlate.anchor.set(0.5, 1)
    namePlate.position.set(0, -6)
    namePlate.zIndex = 5
    namePlate.visible = false
    c.addChild(namePlate)

    const monitor = new Sprite(monOff)
    monitor.anchor.set(0.5, 1)
    monitor.position.set(0, 26)
    monitor.zIndex = 2
    c.addChild(monitor)

    const glow = new Sprite(bank.glow('rgba(140, 200, 255, 0.5)'))
    glow.anchor.set(0.5, 0.5)
    glow.position.set(0, -28)
    glow.scale.set(0.6)
    glow.zIndex = 4
    glow.blendMode = 'add'
    glow.visible = false
    c.addChild(glow)

    world.addChild(c)
    // 椅子在世界层：zIndex 略高于工位与坐姿员工（slot.y+1），
    // 员工坐在椅子上、被椅背挡住后背，只露出后脑勺
    const chair = new Sprite(bank.officeChair())
    chair.anchor.set(0.5, 1)
    chair.position.set(slot.x, slot.y + 64)
    chair.zIndex = slot.y + 2
    world.addChild(chair)

    // 屏幕透明热区也挂世界层，zIndex 压过坐姿员工，使其可被点中
    const screenHit = new Graphics()
    screenHit.zIndex = slot.y + 6
    screenHit.roundRect(-33, -16, 66, 32, 3).fill({ color: 0xFFFFFF, alpha: 0.001 })
    screenHit.position.set(slot.x, slot.y - 42)
    screenHit.eventMode = 'none'
    screenHit.cursor = 'pointer'
    world.addChild(screenHit)

    return { container: c, chair, monitor, glow, screenHit, namePlate, slot, scale: 1, ownerId: null }
  }

  /** 工位整体缩放：桌面/显示器/热区/椅子/名牌随数量自适应 */
  const applyWorkstationScale = (ws: Workstation, slot: DeskSlot, scale: number): void => {
    const s = Math.max(0.32, Math.min(1, scale))
    ws.slot = slot
    ws.scale = s
    ws.container.position.set(slot.x, slot.y)
    ws.container.zIndex = slot.y
    ws.container.scale.set(s)
    ws.chair.position.set(slot.x, slot.y + 64 * s)
    ws.chair.scale.set(s)
    ws.chair.zIndex = slot.y + 2
    ws.screenHit.position.set(slot.x, slot.y - 42 * s)
    ws.screenHit.scale.set(s)
    ws.screenHit.zIndex = slot.y + 6
    ws.namePlate.position.set(0, -6)
    ws.namePlate.scale.set(1 / Math.max(0.6, s))
  }

  // ---- 老板办公室（右下角）：老板（用户）本人，不对应任何会话，永不离座 ----
  const bossOffice = FACILITIES.bossOffice
  const bossDeskBox = new Container()
  bossDeskBox.position.set(bossOffice.desk.x, bossOffice.desk.y)
  bossDeskBox.zIndex = bossOffice.desk.y
  bossDeskBox.sortableChildren = true

  const bossDeskTop = new Sprite(bank.desk(true))
  bossDeskTop.anchor.set(0.5, 0)
  bossDeskTop.zIndex = 1
  bossDeskBox.addChild(bossDeskTop)

  const ownerMonitor = new Sprite(monOff)
  ownerMonitor.anchor.set(0.5, 1)
  ownerMonitor.position.set(0, 26)
  ownerMonitor.zIndex = 2
  bossDeskBox.addChild(ownerMonitor)

  const ownerGlow = new Sprite(bank.glow('rgba(212, 160, 23, 0.45)'))
  ownerGlow.anchor.set(0.5, 0.5)
  ownerGlow.position.set(0, -28)
  ownerGlow.scale.set(0.6)
  ownerGlow.zIndex = 4
  ownerGlow.blendMode = 'add'
  bossDeskBox.addChild(ownerGlow)

  const ownerPlate = new Text({ text: ownerName(), style: { fill: '#8A5A2B', fontSize: 12, fontFamily: FONT, fontWeight: '700' } })
  ownerPlate.anchor.set(0.5)
  ownerPlate.position.set(-74, 20)
  ownerPlate.zIndex = 3
  bossDeskBox.addChild(ownerPlate)
  world.addChild(bossDeskBox)

  const ownerChair = new Sprite(bank.bossChair())
  ownerChair.anchor.set(0.5, 1)
  ownerChair.position.set(bossOffice.desk.x, bossOffice.desk.y + 64)
  ownerChair.zIndex = bossOffice.desk.y + 2
  world.addChild(ownerChair)

  const owner = new Employee('the-owner', bank, false, ownerLook())
  owner.container.position.set(bossOffice.desk.x, bossOffice.desk.y + 56)
  owner.container.zIndex = bossOffice.desk.y + 1
  owner.atDesk = true
  owner.pose('type')
  owner.container.onpointertap = () => hooks.onOwnerTap?.()
  owner.container.cursor = 'pointer'
  const crown = new Sprite(bank.bossCrown())
  crown.anchor.set(0.5, 1)
  crown.position.set(0, -84)
  crown.scale.set(0.8)
  owner.container.addChild(crown)
  world.addChild(owner.container)

  // 老板活动节律：办公 20~50 秒 -> 趴桌摸鱼或起身在办公室内溜达 -> 回座，循环；
  // 溜达目标只取 bossOfficeStrolls()（均在房内），老板从不走出办公室
  type OwnerState = 'work' | 'slack' | 'stroll' | 'pause' | 'return'
  let ownerState: OwnerState = 'work'
  let ownerUntil = 14
  let ownerStrollHint = ''

  const ownerStrolls = bossOfficeStrolls()
  const pickStroll = (): { x: number; y: number; hint: string } =>
    ownerStrolls[Math.floor(sceneRand() * ownerStrolls.length)]

  const ownerWalkTo = (target: { x: number; y: number }): void => {
    owner.atDesk = false
    const path = findPath(grid, { x: owner.container.x, y: owner.container.y }, target)
    if (path !== undefined && path.length > 0) owner.startWalkPath(path)
    else owner.startWalkTo(target)
  }

  /**
   * 工位布局（動的）：部署（プロジェクト）ごとのエリアと机を人数に応じて生成する。
   * 固定 16 席の上限を撤廃し、部署ごとに枠を分け・人数に応じて机を縮小する。
   * 親子関係は部署内に配置され、部署が未指定（不明）のセッションも 1 部署として扱う。
   */
  const placeWorkstations = (): void => {
    const ordered = [...records.values()]
    const infos = ordered.map(r => r.info)
    const plan = computeSeatPlan(infos)
    lastPlan = plan

    // 部署エリアと親子リンクの描画を更新
    drawDepartments(plan)
    drawLinks(plan)

    const want = new Map<string, { slot: DeskSlot; scale: number; key: string }>()
    for (const rec of ordered) {
      const key = plan.slotKeys[rec.employee.id]
      const slot = plan.slots[rec.employee.id]
      if (key === undefined || slot === undefined) continue
      want.set(key, { slot, scale: plan.employeeScale[rec.employee.id] ?? plan.scale, key })
    }

    for (const [key, w] of want) {
      let ws = stations.get(key)
      if (ws === undefined) {
        ws = makeWorkstation(w.slot)
        stations.set(key, ws)
      }
      applyWorkstationScale(ws, w.slot, w.scale)
    }
    for (const key of [...stations.keys()]) {
      if (!want.has(key)) {
        const ws = stations.get(key)
        ws?.container.destroy({ children: true })
        ws?.chair.destroy()
        ws?.screenHit.destroy()
        ws?.namePlate.destroy()
        stations.delete(key)
      }
    }

    const assign = (rec: Record_, ws: Workstation): void => {
      if (ws.ownerId !== rec.employee.id) {
        ws.ownerId = rec.employee.id
        ws.namePlate.text = rec.info.label
        ws.namePlate.visible = ws.scale >= 0.55
        ws.screenHit.onpointertap = (e): void => {
          e.stopPropagation()
          hooks.onSelectScreen?.(rec.employee.id)
        }
      }
      rec.workstation = ws
      rec.employee.sitAt(ws.slot, false)
      if (rec.employee.atDesk && !rec.employee.isWalking()) {
        rec.employee.container.position.set(ws.slot.x, ws.slot.y + 56 * ws.scale)
      }
      rec.employee.container.scale.set(Math.max(0.55, ws.scale))
    }
    for (const ws of stations.values()) ws.ownerId = null
    for (const rec of ordered) {
      const key = plan.slotKeys[rec.employee.id]
      const ws = key === undefined ? undefined : stations.get(key)
      if (ws !== undefined) assign(rec, ws)
    }

    // 工位与房间墙体变化后重建可行走网格（空工位同样是障碍）
    const deskRects = [...stations.values()].map(ws => deskObstacle(ws.slot, ws.scale))
    grid = new WalkGrid(WORLD_W, WORLD_H, [...staticObstacles(), ...roomWalls(), ...deskRects])
  }

  /** 部署エリアの床色とラベルを描画し直す */
  const drawDepartments = (plan: SeatPlan): void => {
    deptLayer.removeChildren().forEach(c => c.destroy({ children: true }))
    const palette = ['#E9DCC4', '#E4E0D2', '#E7D9CF', '#DFE2D6', '#E6DFC8', '#E2D5C2']
    plan.departments.forEach((d, i) => {
      const g = new Graphics()
      const r = d.rect
      g.roundRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 16)
        .fill({ color: palette[i % palette.length], alpha: 0.55 })
        .stroke({ width: 1.5, color: '#CDBE9E', alpha: 0.8 })
      deptLayer.addChild(g)
      const t = new Text({
        text: translate('dept.label', { name: d.projectName, count: d.managerIds.length + d.workerIds.length }),
        style: { fill: '#8A7A5E', fontSize: 12, fontFamily: FONT, fontWeight: '700' },
      })
      t.anchor.set(0, 0)
      t.position.set(r.x0 + 8, r.y0 + 4)
      deptLayer.addChild(t)
    })
  }

  /** 親子リンク（木の辺）を部署内に描く */
  const drawLinks = (plan: SeatPlan): void => {
    linkLayer.removeChildren().forEach(c => c.destroy({ children: true }))
    if (plan.edges.length === 0) return
    const g = new Graphics()
    for (const edge of plan.edges) {
      const a = plan.slots[edge.from]
      const b = plan.slots[edge.to]
      if (a === undefined || b === undefined) continue
      g.moveTo(a.x, a.y - 6).lineTo(b.x, b.y - 6)
    }
    g.stroke({ width: 1.5, color: '#B8A57E', alpha: 0.7 })
    linkLayer.addChild(g)
  }

  /** 老板发话：总监冒泡喊话，并把所有在外闲逛的员工叫回工位 */
  const bossAnnounce = (): void => {
    for (const r of records.values()) {
      if (!r.root) continue
      r.employee.say(translate('scene.bossAnnounce'), 3.5)
      break
    }
    for (const r of records.values()) {
      if (!r.root) r.wanderLingerUntil = 0
    }
  }

  // 数据同步：增删员工、状态变更
  const sync = (): void => {
    const infos = source.list()
    const seen = new Set<string>()
    let layoutDirty = false
    for (const info of infos) {
      seen.add(info.id)
      let rec = records.get(info.id)
      if (rec === undefined) {
        const employee = new Employee(info.id, bank, info.root)
        employee.container.zIndex = STAND_POINTS.door.y
        employee.container.position.set(STAND_POINTS.door.x, STAND_POINTS.door.y)
        // 新建员工从门口进场：先标记不在工位，避免 placeWorkstations 把人直接吸附到座位
        employee.atDesk = false
        employee.container.onpointertap = () => hooks.onSelect?.(info.id)
        world.addChild(employee.container)
        rec = {
          employee,
          info,
          workstation: undefined as unknown as Workstation,
          root: info.root,
          status: info.status,
          statusSince: elapsed,
          detail: info.detail,
          lastDetail: info.detail ?? '',
          lastWander: elapsed,
          // 摸鱼员工在门口错峰停留 0~3 秒再走向工位（工作中的员工由 tick 立刻派路）
          wanderLingerUntil: info.status === 'idle' ? elapsed + (hashString(info.id) % 1000) / 1000 * 3 : 0,
          wanderHint: '',
          walkPurpose: 'desk',
          zzzAt: 0,
          pending: info.pending === true,
          // 进场后 ~2 秒首次冒泡（错峰），之后按固定间隔
          pendingAt: elapsed + 1.5 + (hashString(info.id) % 1000) / 1000 * 2,
        }
        records.set(info.id, rec)
        layoutDirty = true
        employee.pose('stand')
      }
      const prevStatus = rec.status
      const prevInfo = rec.info
      rec.info = info
      if (rec.workstation !== undefined && prevInfo.label !== info.label) {
        rec.workstation.namePlate.text = info.label
      }
      if (rec.status !== info.status) {
        rec.status = info.status
        rec.statusSince = elapsed
      }
      // 新建会话后总监换人：旧总监降级时 root 变 false，工位与外观必须跟着换，
      // 否则陈旧的 root 会随会话数累积出一排总监位
      if (rec.root !== info.root) {
        rec.root = info.root
        rec.employee.relook(bank, info.root)
        layoutDirty = true
      }
      // 总监接到真老板（用户）的新指令：喊话并把所有在外的员工叫回工位
      if (info.root && info.status === 'working' && prevStatus !== 'working') {
        owner.say(translate('scene.ownerUrgent'), 3)
        bossAnnounce()
      }
      rec.detail = info.detail
      rec.pending = info.pending === true
    }
    for (const [id, rec] of records) {
      if (!seen.has(id) && !rec.employee.container.destroyed) {
        rec.employee.destroy()
        records.delete(id)
        layoutDirty = true
      }
    }
    // 布局/寻路网格只在员工集合或 root 变化时重建一次，避免批量新增时 O(n²) 重排
    if (layoutDirty) placeWorkstations()
  }

  const poseFor = (rec: Record_): string => {
    const emp = rec.employee
    if (emp.isWalking()) return 'walk'
    if (!emp.atDesk) return 'stand'
    if (rec.status === 'working') return 'type'
    return elapsed - rec.statusSince > IDLE_SLEEP_AFTER ? 'sleep' : 'sit'
  }

  const onArrived = (rec: Record_): void => {
    const emp = rec.employee
    if (rec.walkPurpose === 'desk') {
      emp.atDesk = true
      if (rec.workstation !== undefined) {
        emp.container.position.set(rec.workstation.slot.x, rec.workstation.slot.y + 56 * rec.workstation.scale)
      }
      return
    }
    // 到达闲逛点：站一会儿，随后回座位
    rec.wanderLingerUntil = elapsed + 2.5 + sceneRand() * 3.5
    emp.pose('stand')
    if (rec.wanderHint !== '' && sceneRand() < 0.75) emp.say(rec.wanderHint, 2.2)
  }

  /** 实时活动刷新：detail 变化（流式文本/工具）触发气泡，替代随机概率 */
  const refreshDetail = (): void => {
    const infos = source.list()
    for (const info of infos) {
      const rec = records.get(info.id)
      if (rec === undefined) continue
      const detail = info.detail ?? ''
      if (detail === rec.lastDetail) continue
      rec.lastDetail = detail
      if (detail !== '') rec.employee.say(detail, 2.2)
    }
  }

  // ---- 指示/報告パケット（部署内の親子間を流れる演出。クリックで実内容を開く） ----
  interface Packet {
    key: string
    node: Container
    label: Text
    fromX: number
    fromY: number
    toX: number
    toY: number
    startAt: number
    duration: number
    done: boolean
  }
  const packets = new Map<string, Packet>()
  const seenPackets = new Set<string>()
  const PACKET_COLORS: Record<SceneEvent['kind'], number> = {
    instruction: 0x4a7aa8,
    report: 0x5b9e7d,
    start: 0x8a7a9e,
    error: 0xc0492f,
    'approval-wait': 0xb56a2a,
  }

  const positionOf = (id: string): { x: number; y: number } | undefined => {
    const rec = records.get(id)
    if (rec !== undefined) return { x: rec.employee.container.x, y: rec.employee.container.y - 46 }
    if (id === 'the-owner') return { x: bossOffice.desk.x, y: bossOffice.desk.y - 30 }
    return undefined
  }

  const spawnPacket = (e: SceneEvent): void => {
    if (seenPackets.has(e.key)) return
    seenPackets.add(e.key)
    if (seenPackets.size > 400) {
      const first = seenPackets.values().next().value
      if (first !== undefined) seenPackets.delete(first)
    }
    const from = positionOf(e.fromId)
    const to = e.toId !== undefined ? positionOf(e.toId) : undefined
    if (from === undefined && to === undefined) return
    const start = from ?? to
    const end = to ?? from
    if (start === undefined || end === undefined) return

    const node = new Container()
    node.position.set(start.x, start.y)
    node.zIndex = 5000
    node.eventMode = 'static'
    node.cursor = 'pointer'
    node.onpointertap = (ev): void => {
      ev.stopPropagation()
      hooks.onEventTap?.(e.key)
    }

    const color = PACKET_COLORS[e.kind]
    const dot = new Graphics()
    dot.circle(0, 0, 9).fill({ color, alpha: 0.92 })
    dot.circle(0, 0, 9).stroke({ width: 2, color: 0xffffff, alpha: 0.85 })
    node.addChild(dot)

    const label = new Text({
      text: e.label.length > 26 ? `${e.label.slice(0, 26)}…` : e.label,
      style: { fill: '#FFFFFF', fontSize: 11, fontFamily: FONT, fontWeight: '700' },
    })
    label.anchor.set(0.5, 1)
    label.position.set(0, -10)
    node.addChild(label)

    const bg = new Graphics()
    const w = Math.min(230, label.width + 16)
    bg.roundRect(-w / 2, -label.height - 16, w, label.height + 10, 7).fill({ color, alpha: 0.9 })
    bg.zIndex = -1
    node.addChildAt(bg, 0)
    label.position.set(0, -6)

    packetLayer.addChild(node)
    packets.set(e.key, {
      key: e.key,
      node,
      label,
      fromX: start.x,
      fromY: start.y,
      toX: end.x,
      toY: end.y,
      startAt: elapsed,
      duration: 2.4,
      done: false,
    })
  }

  const syncEvents = (): void => {
    const events = source.events?.()
    if (events === undefined) return
    for (const e of events) {
      if (seenPackets.has(e.key)) continue
      spawnPacket(e)
    }
  }

  const updatePackets = (dt: number): void => {
    void dt
    for (const [key, p] of packets) {
      const k = (elapsed - p.startAt) / p.duration
      if (k >= 1) {
        p.node.destroy({ children: true })
        packets.delete(key)
        continue
      }
      const t = Math.max(0, Math.min(1, k))
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
      const x = p.fromX + (p.toX - p.fromX) * ease
      const y = p.fromY + (p.toY - p.fromY) * ease - Math.sin(t * Math.PI) * 26
      p.node.position.set(x, y)
      p.node.alpha = t > 0.85 ? (1 - t) / 0.15 : 1
    }
  }

  let hidden = false
  const applyQuality = (): void => {
    // 低負荷: Pixi のティッカー周波数そのものを 15fps に絞る（描画・更新とも抑制）
    app.ticker.maxFPS = quality.lowLoad ? 15 : 0
    const shouldPause = quality.pauseWhenHidden && hidden
    if (shouldPause) {
      if (app.ticker.started) app.ticker.stop()
    } else if (!app.ticker.started) {
      app.ticker.start()
    }
  }
  const applyVisibility = (): void => {
    applyQuality()
  }
  const onVisibility = (): void => {
    hidden = document.visibilityState === 'hidden'
    applyVisibility()
  }
  document.addEventListener('visibilitychange', onVisibility)
  onVisibility()

  const tick = (): void => {
    if (quality.pauseWhenHidden && hidden) return
    try {
      fitCamera()
      const dt = Math.min(app.ticker.deltaMS / 1000, 0.1)
      elapsed += dt
      if (!quality.reducedEffects) {
        particles.update(dt)
        if (sceneRand() < dt * 1.2) particles.steam(FACILITIES.coffee.x + 14, FACILITIES.coffee.y - 44)
      }
      updatePackets(dt)

      // 老板节律：办公为主，间歇趴桌摸鱼或起身在办公室内溜达（不出房门）
      const ownerEvent = owner.update(dt)
      if (ownerState === 'work' && elapsed > ownerUntil) {
        if (sceneRand() < 0.5) {
          ownerState = 'slack'
          ownerUntil = elapsed + 6 + sceneRand() * 9
          owner.say(translate(OWNER_SLACK_KEYS[Math.floor(sceneRand() * OWNER_SLACK_KEYS.length)]), 3)
        } else {
          const pick = pickStroll()
          ownerState = 'stroll'
          ownerStrollHint = pick.hint
          ownerWalkTo(pick)
        }
      } else if (ownerState === 'slack' && elapsed > ownerUntil) {
        ownerState = 'work'
        ownerUntil = elapsed + 20 + sceneRand() * 30
      } else if (ownerState === 'stroll' && ownerEvent === 'arrived') {
        ownerState = 'pause'
        ownerUntil = elapsed + 3 + sceneRand() * 4
        owner.say(ownerStrollHint, 2.5)
      } else if (ownerState === 'pause' && elapsed > ownerUntil) {
        if (sceneRand() < 0.35) {
          const pick = pickStroll()
          ownerState = 'stroll'
          ownerStrollHint = pick.hint
          ownerWalkTo(pick)
        } else {
          ownerState = 'return'
          ownerWalkTo({ x: bossOffice.desk.x, y: bossOffice.desk.y + 96 })
        }
      } else if (ownerState === 'return' && ownerEvent === 'arrived') {
        owner.atDesk = true
        owner.container.position.set(bossOffice.desk.x, bossOffice.desk.y + 56)
        ownerState = 'work'
        ownerUntil = elapsed + 20 + sceneRand() * 30
      }
      owner.pose(owner.isWalking() ? 'walk' : ownerState === 'slack' ? 'sleep' : owner.atDesk ? 'type' : 'stand')
      owner.container.zIndex = owner.atDesk ? bossOffice.desk.y + 1 : owner.container.y + 4
      const ownerWorking = ownerState === 'work'
      ownerMonitor.texture = ownerWorking
        ? monFrames[Math.floor(elapsed * 2.4) % monFrames.length]
        : monOff
      ownerGlow.visible = ownerWorking
      if (ownerWorking) ownerGlow.alpha = 0.7 + Math.sin(elapsed * 3) * 0.2

      syncTimer -= dt
      if (syncTimer <= 0) {
        syncTimer = SYNC_INTERVAL
        sync()
      }

      detailTimer -= dt
      if (detailTimer <= 0) {
        detailTimer = DETAIL_INTERVAL
        refreshDetail()
        syncEvents()
      }

      for (const rec of records.values()) {
        const emp = rec.employee

        const event = emp.update(dt)
        if (event === 'arrived') onArrived(rec)

        // 摸鱼游走决策：空闲坐久了起来溜达
        if (!quality.reducedEffects && rec.status === 'idle' && !emp.isWalking() && emp.atDesk
          && elapsed - rec.statusSince > IDLE_WANDER_DELAY && elapsed - rec.lastWander > 8 && sceneRand() < dt * 0.25) {
          rec.lastWander = elapsed
          const targets = wanderTargets()
          const pick = targets[Math.floor(sceneRand() * targets.length)]
          rec.wanderHint = pick.hint
          routeTo(rec, pick, 'wander')
          emp.pose('walk')
        }
        // 回座位：接到活（工作中）立刻回工位；摸鱼溜达完休整够了再回。
        if (!emp.isWalking() && !emp.atDesk) {
          const ordered = rec.status === 'working' || (rec.status === 'idle' && rec.root && records.size > 1)
          if (ordered || (rec.status === 'idle' && elapsed > rec.wanderLingerUntil)) {
            routeTo(rec, rec.workstation !== undefined
              ? deskStandPoint(rec.workstation.slot)
              : { x: STAND_POINTS.door.x, y: STAND_POINTS.door.y }, 'desk')
            emp.pose('walk')
          }
        }

        emp.pose(poseFor(rec))

        // 睡觉员工头顶飘 Zzz
        if (!quality.reducedEffects && !emp.isWalking() && emp.atDesk && rec.status === 'idle'
          && elapsed - rec.statusSince > IDLE_SLEEP_AFTER && elapsed - rec.zzzAt > 1.6) {
          rec.zzzAt = elapsed
          particles.zzz(emp.container.x + 12, emp.container.y - 40)
        }

        // 有待拍板：周期冒泡举手提醒（区别于纯装饰——信息卡内有真按钮可处理）
        if (rec.pending && elapsed > rec.pendingAt) {
          rec.pendingAt = elapsed + PENDING_NAG_INTERVAL
          emp.say(translate('scene.pendingNag'), 2.4)
        }

        // 工位屏幕表现：工作中循环播放代码滚动帧
        const working = rec.status === 'working'
        if (rec.workstation !== undefined) {
          rec.workstation.monitor.texture = working
            ? monFrames[Math.floor(elapsed * 2.4 + rec.workstation.slot.x * 0.13) % monFrames.length]
            : monOff
          rec.workstation.glow.visible = working
          if (working) rec.workstation.glow.alpha = 0.7 + Math.sin(elapsed * 3 + rec.employee.container.x) * 0.2
          // 仅工作中的屏幕可点击打开工作监控
          rec.workstation.screenHit.eventMode = working ? 'static' : 'none'
        }

        emp.container.zIndex = rec.workstation !== undefined && emp.atDesk
          ? rec.workstation.slot.y + 1
          : emp.container.y + 4
      }
    } catch (error) {
      // 兜底：单帧异常不应中断 Pixi 渲染循环（否则场景冻结、员工不动）
      console.error('[dsh-office] scene tick error:', error)
    }
  }

  sync()
  autoFit()
  app.ticker.add(tick)
  applyQuality()

  // 自定义人名改动：刷新老板办公桌名牌（员工无世界名牌，信息卡侧经 React 重渲染读取）
  const unsubscribeNames = subscribeNames(() => {
    ownerPlate.text = ownerName()
  })
  // 语言切换：刷新房间标签、部门标签与老板名牌
  const unsubscribeLocale = subscribeOfficeLocale(() => {
    for (const { key, text } of roomLabels) text.text = translate(key)
    ownerPlate.text = ownerName()
    if (lastPlan !== undefined) {
      drawDepartments(lastPlan)
      drawLinks(lastPlan)
    }
  })

  const focusOnRect = (rect: ZoneRect): void => {
    const pad = 60
    const w = Math.max(160, rect.x1 - rect.x0 + pad * 2)
    const h = Math.max(120, rect.y1 - rect.y0 + pad * 2)
    const next = Math.max(containScale(), Math.min(MAX_SCALE, Math.min(app.screen.width / w, app.screen.height / h) * 0.92))
    const cx = (rect.x0 + rect.x1) / 2
    const cy = (rect.y0 + rect.y1) / 2
    camera.scale = next
    camera.x = app.screen.width / 2 - cx * next
    camera.y = app.screen.height / 2 - cy * next
    clampCamera()
    applyCamera()
  }

  return {
    /** 老板刚发完指令：立刻触发总监喊话（不等会话状态沿） */
    bossOrders() {
      owner.say(translate('scene.bossOrders'), 2.5)
      bossAnnounce()
    },
    setQuality(q: SceneQuality) {
      quality.lowLoad = q.lowLoad
      quality.reducedEffects = q.reducedEffects
      quality.pauseWhenHidden = q.pauseWhenHidden
      applyQuality()
      if (q.reducedEffects) {
        for (const p of packets.values()) p.node.destroy({ children: true })
        packets.clear()
      }
    },
    focusSession(id: string) {
      const rec = records.get(id)
      if (rec?.workstation === undefined) return
      const slot = rec.workstation.slot
      focusOnRect({ x0: slot.x - 130, y0: slot.y - 90, x1: slot.x + 130, y1: slot.y + 110 })
    },
    focusProject(projectId: string) {
      const dept = lastPlan?.departments.find(d => d.projectId === projectId)
      if (dept !== undefined) focusOnRect(dept.rect)
    },
    resetView() {
      autoFit()
    },
    debugState() {
      return { departments: lastPlan?.departments.length ?? 0, seats: stations.size, events: packets.size }
    },
    destroy() {
      unsubscribeNames()
      unsubscribeLocale()
      document.removeEventListener('visibilitychange', onVisibility)
      app.ticker.remove(tick)
      app.canvas.removeEventListener('pointerdown', onPointerDown)
      app.canvas.removeEventListener('pointermove', onPointerMove)
      app.canvas.removeEventListener('pointerup', onPointerUp)
      app.canvas.removeEventListener('pointercancel', onPointerUp)
      app.canvas.removeEventListener('wheel', onWheel)
      app.canvas.removeEventListener('dblclick', onDoubleClick)
      app.canvas.style.cursor = ''
      for (const p of packets.values()) p.node.destroy({ children: true })
      packets.clear()
      world.destroy({ children: true })
      bank.destroy()
      particles.destroy()
    },
  }
}

/** 房间静态装修：地板、三个砌墙的独立房间、开放办公区、门窗与家具 */
function buildRoom(world: Container, bank: TextureBank): Array<{ key: string; text: Text }> {
  const room = new Container()
  room.zIndex = -100
  room.sortableChildren = true

  // 地板与墙面向左右延伸（宽屏下铺满画面，不出灰边）
  const EXT = 1600
  const floor = new Graphics()
  floor.rect(-EXT, 0, WORLD_W + EXT * 2, WORLD_H).fill('#E8DCC8')
  for (let y = WALL_BOTTOM + 60; y < WORLD_H; y += 78) {
    floor.rect(-EXT, y, WORLD_W + EXT * 2, 2).fill('#DFD2BB', 0.5)
  }
  room.addChild(floor)

  const zoneFloor = new Graphics()
  const zone = (r: ZoneRect, fill: string) => {
    zoneFloor.roundRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 14).fill(fill)
  }
  zone(ZONE_PANTRY, '#EFE7D3')
  zone(ZONE_MEETING, '#E2E6E9')
  zone(ZONE_LOUNGE, '#EBDFC8')
  zone(ZONE_OFFICE, '#E6D9C2')
  zone(ZONE_BOSS_OFFICE, '#E0D2B4')
  // 老板办公室地毯
  zoneFloor.ellipse((ZONE_BOSS_OFFICE.x0 + ZONE_BOSS_OFFICE.x1) / 2, 700, 118, 150).fill('#CBB88C', 0.45)
  // 茶水间格砖 + 休息区地毯
  for (let gy = ZONE_PANTRY.y0; gy < ZONE_PANTRY.y1 - 16; gy += 34) {
    for (let gx = ZONE_PANTRY.x0; gx < ZONE_PANTRY.x1 - 16; gx += 34) {
      if (((gx / 34 | 0) + (gy / 34 | 0)) % 2 === 0) zoneFloor.rect(gx + 2, gy + 2, 30, 30).fill('#E2D6BC', 0.45)
    }
  }
  zoneFloor.ellipse((ZONE_LOUNGE.x0 + ZONE_LOUNGE.x1) / 2, 690, 112, 122).fill('#D9C4A4', 0.5)
  room.addChild(zoneFloor)

  const labels: Array<{ key: string; text: Text }> = []
  const label = (key: string, x: number, y: number, color: string) => {
    const t = new Text({ text: translate(key), style: { fill: color, fontSize: 21, fontFamily: FONT, fontWeight: '600' } })
    t.anchor.set(0.5)
    t.position.set(x, y)
    t.alpha = 0.4
    room.addChild(t)
    labels.push({ key, text: t })
  }
  label('room.pantry', 168, 302, '#A08A5F')
  label('room.meeting', 1414, 244, '#7C8794')
  label('room.lounge', 166, 476, '#A08A5F')
  label('room.office', 790, 272, '#A08A5F')
  label('room.bossOffice', 1410, 482, '#A08A5F')

  const add = (tex: Texture, x: number, y: number, anchorBottom = true, z = 10) => {
    const s = new Sprite(tex)
    s.anchor.set(0.5, anchorBottom ? 1 : 0.5)
    s.position.set(x, y)
    s.zIndex = z
    room.addChild(s)
  }

  // 背景墙（延伸）
  const wall = new Graphics()
  wall.rect(-EXT, 0, WORLD_W + EXT * 2, WALL_BOTTOM).fill('#F7F3EB')
  wall.rect(-EXT, WALL_BOTTOM - 10, WORLD_W + EXT * 2, 10).fill('#E5DCCB')
  wall.zIndex = -1
  room.addChild(wall)
  for (const w of FACILITIES.windows) add(bank.window(), w.x, w.y, false, 0)
  add(bank.wallClock(), 1150, 100, false, 0)

  // 三个独立房间的墙体（数据同寻路障碍，绘制带描边和高光）
  const wallG = new Graphics()
  for (const seg of roomWalls()) {
    wallG.roundRect(seg.x0, seg.y0, seg.x1 - seg.x0, seg.y1 - seg.y0, 3).fill('#DCD0B6')
    wallG.roundRect(seg.x0, seg.y0, seg.x1 - seg.x0, seg.y1 - seg.y0, 3).stroke({ width: 1.5, color: '#B3A483' })
    wallG.rect(seg.x0, seg.y0, seg.x1 - seg.x0, 3).fill('#EDE4D0')
  }
  wallG.zIndex = 20
  room.addChild(wallG)

  add(bank.door(), FACILITIES.door.x, FACILITIES.door.y, true, 1)
  add(bank.punchClock(), FACILITIES.punch.x, FACILITIES.punch.y, false, 1)

  // 茶水间
  add(bank.counter(), FACILITIES.counter.x, FACILITIES.counter.y)
  add(bank.coffeeMachine(), FACILITIES.coffee.x, FACILITIES.coffee.y)
  add(bank.waterCooler(), FACILITIES.cooler.x, FACILITIES.cooler.y)
  add(bank.roundTable(), FACILITIES.pantryTable.x, FACILITIES.pantryTable.y)

  // 会议室
  add(bank.whiteboard(), FACILITIES.whiteboard.x, FACILITIES.whiteboard.y, false, 1)
  for (const c of MEETING_CHAIRS) add(bank.chair(), c.x, c.y, true, c.y)
  add(bank.meetingTable(), FACILITIES.meetingTable.x, FACILITIES.meetingTable.y, true, 380)

  // 休息活动室
  add(bank.sofa(), FACILITIES.sofa.x, FACILITIES.sofa.y)
  add(bank.loungeTable(), FACILITIES.loungeTable.x, FACILITIES.loungeTable.y)
  add(bank.tv(), FACILITIES.tv.x, FACILITIES.tv.y)
  add(bank.bookshelf(), FACILITIES.bookshelf.x, FACILITIES.bookshelf.y)
  add(bank.roundTable(), FACILITIES.loungeRoundTable.x, FACILITIES.loungeRoundTable.y)

  // 办公区上部（老板位旁）填充
  add(bank.bookshelf(), FACILITIES.officeBookshelf.x, FACILITIES.officeBookshelf.y)

  // 走廊饮水机
  add(bank.waterCooler(), FACILITIES.corridorCooler.x, FACILITIES.corridorCooler.y)

  // 老板办公室（会议室正下方）：大班台/老板椅/显示器/老板本尊由场景层绘制（有动态层级与帧切换）
  add(bank.bookshelf(), FACILITIES.bossOffice.bookshelf.x, FACILITIES.bossOffice.bookshelf.y)
  add(bank.plant(true), FACILITIES.bossOffice.plant.x, FACILITIES.bossOffice.plant.y)

  // 散落绿植
  for (const p of FACILITIES.plants) add(bank.plant(true), p.x, p.y)

  world.addChild(room)
  return labels
}
