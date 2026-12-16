/**
 * 项目 → 根会话（管理者）→ 子/孫 agent 的层级模型。
 * 纯函数：只读取 OfficeSessionsState（parentId / subagentCatalog / workspaces），
 * 不发起任何会话或 LLM 调用；绝不把当前选中会话当作全局父节点。
 */
import type { OfficeSessionsState, OfficeSessionSummary } from './runtimeTypes.ts'
import { translate } from './i18n.ts'

export type HierarchyStatus = 'working' | 'waiting' | 'completed' | 'idle'

export interface HierarchyNode {
  id: string
  /** 已解析出的真实父会话 id（父不存在/循环时为空） */
  parentId?: string
  /** 数据里出现过但无法解析的父 id（显示为「不明」） */
  rawParentId?: string
  parentUnknown: boolean
  childIds: string[]
  projectId: string
  projectName: string
  /** 所属树根会话 */
  rootId: string
  depth: number
  role: 'manager' | 'worker'
  /** subagentCatalog 里的唯一名字（如有） */
  name?: string
  label: string
  status: HierarchyStatus
  running: boolean
  pending: boolean
  completed: boolean
  origin?: 'subagent'
}

export interface HierarchyDepartment {
  projectId: string
  projectName: string
  /** 该项目的独立根会话（每个根都是自己的樹，互不隶属） */
  rootIds: string[]
}

export interface OfficeHierarchy {
  nodes: Record<string, HierarchyNode>
  rootIds: string[]
  departments: HierarchyDepartment[]
  projectNames: Record<string, string>
  /** 无法归属到任何 workspace 的项目统一归入不明 */
  unknownProjectId: string
}

export const UNKNOWN_PROJECT_ID = '__unknown__'
/** 未知 프로젝트의 표시명（当前语言翻译后的结果） */
export const UNKNOWN_PROJECT_NAME = '不明'

interface SummaryLike {
  id: string
  displayTitle?: string
  title?: string
  cwd?: string
  parentId?: string
  origin?: 'subagent'
  running?: boolean
  blank?: boolean
  updatedAt?: number
  pendingInteraction?: 'approval' | 'plan-review' | 'question'
  completed?: boolean
}

interface CatalogEntryView {
  id: string
  label?: string
  name?: string
}

function catalogEntries(state: OfficeSessionsState, parentId: string): CatalogEntryView[] {
  const cat = state.subagentsByParent[parentId]
  if (cat === undefined) return []
  const out: CatalogEntryView[] = []
  for (const e of cat.entries) {
    if (e.kind !== 'child') continue
    out.push({ id: e.id, label: e.label, name: e.name })
  }
  return out
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const parts = trimmed.split(/[\\/]/)
  const last = parts[parts.length - 1]
  return last !== undefined && last !== '' ? last : path
}

function statusOf(summary: SummaryLike | undefined, catalogRunning: boolean): HierarchyStatus {
  if (summary?.pendingInteraction !== undefined) return 'waiting'
  if (summary?.running === true || catalogRunning) return 'working'
  if (summary?.completed === true) return 'completed'
  return 'idle'
}

/**
 * 构建层级。规则：
 * - 父边来自 summary.parentId（父 id 必须存在于会话或 catalog）；catalog 也补充父边。
 * - 父 id 存在但找不到对应会话 → 当作独立根，并标记 parentUnknown（显示「不明」）。
 * - 每个无父会话都是独立根；当前选中项不参与父子推导。
 * - 项目归属：workspace.sessionIds 优先，否则用 cwd 前缀匹配 workspace.path，否则不明。
 */
export function buildHierarchy(state: OfficeSessionsState): OfficeHierarchy {
  const summaries: Record<string, SummaryLike> = {}
  const allIds = new Set<string>()
  for (const id of state.ids) {
    const s = state.byId[id]
    if (s !== undefined) summaries[id] = s
    allIds.add(id)
  }
  for (const id of Object.keys(state.byId)) {
    const s = state.byId[id]
    if (s !== undefined) summaries[id] = s
    allIds.add(id)
  }

  // catalog 行优先提供名字/标签；catalog 里出现但 sessions list 还没有的 child 也补成节点
  const catalogMeta = new Map<string, { parentId: string; label?: string; name?: string }>()
  const catalogChildren = new Map<string, string[]>()
  const catalogRunningIds = new Set<string>()
  for (const parentId of Object.keys(state.subagentsByParent)) {
    const cat = state.subagentsByParent[parentId]
    if (cat === undefined) continue
    for (const e of cat.entries) {
      if (e.kind !== 'child') continue
      allIds.add(e.id)
      const existing = catalogMeta.get(e.id)
      catalogMeta.set(e.id, {
        parentId: existing?.parentId ?? parentId,
        label: e.label ?? existing?.label,
        name: e.name ?? existing?.name,
      })
      if (e.activity === 'running') catalogRunningIds.add(e.id)
      const list = catalogChildren.get(parentId)
      if (list === undefined) catalogChildren.set(parentId, [e.id])
      else if (!list.includes(e.id)) list.push(e.id)
    }
  }
  // catalog 的父本身也应在节点里（即使 sessions list 还没有它）
  for (const parentId of Object.keys(state.subagentsByParent)) allIds.add(parentId)

  // ---- 解析父边 ----
  const resolvedParent = new Map<string, string>()
  const rawParent = new Map<string, string>()
  for (const id of allIds) {
    const s = summaries[id]
    const fromSummary = s?.parentId
    const fromCatalog = catalogMeta.get(id)?.parentId
    const candidate = fromSummary ?? fromCatalog
    if (candidate === undefined || candidate === id) continue
    rawParent.set(id, candidate)
    if (allIds.has(candidate)) resolvedParent.set(id, candidate)
  }

  // 消除循环：若沿父链回到自己，则断开该边并视为根（父不明）
  for (const id of allIds) {
    if (!resolvedParent.has(id)) continue
    const seen = new Set<string>([id])
    let cur = resolvedParent.get(id)
    while (cur !== undefined) {
      if (seen.has(cur)) {
        resolvedParent.delete(id)
        break
      }
      seen.add(cur)
      cur = resolvedParent.get(cur)
    }
  }

  // 子边集合（parentId + catalog）
  const childrenOf = new Map<string, Set<string>>()
  for (const id of allIds) childrenOf.set(id, new Set())
  for (const [id, parentId] of resolvedParent) {
    childrenOf.get(parentId)?.add(id)
  }
  for (const [parentId, list] of catalogChildren) {
    if (!allIds.has(parentId)) continue
    for (const childId of list) {
      if (allIds.has(childId) && resolvedParent.get(childId) === parentId) childrenOf.get(parentId)?.add(childId)
    }
  }

  // ---- 项目归属 ----
  const projectNames: Record<string, string> = {}
  const sessionProject = new Map<string, string>()
  const projectPath = new Map<string, string>()
  for (const p of state.projects) {
    const name = p.title.trim() !== '' ? p.title.trim() : baseName(p.path)
    projectNames[p.workspaceId] = name !== '' ? name : translate('common.unknown')
    projectPath.set(p.workspaceId, p.path)
    for (const sid of p.sessionIds) {
      if (!sessionProject.has(sid)) sessionProject.set(sid, p.workspaceId)
    }
  }
  const projectByCwd = (cwd: string | undefined): string | undefined => {
    if (cwd === undefined || cwd.trim() === '') return undefined
    let best: { projectId: string; len: number } | undefined
    for (const [projectId, path] of projectPath) {
      if (path === '' || path === undefined) continue
      const norm = path.replace(/[\\/]+$/, '')
      if (cwd === norm || cwd.startsWith(`${norm}\\`) || cwd.startsWith(`${norm}/`)) {
        if (best === undefined || norm.length > best.len) best = { projectId, len: norm.length }
      }
    }
    return best?.projectId
  }

  const roots: string[] = []
  for (const id of allIds) {
    if (!resolvedParent.has(id)) roots.push(id)
  }

  const rootProject = new Map<string, string>()
  const rootOf = new Map<string, string>()

  const subtreeIds = (rootId: string): string[] => {
    const out: string[] = []
    const stack = [rootId]
    const seen = new Set<string>()
    while (stack.length > 0) {
      const cur = stack.pop() as string
      if (seen.has(cur)) continue
      seen.add(cur)
      out.push(cur)
      for (const child of childrenOf.get(cur) ?? []) stack.push(child)
    }
    return out
  }

  for (const rootId of roots) {
    const ids = subtreeIds(rootId)
    let projectId: string | undefined
    for (const id of ids) {
      const p = sessionProject.get(id)
      if (p !== undefined) { projectId = p; break }
    }
    if (projectId === undefined) {
      const s = summaries[rootId]
      projectId = projectByCwd(s?.cwd)
    }
    if (projectId === undefined) {
      for (const id of ids) {
        const p = projectByCwd(summaries[id]?.cwd)
        if (p !== undefined) { projectId = p; break }
      }
    }
    const finalProject = projectId ?? UNKNOWN_PROJECT_ID
    rootProject.set(rootId, finalProject)
    for (const id of ids) {
      rootOf.set(id, rootId)
      if (!sessionProject.has(id) || projectId === undefined) {
        // 未知项目（或子会话没有被 workspace 直接列出时）继承树根的项目，避免误归到别的项目
        if (projectId === undefined) sessionProject.set(id, finalProject)
      }
    }
  }
  if (roots.some(r => rootProject.get(r) === UNKNOWN_PROJECT_ID)) {
    projectNames[UNKNOWN_PROJECT_ID] = translate('common.unknown')
  }

  // ---- 节点 ----
  const nodes: Record<string, HierarchyNode> = {}
  for (const id of allIds) {
    const s = summaries[id]
    const meta = catalogMeta.get(id)
    const parentId = resolvedParent.get(id)
    const raw = rawParent.get(id)
    const rootId = rootOf.get(id) ?? id
    const projectId = rootProject.get(rootId) ?? UNKNOWN_PROJECT_ID
    const projectName = projectNames[projectId] ?? translate('common.unknown')
    const label = s?.displayTitle?.trim()
      || s?.title?.trim()
      || meta?.label?.trim()
      || meta?.name?.trim()
      || id.slice(0, 8)
    const kids = [...(childrenOf.get(id) ?? [])]
    // depth：向父节点计数
    let depth = 0
    let cur = parentId
    const guard = new Set<string>([id])
    while (cur !== undefined && !guard.has(cur)) {
      guard.add(cur)
      depth++
      cur = resolvedParent.get(cur)
    }
    const status = statusOf(s, catalogRunningIds.has(id))
    nodes[id] = {
      id,
      parentId,
      rawParentId: parentId === undefined ? raw : undefined,
      parentUnknown: parentId === undefined && raw !== undefined,
      childIds: kids,
      projectId,
      projectName,
      rootId,
      depth,
      role: depth === 0 || kids.length > 0 ? 'manager' : 'worker',
      name: meta?.name,
      label,
      status,
      running: s?.running === true || catalogRunningIds.has(id),
      pending: s?.pendingInteraction !== undefined,
      completed: s?.completed === true,
      origin: s?.origin,
    }
  }

  // 部门：按根的项目聚合
  const deptMap = new Map<string, HierarchyDepartment>()
  for (const rootId of roots) {
    const projectId = rootProject.get(rootId) ?? UNKNOWN_PROJECT_ID
    const projectName = projectNames[projectId] ?? translate('common.unknown')
    const dept = deptMap.get(projectId)
    if (dept === undefined) deptMap.set(projectId, { projectId, projectName, rootIds: [rootId] })
    else dept.rootIds.push(rootId)
  }
  // 每个项目内根按 running/updatedAt 排序，保持视觉稳定
  for (const dept of deptMap.values()) {
    dept.rootIds = [...dept.rootIds].sort((a, b) => {
      const pa = nodes[a]
      const pb = nodes[b]
      const ra = (pa?.running === true ? 1 : 0) - (pb?.running === true ? 1 : 0)
      if (ra !== 0) return -ra
      const ua = summaries[a]?.updatedAt ?? 0
      const ub = summaries[b]?.updatedAt ?? 0
      return ub - ua
    })
  }
  const departments = [...deptMap.values()]

  return {
    nodes,
    rootIds: roots,
    departments,
    projectNames,
    unknownProjectId: UNKNOWN_PROJECT_ID,
  }
}

/** 供 UI 显示的职位名 */
export function roleLabel(node: HierarchyNode | undefined): string {
  if (node === undefined) return translate('role.unknown')
  if (node.depth === 0) return translate('role.director')
  return node.role === 'manager' ? translate('role.manager') : translate('role.worker')
}

/** 取某父会话的 catalog 名字 → 子 id 映射（事件解析用） */
export function catalogNameMap(state: OfficeSessionsState, parentId: string): Record<string, string> {
  const out: Record<string, string> = {}
  const cat = state.subagentsByParent[parentId]
  if (cat === undefined) return out
  for (const e of cat.entries) {
    if (e.kind === 'child' && e.name !== undefined && e.name !== '') out[e.name] = e.id
  }
  return out
}

/** 取父节点显示名（信息卡用） */
export function parentLabel(state: OfficeSessionsState, hierarchy: OfficeHierarchy, id: string): string {
  const node = hierarchy.nodes[id]
  if (node === undefined) return translate('common.unknown')
  if (node.parentId !== undefined) {
    const parent = hierarchy.nodes[node.parentId] ?? (state.byId[node.parentId] ? undefined : undefined)
    return parent?.label ?? state.byId[node.parentId]?.displayTitle?.trim() ?? node.parentId.slice(0, 8)
  }
  return node.parentUnknown ? `${translate('common.unknown')}（${node.rawParentId?.slice(0, 8) ?? '?'}）` : '—'
}

export type { OfficeSessionSummary }
