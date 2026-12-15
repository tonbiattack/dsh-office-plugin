/**
 * 与 dsh 0.2.2-rc.5 客户端运行时真实契约结构兼容的本地类型面。
 * 插件是独立 bundle（不链接仓库包，见 pnpm-workspace.yaml），这里按运行时
 * 导出的形状逐字段对齐；字段只保留本插件用到的一层，深层用 unknown 兜底。
 *
 * 0.2.2 关键变化（0.1.5 → 0.2.2）：
 * - sessions.list 不再有 current / subagentsByParent；当前会话由
 *   uiSession 的 sessionStatus / byId.retainedBy.mainView 推导，子代理目录在
 *   projectionsBySession[id].values.subagentCatalog（或 projectionValues）。
 * - 会话历史通过 sessions.retain(id, { source }) 持有；没有 face.open()，
 *   也没有 sessions.open()（切换主会话改用 uiWorkspace.openSession）。
 * - 待审批/提问只在 uiSession.sessionStatus（ReadonlyMap）里。
 * - tool-result 节点带顶层 name/args；subagent 结果文本是名字而非 UUID。
 * 本插件内部仍沿用 OfficeConversationSnapshot/OfficeSessionSummary 形状，
 * 由 runtimeAdapter.ts 在订阅边界做换算。
 */

/** 框架标准 props 里的选择器 hook 形状（ui-slots/src/store.ts 原样）。 */
export type SnapshotSelectorHook<T> = <S>(sel: (s: T) => S, eq?: (a: S, b: S) => boolean) => S

// ---------- ConversationSnapshot 用到的字段 ----------

/** dsh-llm ContentBlock 的宽松子集：插件只读 type/text。 */
export type ContentBlock = { type: string; text?: string }

/** AssistantMessageNode.blocks 的元素（conversation.ts 判别 union）。 */
export type AssistantBlock =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'image'; attachment: unknown }
  | { kind: 'tool-call'; callId: string; name: string; argsRaw: string }
  | { kind: 'other'; block: unknown }

/** 流式中的 assistant 输出（conversation.ts PartialAssistant）。 */
export interface PartialAssistant {
  turn: number
  step: number
  blocks: readonly AssistantBlock[]
}

/** 已落地的工具结果节点（conversation.ts ToolResultNode 的子集）。 */
export interface ToolResultNode {
  kind: 'tool-result'
  seq: number
  time: number
  callId: string
  /** Wire tool name from the paired tool/call (0.2.2 顶层字段). */
  name?: string
  /** The argument view of the paired call (0.2.2 顶层字段, 可能不存在于旧 mock). */
  args?: unknown
  call: { name: string; argsRaw: string } | null
  callTime: number | null
  content: readonly ContentBlock[]
  isError: boolean
  error?: { name: string; code: string; reason?: string }
  subCalls: readonly ToolCallBlock[]
}

/** 进行中的工具调用（conversation.ts RunningToolCall）。 */
export interface RunningToolCall {
  callId: string
  name: string
  argsRaw: string
  turn: number
  step: number
  time: number
  callView: unknown
  subCalls: readonly ToolCallBlock[]
}

/** 递归工具调用：进行中或已落地。 */
export type ToolCallBlock = RunningToolCall | ToolResultNode

/** ConversationNode 的宽松子集：插件判读 assistant/user/context/tool-result，其余兜底。 */
export type OfficeNode =
  | {
    kind: 'assistant'
    messageId?: string
    seq: number
    time?: number
    turn: number
    step: number
    blocks: readonly AssistantBlock[]
  }
  | {
    kind: 'user'
    messageId?: string
    seq: number
    time?: number
    content: readonly ContentBlock[]
    source?: unknown
  }
  | {
    kind: 'context'
    seq: number
    time?: number
    content: readonly ContentBlock[]
    source?: unknown
    producer?: unknown
    form?: unknown
  }
  | ToolResultNode
  | { kind: string; seq: number; time?: number; [key: string]: unknown }

/**
 * 运行时 PendingWait 的本地结构面：approval/requested 或 question/requested
 * 帧进入会话的待处理队列；respond(result) 回传结果。
 */
export interface PendingWaitFace {
  readonly kind: 'approval' | 'question'
  readonly key: string
  readonly sessionId: string
  readonly payload: {
    approvalId?: string
    toolName?: string
    callId?: string
    reason?: string
    [key: string]: unknown
  }
  respond(result: unknown): Promise<unknown>
}

/** 插件内部会话快照。 */
export interface OfficeConversationSnapshot {
  sessionId: string
  running: boolean
  blank: boolean
  /** 窗口生命周期：cold 未打开 / loading 历史拉取中 / open 已打开 / error 拉取失败 */
  openState: 'cold' | 'loading' | 'open' | 'error'
  nodes: readonly OfficeNode[]
  runningCalls: readonly RunningToolCall[]
  partial: PartialAssistant | null
  /** 当前会话待用户处理的交互。 */
  pending?: readonly PendingWaitFace[]
}

// ---------- SessionListState 用到的字段 ----------

export type PendingInteractionStatus = 'approval' | 'plan-review' | 'question'

/** SessionListState.byId 的值（service.ts SessionSummary 全字段的子集）。 */
export interface OfficeSessionSummary {
  id: string
  title?: string
  displayTitle: string
  cwd?: string
  agentPreset?: string
  parentId?: string
  origin?: 'subagent'
  running: boolean
  pendingInteraction?: PendingInteractionStatus
  /** 观察到的 running → false 迁移或 completionUnread，代表本轮已完成。 */
  completed?: boolean
  blank: boolean
  updatedAt: number
  retainedBy?: Readonly<Partial<Record<string, number>>>
}

/** subagents 域 catalog 行（projection-types.ts SubagentCatalogEntry）。 */
export type SubagentListEntry =
  | {
    kind: 'child'
    id: string
    activity: 'running' | 'inactive'
    hasChildren: boolean
    mode: 'one-shot' | 'continuable' | 'external' | 'unknown'
    label?: string
    name?: string
  }
  | { kind: 'diagnostic'; id: string; reason: string }

/** 每个父会话的直接子 agent catalog（由 subagentCatalog 投影折叠）。 */
export interface SubagentCatalogSnapshot {
  entries: readonly SubagentListEntry[]
  parentAvailable: boolean
  state: 'loading' | 'ready' | 'error'
  error: unknown
}

/** Workspace 行（workspace-controller WorkspaceView 的子集）。 */
export interface OfficeProjectView {
  workspaceId: string
  path: string
  title: string
  sessionIds: readonly string[]
  updatedAt?: string
}

/** useSessions 的 selector 参数：SessionListState 用到的字段子集。 */
export interface OfficeSessionsState {
  ids: readonly string[]
  byId: Record<string, OfficeSessionSummary | undefined>
  /** 当前主视图会话（仅由 mainView retention 推导，绝不把选中项当全局父） */
  current: string | undefined
  subagentsByParent: Readonly<Record<string, SubagentCatalogSnapshot | undefined>>
  /** Host 权威 Workspace 列表（项目名来源） */
  projects: readonly OfficeProjectView[]
  projectsPhase: 'pending' | 'ready'
  phase: 'pending' | 'ready'
}

// ---------- 0.2.2 原始运行时服务面（runtimeAdapter 的输入） ----------

/** 通用可观察快照（dsh-client-store ObservableSnapshot 的最小面）。 */
export interface Observable<T> {
  subscribe(cb: () => void): () => void
  getSnapshot(): T
}

export interface RawSessionSnapshot {
  sessionId?: string
  running: boolean
  blank: boolean
  openState: 'cold' | 'loading' | 'open' | 'error'
}

/** 0.2.2 SessionFace（ISession & ObservableSnapshot<SessionSnapshot>）用到的子集。 */
export interface RawSessionFace {
  subscribe(cb: () => void): () => void
  getSnapshot(): RawSessionSnapshot
  prompt(
    content: Array<{ type: 'text'; text: string }>,
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
    requestId?: string,
  ): Promise<{ ok: true; value: { accepted: true } } | { ok: false; error: { code: string; message?: string } }>
  cancel?(): Promise<unknown>
  command?(line: string): Promise<unknown>
  rename?(title: string): Promise<unknown>
}

export interface RawSessionBinding {
  sessionId: string
  session?: RawSessionFace
  eventSource?: Observable<unknown>
}

export interface RawSessionReference {
  sessionId: string
  binding?: RawSessionBinding
  ready?: Promise<unknown>
  release(): void
}

export interface RawSessionListState {
  ids: readonly string[]
  byId: Record<string, {
    id: string
    title?: string
    displayTitle?: string
    cwd?: string
    parentId?: string
    origin?: 'subagent'
    running?: boolean
    retainedBy?: Readonly<Partial<Record<string, number>>>
    blank?: boolean
    updatedAt?: number
    projectionValues?: Readonly<Record<string, unknown>>
  } | undefined>
  phase?: 'pending' | 'ready'
  projectionsBySession?: Readonly<Record<string, {
    values?: Readonly<Record<string, unknown>>
    state?: string
  } | undefined>>
}

export interface RawWorkspaceSnapshot {
  items: readonly OfficeProjectView[]
  phase?: 'pending' | 'ready'
}

/** 0.2.2 sessions 服务（ISessions）用到的子集。 */
export interface SessionsServiceFace {
  list: Observable<RawSessionListState>
  retain?(target: string, options: { source: string; signal?: AbortSignal }): RawSessionReference
  binding?(id: string): RawSessionBinding | undefined
  scope(id: string): unknown | undefined
  sessionOf(scoped: unknown): RawSessionFace | undefined
  open?(id: string): void
}

/** 0.2.2 ChatSnapshot 用到的子集：legacy 即旧顶层会话内容字段的兼容投影。 */
export interface ChatSnapshotFace {
  legacy?: {
    nodes: readonly OfficeNode[]
    partial: PartialAssistant | null
    runningCalls: readonly RunningToolCall[]
  }
}

/** 0.2.2 uiConversation 服务（UiConversation）用到的子集。 */
export interface UiConversationFace {
  binding(source: string | RawSessionBinding | undefined): {
    target(name: 'chat'): Observable<ChatSnapshotFace | undefined>
  }
}

/** 0.2.2 待处理交互（SessionPendingInteraction）：approval 带 answer，question 只跳原生面板。 */
export interface PendingInteractionFace {
  kind: string
  key: string
  sessionId: string
  toolName?: string
  callId?: string
  reason?: string
  displayReason?: string
  answerable?: boolean
  answer?(outcome: 'allowed-once' | 'rejected'): Promise<void>
  answerQuestion?(answer: unknown): Promise<void>
}

/** 0.2.2 uiSession 服务用到的子集：sessionStatus 是会话状态唯一来源。 */
export interface SessionStatusFace {
  running: boolean | undefined
  pendingInteraction: PendingInteractionFace | undefined
  completionUnread: boolean
}

export interface UiSessionFace {
  sessionStatus: Observable<ReadonlyMap<string, SessionStatusFace>>
}

/** 0.2.2 uiWorkspace 服务（UiWorkspace.openSession）。 */
export interface UiWorkspaceFace {
  openSession(id: string): void
}

/** 0.2.2 workspaces 服务（dsh-api-workspace-controller）。 */
export interface WorkspacesFace {
  list: Observable<RawWorkspaceSnapshot>
}
