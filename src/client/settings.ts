/**
 * 办公室显示设置（仅保存在本地 localStorage；不保存任何会话正文/事件内容）。
 * - readOnly: 禁止从办公室发起用户消息/审批等显式写入
 * - maskBodies: 事件正文全部遮罩（元数据仍可见）
 * - lowLoad: 低负载模式（降低帧率、关闭演出）
 * - reducedEffects: 关闭粒子/气泡等演出
 * - pauseWhenHidden: 面板不可见或页面隐藏时停止渲染
 */
export interface OfficeSettings {
  readOnly: boolean
  maskBodies: boolean
  lowLoad: boolean
  reducedEffects: boolean
  pauseWhenHidden: boolean
}

export const DEFAULT_SETTINGS: OfficeSettings = {
  readOnly: false,
  maskBodies: false,
  lowLoad: false,
  reducedEffects: false,
  pauseWhenHidden: true,
}

const STORAGE_KEY = 'dsh-office.settings.v1'

function storage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  try {
    const ls = (globalThis as { localStorage?: Pick<Storage, 'getItem' | 'setItem'> }).localStorage
    if (ls === undefined) return undefined
    // 访问可能被隐私模式/沙箱抛出
    ls.getItem(STORAGE_KEY)
    return ls
  } catch {
    return undefined
  }
}

function load(): OfficeSettings {
  const store = storage()
  if (store === undefined) return { ...DEFAULT_SETTINGS }
  try {
    const raw = store.getItem(STORAGE_KEY)
    if (raw === null || raw === '') return { ...DEFAULT_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<Record<keyof OfficeSettings, unknown>>
    const out: OfficeSettings = { ...DEFAULT_SETTINGS }
    for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof OfficeSettings>) {
      if (typeof parsed[key] === 'boolean') out[key] = parsed[key] as boolean
    }
    return out
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

let current: OfficeSettings = load()
let version = 0
const listeners = new Set<() => void>()

export function getOfficeSettings(): OfficeSettings {
  return current
}

export function settingsVersion(): number {
  return version
}

export function subscribeSettings(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

/**
 * 老板输入条的发送闸门（纯函数，便于单测）：
 * 空文本忽略；只读模式直接拒绝，不触碰 prompt 通道。
 */
export function checkOwnerOrder(
  settings: Pick<OfficeSettings, 'readOnly'>,
  draft: string,
): { ok: true; text: string } | { ok: false; reason: 'empty' | 'read-only' } {
  const text = draft.trim()
  if (text === '') return { ok: false, reason: 'empty' }
  if (settings.readOnly) return { ok: false, reason: 'read-only' }
  return { ok: true, text }
}

export function setOfficeSettings(patch: Partial<OfficeSettings>): void {
  const next: OfficeSettings = { ...current }
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof OfficeSettings>) {
    if (typeof patch[key] === 'boolean') next[key] = patch[key] as boolean
  }
  current = next
  version++
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 存储不可用时仅生存在内存里
  }
  for (const cb of [...listeners]) {
    try { cb() } catch { /* ignore */ }
  }
}
