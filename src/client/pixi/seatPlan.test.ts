import { describe, expect, it } from 'vitest'
import { computeSeatPlan } from './seatPlan.ts'
import type { EmployeeInfo } from './employee.ts'

function emp(id: string, extra: Partial<EmployeeInfo> = {}): EmployeeInfo {
  return { id, label: id, status: 'working', root: false, ...extra }
}

describe('computeSeatPlan', () => {
  it('セッション数を上限で打ち切らず全員に席を割り当てる（7名＋20名）', () => {
    const small = Array.from({ length: 7 }, (_, i) => emp(`s${i}`, { root: i === 0, projectId: 'p1', projectName: 'Alpha' }))
    const planSmall = computeSeatPlan(small)
    expect(Object.keys(planSmall.slots)).toHaveLength(7)

    const many = Array.from({ length: 50 }, (_, i) => emp(`m${i}`, { root: i === 0, projectId: i < 30 ? 'p1' : 'p2', projectName: i < 30 ? 'Alpha' : 'Beta' }))
    const planMany = computeSeatPlan(many)
    expect(Object.keys(planMany.slots)).toHaveLength(50)
    expect(planMany.departments).toHaveLength(2)
    expect(planMany.scale).toBeLessThanOrEqual(1)
    expect(planMany.scale).toBeGreaterThanOrEqual(0.42)
    // 全席が描画範囲内
    for (const slot of Object.values(planMany.slots)) {
      expect(slot.x).toBeGreaterThan(0)
      expect(slot.y).toBeGreaterThan(0)
      expect(slot.x).toBeLessThan(1600)
      expect(slot.y).toBeLessThan(1000)
    }
  })

  it('部署ごとに別エリアへ分かれ、管理者と作業員で席を分ける', () => {
    const rows = [
      emp('rootA', { root: true, projectId: 'A', projectName: 'Alpha' }),
      emp('wA1', { projectId: 'A', projectName: 'Alpha', parentId: 'rootA' }),
      emp('wA2', { projectId: 'A', projectName: 'Alpha', parentId: 'rootA' }),
      emp('rootB', { root: true, projectId: 'B', projectName: 'Beta' }),
      emp('wB1', { projectId: 'B', projectName: 'Beta', parentId: 'rootB' }),
    ]
    const plan = computeSeatPlan(rows)
    expect(plan.departments).toHaveLength(2)
    const a = plan.departments.find(d => d.projectId === 'A')
    const b = plan.departments.find(d => d.projectId === 'B')
    // 部署同士の矩形は重ならない
    const overlap = a !== undefined && b !== undefined
      && a.rect.x0 < b.rect.x1 && b.rect.x0 < a.rect.x1
      && a.rect.y0 < b.rect.y1 && b.rect.y0 < a.rect.y1
    expect(overlap).toBe(false)
    expect(a?.managerIds).toEqual(['rootA'])
    expect(a?.workerIds.sort()).toEqual(['wA1', 'wA2'])
    expect(plan.slots.rootA?.boss).toBe(true)
    expect(plan.slots.wA1?.boss).toBe(false)
    // 部門の矩形内に席がある
    const inRect = (id: string, d: typeof a) => {
      const s = plan.slots[id]
      expect(s).toBeDefined()
      if (s === undefined || d === undefined) return
      expect(s.x).toBeGreaterThanOrEqual(d.rect.x0)
      expect(s.x).toBeLessThanOrEqual(d.rect.x1)
      expect(s.y).toBeGreaterThanOrEqual(d.rect.y0)
      expect(s.y).toBeLessThanOrEqual(d.rect.y1)
    }
    inRect('rootA', a)
    inRect('wA1', a)
    inRect('rootB', b)
  })

  it('同じ入力で同じ座席（決定的）と親子の辺を返す', () => {
    const rows = [
      emp('root', { root: true, projectId: 'P', projectName: 'P' }),
      emp('child', { projectId: 'P', projectName: 'P', parentId: 'root' }),
      emp('grand', { projectId: 'P', projectName: 'P', parentId: 'child' }),
    ]
    const a = computeSeatPlan(rows)
    const b = computeSeatPlan(rows)
    expect(a.slots).toEqual(b.slots)
    expect(a.edges).toEqual([
      { from: 'root', to: 'child' },
      { from: 'child', to: 'grand' },
    ])
  })

  it('人数が増えると机のスケールが下がる（下限 0.42）', () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => emp(`e${i}`, { root: i === 0, projectId: 'P', projectName: 'P', parentId: i === 0 ? undefined : 'e0' }))
    const few = computeSeatPlan(make(4))
    const lots = computeSeatPlan(make(40))
    expect(lots.scale).toBeLessThanOrEqual(few.scale)
    expect(lots.scale).toBeGreaterThanOrEqual(0.42)
  })

  it('空入力は空プラン', () => {
    const plan = computeSeatPlan([])
    expect(plan.departments).toEqual([])
    expect(plan.slots).toEqual({})
    expect(plan.edges).toEqual([])
  })
})
