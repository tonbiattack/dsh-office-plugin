import { afterEach, describe, expect, it } from 'vitest'
import {
  activeLocaleId, en, interpolate, ja, setOfficeLocale, subscribeOfficeLocale, translate, zh,
  type LocaleFace,
} from './i18n.ts'

function mockLocale(initial: string): LocaleFace & { setActive(id: string): void } {
  let active = initial
  let revision = 0
  const listeners = new Set<() => void>()
  const dicts = new Map<string, Record<string, string>>()
  return {
    getSnapshot: () => ({ active, revision }),
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn) } },
    register(_ns, locale, dict) {
      dicts.set(locale, dict)
      return () => { dicts.delete(locale) }
    },
    bind(_ns) {
      return (key, params) => {
        const dict = dicts.get(active) ?? dicts.get('zh') ?? {}
        const template = dict[key] ?? key
        return interpolate(template, params)
      }
    },
    setActive(id) {
      active = id
      revision++
      for (const fn of [...listeners]) fn()
    },
  }
}

afterEach(() => {
  setOfficeLocale(undefined)
})

describe('i18n dictionaries', () => {
  it('zh / en / ja のキー集合が一致する', () => {
    const zhKeys = Object.keys(zh).sort()
    expect(Object.keys(en).sort()).toEqual(zhKeys)
    expect(Object.keys(ja).sort()).toEqual(zhKeys)
  })

  it('全キーに空でない訳文がある', () => {
    for (const dict of [zh, en, ja]) {
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim(), key).not.toBe('')
      }
    }
  })

  it('locale 未注入時は zh にフォールバックする', () => {
    expect(translate('office.title')).toBe('实景办公室')
    expect(translate('dept.label', { name: 'Alpha', count: 3 })).toBe('Alpha  3头')
    expect(translate('missing.key')).toBe('missing.key')
  })

  it('locale 注入後は現在の言語で翻訳し、切替で通知される', () => {
    const locale = mockLocale('ja')
    locale.register('dsh-office', 'zh', zh)
    locale.register('dsh-office', 'en', en)
    locale.register('dsh-office', 'ja', ja)
    setOfficeLocale(locale)
    let notified = 0
    const unsub = subscribeOfficeLocale(() => { notified++ })
    try {
      expect(activeLocaleId()).toBe('ja')
      expect(translate('office.title')).toBe('実景オフィス')
      expect(translate('dept.label', { name: 'Alpha', count: 3 })).toBe('Alpha  3頭')

      locale.setActive('en')
      expect(notified).toBe(1)
      expect(activeLocaleId()).toBe('en')
      expect(translate('office.title')).toBe('Live Office')
      expect(translate('dept.label', { name: 'Alpha', count: 3 })).toBe('Alpha  3')

      locale.setActive('zh')
      expect(translate('office.title')).toBe('实景办公室')
    } finally {
      unsub()
    }
  })
})
