import { describe, expect, it, vi } from 'vitest'
import type { Group } from '@/api'
import {
  afterGroupChangeInvalidations,
  canDelete,
  deleteReducer,
  groupBlocked,
  groupOptions,
  isUnchangedName,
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

describe('isUnchangedName', () => {
  it('treats the same trimmed name as a no-op rename', () => {
    expect(isUnchangedName('  Norte ', 'Norte')).toBe(true)
    expect(isUnchangedName('Norte 2', 'Norte')).toBe(false)
    expect(isUnchangedName('x', undefined)).toBe(false)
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
