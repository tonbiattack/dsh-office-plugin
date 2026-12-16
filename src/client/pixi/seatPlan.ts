/**
 * 从 EmployeeInfo 计算动态工位与部门区域（纯函数，便于测试）。
 * 固定上限を撤廃し、プロジェクト（部署）ごとにエリアを分割して
 * 人数に応じて枠の大きさと机のスケールを動的に調整する。
 */
import type { EmployeeInfo } from './employee.ts'
import { ZONE_OFFICE, type DeskSlot, type ZoneRect } from './officeLayout.ts'
import { translate } from '../i18n.ts'

export interface DepartmentPlan {
  projectId: string
  projectName: string
  rect: ZoneRect
  managerIds: string[]
  workerIds: string[]
  /** 该部门机桌椅的缩放（人数越多越小，下限 0.42） */
  scale: number
}

export interface SeatPlan {
  departments: DepartmentPlan[]
  /** session id -> 座席 */
  slots: Record<string, DeskSlot>
  /** session id -> 工位の稳定キー（部署 + 席番号） */
  slotKeys: Record<string, string>
  /** session id -> 该员工机桌椅的缩放 */
  employeeScale: Record<string, number>
  /** 全体最小的缩放（供兼容与调试） */
  scale: number
  /** 親子の可視化用の辺（父→子） */
  edges: Array<{ from: string; to: string }>
}

const AREA: ZoneRect = { x0: ZONE_OFFICE.x0 + 14, y0: ZONE_OFFICE.y0 + 46, x1: ZONE_OFFICE.x1 - 14, y1: ZONE_OFFICE.y1 - 14 }
const MANAGER_ROW_H = 78
const WORKER_MIN_W = 92
const WORKER_MIN_H = 62

export function computeSeatPlan(employees: readonly EmployeeInfo[]): SeatPlan {
  const depts = new Map<string, { projectName: string; managers: EmployeeInfo[]; workers: EmployeeInfo[] }>()
  const order: string[] = []
  for (const e of employees) {
    const key = e.projectId ?? '__unknown__'
    let d = depts.get(key)
    if (d === undefined) {
      d = { projectName: e.projectName ?? translate('common.unknown'), managers: [], workers: [] }
      depts.set(key, d)
      order.push(key)
    }
    if (e.root) d.managers.push(e)
    else d.workers.push(e)
  }
  // 人数の多い部署を先に（同数は名前順で安定）
  order.sort((a, b) => {
    const ca = (depts.get(a)?.managers.length ?? 0) + (depts.get(a)?.workers.length ?? 0)
    const cb = (depts.get(b)?.managers.length ?? 0) + (depts.get(b)?.workers.length ?? 0)
    if (ca !== cb) return cb - ca
    return (depts.get(a)?.projectName ?? a).localeCompare(depts.get(b)?.projectName ?? b)
  })

  const plan: SeatPlan = { departments: [], slots: {}, slotKeys: {}, employeeScale: {}, scale: 1, edges: [] }
  const n = order.length
  if (n === 0) return plan
  const areaW = AREA.x1 - AREA.x0
  const areaH = AREA.y1 - AREA.y0
  const cols = n <= 2 ? 1 : n <= 6 ? 2 : 3
  const rows = Math.ceil(n / cols)
  const cellW = areaW / cols
  const cellH = areaH / rows

  let globalScale = 1
  order.forEach((projectId, index) => {
    const d = depts.get(projectId)
    if (d === undefined) return
    const col = index % cols
    const row = Math.floor(index / cols)
    const rect: ZoneRect = {
      x0: AREA.x0 + col * cellW + 6,
      y0: AREA.y0 + row * cellH + 6,
      x1: AREA.x0 + (col + 1) * cellW - 6,
      y1: AREA.y0 + (row + 1) * cellH - 6,
    }
    const managers = [...d.managers].sort((a, b) => a.id.localeCompare(b.id))
    const workers = [...d.workers].sort((a, b) => a.id.localeCompare(b.id))
    const innerW = rect.x1 - rect.x0 - 16
    const innerH = rect.y1 - rect.y0 - 12

    // 机のスケール：人数とセル面積から算出（下限 0.42）
    const count = managers.length + workers.length
    const wantAreaW = Math.max(1, Math.ceil(Math.sqrt(count * 2.2))) * WORKER_MIN_W
    const wantAreaH = Math.max(1, Math.ceil(count * 2.2 / Math.max(1, Math.ceil(Math.sqrt(count * 2.2))))) * WORKER_MIN_H
    let scale = Math.min(1, innerW / wantAreaW, innerH / Math.max(wantAreaH, MANAGER_ROW_H))
    scale = Math.max(0.42, Math.min(1, scale))
    globalScale = Math.min(globalScale, scale)

    // 管理者（roots）：左上寄せで横一列
    const mRowH = Math.min(MANAGER_ROW_H * scale, innerH * 0.45)
    managers.forEach((m, i) => {
      const perRow = Math.max(1, Math.min(managers.length, Math.floor(innerW / (150 * scale))))
      const r = Math.floor(i / perRow)
      const c = i % perRow
      const x = rect.x0 + 8 + (c + 0.5) * (innerW / perRow)
      const y = rect.y0 + 12 + r * mRowH + mRowH * 0.18
      plan.slots[m.id] = { x, y, boss: true }
      plan.slotKeys[m.id] = `${projectId}#m${i}`
      plan.employeeScale[m.id] = scale
    })

    const managerRows = Math.ceil(managers.length / Math.max(1, Math.floor(innerW / (150 * scale))))
    const workerTop = rect.y0 + 12 + managerRows * mRowH + 6
    const workerAvailH = Math.max(WORKER_MIN_H * 0.6, rect.y1 - workerTop - 6)
    const wCount = workers.length
    if (wCount > 0) {
      let wCols = Math.max(1, Math.min(wCount, Math.floor(innerW / (WORKER_MIN_W * scale))))
      let wRows = Math.ceil(wCount / wCols)
      // 縦に入り切らないなら列を増やす
      while (wRows * WORKER_MIN_H * scale > workerAvailH && wCols < wCount) {
        wCols++
        wRows = Math.ceil(wCount / wCols)
      }
      const cellWw = innerW / wCols
      const cellHh = workerAvailH / wRows
      workers.forEach((w, i) => {
        const r = Math.floor(i / wCols)
        const c = i % wCols
        const x = rect.x0 + 8 + (c + 0.5) * cellWw
        const y = workerTop + (r + 0.5) * cellHh
        plan.slots[w.id] = { x, y, boss: false }
        plan.slotKeys[w.id] = `${projectId}#w${i}`
        plan.employeeScale[w.id] = scale
      })
    }

    plan.departments.push({
      projectId,
      projectName: d.projectName,
      rect,
      managerIds: managers.map(m => m.id),
      workerIds: workers.map(w => w.id),
      scale,
    })
  })

  for (const e of employees) {
    if (e.parentId !== undefined && plan.slots[e.parentId] !== undefined && plan.slots[e.id] !== undefined) {
      plan.edges.push({ from: e.parentId, to: e.id })
    }
  }
  plan.scale = globalScale
  return plan
}
