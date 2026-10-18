import { describe, expect, it } from 'vitest'
import type { WebAlert } from '../api/types'
import { gateAlertWrite, needsOverlapConfirm, overlapOnEnable, runAlertWrite } from './alertGate'

const alert = (key: string, over: Partial<WebAlert> = {}): WebAlert => ({
  key,
  type: key,
  enabled: false,
  managed: false,
  push: false,
  mayOverlap: false,
  ...over,
})

describe('needsOverlapConfirm', () => {
  it('asks only when enabling with a possible overlap', () => {
    expect(needsOverlapConfirm(true, true)).toBe(true)
    expect(needsOverlapConfirm(true, false)).toBe(false)
    expect(needsOverlapConfirm(false, true)).toBe(false)
  })
})

describe('gateAlertWrite', () => {
  it('holds the write until confirmed', () => {
    expect(gateAlertWrite(true, true, false)).toBe('confirm')
    expect(gateAlertWrite(true, true, true)).toBe('write')
  })
  it('never holds disabling or non-overlapping writes', () => {
    expect(gateAlertWrite(false, true, false)).toBe('write')
    expect(gateAlertWrite(true, false, false)).toBe('write')
  })
})

describe('overlapOnEnable', () => {
  const alerts = [alert('a', { mayOverlap: true }), alert('b'), alert('c', { mayOverlap: true, enabled: true })]
  it('looks only at the requested keys that are currently off', () => {
    expect(overlapOnEnable(alerts, ['a'])).toBe(true)
    expect(overlapOnEnable(alerts, ['b'])).toBe(false)
    expect(overlapOnEnable(alerts, ['c'])).toBe(false)
    expect(overlapOnEnable(alerts, ['b', 'a'])).toBe(true)
  })
})

describe('runAlertWrite', () => {
  const rule = { key: 'a', type: 'a' }
  const mock = () => {
    const calls: [string, boolean][] = []
    return { calls, api: { setWebAlert: async (r: { key: string }, e: boolean) => void calls.push([r.key, e]) } }
  }
  it('asks without writing when a confirmation is needed', async () => {
    const { api, calls } = mock()
    expect(await runAlertWrite({ enable: true, confirmed: false, overlap: true, writes: [{ rule, enabled: true }] }, api)).toBe('confirm')
    expect(calls).toEqual([])
  })
  it('writes exactly once after confirming', async () => {
    const { api, calls } = mock()
    expect(await runAlertWrite({ enable: true, confirmed: true, overlap: true, writes: [{ rule, enabled: true }] }, api)).toBe('done')
    expect(calls).toEqual([['a', true]])
  })
  it('never asks when disabling', async () => {
    const { api, calls } = mock()
    expect(await runAlertWrite({ enable: false, confirmed: false, overlap: true, writes: [{ rule, enabled: false }] }, api)).toBe('done')
    expect(calls).toEqual([['a', false]])
  })
})
