import type { EmployeeInfo, EmployeeStatus } from './pixi/employee.ts'
import { hashString, lookFor } from './pixi/palette.ts'
import { getCustomName, OWNER_DEFAULT_NAME, OWNER_KEY } from './names.ts'
import { buildHierarchy, type HierarchyNode, type OfficeHierarchy } from './hierarchy.ts'
import { activeLocaleId, translate } from './i18n.ts'

export { OWNER_KEY, OWNER_DEFAULT_NAME }
import type {
  AssistantBlock, OfficeConversationSnapshot, OfficeNode, OfficeSessionSummary, OfficeSessionsState,
  PartialAssistant, RunningToolCall,
} from './runtimeTypes.ts'

/**
 * 固定上限は撤廃（旧 MAX_EMPLOYEES=17）。稼働中セッションを切り捨てず、
 * 部署ごとの動的配置と集約表示（仮想化）で全件を扱う。
 */
export const MAX_EMPLOYEES = Number.POSITIVE_INFINITY

function mapStatus(s: OfficeSessionSummary): EmployeeStatus {
  return s.running ? 'working' : 'idle'
}

/**
 * 办公室名单：全部セッションを返す（切り捨てなし）。
 * 上司（現在の選択）は特別扱いせず、実際の parentId ツリーで判断する。
 */
export function officeStaff(state: OfficeSessionsState, _bossId?: string): OfficeSessionSummary[] {
  const out: OfficeSessionSummary[] = []
  for (const id of state.ids) {
    const s = state.byId[id]
    if (s !== undefined) out.push(s)
  }
  for (const id of Object.keys(state.byId)) {
    const s = state.byId[id]
    if (s !== undefined && !out.some(o => o.id === id)) out.push(s)
  }
  return out
}

/** 旧・定員超過数。固定上限撤廃により常に 0（互換のため残置）。 */
export function queuedCount(_state: OfficeSessionsState, _bossId?: string): number {
  return 0
}

/** 老板（現在の会話）のリアルタイム活動：流式テキスト > 思考 > ツール > 最近の報告 */
function bossDetail(
  partial: PartialAssistant | null,
  calls: readonly RunningToolCall[],
  nodes: readonly OfficeNode[],
): string | undefined {
  if (partial !== null) {
    const text = blocksText(partial.blocks)
    if (text !== '') return truncate(text, 42)
    if (hasReasoning(partial.blocks)) return translate('activity.thinking')
  }
  const name = calls[0]?.name
  if (name !== undefined && name !== '') return translate('activity.working', { name })
  const latest = latestNodeActivity(nodes)
  if (latest !== undefined) return latest
  return partial !== null ? translate('activity.writing') : undefined
}

/** 只扫描轨迹尾部，防止多 agent 汇报累积海量节点时全量遍历卡住 */
const LATEST_NODE_SCAN = 40

/** 从轨迹尾部找最近的「汇报」（工具结果）或「发言」（assistant 文本） */
function latestNodeActivity(nodes: readonly OfficeNode[]): string | undefined {
  const start = Math.max(0, nodes.length - LATEST_NODE_SCAN)
  for (let i = nodes.length - 1; i >= start; i--) {
    const node = nodes[i]
    if (isToolResult(node)) {
      const name = node.name ?? node.call?.name
      const head = name !== undefined && name !== '' ? translate('activity.report', { name }) : translate('activity.reportDone')
      if (node.isError) return `${head}${translate('activity.errorSuffix')}`
      const preview = (node.content ?? []).map(b => b.text ?? '').filter(t => t !== '').join(' ').trim()
      return preview === '' ? head : `${head} · ${truncate(preview, 24)}`
    }
    if (isAssistant(node)) {
      const text = blocksText(node.blocks)
      if (text !== '') return translate('activity.saying', { text: truncate(text, 36) })
    }
  }
  return undefined
}

/** 任意会话的当前活动摘要（点击员工信息卡展示其正在负责的工作） */
export function sessionActivity(s: OfficeConversationSnapshot): string | undefined {
  const detail = bossDetail(s.partial, s.runningCalls, s.nodes)
  return detail ?? (s.running ? translate('activity.workingHard') : undefined)
}

/** 工位监控窗口里的一条工作条目 */
export interface WorkLine {
  kind: 'thinking' | 'saying' | 'tool' | 'report'
  text: string
  /** 派活行标记（用于折叠连续派活，不依赖本地化文本） */
  tag?: 'assign'
  /** 折叠后的派活数量 */
  count?: number
}

/** 最多回看的轨迹节点数（与 bossDetail 扫描尾部保持一致，避免海量节点遍历） */
const WORK_SCAN = 60

/**
 * 把会话快照整理成工位监控窗口的工作流：已落地的思考/发言/工具汇报（按发生顺序）
 * → 当前流式中的思考/发言 → 进行中的工具调用（最新在最后）。
 * subagent 启动通知压成简短派活记录（0.2.2 结果是 name、不是 UUID）。
 */
export function sessionWork(s: OfficeConversationSnapshot): WorkLine[] {
  const lines: WorkLine[] = []
  const start = Math.max(0, s.nodes.length - WORK_SCAN)
  for (let i = start; i < s.nodes.length; i++) {
    const node = s.nodes[i]
    if (isAssistant(node)) {
      const reasoning = node.blocks
        .filter((b): b is Extract<AssistantBlock, { kind: 'reasoning' }> => b.kind === 'reasoning' && b.text.trim() !== '')
        .map(b => b.text.trim())
      if (reasoning.length > 0) lines.push({ kind: 'thinking', text: presentText(reasoning.join(' '), 200) })
      const text = blocksText(node.blocks)
      if (text !== '') lines.push({ kind: 'saying', text: presentText(text, 400) })
    } else if (isToolResult(node) && !node.isError) {
      const name = node.name ?? node.call?.name ?? node.callId
      const preview = (node.content ?? []).map(b => b.text ?? '').filter(t => t !== '').join(' ').trim()
      const started = name === 'subagent' ? /started subagent\s+(.+?)\s*$/i.exec(preview) : null
      if (started !== null) {
        lines.push({ kind: 'tool', text: translate('work.assign', { name: started[1] }), tag: 'assign', count: 1 })
        continue
      }
      if (name === 'send_message') {
        const args = parseArgs(node.args ?? node.call?.argsRaw)
        const agent = typeof args?.agent === 'string' ? args.agent : undefined
        const msg = typeof args?.message === 'string' ? args.message : preview
        lines.push({ kind: 'report', text: translate('work.instruction', { agent: agent ?? translate('common.unknown'), message: truncate(msg, 200) }) })
        continue
      }
      lines.push({ kind: 'report', text: preview === '' ? name : translate('work.toolResult', { name, preview: truncate(preview, 200) }) })
    }
  }
  if (s.partial !== null) {
    const text = blocksText(s.partial.blocks)
    if (text !== '') lines.push({ kind: 'saying', text: presentText(text, 400) })
    else if (hasReasoning(s.partial.blocks)) lines.push({ kind: 'thinking', text: translate('activity.thinking') })
  }
  for (const call of s.runningCalls) {
    const args = call.argsRaw.trim()
    lines.push({ kind: 'tool', text: args === '' ? call.name : `${call.name} ${args}` })
  }
  // 连续的「派活 → …」折叠成一行（批量派 subagent 时整屏都是它）
  const collapsed: WorkLine[] = []
  for (const line of lines) {
    const prev = collapsed[collapsed.length - 1]
    if (prev !== undefined && line.tag === 'assign' && prev.tag === 'assign') {
      const count = (prev.count ?? 1) + 1
      prev.count = count
      prev.text = translate('work.assignMany', { count })
    } else {
      collapsed.push(line)
    }
  }
  return collapsed.slice(-20)
}

/** 底部协作字幕用的最新一条活动（带类型，供 DOM 层区分图标） */
export interface BossFeedEntry {
  kind: 'stream' | 'tool' | 'monitor' | 'report'
  text: string
}

/** 统计某会话直属的、正在运行的子代理数（sessions list + subagent catalog 去重合并） */
export function runningChildrenCount(state: OfficeSessionsState, parentId: string | undefined): number {
  if (parentId === undefined) return 0
  const running = new Set<string>()
  for (const id of state.ids) {
    const s = state.byId[id]
    if (s !== undefined && s.parentId === parentId && s.running) running.add(id)
  }
  const catalog = state.subagentsByParent[parentId]
  if (catalog !== undefined) {
    for (const e of catalog.entries) {
      if (e.kind === 'child' && e.activity === 'running') running.add(e.id)
    }
  }
  return running.size
}

/** 老板字幕：流式输出 > 进行中工具 > 监工（有直属子代理在跑）> 轨迹尾部最近汇报/发言 */
export function bossFeed(
  activity: {
    partial: PartialAssistant | null
    calls: readonly RunningToolCall[]
    nodes: readonly OfficeNode[]
  },
  runningChildren = 0,
): BossFeedEntry | undefined {
  const { partial, calls, nodes } = activity
  if (partial !== null) {
    const text = blocksText(partial.blocks)
    if (text !== '') return { kind: 'stream', text: truncate(text, 64) }
    if (hasReasoning(partial.blocks)) return { kind: 'stream', text: translate('activity.thinking') }
  }
  const name = calls[0]?.name
  if (name !== undefined && name !== '') return { kind: 'tool', text: translate('activity.working', { name }) }
  if (runningChildren > 0) {
    return { kind: 'monitor', text: translate('activity.supervising', { count: runningChildren }) }
  }
  const start = Math.max(0, nodes.length - LATEST_NODE_SCAN)
  for (let i = nodes.length - 1; i >= start; i--) {
    const node = nodes[i]
    if (isToolResult(node)) {
      const preview = (node.content ?? []).map(b => b.text ?? '').filter(t => t !== '').join(' ').trim()
      const toolName = node.name ?? node.call?.name ?? ''
      // subagent 启动通知是派活中间态，不是真汇报；catalog 未就绪时也别刷 UUID
      if (toolName === 'subagent' && /^subagent:\s*started|^started subagent\b/i.test(preview)) {
        return { kind: 'monitor', text: translate('activity.assigning') }
      }
      if (preview !== '') return { kind: 'report', text: truncate(preview, 56) }
      return { kind: 'report', text: translate('activity.report', { name: toolName !== '' ? toolName : node.callId }) }
    }
    if (isAssistant(node)) {
      const text = blocksText(node.blocks)
      if (text !== '') return { kind: 'stream', text: truncate(text, 64) }
    }
  }
  return partial !== null ? { kind: 'stream', text: translate('activity.writing') } : undefined
}

function isToolResult(node: OfficeNode | undefined): node is Extract<OfficeNode, { kind: 'tool-result' }> {
  return node?.kind === 'tool-result'
}

function isAssistant(node: OfficeNode | undefined): node is Extract<OfficeNode, { kind: 'assistant' }> {
  return node?.kind === 'assistant'
}

function blocksText(blocks: readonly AssistantBlock[] | undefined): string {
  if (blocks === undefined) return ''
  return blocks
    .filter((b): b is Extract<AssistantBlock, { kind: 'text' }> => b.kind === 'text' && b.text !== '')
    .map(b => b.text)
    .join(' ')
    .trim()
}

function hasReasoning(blocks: readonly AssistantBlock[] | undefined): boolean {
  if (blocks === undefined) return false
  return blocks.some((b): b is Extract<AssistantBlock, { kind: 'reasoning' }> => b.kind === 'reasoning')
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

function parseArgs(raw: unknown): Record<string, unknown> | undefined {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  try {
    const v = JSON.parse(raw) as unknown
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  } catch { /* ignore */ }
  return undefined
}

/**
 * 把模型输出整理成监控窗可读的纯文本：
 * - ```dsh-ui 卡片块是给宿主 UI 渲染的 JSON，监控窗里压成标题摘要，不整段 dump；
 * - 折叠多余空行；最后截断。
 */
export function presentText(text: string, max: number): string {
  const collapsed = text
    .replace(/```dsh-ui\s*([\s\S]*?)```/gi, (_m, json: string) => summarizeDshUi(json))
    .replace(/```dsh-ui[\s\S]*$/gi, translate('work.cardEllipsis'))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return truncate(collapsed, max)
}

/** 从 dsh-ui 卡片 JSON 里取一个可读标题（callout.title / 首个 badge.label / 条目类型计数） */
function summarizeDshUi(json: string): string {
  try {
    const root = JSON.parse(json) as unknown
    const titles: string[] = []
    collectTitles(root, titles)
    if (titles.length > 0) return `📊 ${titles.slice(0, 3).join(' · ')}`
  } catch {
    // JSON 不完整（流式中）时静默回退
  }
  return translate('work.card')
}

function collectTitles(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectTitles(item, out)
    return
  }
  if (node === null || typeof node !== 'object') return
  const obj = node as Record<string, unknown>
  if (typeof obj.title === 'string' && obj.title.trim() !== '') out.push(obj.title.trim())
  if (typeof obj.label === 'string' && obj.label.trim() !== '' && out.length < 6) out.push(obj.label.trim())
  for (const key of ['items', 'rows', 'columns']) {
    const child = obj[key]
    if (Array.isArray(child)) for (const item of child) collectTitles(item, out)
  }
}

/**
 * 会话列表 -> 员工清单（层级は parentId / subagentCatalog から構築）。
 * - 現在の選択は上司扱いしない（root は実際に親のないセッション）。
 * - プロジェクト帰属は hierarchy に従い、不明は「不明」。
 * - 稼働中セッションは切り捨てない（全件返す）。
 */
export function toEmployees(
  state: OfficeSessionsState,
  currentSessionId: string | undefined,
  currentCalls: readonly RunningToolCall[],
  currentPartial: PartialAssistant | null,
  currentNodes: readonly OfficeNode[],
  extraDetails?: Readonly<Record<string, string>>,
): EmployeeInfo[] {
  const currentDetailText = currentSessionId === undefined
    ? undefined
    : bossDetail(currentPartial, currentCalls, currentNodes)
  const hierarchy = buildHierarchy(state)
  return officeStaff(state, currentSessionId).map(s => {
    const node = hierarchy.nodes[s.id]
    const running = s.running === true
    const status: EmployeeStatus = mapStatus(s)
    const detailFromExtra = extraDetails?.[s.id]
    const detail = running
      ? (s.id === currentSessionId ? currentDetailText : (detailFromExtra ?? (node?.pending === true ? translate('activity.waiting') : translate('activity.workingHard'))))
      : undefined
    return {
      id: s.id,
      label: s.displayTitle?.trim() !== '' && s.displayTitle !== undefined ? s.displayTitle : s.id.slice(0, 8),
      root: node?.parentId === undefined,
      status,
      detail,
      pending: s.pendingInteraction !== undefined,
      completed: s.completed === true,
      parentId: node?.parentId,
      depth: node?.depth ?? 0,
      projectId: node?.projectId ?? '__unknown__',
      projectName: node?.projectName ?? translate('common.unknown'),
      role: node?.role === 'worker' ? 'worker' : 'manager',
      name: node?.name,
    }
  })
}

export interface OfficeStats {
  working: number
  idle: number
  total: number
}

/** 状态统计（顶部看板用，与办公室同一份名单） */
export function statsOf(state: OfficeSessionsState, currentSessionId: string | undefined): OfficeStats {
  const stats: OfficeStats = { working: 0, idle: 0, total: 0 }
  for (const s of officeStaff(state, currentSessionId)) {
    stats.total++
    if (mapStatus(s) === 'working') stats.working++
    else stats.idle++
  }
  return stats
}

export function statusLabel(s: OfficeSessionSummary): string {
  if (s.pendingInteraction !== undefined) return s.pendingInteraction === 'approval' ? translate('status.waitingApproval') : translate('status.waitingReply')
  if (s.running) return translate('status.working')
  if (s.completed === true) return translate('status.completed')
  return translate('status.idle')
}

export function statusColor(s: OfficeSessionSummary): string {
  if (s.pendingInteraction !== undefined) return '#B56A2A'
  if (s.running) return '#D9714E'
  if (s.completed === true) return '#5B9E7D'
  return '#5B87C4'
}

const CN_SEQ = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十']

/** 员工名牌：自定义名优先；否则由 session id 稳定决定物种与编号（不读对话内容，刷新后不变） */
export function employeeName(id: string): string {
  const custom = getCustomName(id)
  if (custom !== undefined) return custom
  const n = (hashString(id) >>> 6) % 20
  const seq = activeLocaleId().startsWith('zh') ? CN_SEQ[n] : String(n + 1)
  return translate('name.employee', { species: speciesLabel(id), seq })
}

/** 员工物种中文名 */
export function speciesOf(id: string): '牛' | '马' {
  return lookFor(id).species === 'ox' ? '牛' : '马'
}

/** 员工物种显示名（按当前语言） */
export function speciesLabel(id: string): string {
  return speciesOf(id) === '牛' ? translate('species.ox') : translate('species.horse')
}

export type { HierarchyNode, OfficeHierarchy }
