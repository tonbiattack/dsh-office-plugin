import { describe, expect, it } from 'vitest'
import {
  approvalWaitEvent, dedupeEvents, eventKindLabel, extractSessionEvents, formatEventBody, type OfficeEvent,
} from './events.ts'
import type { OfficeConversationSnapshot, OfficeNode, OfficeSessionSummary } from './runtimeTypes.ts'

function conv(id: string, nodes: OfficeNode[], runningCalls: OfficeConversationSnapshot['runningCalls'] = []): OfficeConversationSnapshot {
  return { sessionId: id, running: false, blank: false, openState: 'open', nodes, runningCalls, partial: null }
}

function toolResult(extra: {
  callId: string; name: string; content: string; argsRaw?: string; isError?: boolean; time?: number; callTime?: number
}): OfficeNode {
  return {
    kind: 'tool-result',
    seq: 1,
    time: extra.time ?? 2000,
    callId: extra.callId,
    name: extra.name,
    args: undefined,
    call: extra.argsRaw !== undefined ? { name: extra.name, argsRaw: extra.argsRaw } : null,
    callTime: extra.callTime ?? null,
    content: [{ type: 'text', text: extra.content }],
    isError: extra.isError ?? false,
    subCalls: [],
  }
}

function assistantToolCall(callId: string, name: string, argsRaw: string, time = 1000): OfficeNode {
  return {
    kind: 'assistant', seq: 0, time, turn: 1, step: 1,
    blocks: [{ kind: 'tool-call', callId, name, argsRaw }],
  }
}

describe('extractSessionEvents', () => {
  it('send_message コールと結果を 1 件の指示にまとめ、名前から宛先を解決する', () => {
    const snap = conv('parent', [
      assistantToolCall('c1', 'send_message', JSON.stringify({ agent: 'worker-a', message: '調査して' })),
      toolResult({ callId: 'c1', name: 'send_message', content: 'message delivered', argsRaw: JSON.stringify({ agent: 'worker-a', message: '調査して' }), callTime: 1000 }),
    ])
    const events = extractSessionEvents('parent', snap, { nameToId: { 'worker-a': 'child-1' } })
    expect(events).toHaveLength(1)
    const e = events[0]!
    expect(e.kind).toBe('instruction')
    expect(e.key).toBe('instr:parent:c1')
    expect(e.fromId).toBe('parent')
    expect(e.toId).toBe('child-1')
    expect(e.targetName).toBe('worker-a')
    expect(e.targetUnknown).toBe(false)
    expect(e.body).toBe('調査して')
    expect(e.outcome).toBe('ok')
    expect(e.time).toBe(1000)
  })

  it('宛先名が解決できなければ targetUnknown を立てる（推測しない）', () => {
    const snap = conv('parent', [
      assistantToolCall('c2', 'send_message', JSON.stringify({ agent: 'ghost', message: 'hello' })),
    ])
    const events = extractSessionEvents('parent', snap, { nameToId: {} })
    expect(events[0]?.toId).toBeUndefined()
    expect(events[0]?.targetName).toBe('ghost')
    expect(events[0]?.targetUnknown).toBe(true)
    expect(events[0]?.outcome).toBe('running')
  })

  it('send_message のエラーは outcome=error / kind=error', () => {
    const args = JSON.stringify({ agent: 'worker-a', message: 'x' })
    const snap = conv('parent', [
      assistantToolCall('c3', 'send_message', args),
      toolResult({ callId: 'c3', name: 'send_message', content: 'failed', argsRaw: args, isError: true }),
    ])
    const events = extractSessionEvents('parent', snap, { nameToId: { 'worker-a': 'child' } })
    expect(events[0]?.kind).toBe('error')
    expect(events[0]?.outcome).toBe('error')
  })

  it('subagent の起動結果 "started subagent <name>" を名前で解決する（UUID ではない）', () => {
    const args = JSON.stringify({ description: 'audit', prompt: 'do it', name: 'auditor' })
    const snap = conv('parent', [
      assistantToolCall('c4', 'subagent', args),
      toolResult({ callId: 'c4', name: 'subagent', content: 'started subagent auditor', argsRaw: args }),
    ])
    const events = extractSessionEvents('parent', snap, { nameToId: { auditor: 'child-9' } })
    const start = events.find(e => e.kind === 'start')
    expect(start).toBeDefined()
    expect(start?.targetName).toBe('auditor')
    expect(start?.toId).toBe('child-9')
    expect(start?.outcome).toBe('running')
    expect(start?.bodyUnknown).toBe(true)
  })

  it('subagent 起動エラーは kind=error で targetUnknown を残す', () => {
    const args = JSON.stringify({ description: 'audit', prompt: 'do it', name: 'auditor' })
    const snap = conv('parent', [
      assistantToolCall('c5', 'subagent', args),
      toolResult({ callId: 'c5', name: 'subagent', content: 'boom', argsRaw: args, isError: true }),
    ])
    const events = extractSessionEvents('parent', snap, { nameToId: { auditor: 'child-9' } })
    expect(events[0]?.kind).toBe('error')
    expect(events[0]?.targetUnknown).toBe(true)
  })

  it('agent-message（relay）を親→子の実指示として読む', () => {
    const snap = conv('child', [
      {
        kind: 'context', seq: 3, time: 5000,
        source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' },
        content: [{ type: 'text', text: '詳細を調べて' }],
      },
    ])
    const events = extractSessionEvents('child', snap, { nameToId: {} })
    expect(events).toHaveLength(1)
    expect(events[0]?.kind).toBe('instruction')
    expect(events[0]?.fromId).toBe('parent')
    expect(events[0]?.toId).toBe('child')
    expect(events[0]?.body).toBe('詳細を調べて')
    expect(events[0]?.targetUnknown).toBe(false)
  })

  it('subagent-settled を子→親の報告として読み、stopReason を outcome に映す', () => {
    const snap = conv('parent', [
      { kind: 'context', seq: 4, time: 6000, source: { kind: 'subagent-settled', form: 'notice', summary: '完了しました', stopReason: 'completed', senderSessionId: 'child' }, content: [] },
      { kind: 'context', seq: 5, time: 7000, source: { kind: 'subagent-settled', form: 'notice', senderSessionId: 'child2' }, content: [{ type: 'text', text: 'エラー終了' }] },
    ])
    const events = extractSessionEvents('parent', snap, { nameToId: {} })
    const report = events.find(e => e.toId === 'parent' && e.fromId === 'child')
    expect(report?.kind).toBe('report')
    expect(report?.outcome).toBe('ok')
    expect(report?.body).toBe('完了しました')
    const failed = events.find(e => e.fromId === 'child2')
    // stopReason が取れない通知は創作せず outcome=unknown の報告として扱う
    expect(failed?.kind).toBe('report')
    expect(failed?.outcome).toBe('unknown')
  })

  it('履歴再読み込み（同じノードの再抽出）でも同じキーになる', () => {
    const snap = conv('parent', [
      assistantToolCall('c6', 'send_message', JSON.stringify({ agent: 'w', message: 'm' })),
      toolResult({ callId: 'c6', name: 'send_message', content: 'ok', argsRaw: JSON.stringify({ agent: 'w', message: 'm' }), callTime: 1000 }),
    ])
    const a = extractSessionEvents('parent', snap, { nameToId: { w: 'child' } })
    const b = extractSessionEvents('parent', snap, { nameToId: { w: 'child' } })
    expect(a.map(e => e.key)).toEqual(b.map(e => e.key))
    expect(a[0]?.key).toBe('instr:parent:c6')
  })
})

describe('dedupeEvents', () => {
  it('同一キーを 1 件に畳む', () => {
    const e: OfficeEvent = {
      key: 'instr:p:c', kind: 'instruction', fromId: 'p', toId: 'c', targetUnknown: false,
      time: 1000, timeUnknown: false, body: 'hi', bodyUnknown: false, outcome: 'ok',
    }
    expect(dedupeEvents([e, { ...e }])).toHaveLength(1)
  })

  it('send_message と relay が同じ送信元・宛先・本文で時間近接なら 1 件に畳む', () => {
    const tool: OfficeEvent = {
      key: 'instr:parent:c1', kind: 'instruction', fromId: 'parent', toId: 'child', targetUnknown: false,
      time: 1000, timeUnknown: false, body: '調査して', bodyUnknown: false, outcome: 'ok',
    }
    const relay: OfficeEvent = {
      key: 'relay:parent:child:agent-message:9', kind: 'instruction', fromId: 'parent', toId: 'child', targetUnknown: false,
      time: 2000, timeUnknown: false, body: '調査して', bodyUnknown: false, outcome: 'ok',
    }
    expect(dedupeEvents([tool, relay])).toHaveLength(1)
  })

  it('本文が違う・時間が 120 秒以上離れたものは畳まない', () => {
    const tool: OfficeEvent = {
      key: 'instr:parent:c1', kind: 'instruction', fromId: 'parent', toId: 'child', targetUnknown: false,
      time: 1000, timeUnknown: false, body: 'A', bodyUnknown: false, outcome: 'ok',
    }
    const other: OfficeEvent = {
      key: 'relay:parent:child:agent-message:10', kind: 'instruction', fromId: 'parent', toId: 'child', targetUnknown: false,
      time: 2000, timeUnknown: false, body: 'B', bodyUnknown: false, outcome: 'ok',
    }
    expect(dedupeEvents([tool, other])).toHaveLength(2)

    const far: OfficeEvent = { ...other, key: 'relay:parent:child:agent-message:11', body: 'A', time: 1000 + 121_000 }
    expect(dedupeEvents([tool, far])).toHaveLength(2)
  })
})

describe('approvalWaitEvent / formatEventBody / eventKindLabel', () => {
  it('pendingInteraction がある会話の承認待ちイベントを返す', () => {
    const s: OfficeSessionSummary = {
      id: 'x', displayTitle: 'x', running: false, blank: false, updatedAt: 1234, pendingInteraction: 'approval',
    }
    const e = approvalWaitEvent(s)
    expect(e?.kind).toBe('approval-wait')
    expect(e?.key).toBe('wait:x:approval')
    expect(e?.time).toBe(1234)
    expect(approvalWaitEvent({ ...s, pendingInteraction: undefined })).toBeUndefined()
  })

  it('本文が取れない場合は「不明」と表示する（創作しない）', () => {
    const e: OfficeEvent = {
      key: 'k', kind: 'instruction', fromId: 'a', targetUnknown: false, time: 0, timeUnknown: true,
      bodyUnknown: true, outcome: 'ok',
    }
    expect(formatEventBody(e, { maskBodies: false })).toContain('不明')
  })

  it('マスク設定では本文を伏せる', () => {
    const e: OfficeEvent = {
      key: 'k', kind: 'instruction', fromId: 'a', targetUnknown: false, time: 0, timeUnknown: true,
      body: '機密の本文', bodyUnknown: false, outcome: 'ok',
    }
    const masked = formatEventBody(e, { maskBodies: true })
    expect(masked).not.toContain('機密')
    expect(masked).toContain('遮罩')
  })

  it('種別ラベルは start/complete/error/approval-wait を区別する', () => {
    const base: OfficeEvent = {
      key: 'k', kind: 'report', fromId: 'a', targetUnknown: false, time: 0, timeUnknown: true,
      bodyUnknown: true, outcome: 'ok',
    }
    expect(eventKindLabel({ ...base, kind: 'start' })).toBe('启动')
    expect(eventKindLabel({ ...base, kind: 'error', outcome: 'error' })).toBe('出错')
    expect(eventKindLabel({ ...base, kind: 'approval-wait', outcome: 'waiting' })).toBe('等待批准')
    expect(eventKindLabel({ ...base, kind: 'report', outcome: 'ok' })).toBe('汇报')
    expect(eventKindLabel({ ...base, kind: 'report', outcome: 'error' })).toBe('汇报（异常结束）')
    expect(eventKindLabel({ ...base, kind: 'instruction', outcome: 'running' })).toBe('指示（发送中）')
  })
})
