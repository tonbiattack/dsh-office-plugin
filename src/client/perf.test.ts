/**
 * パフォーマンス計測（純粋変換のみ）:
 * 50 / 200 / 1000 セッション規模で、階層構築・工位計算・イベント抽出の 1 回あたりコストを測る。
 * WebGL 描画・GPU・ブラウザのメモリは Node では測れないため、ここでは CPU 変換と JS ヒープ増分のみ。
 */
import { describe, expect, it } from 'vitest'
import { buildHierarchy } from './hierarchy.ts'
import { toEmployees } from './officeStore.ts'
import { computeSeatPlan } from './pixi/seatPlan.ts'
import { extractSessionEvents, dedupeEvents } from './events.ts'
import type { OfficeNode, OfficeSessionsState, OfficeSessionSummary } from './runtimeTypes.ts'

function makeState(sessions: number): OfficeSessionsState {
  const byId: Record<string, OfficeSessionSummary> = {}
  const subagentsByParent: Record<string, OfficeSessionsState['subagentsByParent'][string]> = {}
  const projects: Array<OfficeSessionsState['projects'][number]> = []
  const projectCount = 3
  const perProject = Math.ceil(sessions / projectCount)
  for (let p = 0; p < projectCount; p++) {
    const ws = `ws-${p}`
    const ids: string[] = []
    for (let i = 0; i < perProject; i++) {
      const n = p * perProject + i
      if (n >= sessions) break
      const id = `root-${n}`
      ids.push(id)
      byId[id] = {
        id, displayTitle: `Root ${n}`, running: n % 2 === 0, blank: false,
        updatedAt: 1000 + n, retainedBy: {},
        parentId: undefined, origin: undefined,
      }
      // 各 root に 2 人の子 (そのうち 1 人は孫を持つ)
      for (let c = 0; c < 2; c++) {
        const cid = `${id}-c${c}`
        const cf = n * 2 + c
        if (cf >= Math.floor(sessions / 2)) break
        ids.push(cid)
        byId[cid] = {
          id: cid, displayTitle: `Child ${n}-${c}`, running: (n + c) % 3 === 0, blank: false,
          updatedAt: 1000 + cf, retainedBy: {}, parentId: id, origin: 'subagent',
        }
        if (c === 0) {
          const gid = `${cid}-g`
          ids.push(gid)
          byId[gid] = {
            id: gid, displayTitle: `Grand ${n}`, running: false, blank: false,
            updatedAt: 1000 + cf, retainedBy: {}, parentId: cid, origin: 'subagent',
          }
        }
      }
      subagentsByParent[id] = {
        entries: [
          { kind: 'child', id: `${id}-c0`, activity: 'running', hasChildren: true, mode: 'continuable', name: `worker-${n}-a` },
          { kind: 'child', id: `${id}-c1`, activity: 'inactive', hasChildren: false, mode: 'unknown', name: `worker-${n}-b` },
        ],
        parentAvailable: true, state: 'ready', error: undefined,
      }
    }
    projects.push({ workspaceId: ws, path: `C:/proj/${p}`, title: `Project ${p}`, sessionIds: ids })
  }
  return {
    ids: Object.keys(byId), byId, subagentsByParent,
    projects, projectsPhase: 'ready', phase: 'ready', current: 'root-0',
  }
}

function measure(label: string, sessions: number): { label: string; sessions: number; ms: number; heapMB: number } {
  const state = makeState(sessions)
  const before = process.memoryUsage().heapUsed
  // ウォームアップ
  buildHierarchy(state)
  const rounds = 10
  const t0 = performance.now()
  for (let r = 0; r < rounds; r++) {
    const h = buildHierarchy(state)
    const emps = toEmployees(state, state.current, [], null, [])
    computeSeatPlan(emps)
    const events = []
    for (const id of h.rootIds.slice(0, 8)) {
      const nodes: OfficeNode[] = [
        { kind: 'assistant', seq: 1, time: 1000, turn: 1, step: 1, blocks: [{ kind: 'tool-call', callId: 'c1', name: 'send_message', argsRaw: '{"agent":"worker-a","message":"do it"}' }] },
        { kind: 'tool-result', seq: 2, time: 1100, callId: 'c1', name: 'send_message', call: { name: 'send_message', argsRaw: '{"agent":"worker-a","message":"do it"}' }, callTime: 1000, content: [{ type: 'text', text: 'delivered' }], isError: false, subCalls: [] },
      ]
      events.push(...extractSessionEvents(id, { sessionId: id, running: true, blank: false, openState: 'open', nodes, runningCalls: [], partial: null }, { nameToId: {} }))
    }
    dedupeEvents(events)
  }
  const ms = (performance.now() - t0) / rounds
  const heapMB = Math.max(0, (process.memoryUsage().heapUsed - before) / 1024 / 1024)
  return { label, sessions, ms, heapMB }
}

describe('performance baseline (pure transforms)', () => {
  it('50+ sessions: each transform stays cheap', () => {
    for (const n of [50, 200, 1000]) {
      const r = measure(`${n}`, n)
      // eslint-disable-next-line no-console
      console.log(`[perf] ${r.label}: ${r.ms.toFixed(2)}ms/round, heap +${r.heapMB.toFixed(1)}MB`)
      expect(r.ms).toBeLessThan(1000)
    }
  })
})
