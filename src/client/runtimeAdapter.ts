/**
 * dsh 0.2.2 运行时适配层：把 sessions / uiConversation / uiSession / workspaces
 * 的分离数据重新拼回插件内部使用的 Office 形状。
 *
 * 换算关系：
 * - 会话列表：sessions.list + uiSession.sessionStatus + workspaces.list →
 *   OfficeSessionsState（current 由 retainedBy.mainView 推导，绝不使用选中项；
 *   subagentsByParent 由 subagentCatalog 投影折叠）。
 * - 单会话：生命周期（SessionFace snapshot）+ uiConversation.binding(id)
 *   .target('chat').legacy（nodes/partial/runningCalls）+ sessionStatus 待办。
 * - 历史需要持有：face(id).subscribe 会 retain，取消订阅时 release；
 *   未 hold 的会话仍能读生命周期/状态，但对话内容为空。
 *
 * 所有 getSnapshot 都做了引用记忆：底层来源都没变时返回同一对象，
 * 否则 useSyncExternalStore 会因快照引用抖动无限重渲染。
 */
import type {
  ChatSnapshotFace, Observable, OfficeConversationSnapshot, OfficeNode, OfficeProjectView,
  OfficeSessionsState, OfficeSessionSummary, PendingInteractionFace, PendingWaitFace,
  RawSessionBinding, RawSessionFace, RawSessionListState, RawSessionReference, RunningToolCall,
  SessionsServiceFace, SubagentCatalogSnapshot, SubagentListEntry, UiConversationFace,
  UiSessionFace, UiWorkspaceFace, WorkspacesFace,
} from './runtimeTypes.ts'
import type { SessionFace, SessionsFace } from './OfficeCanvas.tsx'
import { translate } from './i18n.ts'

const EMPTY_NODES: readonly OfficeNode[] = []
const EMPTY_CALLS: readonly RunningToolCall[] = []
const EMPTY_PENDING: readonly PendingWaitFace[] = []
const EMPTY_STATUS: ReadonlyMap<string, { running: boolean | undefined; pendingInteraction: PendingInteractionFace | undefined; completionUnread: boolean }> = new Map()
const EMPTY_PROJECTS: readonly OfficeProjectView[] = []

export interface RuntimeSources {
  sessions: SessionsServiceFace
  uiConversation?: UiConversationFace
  uiSession?: UiSessionFace
  uiWorkspace?: UiWorkspaceFace
  workspaces?: WorkspacesFace
}

/** plan-review 并入 question 的旧映射保留 plan-review 标签，approval 保持原名 */
function pendingStatusOf(p: PendingInteractionFace): 'approval' | 'plan-review' | 'question' {
  if (p.kind === 'approval') return 'approval'
  if (p.kind === 'plan-review') return 'plan-review'
  return 'question'
}

/** PendingApproval（answer 模型）包成旧的 PendingWaitFace（respond 模型） */
function toPendingWait(p: PendingInteractionFace): PendingWaitFace {
  if (p.kind === 'approval') {
    return {
      kind: 'approval',
      key: p.key,
      sessionId: p.sessionId,
      payload: { approvalId: p.key, toolName: p.toolName, callId: p.callId, reason: p.reason ?? p.displayReason },
      respond(result: unknown) {
        const value = (result as { value?: { outcome?: 'allowed-once' | 'rejected' } } | undefined)?.value
        if (p.answer === undefined || value?.outcome === undefined) {
          return Promise.resolve({ accepted: false })
        }
        return p.answer(value.outcome).then(() => ({ accepted: true }))
      },
    }
  }
  return {
    kind: 'question',
    key: p.key,
    sessionId: p.sessionId,
    payload: {},
    respond: () => Promise.resolve({ accepted: false }),
  }
}

interface CatalogLike {
  id?: unknown
  childId?: unknown
  createdAt?: unknown
  mode?: unknown
  label?: unknown
  name?: unknown
}

function toCatalogEntries(raw: unknown): SubagentListEntry[] {
  if (!Array.isArray(raw)) return []
  const out: SubagentListEntry[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const c = item as CatalogLike
    const id = typeof c.id === 'string' ? c.id : typeof c.childId === 'string' ? c.childId : undefined
    if (id === undefined) continue
    const mode = c.mode === 'one-shot' || c.mode === 'continuable' || c.mode === 'external' || c.mode === 'unknown'
      ? c.mode
      : 'unknown'
    out.push({
      kind: 'child',
      id,
      activity: 'inactive',
      hasChildren: false,
      mode,
      label: typeof c.label === 'string' && c.label !== '' ? c.label : undefined,
      name: typeof c.name === 'string' && c.name !== '' ? c.name : undefined,
    })
  }
  return out
}

export function adaptRuntime(raw: RuntimeSources): SessionsFace {
  const { sessions, uiConversation, uiSession, uiWorkspace, workspaces } = raw
  // scope 是不透明 AgentContext，sessionOf 时需要还原 session id
  const scopeIds = new WeakMap<object, string>()

  const scopeRaw = (id: string): unknown | undefined => {
    const scoped = sessions.scope(id)
    if (scoped !== null && (typeof scoped === 'object' || typeof scoped === 'function')) {
      scopeIds.set(scoped as object, id)
    }
    return scoped
  }

  const statusMap = (): ReadonlyMap<string, { running: boolean | undefined; pendingInteraction: PendingInteractionFace | undefined; completionUnread: boolean }> =>
    uiSession?.sessionStatus.getSnapshot() ?? EMPTY_STATUS

  const workspaceSnapshot = () => workspaces?.list.getSnapshot()
  const projectItems = (): readonly OfficeProjectView[] => workspaceSnapshot()?.items ?? EMPTY_PROJECTS

  // ---- 观察 running → false 迁移，用于 completed 状态 ----
  const wasRunning = new Map<string, boolean>()

  // ---- list：合成 current / pendingInteraction / subagentsByParent / projects ----
  let listCache: {
    rawState: RawSessionListState
    rawStatus: ReadonlyMap<string, { running: boolean | undefined; pendingInteraction: PendingInteractionFace | undefined; completionUnread: boolean }>
    rawWorkspaces: unknown
    merged: OfficeSessionsState
  } | undefined

  const list: Observable<OfficeSessionsState> = {
    subscribe(cb) {
      const un1 = sessions.list.subscribe(cb)
      const un2 = uiSession?.sessionStatus.subscribe(cb)
      const un3 = workspaces?.list.subscribe(cb)
      return () => { un1(); un2?.(); un3?.() }
    },
    getSnapshot() {
      const rawState = sessions.list.getSnapshot()
      const rawStatus = statusMap()
      const wsSnap = workspaceSnapshot()
      if (listCache !== undefined && listCache.rawState === rawState
        && listCache.rawStatus === rawStatus && listCache.rawWorkspaces === wsSnap) {
        return listCache.merged
      }

      const ids = rawState.ids ?? []
      const byId: Record<string, OfficeSessionSummary | undefined> = {}
      const catalogs: Record<string, SubagentCatalogSnapshot | undefined> = {}
      const allIds = new Set<string>(ids)
      for (const id of Object.keys(rawState.byId ?? {})) allIds.add(id)

      // 先构造基本行（含 catalog 投影）
      const catalogIds = new Map<string, string[]>()
      for (const id of [...allIds]) {
        const row = rawState.byId?.[id]
        if (row === undefined && !ids.includes(id)) continue
        const projections = rawState.projectionsBySession?.[id]?.values
        const rawCatalog = projections?.subagentCatalog ?? row?.projectionValues?.subagentCatalog
        const entries = toCatalogEntries(rawCatalog)
        for (const e of entries) {
          if (e.kind !== 'child') continue
          allIds.add(e.id)
          const list = catalogIds.get(id)
          if (list === undefined) catalogIds.set(id, [e.id])
          else list.push(e.id)
        }
        if (entries.length > 0 || rawCatalog !== undefined) {
          catalogs[id] = {
            entries,
            parentAvailable: true,
            state: 'ready',
            error: null,
          }
        }
      }

      for (const id of allIds) {
        const row = rawState.byId?.[id]
        const status = rawStatus.get(id)
        const prevRunning = wasRunning.get(id)
        const rawRunning = row?.running === true
        const running = status?.running ?? rawRunning
        if (running) wasRunning.set(id, true)
        else if (prevRunning === true) wasRunning.set(id, false)
        const completed = status?.completionUnread === true || (row?.retainedBy !== undefined && prevRunning === true && !running)
        const pending = status?.pendingInteraction
        const pendingInteraction = pending !== undefined ? pendingStatusOf(pending) : undefined
        if (row === undefined) {
          byId[id] = {
            id,
            displayTitle: id.slice(0, 8),
            running,
            pendingInteraction,
            completed,
            blank: false,
            updatedAt: 0,
          }
        } else {
          byId[id] = {
            id,
            title: row.title,
            displayTitle: row.displayTitle?.trim() !== '' && row.displayTitle !== undefined ? row.displayTitle : (row.title?.trim() || id.slice(0, 8)),
            cwd: row.cwd,
            parentId: row.parentId,
            origin: row.origin,
            running,
            pendingInteraction,
            completed,
            blank: row.blank === true,
            updatedAt: row.updatedAt ?? 0,
            retainedBy: row.retainedBy,
          }
        }
      }

      // catalog 活动/子树标记：catalog 行优先，sessions list 补活动
      for (const [parentId, idsOfParent] of catalogIds) {
        const entries = [...(catalogs[parentId]?.entries ?? [])]
        const merged: SubagentListEntry[] = []
        for (const e of entries) {
          if (e.kind !== 'child') { merged.push(e); continue }
          const row = byId[e.id]
          const status = rawStatus.get(e.id)
          const running = status?.running ?? row?.running ?? false
          merged.push({
            ...e,
            activity: running ? 'running' : 'inactive',
            hasChildren: catalogIds.has(e.id),
          })
        }
        catalogs[parentId] = {
          entries: merged,
          parentAvailable: true,
          state: 'ready',
          error: null,
        }
      }

      // 子会话以 parentId 出现、但父 catalog 尚未投影时补一份目录，保证层级不漏
      for (const id of allIds) {
        const row = byId[id]
        if (row === undefined || row.parentId === undefined) continue
        if (byId[row.parentId] === undefined) continue
        const existing = catalogs[row.parentId]
        if (existing !== undefined && existing.entries.some(e => e.id === id)) continue
        const entries = existing === undefined ? [] : [...existing.entries]
        entries.push({
          kind: 'child', id, activity: row.running ? 'running' : 'inactive', hasChildren: catalogIds.has(id), mode: 'unknown',
        })
        catalogs[row.parentId] = { entries, parentAvailable: true, state: (existing?.state ?? 'ready'), error: existing?.error ?? null }
      }

      // current：沿用上次仍为 mainView 的会话，否则取首个 mainView 保留者
      let current: string | undefined
      const prev = listCache?.merged.current
      if (prev !== undefined && (byId[prev]?.retainedBy?.mainView ?? 0) > 0) current = prev
      if (current === undefined) {
        for (const id of Object.keys(byId)) {
          if ((byId[id]?.retainedBy?.mainView ?? 0) > 0) { current = id; break }
        }
      }
      if (current === undefined) {
        for (const id of ids) {
          if ((rawState.byId?.[id]?.retainedBy?.mainView ?? 0) > 0) { current = id; break }
        }
      }

      const merged: OfficeSessionsState = {
        ids: [...allIds],
        byId,
        current,
        subagentsByParent: catalogs,
        projects: projectItems(),
        projectsPhase: workspaceSnapshot()?.phase ?? 'pending',
        phase: rawState.phase ?? 'ready',
      }
      listCache = { rawState, rawStatus, rawWorkspaces: wsSnap, merged }
      return merged
    },
  }

  // ---- 持有引用：按引用计数 retain/release，保证历史窗口打开且可释放 ----
  const watches = new Map<string, { refs: number; reference?: RawSessionReference; fallback: boolean }>()

  const watch = (id: string): (() => void) => {
    let entry = watches.get(id)
    if (entry === undefined) {
      const retain = sessions.retain
      if (retain === undefined) {
        // 旧 mock / 最小运行时：没有 retain 能力，仅占位计入引用
        entry = { refs: 0, fallback: true }
      } else {
        try {
          const reference = retain.call(sessions, id, { source: 'controllerOperation' })
          entry = { refs: 0, reference, fallback: false }
        } catch (error) {
          console.warn('[dsh-office] retain failed:', id, error)
          entry = { refs: 0, fallback: true }
        }
      }
      watches.set(id, entry)
    }
    entry.refs++
    let released = false
    return () => {
      if (released) return
      released = true
      const cur = watches.get(id)
      if (cur === undefined) return
      cur.refs--
      if (cur.refs <= 0) {
        watches.delete(id)
        try { cur.reference?.release() } catch { /* already released */ }
      }
    }
  }

  // ---- 单会话：生命周期 + chat legacy + pending 合成 OfficeConversationSnapshot ----
  interface CompositeEntry {
    composite: SessionFace
    /** 当前已订阅期间 resolve 出的真实会话面 */
    face?: RawSessionFace
    binding?: RawSessionBinding
    /**
     * 显式 retain 的附加引用（当运行时没有在 subscribe 里成功持有引用时，
     * 通过 sessions.binding 借到的已存在 binding 仍可直接订阅）。
     */
    subscriptionWatch?: () => void
  }
  const composites = new Map<string, CompositeEntry>()

  const emptySnapshot = (id: string): OfficeConversationSnapshot => {
    const merged = list.getSnapshot()
    const row = merged.byId[id]
    const pending = statusMap().get(id)?.pendingInteraction
    return {
      sessionId: id,
      running: row?.running === true,
      blank: row?.blank === true,
      openState: 'cold',
      nodes: EMPTY_NODES,
      runningCalls: EMPTY_CALLS,
      partial: null,
      pending: pending !== undefined ? [toPendingWait(pending)] : EMPTY_PENDING,
    }
  }

  const bindingFor = (entry: CompositeEntry, id: string): RawSessionBinding | undefined => {
    if (entry.binding !== undefined) return entry.binding
    if (entry.subscriptionWatch !== undefined) {
      const cur = watches.get(id)
      if (cur?.reference?.binding !== undefined) {
        entry.binding = cur.reference.binding
        entry.face = cur.reference.binding.session
        return entry.binding
      }
    }
    try {
      const borrowed = sessions.binding?.(id)
      if (borrowed !== undefined) {
        entry.binding = borrowed
        entry.face = borrowed.session
        return borrowed
      }
    } catch { /* not retained yet */ }
    return undefined
  }

  const makeComposite = (id: string): CompositeEntry => {
    let cache: {
      life: unknown
      chat: unknown
      pending: PendingInteractionFace | undefined
      snap: OfficeConversationSnapshot
    } | undefined
    const entry: CompositeEntry = {
      composite: {
        subscribe(cb) {
          let disposed = false
          // 订阅即持有：会话历史窗口在 retain 后开始打开，取消订阅即释放
          entry.subscriptionWatch = watch(id)
          const unsubs: Array<() => void> = []
          const binding = bindingFor(entry, id)
          if (binding !== undefined) {
            const face = binding.session ?? entry.face
            if (face !== undefined) {
              entry.face = face
              unsubs.push(face.subscribe(cb))
            }
            const target = chatTargetOf(binding, id)
            if (target !== undefined) unsubs.push(target.subscribe(cb))
          }
          unsubs.push(statusSubscription(cb))
          // 绑定可能异步可用（rare）：若此时仍无 face，订阅 ready 后重新检查
          const cur = watches.get(id)
          const ref = cur?.reference
          if (binding === undefined && ref?.ready !== undefined) {
            void ref.ready.then(() => {
              if (disposed) return
              const b = bindingFor(entry, id)
              if (b === undefined) return
              try {
                entry.face = b.session ?? entry.face
                entry.face?.subscribe(cb)
                chatTargetOf(b, id)?.subscribe(cb)
              } catch { /* ignore */ }
              cb()
            }).catch(() => { /* ignore */ })
          }
          return () => {
            disposed = true
            for (const un of unsubs) { try { un() } catch { /* ignore */ } }
            entry.subscriptionWatch?.()
            entry.subscriptionWatch = undefined
            entry.binding = undefined
            entry.face = undefined
          }
        },
        getSnapshot() {
          const face = entry.face
          const life = face?.getSnapshot() ?? emptySnapshot(id)
          const binding = entry.binding
          const target = binding !== undefined ? chatTargetOf(binding, id) : undefined
          const chat = target?.getSnapshot()
          const pending = statusMap().get(id)?.pendingInteraction
          if (cache !== undefined && cache.life === life && cache.chat === chat && cache.pending === pending) {
            return cache.snap
          }
          const legacy = chat?.legacy
          const snap: OfficeConversationSnapshot = {
            sessionId: id,
            running: life.running,
            blank: life.blank,
            openState: life.openState ?? 'cold',
            nodes: legacy?.nodes ?? EMPTY_NODES,
            runningCalls: legacy?.runningCalls ?? EMPTY_CALLS,
            partial: legacy?.partial ?? null,
            pending: pending !== undefined ? [toPendingWait(pending)] : EMPTY_PENDING,
          }
          cache = { life, chat, pending, snap }
          return snap
        },
        prompt: (content, mode) => {
          // 没有订阅过（例如只从 scope/sessionOf 拿面就发送）时也要能发送：
          // 先走 sessions.binding 借已有绑定；仍没有就临时 retain，发送结束后释放。
          let face = entry.face
          if (face === undefined) {
            const borrowed = bindingFor(entry, id)
            face = borrowed?.session ?? entry.face
          }
          if (face === undefined && sessions.retain !== undefined) {
            let reference: RawSessionReference | undefined
            try {
              reference = sessions.retain(id, { source: 'controllerOperation' })
              face = reference.binding?.session
            } catch {
              face = undefined
            }
            if (face === undefined) {
              try { reference?.release() } catch { /* ignore */ }
              return Promise.resolve({ ok: false, error: { code: 'session-not-ready', message: translate('owner.error.notReady') } })
            }
            const release = (): void => { try { reference?.release() } catch { /* ignore */ } }
            return face.prompt(content, mode).then(
              result => { release(); return result },
              error => { release(); throw error },
            )
          }
          if (face === undefined) {
            return Promise.resolve({ ok: false, error: { code: 'session-not-ready', message: translate('owner.error.notReady') } })
          }
          return face.prompt(content, mode)
        },
      },
    }
    return entry
  }

  const chatTargetOf = (binding: RawSessionBinding, id: string): Observable<ChatSnapshotFace | undefined> | undefined => {
    if (uiConversation === undefined) return undefined
    try {
      return uiConversation.binding(binding ?? id).target('chat')
    } catch {
      return undefined
    }
  }

  const statusSubscription = (cb: () => void): (() => void) =>
    uiSession?.sessionStatus.subscribe(cb) ?? (() => {})

  const compositeOf = (id: string): SessionFace | undefined => {
    let entry = composites.get(id)
    if (entry === undefined) {
      entry = makeComposite(id)
      composites.set(id, entry)
    }
    // 若当前 scope 已存在（主视图等持有者），立即解析 face/binding 供预渲染快照使用
    if (entry.binding === undefined) {
      try {
        const binding = sessions.binding?.(id)
        if (binding !== undefined) {
          entry.binding = binding
          entry.face = binding.session
        }
      } catch { /* ignore */ }
    }
    return entry.composite
  }

  return {
    list,
    scope: scopeRaw,
    sessionOf(scoped) {
      const id = scoped !== null && (typeof scoped === 'object' || typeof scoped === 'function')
        ? scopeIds.get(scoped as object)
        : undefined
      return id === undefined ? undefined : compositeOf(id)
    },
    open(id) {
      if (uiWorkspace !== undefined) {
        uiWorkspace.openSession(id)
        return
      }
      sessions.open?.(id)
    },
    watch,
  }
}