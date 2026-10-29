import { describe, expect, it } from 'vitest'
import type { LiveWait } from './service'
import {
  exitedText,
  filterLive,
  formatWait,
  geofenceOptions,
  isOver,
  parseGeofence,
  progress,
  progressText,
  serverNow,
  waitAlertLabel,
  waitMs,
} from './liveView'

const MIN = 60_000
const ASOF = Date.parse('2026-10-28T15:00:00.000Z')

const item = (over: Partial<LiveWait> = {}): LiveWait => ({
  id: 1,
  status: 'open',
  deviceId: 1,
  deviceName: 'Alfa',
  geofenceId: 10,
  geofenceName: 'Dock',
  startedAt: new Date(ASOF - 20 * MIN).toISOString(),
  sensorAt: null,
  endedAt: null,
  waitMinutes: 20,
  thresholdMin: 30,
  exceeded: false,
  phase: 'waiting',
  noSignal: false,
  lowConfidence: false,
  ...over,
})

describe('serverNow', () => {
  it('moves the server time forward by what has passed on this device since the answer arrived', () => {
    expect(serverNow('2026-10-28T15:00:00.000Z', 1_000, 1_000 + 90_000)).toBe(ASOF + 90_000)
  })
  it('never moves backwards if the device clock was set back', () => {
    expect(serverNow('2026-10-28T15:00:00.000Z', 5_000, 1_000)).toBe(ASOF)
  })
  it('is null for an unreadable time', () => {
    expect(serverNow('nope', 0, 0)).toBeNull()
  })
})

describe('waitMs', () => {
  it('ticks with the clock while an open wait is still waiting', () => {
    expect(waitMs(item(), ASOF + 3 * MIN)).toBe(23 * MIN)
  })
  it('stops at the sensor time once the operation started', () => {
    const i = item({ phase: 'operation', sensorAt: new Date(ASOF - 5 * MIN).toISOString(), waitMinutes: 15 })
    expect(waitMs(i, ASOF + 10 * MIN)).toBe(15 * MIN)
  })
  it('keeps the server value of a closed wait', () => {
    const i = item({ status: 'closed', endedAt: new Date(ASOF - 3 * MIN).toISOString(), waitMinutes: 17 })
    expect(waitMs(i, ASOF + 10 * MIN)).toBe(17 * MIN)
  })
  it('is never negative (device clock behind)', () => {
    expect(waitMs(item(), ASOF - 60 * MIN)).toBe(0)
  })
})

describe('isOver', () => {
  it('is over only strictly past the limit while waiting', () => {
    expect(isOver(item(), ASOF)).toBe(false)
    expect(isOver(item(), ASOF + 10 * MIN)).toBe(false)
    expect(isOver(item(), ASOF + 10 * MIN + 1)).toBe(true)
  })
  it('trusts the server mark even when this clock is behind', () => {
    expect(isOver(item({ exceeded: true }), ASOF)).toBe(true)
  })
  it('does not recompute for a wait that is in operation or closed: only the server mark counts', () => {
    const op = item({ phase: 'operation', sensorAt: new Date(ASOF - 5 * MIN).toISOString(), waitMinutes: 15 })
    expect(isOver(op, ASOF + 99 * MIN)).toBe(false)
    expect(isOver({ ...op, exceeded: true }, ASOF)).toBe(true)
  })
})

describe('progress', () => {
  it('is the share of the limit used, capped at 1', () => {
    expect(progress(item(), ASOF)).toBeCloseTo(20 / 30)
    expect(progress(item(), ASOF + 60 * MIN)).toBe(1)
  })
  it('is full when the server says exceeded', () => {
    expect(progress(item({ exceeded: true }), ASOF)).toBe(1)
  })
})

describe('formatWait', () => {
  it.each([
    [0, '0 min'],
    [59, '59 min'],
    [60, '1 h'],
    [65, '1 h 5 min'],
    [1440, '24 h'],
  ])('%i min', (m, text) => expect(formatWait(m * MIN)).toBe(text))
  it('floors partial minutes', () => {
    expect(formatWait(59 * MIN + 59_000)).toBe('59 min')
  })
})

describe('exitedText', () => {
  it('says how long ago the unit left', () => {
    expect(exitedText(new Date(ASOF - 3 * MIN).toISOString(), ASOF)).toBe('Salió hace 3 min')
  })
  it('handles less than a minute', () => {
    expect(exitedText(new Date(ASOF - 20_000).toISOString(), ASOF)).toBe('Salió hace menos de 1 min')
  })
  it('is empty without a time', () => {
    expect(exitedText(null, ASOF)).toBe('')
  })
})

describe('filterLive', () => {
  const rows = [
    item({ id: 1, geofenceId: 10 }),
    item({ id: 2, geofenceId: 12, exceeded: true }),
    item({ id: 3, geofenceId: null, geofenceName: 'Geocerca de otro cliente' }),
    item({ id: 4, geofenceId: 10, status: 'closed', endedAt: new Date(ASOF - MIN).toISOString(), exceeded: true }),
  ]
  const ids = (xs: LiveWait[]) => xs.map((x) => x.id)
  it('returns everything without filters', () => {
    expect(ids(filterLive(rows, { over: false, geofence: '' }, ASOF))).toEqual([1, 2, 3, 4])
  })
  it('over the limit keeps the ones past it, closed included if they were over', () => {
    expect(ids(filterLive(rows, { over: true, geofence: '' }, ASOF))).toEqual([2, 4])
  })
  it('by geofence', () => {
    expect(ids(filterLive(rows, { over: false, geofence: '10' }, ASOF))).toEqual([1, 4])
    expect(ids(filterLive(rows, { over: true, geofence: '10' }, ASOF))).toEqual([4])
  })
})

describe('geofenceOptions', () => {
  it('lists each visible geofence once, by name, and leaves out the hidden ones', () => {
    const rows = [
      item({ geofenceId: 12, geofenceName: 'Zeta' }),
      item({ geofenceId: 10, geofenceName: 'Alfa' }),
      item({ geofenceId: 10, geofenceName: 'Alfa' }),
      item({ geofenceId: null, geofenceName: 'Geocerca de otro cliente' }),
    ]
    expect(geofenceOptions(rows)).toEqual([
      { value: '10', label: 'Alfa' },
      { value: '12', label: 'Zeta' },
    ])
  })
})

describe('parseGeofence', () => {
  it('accepts a positive integer id only', () => {
    expect(parseGeofence('12')).toBe('12')
    expect(parseGeofence('x')).toBe('')
    expect(parseGeofence('-1')).toBe('')
    expect(parseGeofence(null)).toBe('')
  })
})

describe('waitAlertLabel', () => {
  it('speaks in singular and plural', () => {
    expect(waitAlertLabel(1)).toBe('1 espera superó el tiempo máximo')
    expect(waitAlertLabel(3)).toBe('3 esperas superaron el tiempo máximo')
  })
})

describe('progressText', () => {
  it('says how much of the limit has been used', () => {
    expect(progressText(item(), ASOF)).toBe('20 min de 30 min')
  })
  it('announces the overage once past the limit', () => {
    expect(progressText(item(), ASOF + 15 * MIN)).toBe('35 min de 30 min, 5 min por encima del límite')
  })
  it('announces an exceeded wait that is still within the limit on this clock', () => {
    expect(progressText(item({ exceeded: true }), ASOF)).toBe('20 min de 30 min, límite superado')
  })
})
