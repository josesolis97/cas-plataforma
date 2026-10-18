import { describe, expect, it } from 'vitest'
import {
  afterGroupChangeInvalidations,
  canDelete,
  deleteReducer,
  groupBlocked,
  groupOptions,
  shouldFetch,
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

describe('shouldFetch', () => {
  it('only fetches while the section is open', () => {
    expect(shouldFetch(false)).toBe(false)
    expect(shouldFetch(true)).toBe(true)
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
