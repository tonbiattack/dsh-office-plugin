import { describe, expect, it } from 'vitest'
import { buildHierarchy, catalogNameMap, roleLabel, UNKNOWN_PROJECT_ID, UNKNOWN_PROJECT_NAME } from './hierarchy.ts'
import type { OfficeProjectView, OfficeSessionsState, OfficeSessionSummary } from './runtimeTypes.ts'

function summary(id: string, extra: Partial<OfficeSessionSummary> = {}): OfficeSessionSummary {
  return {
    id,
    displayTitle: extra.title ?? id,
    title: extra.title,
    running: false,
    blank: false,
    updatedAt: 0,
    ...extra,
  }
}

function state(
  rows: OfficeSessionSummary[],
  projects: OfficeProjectView[] = [],
  extra: Partial<OfficeSessionsState> = {},
): OfficeSessionsState {
  const byId: Record<string, OfficeSessionSummary | undefined> = {}
  for (const row of rows) byId[row.id] = row
  return {
    ids: rows.map(r => r.id),
    byId,
    current: undefined,
    subagentsByParent: {},
    projects,
    projectsPhase: 'ready',
    phase: 'ready',
    ...extra,
  }
}

describe('buildHierarchy', () => {
  it('複数プロジェクトと root→child→grandchild の 3 階層を解決する', () => {
    const s = state([
      summary('rootA', { cwd: '/work/alpha' }),
      summary('childA1', { parentId: 'rootA', origin: 'subagent', cwd: '/work/alpha' }),
      summary('grandA1', { parentId: 'childA1', origin: 'subagent' }),
      summary('rootB', { cwd: '/work/beta' }),
      summary('childB1', { parentId: 'rootB', origin: 'subagent' }),
    ], [
      { workspaceId: 'wsA', path: '/work/alpha', title: 'Alpha', sessionIds: ['rootA', 'childA1', 'grandA1'] },
      { workspaceId: 'wsB', path: '/work/beta', title: 'Beta', sessionIds: ['rootB', 'childB1'] },
    ])

    const h = buildHierarchy(s)
    expect(h.departments.map(d => d.projectName).sort()).toEqual(['Alpha', 'Beta'])
    expect(h.nodes.rootA?.parentId).toBeUndefined()
    expect(h.nodes.rootA?.rootId).toBe('rootA')
    expect(h.nodes.childA1?.parentId).toBe('rootA')
    expect(h.nodes.childA1?.depth).toBe(1)
    expect(h.nodes.childA1?.rootId).toBe('rootA')
    expect(h.nodes.grandA1?.parentId).toBe('childA1')
    expect(h.nodes.grandA1?.depth).toBe(2)
    expect(h.nodes.grandA1?.rootId).toBe('rootA')
    // 実 parentId が最優先（catalog が無くても解決する）
    expect(h.nodes.childB1?.parentId).toBe('rootB')
    expect(h.nodes.childB1?.projectId).toBe('wsB')
    expect(roleLabel(h.nodes.rootA)).toBe('总监')
    expect(roleLabel(h.nodes.grandA1)).toBe('作业员')
  })

  it('選択中のセッションを全局の親として扱わない', () => {
    const s = state([
      summary('a'),
      summary('b'),
    ], [], { current: 'a' })
    const h = buildHierarchy(s)
    expect(h.nodes.b?.parentId).toBeUndefined()
    expect(h.rootIds.sort()).toEqual(['a', 'b'])
  })

  it('subagentCatalog の投影から親子を補い、名前を解決する', () => {
    const s = state([summary('parent')], [
      { workspaceId: 'ws', path: '/w', title: 'W', sessionIds: ['parent'] },
    ], {
      subagentsByParent: {
        parent: {
          entries: [
            { kind: 'child', id: 'kid', activity: 'running', hasChildren: false, mode: 'continuable', name: 'researcher', label: '調査担当' },
          ],
          parentAvailable: true,
          state: 'ready',
          error: null,
        },
      },
    })
    const h = buildHierarchy(s)
    expect(h.nodes.kid?.parentId).toBe('parent')
    expect(h.nodes.kid?.name).toBe('researcher')
    expect(h.nodes.parent?.childIds).toContain('kid')
    expect(catalogNameMap(s, 'parent')).toEqual({ researcher: 'kid' })
  })

  it('不明な親は root として扱い parentUnknown を立てる（不明表示）', () => {
    const s = state([summary('orphan', { parentId: 'missing-parent' })])
    const h = buildHierarchy(s)
    expect(h.nodes.orphan?.parentId).toBeUndefined()
    expect(h.nodes.orphan?.parentUnknown).toBe(true)
    expect(h.nodes.orphan?.rawParentId).toBe('missing-parent')
    expect(h.nodes.orphan?.projectId).toBe(UNKNOWN_PROJECT_ID)
    expect(h.nodes.orphan?.projectName).toBe(UNKNOWN_PROJECT_NAME)
  })

  it('プロジェクトが分からなければ不明にまとめる', () => {
    const s = state([summary('x', { cwd: '/nowhere' })])
    const h = buildHierarchy(s)
    expect(h.nodes.x?.projectName).toBe('不明')
    expect(h.departments).toHaveLength(1)
    expect(h.departments[0]?.projectName).toBe('不明')
  })

  it('循環する親子は断絶して root にする', () => {
    const s = state([
      summary('a', { parentId: 'b' }),
      summary('b', { parentId: 'a' }),
    ])
    const h = buildHierarchy(s)
    expect(h.rootIds.length).toBeGreaterThan(0)
    expect(h.nodes.a?.parentId === 'b' && h.nodes.b?.parentId === 'a').toBe(false)
  })
})
