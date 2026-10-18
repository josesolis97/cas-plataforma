import { describe, expect, it } from 'vitest'
import type { WebAlert } from '../api/types'
import { gateAlertWrite, needsOverlapConfirm, overlapOnEnable } from './alertGate'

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
