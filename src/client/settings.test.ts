import { afterEach, describe, expect, it } from 'vitest'
import {
  checkOwnerOrder, DEFAULT_SETTINGS, getOfficeSettings, setOfficeSettings, subscribeSettings,
} from './settings.ts'

afterEach(() => {
  setOfficeSettings({ ...DEFAULT_SETTINGS })
})

describe('checkOwnerOrder（只读闸门）', () => {
  it('空文本返回 empty，不触碰任何通道', () => {
    expect(checkOwnerOrder({ readOnly: false }, '   ')).toEqual({ ok: false, reason: 'empty' })
  })

  it('只读模式下即使有文本也拒绝发送', () => {
    expect(checkOwnerOrder({ readOnly: true }, 'hello')).toEqual({ ok: false, reason: 'read-only' })
  })

  it('普通模式返回 trim 后的文本', () => {
    expect(checkOwnerOrder({ readOnly: false }, '  hello  ')).toEqual({ ok: true, text: 'hello' })
  })
})

describe('settings 存储', () => {
  it('更新设置会通知订阅者且只接受布尔值', () => {
    let calls = 0
    const unsub = subscribeSettings(() => { calls++ })
    try {
      setOfficeSettings({ readOnly: true, maskBodies: 'yes' as unknown as boolean })
      expect(calls).toBe(1)
      const s = getOfficeSettings()
      expect(s.readOnly).toBe(true)
      expect(s.maskBodies).toBe(DEFAULT_SETTINGS.maskBodies)
      // 只保存设置，不保存任何事件正文
      const raw = JSON.stringify(s)
      expect(raw).not.toContain('正文')
    } finally {
      unsub()
    }
  })
})
