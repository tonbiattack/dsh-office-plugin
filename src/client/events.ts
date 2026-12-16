/**
 * 指示・報告イベントの抽出（純粋関数）。
 *
 * 取得元（すべて読み取り専用・追加の LLM/セッション呼び出しは行わない）：
 * - send_message ツールコール（args.agent / args.message）→ 親→子の指示
 * - send_message ツール結果（message delivered to agent <name>）→ 指示の完了/エラー
 * - subagent ツール結果（started subagent <name>）→ 子の起動
 * - user/context メッセージの source：
 *   - kind 'agent-message' form 'relay' senderSessionId → 親→子の実際の指示本文
 *   - kind 'subagent-settled' form 'notice' senderSessionId / summary / stopReason → 子→親の報告
 * - セッションの pendingInteraction → 承認待ち
 *
 * 関係や本文が取得できない場合は創作せず targetUnknown / bodyUnknown を立てる。
 * 重複排除用の安定キーを持ち、履歴再読み込みでも同じイベントは 1 回だけになる。
 */
import type { OfficeConversationSnapshot, OfficeNode, OfficeSessionSummary } from './runtimeTypes.ts'
import { translate } from './i18n.ts'

export type OfficeEventKind = 'instruction' | 'report' | 'start' | 'error' | 'approval-wait'
export type OfficeEventOutcome = 'running' | 'ok' | 'error' | 'waiting' | 'unknown'

export interface OfficeEvent {
  /** 重複排除に使う安定キー */
  key: string
  kind: OfficeEventKind
  fromId: string
  /** 解決できた宛先/送信元セッション id */
  toId?: string
  /** ツール引数/結果から読めたエージェント名（id 解決不能でも保持） */
  targetName?: string
  targetUnknown: boolean
  time: number
  timeUnknown: boolean
  /** 本文（ローカル文字列。表示時に設定でマスク/短縮する） */
  body?: string
  bodyUnknown: boolean
  outcome: OfficeEventOutcome
  /** 元のツールコール id（デバッグ・対応付け用） */
  callId?: string
}

export interface ExtractContext {
  /** 子エージェント名 → 子セッション id（subagentCatalog 由来） */
  nameToId: Readonly<Record<string, string>>
  /** 現在時刻（ms）。time がないノードの並び順にのみ使う */
  now?: number
}

const MAX_BODY_CHARS = 2000

function clipRaw(text: string): string {
  return text.length <= MAX_BODY_CHARS ? text : text.slice(0, MAX_BODY_CHARS)
}

function textOfBlocks(blocks: readonly { text?: string }[] | undefined): string {
  if (blocks === undefined) return ''
  return blocks.map(b => (typeof b.text === 'string' ? b.text : '')).filter(t => t !== '').join('\n').trim()
}

function textOfContent(content: readonly { type?: string; text?: string }[] | undefined): string {
  if (content === undefined) return ''
  return content
    .filter(b => b.type === 'text' && typeof b.text === 'string' && b.text !== '')
    .map(b => b.text as string)
    .join('\n')
    .trim()
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  try {
    const v = JSON.parse(raw) as unknown
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  } catch { /* 部分引数は解析できない */ }
  return undefined
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined
}

function sourceOf(node: OfficeNode): Record<string, unknown> | undefined {
  if (node.kind !== 'user' && node.kind !== 'context') return undefined
  const src = (node as { source?: unknown }).source
  if (src !== null && typeof src === 'object') return src as Record<string, unknown>
  return undefined
}

function sourceKind(src: Record<string, unknown> | undefined): string | undefined {
  return src === undefined ? undefined : asString(src.kind)
}

function resolveName(name: string | undefined, ctx: ExtractContext): { id?: string; unknown: boolean } {
  if (name === undefined) return { unknown: true }
  const id = ctx.nameToId[name]
  return id !== undefined ? { id, unknown: false } : { unknown: true }
}

function timeOf(node: OfficeNode): { time: number; unknown: boolean } {
  const t = (node as { time?: unknown }).time
  if (typeof t === 'number' && Number.isFinite(t) && t > 0) return { time: t, unknown: false }
  return { time: 0, unknown: true }
}

function isToolResultNode(node: OfficeNode): node is Extract<OfficeNode, { kind: 'tool-result' }> {
  return node.kind === 'tool-result'
}

function isAssistantNode(node: OfficeNode): node is Extract<OfficeNode, { kind: 'assistant' }> {
  return node.kind === 'assistant'
}

interface PendingCall {
  callId: string
  name: string
  argsRaw: string
  time: number
  timeUnknown: boolean
}

const TOOL_PREVIEW = /^\s*started subagent\s+(.+?)\s*$/i

/**
 * 单会话のスナップショットからイベントを抽出する（発生順）。
 * 同じ callId のコールと結果は 1 つのイベントにまとめる。
 */
export function extractSessionEvents(
  sessionId: string,
  snapshot: OfficeConversationSnapshot | undefined,
  ctx: ExtractContext,
): OfficeEvent[] {
  if (snapshot === undefined) return []
  const events: OfficeEvent[] = []
  const calls = new Map<string, PendingCall>()

  for (const node of snapshot.nodes) {
    if (isAssistantNode(node)) {
      const { time, unknown } = timeOf(node)
      for (const b of node.blocks) {
        if (b.kind === 'tool-call' && (b.name === 'send_message' || b.name === 'subagent')) {
          if (!calls.has(b.callId)) {
            calls.set(b.callId, { callId: b.callId, name: b.name, argsRaw: b.argsRaw, time, timeUnknown: unknown })
          }
        }
      }
      // agent-message / subagent-settled は user/context 側の source で処理する
      continue
    }
    if (node.kind === 'user' || node.kind === 'context') {
      const src = sourceOf(node)
      const kind = sourceKind(src)
      const { time, unknown } = timeOf(node)
      const seqKey = `${kind ?? 'msg'}:${node.seq}`
      if (kind === 'agent-message') {
        const sender = asString(src?.senderSessionId)
        const body = textOfContent((node as { content?: readonly { type?: string; text?: string }[] }).content)
        events.push({
          key: `relay:${sender ?? '?'}:${sessionId}:${seqKey}`,
          kind: 'instruction',
          fromId: sender ?? '',
          toId: sessionId,
          targetUnknown: sender === undefined,
          time,
          timeUnknown: unknown,
          body: body === '' ? undefined : clipRaw(body),
          bodyUnknown: body === '',
          outcome: 'ok',
        })
      } else if (kind === 'subagent-settled') {
        const sender = asString(src?.senderSessionId)
        const summary = asString(src?.summary)
        const stopReason = asString(src?.stopReason)
        const bodyText = textOfContent((node as { content?: readonly { type?: string; text?: string }[] }).content)
        const body = summary ?? (bodyText === '' ? undefined : bodyText)
        const outcome: OfficeEventOutcome = stopReason === undefined
          ? 'unknown'
          : stopReason === 'completed' || stopReason === 'complete' || stopReason === 'success'
            ? 'ok'
            : /error|fail|abort|reject|cancel/i.test(stopReason)
              ? 'error'
              : 'unknown'
        events.push({
          key: `settled:${sender ?? '?'}:${sessionId}:${seqKey}`,
          kind: outcome === 'error' ? 'error' : 'report',
          fromId: sender ?? '',
          toId: sessionId,
          targetUnknown: sender === undefined,
          time,
          timeUnknown: unknown,
          body: body === undefined ? undefined : clipRaw(body),
          bodyUnknown: body === undefined,
          outcome,
        })
      }
      continue
    }
    if (isToolResultNode(node)) {
      const name = node.name ?? node.call?.name
      if (name !== 'send_message' && name !== 'subagent') continue
      const call = calls.get(node.callId)
      const callId = node.callId
      const argsRaw = call?.argsRaw ?? node.call?.argsRaw
      const args = parseJsonObject(argsRaw)
      const { time, unknown } = timeOf(node)
      const preview = textOfContent(node.content as readonly { type?: string; text?: string }[])
      const callTime = call?.time ?? (node.callTime ?? 0)
      const timeUnknown = call?.timeUnknown ?? unknown
      if (name === 'subagent') {
        const m = preview.match(TOOL_PREVIEW)
        if (node.isError) {
          const desc = asString(args?.description) ?? asString(args?.name)
          events.push({
            key: `start:${sessionId}:${callId}`,
            kind: 'error',
            fromId: sessionId,
            targetName: asString(args?.name) ?? desc,
            targetUnknown: true,
            time,
            timeUnknown,
            body: preview === '' ? undefined : clipRaw(preview),
            bodyUnknown: preview === '',
            outcome: 'error',
            callId,
          })
        } else if (m !== null) {
          const targetName = m[1]
          const resolved = resolveName(targetName, ctx)
          events.push({
            key: `start:${sessionId}:${callId}`,
            kind: 'start',
            fromId: sessionId,
            toId: resolved.id,
            targetName,
            targetUnknown: resolved.unknown,
            time,
            timeUnknown,
            body: undefined,
            bodyUnknown: true,
            outcome: 'running',
            callId,
          })
        }
        continue
      }
      // send_message
      const agentName = asString(args?.agent)
      const message = asString(args?.message)
      const resolved = resolveName(agentName, ctx)
      events.push({
        key: `instr:${sessionId}:${callId}`,
        kind: node.isError ? 'error' : 'instruction',
        fromId: sessionId,
        toId: resolved.id,
        targetName: agentName,
        targetUnknown: resolved.unknown,
        time: callTime > 0 ? callTime : time,
        timeUnknown: callTime > 0 ? timeUnknown : unknown,
        body: message === undefined ? (preview === '' ? undefined : clipRaw(preview)) : clipRaw(message),
        bodyUnknown: message === undefined && preview === '',
        outcome: node.isError ? 'error' : 'ok',
        callId,
      })
    }
  }

  // 未結果の（進行中）send_message / subagent コール
  for (const call of calls.values()) {
    const hasResult = events.some(e => e.callId === call.callId && e.fromId === sessionId)
    if (hasResult) continue
    const args = parseJsonObject(call.argsRaw)
    if (call.name === 'subagent') {
      const targetName = asString(args?.name)
      const resolved = resolveName(targetName, ctx)
      events.push({
        key: `start:${sessionId}:${call.callId}`,
        kind: 'start',
        fromId: sessionId,
        toId: resolved.id,
        targetName,
        targetUnknown: resolved.unknown,
        time: call.time,
        timeUnknown: call.timeUnknown,
        bodyUnknown: true,
        outcome: 'running',
        callId: call.callId,
      })
    } else if (call.name === 'send_message') {
      const agentName = asString(args?.agent)
      const message = asString(args?.message)
      const resolved = resolveName(agentName, ctx)
      events.push({
        key: `instr:${sessionId}:${call.callId}`,
        kind: 'instruction',
        fromId: sessionId,
        toId: resolved.id,
        targetName: agentName,
        targetUnknown: resolved.unknown,
        time: call.time,
        timeUnknown: call.timeUnknown,
        body: message === undefined ? undefined : clipRaw(message),
        bodyUnknown: message === undefined,
        outcome: 'running',
        callId: call.callId,
      })
    }
  }
  for (const running of snapshot.runningCalls ?? []) {
    if (running.name !== 'send_message' && running.name !== 'subagent') continue
    if (calls.has(running.callId) || events.some(e => e.callId === running.callId)) continue
    const args = parseJsonObject(running.argsRaw)
    if (running.name === 'subagent') {
      const targetName = asString(args?.name)
      const resolved = resolveName(targetName, ctx)
      events.push({
        key: `start:${sessionId}:${running.callId}`,
        kind: 'start',
        fromId: sessionId,
        toId: resolved.id,
        targetName,
        targetUnknown: resolved.unknown,
        time: running.time,
        timeUnknown: !(running.time > 0),
        bodyUnknown: true,
        outcome: 'running',
        callId: running.callId,
      })
    } else {
      const agentName = asString(args?.agent)
      const message = asString(args?.message)
      const resolved = resolveName(agentName, ctx)
      events.push({
        key: `instr:${sessionId}:${running.callId}`,
        kind: 'instruction',
        fromId: sessionId,
        toId: resolved.id,
        targetName: agentName,
        targetUnknown: resolved.unknown,
        time: running.time,
        timeUnknown: !(running.time > 0),
        body: message === undefined ? undefined : clipRaw(message),
        bodyUnknown: message === undefined,
        outcome: 'running',
        callId: running.callId,
      })
    }
  }

  events.sort((a, b) => {
    if (a.time !== b.time) return a.time - b.time
    return a.key.localeCompare(b.key)
  })
  return events
}

/** 承認待ちイベント（pendingInteraction があるセッション） */
export function approvalWaitEvent(summary: OfficeSessionSummary | undefined): OfficeEvent | undefined {
  if (summary?.pendingInteraction === undefined) return undefined
  return {
    key: `wait:${summary.id}:${summary.pendingInteraction}`,
    kind: 'approval-wait',
    fromId: summary.id,
    targetUnknown: false,
    time: summary.updatedAt ?? 0,
    timeUnknown: !(summary.updatedAt > 0),
    bodyUnknown: true,
    outcome: 'waiting',
  }
}

/**
 * グローバルな重複排除。
 * - key が同一なら 1 件（履歴再読み込み・同一 call のコール/結果）
 * - send_message イベント（instr:...）と relay メッセージが同じ送信元・宛先・本文なら、
 *   時間的に近接（120 秒以内、timeUnknown 同士も可）のものを 1 件に畳む。
 */
export function dedupeEvents(events: readonly OfficeEvent[]): OfficeEvent[] {
  const out: OfficeEvent[] = []
  const byKey = new Set<string>()
  const sorted = [...events].sort((a, b) => {
    if (a.time !== b.time) return a.time - b.time
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })
  for (const e of sorted) {
    if (byKey.has(e.key)) continue
    const dup = out.find(o =>
      o.key !== e.key
      && o.kind === e.kind
      && o.fromId === e.fromId
      && (o.toId === e.toId || (o.toId === undefined && e.toId === undefined && o.targetName === e.targetName))
      && o.body === e.body
      && closeInTime(o, e)
      && ((o.key.startsWith('instr:') && e.key.startsWith('relay:')) || (o.key.startsWith('relay:') && e.key.startsWith('instr:'))),
    )
    if (dup !== undefined) continue
    byKey.add(e.key)
    out.push(e)
  }
  return out
}

function closeInTime(a: OfficeEvent, b: OfficeEvent): boolean {
  if (a.timeUnknown || b.timeUnknown) return true
  return Math.abs(a.time - b.time) <= 120_000
}

/** 显示用正文：开启遮罩时隐藏，否则只做本地截断（纯本地处理） */
export function formatEventBody(event: OfficeEvent, opts: { maskBodies: boolean; max?: number }): string {
  const max = opts.max ?? 120
  if (event.body === undefined) return event.bodyUnknown ? translate('events.bodyUnknown') : ''
  const raw = opts.maskBodies ? translate('events.bodyMasked') : event.body.replace(/\s+/g, ' ').trim()
  if (opts.maskBodies) return raw
  return raw.length <= max ? raw : `${raw.slice(0, max)}…`
}

/** 事件类型的显示标签（按当前语言） */
export function eventKindLabel(e: OfficeEvent): string {
  if (e.kind === 'approval-wait') return translate('eventKind.approvalWait')
  if (e.kind === 'error') return translate('eventKind.error')
  if (e.kind === 'start') return translate('eventKind.start')
  if (e.kind === 'report') return e.outcome === 'error' ? translate('eventKind.reportError') : translate('eventKind.report')
  return e.outcome === 'running' ? translate('eventKind.instructionRunning') : e.outcome === 'error' ? translate('eventKind.instructionError') : translate('eventKind.instruction')
}
