import { describe, expect, it, vi } from 'vitest'
import type { Group } from '@/api'
import {
  afterGroupChangeInvalidations,
  canDelete,
  descendantIds,
  deleteReducer,
  groupBlocked,
  groupOptions,
  groupTree,
  parentOptions,
  parseGroupChoice,
  runDeleteStep,
  sortGroups,
  validateGroupName,
  type DeleteState,
} from './groupRules'

const empty = { devices: 0, childGroups: 0 }
const step = (s: DeleteState, ...events: Parameters<typeof deleteReducer>[1][]) => events.reduce(deleteReducer, s)
const start: DeleteState = { phase: 'checking' }

describe('groupBlocked', () => {
  it('is blocked by devices, by child groups, or by both', () => {
    expect(groupBlocked({ devices: 2, childGroups: 0 })).toBe(true)
    expect(groupBlocked({ devices: 0, childGroups: 1 })).toBe(true)
    expect(groupBlocked({ devices: 1, childGroups: 1 })).toBe(true)
    expect(groupBlocked(empty)).toBe(false)
  })
})

const mkApi = (usage: Array<{ devices: number; childGroups: number } | Error>, del: Error | null = null) => {
  const queue = [...usage]
  return {
    getGroupUsage: vi.fn(async () => {
      const next = queue.shift()!
      if (next instanceof Error) throw next
      return next
    }),
    deleteGroup: vi.fn(async () => {
      if (del) throw del
    }),
  }
}

describe('runDeleteStep', () => {
  it('on open it checks usage with all: true', async () => {
    const api = mkApi([empty])
    const e = await runDeleteStep('checking', 7, api)
    expect(api.getGroupUsage).toHaveBeenCalledWith(7, { all: true })
    expect(e).toEqual({ type: 'checked', usage: empty })
    expect(api.deleteGroup).not.toHaveBeenCalled()
  })

  it('on confirm it re-checks and deletes only if the re-check is empty', async () => {
    const api = mkApi([empty, empty])
    let s = deleteReducer(start, await runDeleteStep('checking', 7, api))
    s = deleteReducer(s, { type: 'confirm' })
    s = deleteReducer(s, await runDeleteStep('rechecking', 7, api))
    expect(s.phase).toBe('deleting')
    expect(api.deleteGroup).not.toHaveBeenCalled()
    s = deleteReducer(s, await runDeleteStep('deleting', 7, api))
    expect(api.deleteGroup).toHaveBeenCalledWith(7)
    expect(s.phase).toBe('done')
  })

  it('never calls deleteGroup when the re-check is blocked', async () => {
    const api = mkApi([empty, { devices: 1, childGroups: 0 }])
    let s = deleteReducer(start, await runDeleteStep('checking', 7, api))
    s = deleteReducer(s, { type: 'confirm' })
    s = deleteReducer(s, await runDeleteStep('rechecking', 7, api))
    expect(s.phase).toBe('blocked')
    expect(api.deleteGroup).not.toHaveBeenCalled()
  })

  it('a failed check yields checkFailed and Reintentar re-runs the check', async () => {
    const api = mkApi([new Error('boom'), empty])
    const failed = await runDeleteStep('checking', 7, api)
    expect(failed).toEqual({ type: 'checkFailed', message: 'boom' })
    let s = deleteReducer(start, failed)
    expect(s.phase).toBe('error')
    s = deleteReducer(s, { type: 'retry' })
    expect(s.phase).toBe('checking')
    s = deleteReducer(s, await runDeleteStep(s.phase as 'checking', 7, api))
    expect(s.phase).toBe('ready')
    expect(api.getGroupUsage).toHaveBeenCalledTimes(2)
  })

  it('a failed delete yields deleteFailed', async () => {
    const api = mkApi([], new Error('nope'))
    expect(await runDeleteStep('deleting', 7, api)).toEqual({ type: 'deleteFailed', message: 'nope' })
  })
})

describe('sortGroups', () => {
  it('sorts by full name in es without mutating the input', () => {
    const gs = [
      { id: 1, name: 'b' },
      { id: 2, name: 'a' },
      { id: 3, name: 'z' },
    ] as Group[]
    const names = new Map([[3, 'A / z']])
    expect(sortGroups(gs, names).map((g) => g.id)).toEqual([2, 3, 1])
    expect(gs.map((g) => g.id)).toEqual([1, 2, 3])
  })
})

describe('delete guard', () => {
  it('disables Delete while checking and when the check errored', () => {
    expect(canDelete(start)).toBe(false)
    expect(canDelete(step(start, { type: 'checkFailed', message: 'x' }))).toBe(false)
  })

  it('enables Delete when the first check finds nothing', () => {
    const s = step(start, { type: 'checked', usage: empty })
    expect(s.phase).toBe('ready')
    expect(canDelete(s)).toBe(true)
  })

  it('blocks when the first check finds devices or children', () => {
    const s = step(start, { type: 'checked', usage: { devices: 2, childGroups: 0 } })
    expect(s.phase).toBe('blocked')
    expect(canDelete(s)).toBe(false)
  })

  it('re-checks on confirm and only then moves to deleting', () => {
    const ready = step(start, { type: 'checked', usage: empty })
    const re = step(ready, { type: 'confirm' })
    expect(re.phase).toBe('rechecking')
    expect(step(re, { type: 'checked', usage: empty }).phase).toBe('deleting')
  })

  it('never reaches deleting when the re-check finds a device', () => {
    const s = step(start, { type: 'checked', usage: empty }, { type: 'confirm' }, { type: 'checked', usage: { devices: 1, childGroups: 0 } })
    expect(s.phase).toBe('blocked')
  })

  it('Reintentar re-runs the check from the error state', () => {
    const err = step(start, { type: 'checkFailed', message: 'boom' })
    expect(err).toEqual({ phase: 'error', message: 'boom' })
    expect(step(err, { type: 'retry' }).phase).toBe('checking')
  })

  it('ignores confirm unless ready', () => {
    expect(step(start, { type: 'confirm' }).phase).toBe('checking')
  })

  it('finishes or fails the delete, allowing another attempt after a failure', () => {
    const deleting: DeleteState = { phase: 'deleting' }
    expect(step(deleting, { type: 'deleted' }).phase).toBe('done')
    const failed = step(deleting, { type: 'deleteFailed', message: 'no' })
    expect(failed).toEqual({ phase: 'failed', message: 'no' })
    expect(canDelete(failed)).toBe(true)
    expect(step(failed, { type: 'confirm' }).phase).toBe('rechecking')
  })
})

describe('validateGroupName', () => {
  const groups = [
    { id: 1, name: 'Norte', parentId: null },
    { id: 2, name: 'Sur', parentId: null },
  ]
  it('rejects blank and too long names', () => {
    expect(validateGroupName('   ', groups)).toMatch(/nombre/i)
    expect(validateGroupName('x'.repeat(129), groups)).toMatch(/128/)
  })
  it('rejects duplicates ignoring case, except the group being renamed', () => {
    expect(validateGroupName(' norte ', groups)).toMatch(/ya existe/i)
    expect(validateGroupName('Norte', groups, 1)).toBeNull()
  })
  it('accepts a valid new name', () => {
    expect(validateGroupName('Centro', groups)).toBeNull()
  })
  it('never mentions the vendor', () => {
    expect(validateGroupName('', groups)).not.toMatch(/traccar/i)
  })
})

describe('groupOptions', () => {
  it('starts with "Sin grupo" and sorts the rest by full name', () => {
    const groups = [
      { id: 2, name: 'B', parentId: null },
      { id: 1, name: 'A', parentId: null },
    ]
    const names = new Map([[1, 'A'], [2, 'B']])
    expect(groupOptions(groups, names)).toEqual([
      { value: '', label: 'Sin grupo' },
      { value: '1', label: 'A' },
      { value: '2', label: 'B' },
    ])
  })
  it('falls back to the plain name when no full name is known', () => {
    expect(groupOptions([{ id: 3, name: 'Z', parentId: null }], new Map())[1].label).toBe('Z')
  })
})

describe('afterGroupChangeInvalidations', () => {
  it('returns the exact keys of the unit', () => {
    expect(afterGroupChangeInvalidations(7)).toEqual([
      ['web-alerts', 'unit', 7],
      ['unit-drivers', 7],
    ])
  })
})

describe('parseGroupChoice', () => {
  it('maps the empty value to null and numeric values to ids', () => {
    expect(parseGroupChoice('')).toBeNull()
    expect(parseGroupChoice('4')).toBe(4)
  })
})

const g = (id: number, name: string, parentId: number | null = null): Group => ({ id, name, parentId })

describe('descendantIds', () => {
  const tree = [g(1, 'A'), g(2, 'B', 1), g(3, 'C', 2), g(4, 'D', 3), g(5, 'E')]
  it('collects every level of nesting', () => {
    expect([...descendantIds(1, tree)].sort()).toEqual([2, 3, 4])
    expect(descendantIds(5, tree).size).toBe(0)
  })
  it('survives cycles in corrupt data', () => {
    const loop = [g(1, 'A', 2), g(2, 'B', 1)]
    expect([...descendantIds(1, loop)].sort()).toEqual([1, 2])
  })
})

describe('parentOptions', () => {
  const tree = [g(1, 'Clientes'), g(2, 'Logística', 1), g(3, 'Norte', 2), g(4, 'Otros')]
  it('lists every group by full path, sorted, after "Sin grupo padre"', () => {
    expect(parentOptions(tree)).toEqual([
      { value: '', label: 'Sin grupo padre' },
      { value: '1', label: 'Clientes' },
      { value: '2', label: 'Clientes / Logística' },
      { value: '3', label: 'Clientes / Logística / Norte' },
      { value: '4', label: 'Otros' },
    ])
  })
  it('excludes the edited group and all its descendants', () => {
    expect(parentOptions(tree, 2).map((o) => o.value)).toEqual(['', '1', '4'])
  })
})

describe('parentOptions with a hidden current parent', () => {
  const tree = [g(1, 'Clientes'), g(4, 'Otros')]
  it('adds a disabled, labelled option first when the current parent is not visible', () => {
    expect(parentOptions(tree, 9, 77)).toEqual([
      { value: '77', label: 'Grupo padre actual (no visible)', disabled: true },
      { value: '', label: 'Sin grupo padre' },
      { value: '1', label: 'Clientes' },
      { value: '4', label: 'Otros' },
    ])
  })
  it('adds nothing when the parent is visible or absent', () => {
    expect(parentOptions(tree, 9, 1).some((o) => o.disabled)).toBe(false)
    expect(parentOptions(tree, 9, null).some((o) => o.disabled)).toBe(false)
  })
})

describe('groupTree', () => {
  it('orders parents first, siblings by name, with depth', () => {
    const rows = groupTree([g(3, 'z', 1), g(1, 'B'), g(2, 'A'), g(4, 'a', 1), g(5, 'deep', 4)])
    expect(rows.map((r) => [r.group.id, r.depth])).toEqual([
      [2, 0],
      [1, 0],
      [4, 1],
      [5, 2],
      [3, 1],
    ])
  })
  it('renders orphans (parent not visible) at the root', () => {
    expect(groupTree([g(2, 'X', 99)]).map((r) => [r.group.id, r.depth])).toEqual([[2, 0]])
  })
  it('does not loop on cycles and never hides a group, so a broken chain can still be fixed', () => {
    expect(groupTree([g(1, 'A', 2), g(2, 'B', 1), g(3, 'C')]).map((r) => [r.group.id, r.depth])).toEqual([
      [3, 0],
      [1, 0],
      [2, 1],
    ])
    expect(groupTree([g(4, 'Self', 4)]).map((r) => [r.group.id, r.depth])).toEqual([[4, 0]])
  })
})

describe('validateGroupName among siblings', () => {
  const groups = [g(1, 'Norte'), g(2, 'Sur'), g(3, 'Norte', 2)]
  it('allows the same name under a different parent', () => {
    expect(validateGroupName('Norte', groups, undefined, 1)).toBeNull()
    expect(validateGroupName('Sur', groups, undefined, 2)).toBeNull()
  })
  it('rejects a duplicate under the same parent', () => {
    expect(validateGroupName('norte', groups, undefined, 2)).toMatch(/ya existe/i)
    expect(validateGroupName('Norte', groups, undefined, null)).toMatch(/ya existe/i)
  })
  it('ignores the group being edited', () => {
    expect(validateGroupName('Norte', groups, 3, 2)).toBeNull()
  })
})
