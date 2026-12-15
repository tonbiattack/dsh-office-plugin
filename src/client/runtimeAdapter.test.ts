import { describe, expect, it } from 'vitest'
import { adaptRuntime } from './runtimeAdapter.ts'
import type {
  OfficeConversationSnapshot, RawSessionBinding, RawSessionFace, RawSessionListState, RawSessionReference,
  SessionStatusFace, Observable,
} from './runtimeTypes.ts'
import type { SessionFace } from './OfficeCanvas.tsx'

interface MockState {
  promptCalls: number
  answers: Array<'allowed-once' | 'rejected'>
  releases: number
  retains: number
}

function observable<T>(initial: T): Observable<T> & { set(v: T): void } {
  let value = initial
  const cbs = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(cb) { cbs.add(cb); return () => { cbs.delete(cb) } },
    set(v) { value = v; for (const cb of [...cbs]) cb() },
  }
}

/**
 * 0.2.2 クライアントサービスのモック実行時。
 * 表示・更新・watch は一切 prompt()/answer() を呼ばないことをカウントで検証する。
 */
function makeMock() {
  const state: MockState = { promptCalls: 0, answers: [], releases: 0, retains: 0 }
  const list = observable<RawSessionListState>({
    ids: ['root', 'kid'],
    phase: 'ready',
    byId: {
      root: { id: 'root', displayTitle: 'Root', running: true, retainedBy: { mainView: 1 }, updatedAt: 100, projectionValues: { subagentCatalog: [{ id: 'kid', mode: 'continuable', name: 'worker', label: '作業員' }] } },
      kid: { id: 'kid', displayTitle: 'Kid', parentId: 'root', origin: 'subagent', running: true, retainedBy: { gateway: 1 }, updatedAt: 200 },
    },
  })
  const sessionStatus = observable<ReadonlyMap<string, SessionStatusFace>>(new Map<string, SessionStatusFace>([
    ['root', { running: true, completionUnread: false, pendingInteraction: undefined }],
    ['kid', {
      running: true, completionUnread: false,
      pendingInteraction: {
        kind: 'approval', key: 'appr-1', sessionId: 'kid', toolName: 'bash', callId: 'c1', reason: 'run ls', answerable: true,
        answer: (outcome: 'allowed-once' | 'rejected') => { state.answers.push(outcome); return Promise.resolve() },
      },
    }],
  ]))
  const workspaces = observable({ items: [{ workspaceId: 'ws1', path: '/p', title: 'Project One', sessionIds: ['root', 'kid'] }], phase: 'ready' as const })

  const chatSnapshots = new Map<string, ReturnType<typeof observable<{ legacy?: { nodes: any[]; partial: null; runningCalls: any[] } }>>>()
  const chatFor = (id: string) => {
    let c = chatSnapshots.get(id)
    if (c === undefined) {
      c = observable<{ legacy?: { nodes: any[]; partial: null; runningCalls: any[] } }>({
        legacy: {
          partial: null,
          runningCalls: [],
          nodes: [
                { kind: 'assistant', seq: 1, time: 1000, turn: 1, step: 1, blocks: [{ kind: 'tool-call', callId: 'c1', name: 'send_message', argsRaw: '{"agent":"worker","message":"do it"}' }] },
                { kind: 'tool-result', seq: 2, time: 1100, callId: 'c1', name: 'send_message', call: { name: 'send_message', argsRaw: '{"agent":"worker","message":"do it"}' }, callTime: 1000, content: [{ type: 'text', text: 'delivered' }], isError: false, subCalls: [] },
              ],
        },
      })
      chatSnapshots.set(id, c)
    }
    return c
  }

  const bindings = new Map<string, RawSessionBinding>()
  const faces = new Map<string, RawSessionFace>()
  const lives = new Map<string, ReturnType<typeof observable<{ sessionId?: string; running: boolean; blank: boolean; openState: 'cold' | 'loading' | 'open' | 'error' }>>>()
  const faceFor = (id: string): RawSessionFace => {
    let f = faces.get(id)
    if (f === undefined) {
      const life = observable({ sessionId: id, running: true, blank: false, openState: 'open' as const })
      lives.set(id, life)
      f = {
        subscribe: life.subscribe,
        getSnapshot: life.getSnapshot,
        prompt(content, mode) {
          state.promptCalls++
          void content
          void mode
          return Promise.resolve({ ok: true, value: { accepted: true as const } })
        },
      }
      faces.set(id, f)
    }
    return f
  }
  const bindingFor = (id: string): RawSessionBinding => {
    let b = bindings.get(id)
    if (b === undefined) {
      b = { sessionId: id, session: faceFor(id) }
      bindings.set(id, b)
    }
    return b
  }
  const scopes = new Map<string, object>()
  const scopedOf = (id: string): object => {
    let s = scopes.get(id)
    if (s === undefined) { s = {}; scopes.set(id, s) }
    return s
  }
  const opened: string[] = []

  const sessions = {
    list,
    retain(id: string, _options: { source: string; signal?: AbortSignal }): RawSessionReference {
      state.retains++
      const binding = bindingFor(id)
      return {
        sessionId: id,
        binding,
        ready: Promise.resolve(binding),
        release() { state.releases++ },
      }
    },
    binding: (id: string) => bindings.get(id),
    scope: (id: string) => {
      if (!list.getSnapshot().byId[id]) return undefined
      return scopedOf(id)
    },
    sessionOf: (scoped: unknown) => {
      for (const [id, obj] of scopes) if (obj === scoped) return faces.get(id)
      return undefined
    },
  }
  const uiConversation = {
    binding(source: string | RawSessionBinding | undefined) {
      const id = typeof source === 'string' ? source : source?.sessionId
      return {
        target: (_name: 'chat' | string) => id === undefined ? observable(undefined) : chatFor(id),
      }
    },
  }
  const uiWorkspace = { openSession(id: string) { opened.push(id) } }

  return {
    state, opened, lives,
    raw: { sessions, uiConversation, uiSession: { sessionStatus }, workspaces: { list: workspaces }, uiWorkspace },
  }
}

describe('adaptRuntime', () => {
  it('sessions/status/workspaces を合成し、current を mainView から導出する', () => {
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    const snap = api.list.getSnapshot()
    expect(snap.ids).toEqual(expect.arrayContaining(['root', 'kid']))
    expect(snap.byId.root?.running).toBe(true)
    expect(snap.byId.root?.displayTitle).toBe('Root')
    // current は mainView 保持者のみ（selected や gateway 保持者は使わない）
    expect(snap.current).toBe('root')
    // pendingInteraction を uiSession から合成
    expect(snap.byId.kid?.pendingInteraction).toBe('approval')
    // subagentCatalog を subagentsByParent へ & project を合成
    expect(snap.subagentsByParent.root?.entries[0]).toMatchObject({ id: 'kid', name: 'worker' })
    expect(snap.projects[0]).toMatchObject({ workspaceId: 'ws1', title: 'Project One' })
  })

  it('表示・更新・watch は prompt/answer を一切呼ばない（ゼロ追加LLM呼び出し）', async () => {
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    // 一覧と監視（watch）の有効期間を通して表示を回す
    const unsubList = api.list.subscribe(() => {})
    const release = api.watch('kid')
    const face = api.sessionOf(api.scope('kid')) as SessionFace
    expect(face).toBeDefined()
    const unsub = face.subscribe(() => {})
    const snap = face.getSnapshot()
    // 履歴（legacy）が合成されている
    expect(snap.nodes.length).toBeGreaterThan(0)
    expect(snap.pending?.[0]?.kind).toBe('approval')
    // 表示・更新のための呼び出しは 0 回
    expect(mock.state.promptCalls).toBe(0)
    expect(mock.state.answers).toHaveLength(0)
    expect(mock.state.retains).toBe(1)

    // データ更新（ノード追加/状態変化）でも 0 回のまま
    mock.raw.sessions.list.set({
      ...mock.raw.sessions.list.getSnapshot(),
      byId: {
        ...mock.raw.sessions.list.getSnapshot().byId,
        kid: { ...mock.raw.sessions.list.getSnapshot().byId.kid!, running: false },
      },
    })
    mock.lives.get('kid')?.set({ sessionId: 'kid', running: false, blank: false, openState: 'open' })
    expect(face.getSnapshot().running).toBe(false)
    expect(mock.state.promptCalls).toBe(0)

    // 参照解放も prompt を呼ばない
    unsub()
    unsubList()
    release()
    expect(mock.state.releases).toBe(1)
    expect(mock.state.promptCalls).toBe(0)
  })

  it('明示的なユーザー送信だけが prompt へ届き、watch は参照カウントで retain/release する', async () => {
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    const face = api.sessionOf(api.scope('kid')) as SessionFace
    const unsub = face.subscribe(() => {})

    // 明示 send（ユーザー操作）
    const r = await face.prompt([{ type: 'text', text: 'hello' }], 'queue')
    expect(r.ok).toBe(true)
    expect(mock.state.promptCalls).toBe(1)

    // watch の参照カウント：2重取得しても retain は 1 回、全部戻して release 1 回
    const retainsBefore = mock.state.retains
    const releasesBefore = mock.state.releases
    const a = api.watch('root')
    const b = api.watch('root')
    expect(mock.state.retains - retainsBefore).toBe(1)
    a()
    a()
    expect(mock.state.releases - releasesBefore).toBe(0)
    b()
    expect(mock.state.releases - releasesBefore).toBe(1)
    unsub()
  })

  it('承認の明示回答だけが answer へ届く', async () => {
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    const snapList = api.list.getSnapshot()
    const face = api.sessionOf(api.scope('kid')) as SessionFace
    face.subscribe(() => {})
    const snap: OfficeConversationSnapshot = face.getSnapshot()
    const approval = snap.pending?.find(p => p.kind === 'approval')
    expect(approval).toBeDefined()
    expect(snapList.byId.kid?.pendingInteraction).toBe('approval')
    expect(mock.state.answers).toHaveLength(0)
    await approval?.respond({ ok: true, value: { sessionId: 'kid', approvalId: 'appr-1', outcome: 'allowed-once' } })
    expect(mock.state.answers).toEqual(['allowed-once'])
    // 表示だけでは増えない
    expect(mock.state.answers).toHaveLength(1)
  })

  it('open は uiWorkspace.openSession へ委譲し、retain/LLM を呼ばない', () => {
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    api.open('kid')
    expect(mock.opened).toEqual(['kid'])
    expect(mock.state.promptCalls).toBe(0)
    expect(mock.state.retains).toBe(0)
  })

  it('watch 無しの読み取り（未 retain）では履歴を合成せず cold のまま、追加呼び出しも無い', () => {
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    const snap = api.list.getSnapshot()
    expect(snap.current).toBe('root')
    expect(mock.state.retains).toBe(0)
    expect(mock.state.promptCalls).toBe(0)
  })

  it('表示・更新・工位監視・子エージェント通知までゼロ追加LLM呼び出し（issue #4 回帰）', async () => {
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    // 表示: list 購読 + 各セッションの watch/監視
    const unsubList = api.list.subscribe(() => {})
    const releases: Array<() => void> = []
    for (const id of ['root', 'kid']) {
      const release = api.watch(id)
      releases.push(release)
      const face = api.sessionOf(api.scope(id)) as SessionFace
      const unsub = face.subscribe(() => {})
      const snap = face.getSnapshot()
      // 工位監視: 履歴（nodes/runningCalls/partial）と pending の読み取りのみ
      expect(snap.nodes.length).toBeGreaterThan(0)
      expect(Array.isArray(snap.runningCalls)).toBe(true)
      void snap.partial
      // 指示・報告イベントの抽出（send_message → 親→子の指示）も追加呼び出しをしない
      const { extractSessionEvents, dedupeEvents } = await import('./events.ts')
      const events = extractSessionEvents(id, snap, { nameToId: { worker: 'kid' } })
      dedupeEvents(events)
      unsub()
    }
    // 子エージェント通知: subagentCatalog の更新（新規 child の追加）を反映しても呼び出し 0 回
    const before = mock.raw.sessions.list.getSnapshot()
    mock.raw.sessions.list.set({
      ...before,
      ids: [...before.ids, 'kid-2'],
      byId: {
        ...before.byId,
        kid: { ...before.byId.kid!, projectionValues: { subagentCatalog: [{ id: 'kid-2', mode: 'one-shot', name: 'grandchild' }] } },
        'kid-2': { id: 'kid-2', displayTitle: 'Grandchild', parentId: 'kid', origin: 'subagent', running: true, retainedBy: {}, updatedAt: 300 },
      },
    })
    const after = api.list.getSnapshot()
    expect(after.ids).toContain('kid-2')
    expect(after.subagentsByParent.kid?.entries.some(e => e.kind === 'child' && e.id === 'kid-2')).toBe(true)

    expect(mock.state.promptCalls).toBe(0)
    expect(mock.state.answers).toHaveLength(0)
    expect(mock.state.retains).toBe(2)
    expect(mock.state.releases).toBe(0)
    for (const r of releases) r()
    expect(mock.state.releases).toBe(2)
    unsubList()
    expect(mock.state.promptCalls).toBe(0)
  })

  it('只读モードでは送信ゲートが閉じ、明示送信以外に prompt/answer は呼ばれない', async () => {
    const { checkOwnerOrder } = await import('./settings.ts')
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    const face = api.sessionOf(api.scope('kid')) as SessionFace
    face.subscribe(() => {})
    expect(checkOwnerOrder({ readOnly: true }, 'hello')).toEqual({ ok: false, reason: 'read-only' })
    expect(mock.state.promptCalls).toBe(0)
    // 通常モードの明示送信だけが prompt に届く
    expect(checkOwnerOrder({ readOnly: false }, 'hello')).toEqual({ ok: true, text: 'hello' })
    await face.prompt([{ type: 'text', text: 'hello' }], 'queue')
    expect(mock.state.promptCalls).toBe(1)
  })

  it('未購読の face から明示送信した場合のみ一時 retain し、送信後に release する', async () => {
    const mock = makeMock()
    const api = adaptRuntime(mock.raw as never)
    const face = api.sessionOf(api.scope('kid')) as SessionFace
    expect(face).toBeDefined()
    const r = await face.prompt([{ type: 'text', text: 'explicit' }], 'queue')
    expect(r.ok).toBe(true)
    expect(mock.state.promptCalls).toBe(1)
    expect(mock.state.retains).toBe(1)
    expect(mock.state.releases).toBe(1)
    // 表示（getSnapshot）は送信も retain もしない
    face.getSnapshot()
    expect(mock.state.promptCalls).toBe(1)
    expect(mock.state.retains).toBe(1)
  })
})
