import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Application } from 'pixi.js'
import { createOfficeScene, type OfficeScene, type SceneEvent } from './pixi/officeScene.ts'
import {
  bossFeed, employeeName, officeStaff, queuedCount, runningChildrenCount, sessionActivity, sessionWork,
  speciesLabel, speciesOf, statusColor, statusLabel, statsOf, toEmployees, type BossFeedEntry, type WorkLine,
} from './officeStore.ts'
import { namesVersion, ownerName, setCustomName, subscribeNames, OWNER_KEY } from './names.ts'
import { buildHierarchy, catalogNameMap, roleLabel, type OfficeHierarchy } from './hierarchy.ts'
import { approvalWaitEvent, dedupeEvents, eventKindLabel, extractSessionEvents, formatEventBody, type OfficeEvent } from './events.ts'
import { useOfficeLocale } from './i18n.ts'
import {
  checkOwnerOrder, getOfficeSettings, settingsVersion, subscribeSettings, setOfficeSettings, type OfficeSettings,
} from './settings.ts'
import type {
  OfficeConversationSnapshot, OfficeNode, OfficeSessionsState, PartialAssistant,
  PendingWaitFace, RunningToolCall, SnapshotSelectorHook,
} from './runtimeTypes.ts'

/** ctx.sessions 的最小面（用于订阅会话列表与任意会话的实时快照） */
export interface SessionsFace {
  list: { subscribe(cb: () => void): () => void; getSnapshot(): OfficeSessionsState }
  scope(id: string): unknown | undefined
  sessionOf(scoped: unknown): SessionFace | undefined
  /** 把主对话切到该会话（原生面板回答提问/计划评审用） */
  open(id: string): void
  /** 持有会话引用（sessions.retain）：订阅历史/实时内容前必须持有，返回释放函数 */
  watch(id: string): () => void
}

export interface SessionFace {
  subscribe(cb: () => void): () => void
  getSnapshot(): OfficeConversationSnapshot
  /**
   * 发送用户消息（与对话输入框同通道，mode 'queue' 排队不打断）。
   * 失败不 reject：返回 { ok: false, error }，并镜像进快照的 promptError。
   */
  prompt(
    content: Array<{ type: 'text'; text: string }>,
    mode: 'queue' | 'steer',
  ): Promise<{ ok: true; value: { accepted: true } } | { ok: false; error: { code: string; message?: string } }>
}

/** 办公室画布组件收到的标准 props 子集（useSession 收到真实 ConversationSnapshot）。 */
export interface OfficeCanvasProps {
  sessionId: string
  useSessions: SnapshotSelectorHook<OfficeSessionsState>
  useSession: SnapshotSelectorHook<OfficeConversationSnapshot>
  /** ctx.sessions，点击员工时订阅其所在会话的实时活动 */
  sessions?: SessionsFace
}

interface CurrentActivity {
  calls: readonly RunningToolCall[]
  partial: PartialAssistant | null
  nodes: readonly OfficeNode[]
}

/** 订阅被点击员工的会话实时快照（用于信息卡展示其正在负责的工作） */
function useSelectedSnapshot(
  id: string | undefined,
  sessions: SessionsFace | undefined,
): OfficeConversationSnapshot | undefined {
  const subscribe = useCallback((cb: () => void) => {
    if (id === undefined || sessions === undefined) return () => {}
    const release = sessions.watch(id)
    const scoped = sessions.scope(id)
    const face = scoped === undefined ? undefined : sessions.sessionOf(scoped)
    const unsub = face === undefined ? () => {} : face.subscribe(cb)
    return () => { try { unsub() } catch { /* ignore */ } release() }
  }, [id, sessions])
  const getSnapshot = useCallback(() => {
    if (id === undefined || sessions === undefined) return undefined
    const scoped = sessions.scope(id)
    const face = scoped === undefined ? undefined : sessions.sessionOf(scoped)
    return face === undefined ? undefined : face.getSnapshot()
  }, [id, sessions])
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function OfficeCanvas(props: OfficeCanvasProps): React.ReactElement {
  const { t, revision } = useOfficeLocale()
  // 订阅自定义名版本：改名后让信息卡/监控窗/老板名牌重渲染
  useSyncExternalStore(subscribeNames, namesVersion)
  useSyncExternalStore(subscribeSettings, settingsVersion)
  const settings = getOfficeSettings()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [selected, setSelected] = useState<string | undefined>(undefined)
  const [screenId, setScreenId] = useState<string | undefined>(undefined)
  // 自动拍板弹窗被 ✕ 关掉的会话：该会话 pending 消失后复位，新待办会再弹
  const [dismissedId, setDismissedId] = useState<string | undefined>(undefined)
  // 老板迷你输入条：点老板弹出，发送走当前会话（总监）的 prompt 通道
  const [ownerCompose, setOwnerCompose] = useState(false)
  const [ownerDraft, setOwnerDraft] = useState('')
  const [ownerError, setOwnerError] = useState<string | undefined>(undefined)
  const [showSettings, setShowSettings] = useState(false)
  const [showEvents, setShowEvents] = useState(false)
  const [eventKey, setEventKey] = useState<string | undefined>(undefined)
  const [search, setSearch] = useState('')
  const [runningOnly, setRunningOnly] = useState(false)
  const [projectId, setProjectId] = useState<string | undefined>(undefined)
  const sceneRef = useRef<OfficeScene | undefined>(undefined)
  const eventsRef = useRef<OfficeEvent[]>([])
  const hierarchyRef = useRef<OfficeHierarchy | undefined>(undefined)

  // 点击员工屏幕：0.2.2 起历史窗口由 retain 自动打开（SessionFace 没有 open()）。
  // 监控窗的 useSelectedSnapshot 会持有该会话（watch → sessions.retain），
  // 因此这里只切换监控目标，不切换当前会话、不跳主视图。
  const openScreen = useCallback((id: string): void => {
    setScreenId(id)
  }, [])

  // 老板发号施令：与对话输入框同通道（prompt 'queue'），失败保留草稿并内联红字
  const sendOwnerOrder = useCallback((): void => {
    const gate = checkOwnerOrder(getOfficeSettings(), ownerDraft)
    if (!gate.ok) {
      if (gate.reason === 'read-only') setOwnerError(t('owner.error.readOnly'))
      return
    }
    const text = gate.text
    const sessions = props.sessions
    const id = props.sessionId
    if (sessions === undefined) {
      setOwnerError(t('owner.error.noSessions'))
      return
    }
    const scoped = sessions.scope(id)
    const face = scoped === undefined ? undefined : sessions.sessionOf(scoped)
    if (face === undefined) {
      setOwnerError(t('owner.error.noSession'))
      return
    }
    setOwnerError(undefined)
    void face.prompt([{ type: 'text', text }], 'queue').then(result => {
      if (result.ok) {
        setOwnerDraft('')
        setOwnerCompose(false)
        sceneRef.current?.bossOrders()
      } else {
        setOwnerError(result.error.message ?? result.error.code)
      }
    }).catch(() => setOwnerError(t('owner.error.sendFailed')))
  }, [ownerDraft, props.sessions, props.sessionId, t])

  // 场景在 effect 里轮询数据，快照经 ref 传入（订阅本身在渲染期完成）
  const sessions = props.useSessions(s => s)
  const activity = props.useSession(s => ({
    calls: s.runningCalls,
    partial: s.partial,
    nodes: s.nodes,
  }))
  const dataRef = useRef({ sessions, activity, sessionId: props.sessionId, search, runningOnly, projectId })
  dataRef.current = { sessions, activity, sessionId: props.sessionId, search, runningOnly, projectId }
  const stats = statsOf(sessions, props.sessionId)
  const queued = queuedCount(sessions, props.sessionId)
  // 直属子代理中正在跑的数量：底部字幕的监工位用它替代重复的 subagent started 汇报。
  // 合并 sessions list 与 subagent catalog，避免后台 one-shot 子代理漏数。
  const runningChildren = runningChildrenCount(sessions, props.sessionId)
  const feed = bossFeed(activity, runningChildren)
  const selectedSummary = selected !== undefined ? sessions.byId[selected] : undefined
  const selectedSnapshot = useSelectedSnapshot(selected, props.sessions)
  const hierarchy = useMemo(() => buildHierarchy(sessions), [sessions, revision])
  const selectedNode = selected !== undefined ? hierarchy.nodes[selected] : undefined
  // 自动拍板弹窗的目标：优先总监（当前会话），否则第一头有待办的在场员工；
  // 被关掉（dismissedId）或正在信息卡里展示（selected）时不重复弹
  const autoPendingId = useMemo(() => {
    if (selectedSummary?.pendingInteraction !== undefined) return undefined
    const boss = props.sessionId !== undefined ? sessions.byId[props.sessionId] : undefined
    if (boss?.pendingInteraction !== undefined && props.sessionId !== dismissedId) return props.sessionId
    for (const s of officeStaff(sessions, props.sessionId)) {
      if (s.id !== props.sessionId && s.pendingInteraction !== undefined && s.id !== dismissedId) return s.id
    }
    return undefined
  }, [sessions, props.sessionId, selectedSummary, dismissedId])
  const pendingSnapshot = useSelectedSnapshot(autoPendingId, props.sessions)
  useEffect(() => {
    if (dismissedId === undefined) return
    if (sessions.byId[dismissedId]?.pendingInteraction === undefined) setDismissedId(undefined)
  }, [sessions, dismissedId])
  const screenSummary = screenId !== undefined ? sessions.byId[screenId] : undefined
  const screenSnapshot = useSelectedSnapshot(screenId, props.sessions)

  // 指示・報告イベント：各セッションのスナップショット（現在＋監視/選択中）から抽出し重複排除。
  // 追加の LLM/セッション呼び出しは一切行わない（純粋な読み取り変換）。
  const officeEvents = useMemo<OfficeEvent[]>(() => {
    const raw: OfficeEvent[] = []
    const ids = new Set<string>()
    ids.add(props.sessionId)
    if (selected !== undefined) ids.add(selected)
    if (screenId !== undefined) ids.add(screenId)
    if (ownerCompose) ids.add(props.sessionId)
    for (const id of ids) {
      const snap = id === props.sessionId
        ? { nodes: activity.nodes, runningCalls: activity.calls, partial: activity.partial, pending: undefined }
        : id === selected
          ? selectedSnapshot
          : screenSnapshot
      if (snap === undefined) continue
      const ctx = { nameToId: catalogNameMap(sessions, id) }
      raw.push(...extractSessionEvents(id, snap as OfficeConversationSnapshot, ctx))
    }
    for (const s of Object.values(sessions.byId)) {
      const wait = approvalWaitEvent(s)
      if (wait !== undefined) raw.push(wait)
    }
    return dedupeEvents(raw)
  }, [sessions, props.sessionId, activity, selected, selectedSnapshot, screenId, screenSnapshot, ownerCompose])
  eventsRef.current = officeEvents
  hierarchyRef.current = hierarchy

  useEffect(() => {
    const scene = sceneRef.current
    if (scene === undefined) return
    scene.setQuality({
      lowLoad: settings.lowLoad,
      reducedEffects: settings.reducedEffects,
      pauseWhenHidden: settings.pauseWhenHidden,
    })
  }, [settings.lowLoad, settings.reducedEffects, settings.pauseWhenHidden])

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const app = new Application()
    let disposed = false
    let scene: OfficeScene | undefined
    let observer: ResizeObserver | undefined

    void app.init({ antialias: true, background: '#E8DCC8' }).then(() => {
      if (disposed) return
      host.appendChild(app.canvas)
      scene = createOfficeScene(app, {
        list() {
          const d = dataRef.current
          const all = toEmployees(d.sessions, d.sessionId, d.activity.calls, d.activity.partial, d.activity.nodes)
          const s = getOfficeSettings()
          const q = d.search.trim().toLowerCase()
          const h = buildHierarchy(d.sessions)
          return all.filter(e => {
            if (d.runningOnly && e.status !== 'working' && !e.pending) return false
            if (d.projectId !== undefined) {
              const node = h.nodes[e.id]
              if (node === undefined || node.projectId !== d.projectId) return false
            }
            if (q !== '') {
              const node = h.nodes[e.id]
              const hay = `${e.label} ${node?.projectName ?? ''} ${roleLabel(node)} ${node?.name ?? ''} ${e.id}`.toLowerCase()
              if (!hay.includes(q)) return false
            }
            return true
          })
        },
        events(): readonly SceneEvent[] {
          const evRef = eventsRef.current
          const h = hierarchyRef.current
          if (h === undefined) return []
          const out: SceneEvent[] = []
          for (const e of evRef) {
            const fromNode = h.nodes[e.fromId]
            const toNode = e.toId !== undefined ? h.nodes[e.toId] : undefined
            if (e.kind === 'approval-wait') {
              // 待审批：从当事人飞向老板间（真实审批权在老板/原生面板手里）
              if (fromNode !== undefined) {
                out.push({ key: e.key, kind: e.kind, fromId: e.fromId, toId: 'the-owner', label: t('scene.pendingPacket') })
              }
              continue
            }
            const fromId = fromNode !== undefined ? e.fromId : undefined
            const toId = toNode !== undefined ? e.toId : undefined
            if (fromId === undefined && toId === undefined) continue
            const body = formatEventBody(e, { maskBodies: getOfficeSettings().maskBodies, max: 26 })
            const label = e.targetName ?? toNode?.label ?? body
            out.push({
              key: e.key,
              kind: e.kind,
              fromId: fromId ?? toId ?? e.fromId,
              toId,
              label,
            })
          }
          return out
        },
      }, {
        onSelect: setSelected,
        onSelectScreen: openScreen,
        onOwnerTap: () => setOwnerCompose(true),
        onEventTap: (key) => { setEventKey(key); setShowEvents(true) },
      }, {
        lowLoad: getOfficeSettings().lowLoad,
        reducedEffects: getOfficeSettings().reducedEffects,
        pauseWhenHidden: getOfficeSettings().pauseWhenHidden,
      })
      sceneRef.current = scene
      // 手动跟随宿主尺寸：面板宽度变化时画布可靠 resize（比内置 resizeTo 更稳）
      const resize = (): void => { app.renderer.resize(host.clientWidth, host.clientHeight) }
      resize()
      observer = new ResizeObserver(resize)
      observer.observe(host)
    })

    return () => {
      disposed = true
      observer?.disconnect()
      sceneRef.current = undefined
      scene?.destroy()
      try {
        app.destroy(true, { children: true, texture: true })
      } catch {
        // init 未完成即卸载时 destroy 会抛错，忽略即可
      }
    }
  }, [])

  return (
    <div ref={hostRef} style={{ width: '100%', height: '100%', minHeight: 320, position: 'relative' }}>
      <div style={{ position: 'absolute', top: 10, left: 12, display: 'flex', gap: 6, zIndex: 10, pointerEvents: 'none', flexWrap: 'wrap', alignItems: 'center' }}>
        <Stat chip={t('stats.total')} value={stats.total} color="#8A7A63" />
        <Stat chip={t('stats.working')} value={stats.working} color="#D9714E" />
        <Stat chip={t('stats.idle')} value={stats.idle} color="#5B87C4" />
        {queued > 0 && <Stat chip={t('stats.queued')} value={queued} color="#A08A5F" />}
      </div>
      <div style={{ position: 'absolute', top: 44, left: 12, display: 'flex', gap: 6, zIndex: 10, flexWrap: 'wrap', alignItems: 'center', maxWidth: 'calc(100% - 240px)' }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder={t('search.placeholder')}
          aria-label={t('search.aria')}
          style={{ width: 150, border: '1px solid #D8CBB2', borderRadius: 8, padding: '4px 8px', fontSize: 12, background: 'rgba(255,255,255,0.94)', color: '#4A4034', outline: 'none' }}
        />
        <select
          value={projectId ?? ''}
          onChange={e => setProjectId(e.target.value === '' ? undefined : e.target.value)}
          aria-label={t('filter.project.aria')}
          style={{ border: '1px solid #D8CBB2', borderRadius: 8, padding: '4px 6px', fontSize: 12, background: 'rgba(255,255,255,0.94)', color: '#4A4034', maxWidth: 140 }}
        >
          <option value="">{t('filter.project.all')}</option>
          {hierarchy.departments.map(d => (
            <option key={d.projectId} value={d.projectId}>{d.projectName}（{d.rootIds.length}）</option>
          ))}
        </select>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 12, color: '#6E6252', background: 'rgba(255,255,255,0.94)', borderRadius: 8, padding: '3px 7px', cursor: 'pointer' }}>
          <input type="checkbox" checked={runningOnly} onChange={e => setRunningOnly(e.target.checked)} /> {t('filter.runningOnly')}
        </label>
        <button onClick={() => { sceneRef.current?.resetView(); setProjectId(undefined); setRunningOnly(false); setSearch('') }} title={t('view.overview.title')} style={TOOL_BTN}>{t('view.overview')}</button>
        <button onClick={() => setShowEvents(true)} title={t('events.button.title')} style={TOOL_BTN}>{t('events.button')}{officeEvents.length > 0 ? ` ${officeEvents.length}` : ''}</button>
        <button onClick={() => setShowSettings(s => !s)} title={t('settings.button.title')} style={TOOL_BTN}>{t('settings.button')}</button>
      </div>
      {feed !== undefined && (
        <div style={{ position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 10, background: 'rgba(255,255,255,0.92)', borderRadius: 999, padding: '4px 16px', fontSize: 13, color: '#6E6252', boxShadow: '0 2px 8px rgba(0,0,0,0.1)', fontWeight: 600, maxWidth: '72%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 15 }}>{FEED_ICON[feed.kind]}</span>
          <span>{feed.text}</span>
        </div>
      )}
      {ownerCompose && (
        <div style={{ position: 'absolute', right: 12, bottom: 12, zIndex: 12, background: '#FFFFFF', borderRadius: 12, padding: '10px 12px', boxShadow: '0 6px 20px rgba(0,0,0,0.18)', fontSize: 13, color: '#4A4034', width: 300 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
            <span style={{ fontSize: 16 }}>👑</span>
            <span style={{ fontWeight: 700, flex: 1, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <EditableName storageKey={OWNER_KEY} size={14} />
              <span style={{ color: '#8A7A63', fontWeight: 500, fontSize: 12 }}>{t('owner.compose.title')}</span>
            </span>
            <button onClick={() => setOwnerCompose(false)} title={t('owner.compose.collapse')} aria-label={t('owner.compose.collapse')} style={{ border: 'none', background: 'transparent', color: '#8A7A63', cursor: 'pointer', width: 22, height: 22, borderRadius: 6, fontSize: 13, lineHeight: 1 }}>✕</button>
          </div>
          {ownerError !== undefined && (
            <div style={{ color: '#C0492F', fontSize: 12, marginBottom: 6 }}>{t('owner.compose.errorPrefix')}{ownerError}</div>
          )}
          {settings.readOnly && (
            <div style={{ color: '#9A8A72', fontSize: 12, marginBottom: 6 }}>{t('owner.compose.readOnly')}</div>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              value={ownerDraft}
              onChange={e => setOwnerDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') sendOwnerOrder()
                else if (e.key === 'Escape') setOwnerCompose(false)
              }}
              disabled={settings.readOnly}
              placeholder={t('owner.compose.placeholder')}
              style={{ flex: 1, border: '1px solid #E0D6C2', borderRadius: 8, padding: '6px 10px', fontSize: 13, outline: 'none', color: '#4A4034', background: settings.readOnly ? '#F2EDE2' : '#FFFFFF', caretColor: '#4A4034' }}
            />
            <button onClick={sendOwnerOrder} disabled={settings.readOnly} style={{ border: 'none', borderRadius: 8, padding: '6px 14px', background: settings.readOnly ? '#B9CDBF' : '#5B9E7D', color: '#fff', fontWeight: 700, cursor: settings.readOnly ? 'default' : 'pointer', fontSize: 13 }}>{t('owner.compose.send')}</button>
          </div>
        </div>
      )}
      {selectedSummary !== undefined && (
        <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 10, background: '#FFFFFF', borderRadius: 12, padding: '12px 14px', boxShadow: '0 6px 20px rgba(0,0,0,0.16)', fontSize: 13, color: '#4A4034', minWidth: 216 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 30, lineHeight: 1 }}>{speciesOf(selectedSummary.id) === '牛' ? '🐮' : '🐴'}</span>
            <div style={{ minWidth: 0 }}>
              <EditableName storageKey={selectedSummary.id} size={15} />
              <div style={{ fontSize: 11, color: '#8A7A63', fontFamily: 'monospace' }}>{selectedSummary.id.slice(0, 16)}</div>
            </div>
            <button onClick={() => setSelected(undefined)} title={t('common.close')} aria-label={t('common.close')} style={{ marginLeft: 'auto', border: 'none', background: 'transparent', color: '#8A7A63', cursor: 'pointer', width: 24, height: 24, borderRadius: 6, fontSize: 13, lineHeight: 1 }}>✕</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '5px 12px', marginTop: 10, paddingTop: 10, borderTop: '1px solid #F0EAE0', color: '#6E6252' }}>
            <span style={{ color: '#9A8A72' }}>{t('card.species')}</span><span>{speciesLabel(selectedSummary.id)}</span>
            <span style={{ color: '#9A8A72' }}>{t('card.status')}</span><span style={{ fontWeight: 600, color: statusColor(selectedSummary) }}>{statusLabel(selectedSummary)}</span>
            <span style={{ color: '#9A8A72' }}>{t('card.role')}</span><span>{roleLabel(selectedNode)}</span>
            <span style={{ color: '#9A8A72' }}>{t('card.project')}</span><span>{selectedNode?.projectName ?? t('common.unknown')}</span>
            {selectedNode?.name !== undefined && (
              <>
                <span style={{ color: '#9A8A72' }}>{t('card.codename')}</span><span>{selectedNode.name}</span>
              </>
            )}
            {selectedNode?.parentUnknown === true && (
              <>
                <span style={{ color: '#9A8A72' }}>{t('card.parent')}</span><span style={{ color: '#B56A2A' }}>{t('common.unknown')}</span>
              </>
            )}
            {selectedSnapshot !== undefined && (
              <>
                <span style={{ color: '#9A8A72' }}>{t('card.current')}</span>
                <span style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sessionActivity(selectedSnapshot) ?? t('status.idle')}</span>
              </>
            )}
          </div>
          {selectedSummary.pendingInteraction !== undefined && (
            <PendingCard
              kind={selectedSummary.pendingInteraction}
              snapshot={selectedSnapshot}
              readOnly={settings.readOnly}
              onGoThere={() => props.sessions?.open(selectedSummary.id)}
            />
          )}
        </div>
      )}
      {autoPendingId !== undefined && (
        <div style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 11, background: '#FFFFFF', borderRadius: 12, padding: '12px 14px', boxShadow: '0 8px 24px rgba(0,0,0,0.2)', fontSize: 13, color: '#4A4034', minWidth: 240, maxWidth: 320 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 22 }}>{speciesOf(autoPendingId) === '牛' ? '🐮' : '🐴'}</span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>{employeeName(autoPendingId)}{autoPendingId === props.sessionId ? t('pending.director') : ''}</div>
              <div style={{ fontSize: 11, color: '#B56A2A' }}>{t('pending.askBoss')}</div>
            </div>
            <button onClick={() => setDismissedId(autoPendingId)} title={t('pending.later')} aria-label={t('pending.later')} style={{ border: 'none', background: 'transparent', color: '#8A7A63', cursor: 'pointer', width: 24, height: 24, borderRadius: 6, fontSize: 13, lineHeight: 1 }}>✕</button>
          </div>
          <PendingCard
            kind={sessions.byId[autoPendingId]?.pendingInteraction ?? 'approval'}
            snapshot={pendingSnapshot}
            readOnly={settings.readOnly}
            onGoThere={() => props.sessions?.open(autoPendingId)}
          />
        </div>
      )}
      {screenSummary !== undefined && (
        <WorkMonitor
          id={screenSummary.id}
          parentId={screenSummary.parentId}
          snapshot={screenSnapshot}
          onClose={() => setScreenId(undefined)}
        />
      )}
      {showSettings && (
        <SettingsPanel
          settings={settings}
          onChange={p => setOfficeSettings(p)}
          onClose={() => setShowSettings(false)}
        />
      )}
      {showEvents && (
        <EventsPanel
          events={officeEvents}
          initialKey={eventKey}
          maskBodies={settings.maskBodies}
          onClose={() => { setShowEvents(false); setEventKey(undefined) }}
          onSelect={setSelected}
        />
      )}
      <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 9, display: 'flex', gap: 6, flexDirection: 'column', alignItems: 'flex-end', pointerEvents: 'none' }}>
        {hierarchy.departments.length > 0 && !selectedSummary && (
          <div style={{ pointerEvents: 'auto', background: 'rgba(255,255,255,0.94)', borderRadius: 10, padding: '8px 10px', fontSize: 12, color: '#4A4034', boxShadow: '0 2px 8px rgba(0,0,0,0.08)', maxWidth: 220 }}>
            <div style={{ fontWeight: 700, color: '#8A7A63', marginBottom: 4 }}>{t('dept.title')}</div>
            {hierarchy.departments.map(d => (
              <button
                key={d.projectId}
                onClick={() => { setProjectId(d.projectId); sceneRef.current?.focusProject(d.projectId) }}
                title={t('dept.focus')}
                style={{ display: 'flex', width: '100%', justifyContent: 'space-between', gap: 8, border: 'none', background: projectId === d.projectId ? '#F1E7D2' : 'transparent', borderRadius: 6, padding: '3px 6px', cursor: 'pointer', color: '#5A4F40', fontSize: 12 }}
              >
                <span>{d.projectName}</span>
                <span style={{ color: '#9A8A72' }}>{t('dept.roots', { count: d.rootIds.length })}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const TOOL_BTN: import('react').CSSProperties = {
  border: '1px solid #D8CBB2', borderRadius: 8, padding: '4px 9px', fontSize: 12,
  background: 'rgba(255,255,255,0.94)', color: '#4A4034', cursor: 'pointer', fontWeight: 600,
}

function SettingsPanel({
  settings, onChange, onClose,
}: {
  settings: OfficeSettings
  onChange: (patch: Partial<OfficeSettings>) => void
  onClose: () => void
}): React.ReactElement {
  const { t } = useOfficeLocale()
  const rows: Array<{ key: keyof OfficeSettings; label: string; hint: string }> = [
    { key: 'readOnly', label: t('settings.readOnly.label'), hint: t('settings.readOnly.hint') },
    { key: 'maskBodies', label: t('settings.maskBodies.label'), hint: t('settings.maskBodies.hint') },
    { key: 'lowLoad', label: t('settings.lowLoad.label'), hint: t('settings.lowLoad.hint') },
    { key: 'reducedEffects', label: t('settings.reducedEffects.label'), hint: t('settings.reducedEffects.hint') },
    { key: 'pauseWhenHidden', label: t('settings.pauseWhenHidden.label'), hint: t('settings.pauseWhenHidden.hint') },
  ]
  return (
    <div
      onClick={onClose}
      style={{ position: 'absolute', inset: 0, zIndex: 25, background: 'rgba(60,48,30,0.28)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <div onClick={e => e.stopPropagation()} style={{ background: '#FBF8F1', borderRadius: 14, padding: '14px 16px', width: 'min(380px, 92%)', boxShadow: '0 18px 48px rgba(0,0,0,0.28)', fontSize: 13, color: '#4A4034' }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 10 }}>
          <div style={{ fontWeight: 700, fontSize: 15, flex: 1 }}>{t('settings.title')}</div>
          <button onClick={onClose} aria-label={t('common.close')} title={t('common.close')} style={{ border: 'none', background: 'transparent', color: '#8A7A63', cursor: 'pointer', fontSize: 15 }}>✕</button>
        </div>
        {rows.map(r => (
          <label key={r.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0', cursor: 'pointer', borderBottom: '1px dashed #EDE5D4' }}>
            <input type="checkbox" checked={settings[r.key]} onChange={e => onChange({ [r.key]: e.target.checked })} style={{ marginTop: 2 }} />
            <span>
              <span style={{ fontWeight: 600 }}>{r.label}</span>
              <div style={{ fontSize: 11, color: '#9A8A72' }}>{r.hint}</div>
            </span>
          </label>
        ))}
        <div style={{ fontSize: 11, color: '#9A8A72', marginTop: 8 }}>{t('settings.footer')}</div>
      </div>
    </div>
  )
}

function EventsPanel({
  events, initialKey, maskBodies, onClose, onSelect,
}: {
  events: readonly OfficeEvent[]
  initialKey: string | undefined
  maskBodies: boolean
  onClose: () => void
  onSelect: (id: string) => void
}): React.ReactElement {
  const { t } = useOfficeLocale()
  const [filter, setFilter] = useState<'all' | 'instruction' | 'report'>('all')
  const [expanded, setExpanded] = useState<string | undefined>(initialKey)
  const shown = useMemo(() => {
    const list = filter === 'all' ? events : events.filter(e => e.kind === filter)
    return [...list].sort((a, b) => b.time - a.time).slice(0, 200)
  }, [events, filter])
  const byKey = useMemo(() => new Map(shown.map(e => [e.key, e])), [shown])

  useEffect(() => {
    if (initialKey !== undefined) setExpanded(initialKey)
  }, [initialKey])

  const selectedEvent = expanded !== undefined ? byKey.get(expanded) ?? events.find(e => e.key === expanded) : undefined
  return (
    <div
      onClick={onClose}
      style={{ position: 'absolute', inset: 0, zIndex: 24, background: 'rgba(60,48,30,0.32)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{ background: '#FBF8F1', borderRadius: 14, width: 'min(620px, 96%)', maxHeight: '82%', display: 'flex', flexDirection: 'column', boxShadow: '0 18px 48px rgba(0,0,0,0.28)', overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: '1px solid #ECE3D2', background: '#F5EEE0' }}>
          <div style={{ fontWeight: 700, fontSize: 15, color: '#4A4034', flex: 1 }}>{t('events.title', { count: events.length })}</div>
          {(['all', 'instruction', 'report'] as const).map(f => (
            <button key={f} onClick={() => setFilter(f)} style={{ ...TOOL_BTN, background: filter === f ? '#E7D9BF' : 'transparent' }}>
              {f === 'all' ? t('events.filter.all') : f === 'instruction' ? t('events.filter.instruction') : t('events.filter.report')}
            </button>
          ))}
          <button onClick={onClose} aria-label={t('common.close')} title={t('common.close')} style={{ border: 'none', background: 'transparent', color: '#8A7A63', cursor: 'pointer', fontSize: 15 }}>✕</button>
        </div>
        <div style={{ overflowY: 'auto', padding: '8px 16px' }}>
          {shown.length === 0
            ? <div style={{ color: '#A99B82', padding: '22px 0', textAlign: 'center' }}>{t('events.empty')}</div>
            : shown.map(e => {
                const isOpen = selectedEvent?.key === e.key
                const time = e.timeUnknown || e.time <= 0 ? t('events.timeUnknown') : new Date(e.time).toLocaleTimeString()
                return (
                  <div key={e.key} style={{ borderBottom: '1px dashed #EDE5D4', padding: '8px 0' }}>
                    <button onClick={() => setExpanded(isOpen ? undefined : e.key)} style={{ display: 'flex', width: '100%', gap: 8, alignItems: 'baseline', border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left', padding: 0, color: '#4A4034', fontSize: 12.5 }}>
                      <span style={{ fontWeight: 700, color: e.kind === 'report' ? '#5B9E7D' : e.kind === 'error' ? '#C0492F' : '#4A7AA8', flex: 'none' }}>{eventKindLabel(e)}</span>
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {employeeName(e.fromId)}{e.targetName !== undefined ? ` → ${e.targetName}` : e.toId !== undefined ? ` → ${employeeName(e.toId)}` : ''}{e.targetUnknown ? t('events.targetUnknown') : ''}
                      </span>
                      <span style={{ color: '#9A8A72', fontSize: 11, flex: 'none' }}>{time}</span>
                    </button>
                    {isOpen && (
                      <div style={{ marginTop: 6, background: '#F5EEE0', borderRadius: 8, padding: '8px 10px', fontSize: 12, color: '#5A4F40' }}>
                        <div style={{ display: 'flex', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                          <button onClick={() => { onSelect(e.fromId); onClose() }} style={{ ...TOOL_BTN, padding: '2px 8px' }}>{t('events.viewSender')}</button>
                          {e.toId !== undefined && <button onClick={() => { onSelect(e.toId as string); onClose() }} style={{ ...TOOL_BTN, padding: '2px 8px' }}>{t('events.viewReceiver')}</button>}
                        </div>
                        <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 200, overflowY: 'auto' }}>
                          {formatEventBody(e, { maskBodies, max: 2000 })}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
        </div>
        <div style={{ padding: '8px 16px', borderTop: '1px solid #ECE3D2', fontSize: 11, color: '#9A8A72' }}>
          {t('events.footer')}
        </div>
      </div>
    </div>
  )
}

type ApprovalOutcome = 'allowed-once' | 'rejected'

/**
 * 现场审批拍板卡：approval 就地显示工具名/原因 + 批准/拒绝按钮；
 * question/plan-review 只给「去处理」跳原生面板（结构化答案不在此卡片内回答）。
 * 按钮在 respond 发出后本地禁用，待 approval/resolved 帧移除 pending（帧驱动）。
 */
function PendingCard({
  kind, snapshot, onGoThere, readOnly = false,
}: {
  kind: 'approval' | 'plan-review' | 'question'
  snapshot: OfficeConversationSnapshot | undefined
  onGoThere: () => void
  readOnly?: boolean
}): React.ReactElement {
  const { t } = useOfficeLocale()
  const [answered, setAnswered] = useState<{ key: string; outcome: ApprovalOutcome } | null>(null)
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)

  if (kind === 'question' || kind === 'plan-review') {
    return (
      <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #F0EAE0' }}>
        <div style={{ color: '#B56A2A', fontWeight: 700, fontSize: 12.5 }}>
          {kind === 'plan-review' ? t('pending.planReview') : t('pending.question')}
        </div>
        <button
          onClick={onGoThere}
          style={{ marginTop: 8, width: '100%', border: 'none', borderRadius: 8, padding: '7px 0', background: '#5B87C4', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: 13 }}
        >{t('pending.goHandle')}</button>
      </div>
    )
  }

  const approval = pendingListFind(snapshot)
  const payload = approval?.payload
  const toolName = payload?.toolName
  const reason = payload?.reason
  // busy 完全由「当前这条审批 === 我已答复的那条」派生：resolved 帧移除 pending、
  // 切换员工或新审批（key 变化）时自动复位，换人不会继承上一个人的禁用态
  const busy = answered !== null && approval !== undefined && answered.key === approval.key
  const error = failure !== null && failure.key === approval?.key ? failure.message : null

  const answer = (outcome: ApprovalOutcome): void => {
    if (approval === undefined || busy || readOnly) return
    if (payload?.approvalId === undefined) {
      setFailure({ key: approval.key, message: t('pending.missingApprovalId') })
      return
    }
    setAnswered({ key: approval.key, outcome })
    setFailure(null)
    const value = { sessionId: approval.sessionId, approvalId: payload.approvalId, outcome }
    Promise.resolve(approval.respond({ ok: true, value })).then(receipt => {
      const r = receipt as { accepted?: boolean } | undefined
      if (r?.accepted === false) {
        setFailure({ key: approval.key, message: t('pending.notAccepted') })
        setAnswered(null)
      }
      // accepted:true：等 resolved 帧移除 pending 后 busy 随派生自动复位
    }).catch(err => {
      setFailure({ key: approval.key, message: err instanceof Error ? err.message : t('pending.respondFailed') })
      setAnswered(null)
    })
  }

  return (
    <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #F0EAE0' }}>
      <div style={{ color: '#B56A2A', fontWeight: 700, fontSize: 12.5 }}>{t('pending.approval')}</div>
      {approval === undefined
        ? <div style={{ marginTop: 6, fontSize: 12, color: '#A99B82' }}>{t('pending.loading')}</div>
        : (
          <>
            {toolName !== undefined && toolName !== '' && (
              <div style={{ marginTop: 5, fontSize: 12.5, color: '#4A4034' }}>
                {t('pending.tool')}<code style={{ background: '#EFE7D6', borderRadius: 3, padding: '0 4px', color: '#8A5A2B' }}>{toolName}</code>
              </div>
            )}
            {reason !== undefined && reason !== '' && (
              <div style={{ marginTop: 4, fontSize: 12, color: '#6E6252', lineHeight: 1.5, maxHeight: 64, overflowY: 'auto' }}>{reason}</div>
            )}
            {error !== null && <div style={{ marginTop: 6, fontSize: 12, color: '#C0492F' }}>{error}</div>}
            {readOnly && (
              <div style={{ marginTop: 6, fontSize: 12, color: '#9A8A72' }}>{t('pending.readOnly')}</div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 9 }}>
              <button
                onClick={() => answer('allowed-once')}
                disabled={busy || readOnly}
                style={{ flex: 1, border: 'none', borderRadius: 8, padding: '7px 0', background: !busy && !readOnly ? '#5B9E7D' : '#B9CDBF', color: '#fff', fontWeight: 700, cursor: !busy && !readOnly ? 'pointer' : 'default', fontSize: 13 }}
              >{busy && answered !== null && answered.outcome === 'allowed-once' ? t('pending.approved') : t('pending.approve')}</button>
              <button
                onClick={() => answer('rejected')}
                disabled={busy || readOnly}
                style={{ flex: 1, border: 'none', borderRadius: 8, padding: '7px 0', background: !busy && !readOnly ? '#C06A4E' : '#D5B3A8', color: '#fff', fontWeight: 700, cursor: !busy && !readOnly ? 'pointer' : 'default', fontSize: 13 }}
              >{busy && answered !== null && answered.outcome === 'rejected' ? t('pending.rejected') : t('pending.reject')}</button>
            </div>
          </>
        )}
    </div>
  )
}

function pendingListFind(snapshot: OfficeConversationSnapshot | undefined): PendingWaitFace | undefined {
  return snapshot?.pending?.find(p => p.kind === 'approval')
}

const WORK_META: Record<WorkLine['kind'], { icon: string; labelKey: string; color: string }> = {
  thinking: { icon: '💭', labelKey: 'work.thinking', color: '#8A7A9E' },
  saying: { icon: '💬', labelKey: 'work.saying', color: '#4A7AA8' },
  tool: { icon: '🔧', labelKey: 'work.tool', color: '#D9714E' },
  report: { icon: '📥', labelKey: 'work.report', color: '#5B9E7D' },
}

function WorkMonitor({
  id, parentId, snapshot, onClose,
}: {
  id: string
  parentId: string | undefined
  snapshot: OfficeConversationSnapshot | undefined
  onClose: () => void
}): React.ReactElement {
  const { t } = useOfficeLocale()
  const lines = useMemo(() => (snapshot !== undefined ? sessionWork(snapshot) : []), [snapshot])
  return (
    <div
      onClick={onClose}
      style={{ position: 'absolute', inset: 0, zIndex: 20, background: 'rgba(60,48,30,0.32)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{ background: '#FBF8F1', borderRadius: 14, width: 'min(560px, 94%)', maxHeight: '80%', display: 'flex', flexDirection: 'column', boxShadow: '0 18px 48px rgba(0,0,0,0.28)', overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid #ECE3D2', background: '#F5EEE0' }}>
          <span style={{ fontSize: 22 }}>{speciesOf(id) === '牛' ? '🐮' : '🐴'}</span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15, color: '#4A4034' }}>
              {t('monitor.title', { name: employeeName(id) })}
              {snapshot?.running === true && <span style={{ marginLeft: 8, fontSize: 11, color: '#D9714E', fontWeight: 700 }}>{t('monitor.live')}</span>}
            </div>
            <div style={{ fontSize: 11, color: '#9A8A72', fontFamily: 'monospace' }}>{id.slice(0, 24)}{parentId === undefined ? t('monitor.director') : ''}</div>
          </div>
          <button onClick={onClose} title={t('common.close')} aria-label={t('common.close')} style={{ border: 'none', background: 'transparent', color: '#8A7A63', cursor: 'pointer', width: 28, height: 28, borderRadius: 6, fontSize: 15, lineHeight: 1 }}>✕</button>
        </div>
        <div style={{ padding: '10px 16px', overflowY: 'auto', fontFamily: 'ui-monospace, "Cascadia Code", Consolas, monospace', fontSize: 12.5, lineHeight: 1.6 }}>
          {lines.length === 0
            ? <div style={{ color: '#A99B82', padding: '18px 0', textAlign: 'center' }}>
              {snapshot?.openState === 'error'
                ? t('monitor.error')
                : snapshot?.running || snapshot?.openState === 'loading' || snapshot?.openState === 'cold'
                  ? t('monitor.loading')
                  : t('monitor.empty')}
            </div>
            : lines.map((line, i) => {
                const meta = WORK_META[line.kind]
                return (
                  <div key={i} style={{ display: 'flex', gap: 9, padding: '5px 0', borderBottom: i < lines.length - 1 ? '1px dashed #EDE5D4' : 'none' }}>
                    <span style={{ flex: 'none', width: 52, color: meta.color, fontWeight: 700 }}><span style={{ marginRight: 4 }}>{meta.icon}</span>{t(meta.labelKey)}</span>
                    <span style={{ color: '#5A4F40', wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>
                      {line.kind === 'saying' || line.kind === 'thinking' ? renderInline(line.text) : line.text}
                    </span>
                  </div>
                )
              })}
        </div>
      </div>
    </div>
  )
}

const FEED_ICON: Record<BossFeedEntry['kind'], string> = { stream: '📝', tool: '🔧', monitor: '👀', report: '📥' }

/**
 * 极简行内 markdown 渲染：只处理 **加粗** 和 `代码`（模型输出里最常见的两种），
 * 其余原样保留。用占位符切分，避免逐 token 生成大量元素。
 */
function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let last = 0
  let m: RegExpExecArray | null
  let key = 0
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    const tok = m[0]
    if (tok.startsWith('**')) {
      parts.push(<strong key={key++} style={{ color: '#3A3128' }}>{tok.slice(2, -2)}</strong>)
    } else {
      parts.push(<code key={key++} style={{ background: '#EFE7D6', borderRadius: 3, padding: '0 4px', fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '0.92em', color: '#8A5A2B' }}>{tok.slice(1, -1)}</code>)
    }
    last = m.index + tok.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

function Stat({ chip, value, color }: { chip: string; value: number; color: string }): React.ReactElement {
  return (
    <div style={{ background: 'rgba(255,255,255,0.92)', borderRadius: 999, padding: '3px 12px', fontSize: 12, color, boxShadow: '0 2px 8px rgba(0,0,0,0.08)', fontWeight: 600, whiteSpace: 'nowrap' }}>
      {chip} {value}
    </div>
  )
}

/**
 * 内联可编辑人名：点名字进入输入态，Enter/失焦保存，Esc 取消；空串保存即恢复默认名。
 */
function EditableName({
  storageKey, size,
}: {
  storageKey: string
  size: number
}): React.ReactElement {
  const { t } = useOfficeLocale()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const display = storageKey === OWNER_KEY ? ownerName() : employeeName(storageKey)

  useEffect(() => {
    if (editing) {
      setDraft(display)
      requestAnimationFrame(() => inputRef.current?.select())
    }
  }, [editing]) // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (): void => {
    setCustomName(storageKey, draft)
    setEditing(false)
  }
  const cancel = (): void => setEditing(false)

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') commit()
          else if (e.key === 'Escape') cancel()
        }}
        placeholder={storageKey === OWNER_KEY ? t('name.ownerPlaceholder') : t('name.workerPlaceholder')}
        maxLength={12}
        style={{
          fontWeight: 700, fontSize: size, color: '#4A4034',
          border: '1px solid #C7B89A', borderRadius: 6, padding: '2px 6px',
          outline: 'none', background: '#FFFEFA', width: '8em', caretColor: '#4A4034',
        }}
      />
    )
  }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <span style={{ fontWeight: 700, fontSize: size, color: '#4A4034' }}>{display}</span>
      <button
        type="button"
        onClick={() => setEditing(true)}
        title={t('name.edit')}
        aria-label={t('name.edit')}
        style={{
          border: 'none', background: 'transparent', padding: 0, cursor: 'pointer',
          color: '#9A8A72', display: 'inline-flex', alignItems: 'center', lineHeight: 1,
        }}
      >
        <svg width={Math.max(12, size - 3)} height={Math.max(12, size - 3)} viewBox="0 0 24 24" fill="none" aria-hidden>
          <path d="M3 21h3.75L17.8 9.94a1.5 1.5 0 0 0 0-2.12l-1.62-1.62a1.5 1.5 0 0 0-2.12 0L3 17.25V21z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <path d="M14.5 6.5l3 3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </button>
    </span>
  )
}
