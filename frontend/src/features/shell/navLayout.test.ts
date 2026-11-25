import { describe, expect, it } from 'vitest'
import { isGroupActive, isNavActive, navLayout, splitForPhone } from './navLayout'
import { NAV_ITEMS, PHONE_INLINE } from './navItems'

describe('isGroupActive', () => {
  it('matches exact paths and nested routes', () => {
    expect(isGroupActive('/shared', ['/shared', '/audit'])).toBe(true)
    expect(isGroupActive('/audit/42', ['/shared', '/audit'])).toBe(true)
  })
  it('does not match sibling prefixes', () => {
    expect(isGroupActive('/shared-x', ['/shared'])).toBe(false)
    expect(isGroupActive('/history', ['/shared', '/audit'])).toBe(false)
  })
  it('treats / as exact only', () => {
    expect(isGroupActive('/', ['/'])).toBe(true)
    expect(isGroupActive('/history', ['/'])).toBe(false)
  })
})

const items = [
  { to: '/', label: 'En vivo' },
  { to: '/shared', label: 'Compartidos', group: 'more' as const },
  { to: '/audit', label: 'Auditoría', group: 'more' as const, adminOnly: true },
]

describe('navLayout', () => {
  it('groups the "more" items for admins', () => {
    const l = navLayout(items, { isAdmin: true, casTrips: false })
    expect(l.inline.map((i) => i.to)).toEqual(['/'])
    expect(l.more.map((i) => i.to)).toEqual(['/shared', '/audit'])
  })
  it('renders a single visible group item inline, without "more"', () => {
    const l = navLayout(items, { isAdmin: false, casTrips: false })
    expect(l.inline.map((i) => i.to)).toEqual(['/', '/shared'])
    expect(l.more).toEqual([])
  })
})

describe('navLayout capabilities', () => {
  const trips = [
    { to: '/', label: 'En vivo' },
    { to: '/trips', label: 'Viajes', requires: 'casTrips' as const },
  ]
  const paths = (c: { isAdmin: boolean; casTrips: boolean }) => navLayout(trips, c).inline.map((i) => i.to)

  it('shows a casTrips item only when the flag is on', () => {
    expect(paths({ isAdmin: false, casTrips: true })).toEqual(['/', '/trips'])
    expect(paths({ isAdmin: false, casTrips: false })).toEqual(['/'])
  })
  it('does not let admin short-circuit the flag', () => {
    expect(paths({ isAdmin: true, casTrips: false })).toEqual(['/'])
    expect(paths({ isAdmin: true, casTrips: true })).toEqual(['/', '/trips'])
  })
  it('keeps adminOnly items independent from the flag', () => {
    const l = navLayout(items, { isAdmin: false, casTrips: true })
    expect(l.inline.map((i) => i.to)).not.toContain('/audit')
  })
})

describe('isNavActive', () => {
  it('keeps En vivo active on a unit, which is the same live page', () => {
    expect(isNavActive('/', '/')).toBe(true)
    expect(isNavActive('/', '/units/5')).toBe(true)
    expect(isNavActive('/', '/history')).toBe(false)
    expect(isNavActive('/', '/unitsx')).toBe(false)
  })
  it('matches other items on the exact path or nested routes only', () => {
    expect(isNavActive('/reports', '/reports/km')).toBe(true)
    expect(isNavActive('/shared', '/share/abc')).toBe(false)
  })
  it('makes a group active through a unit page too', () => {
    expect(isGroupActive('/units/5', ['/'])).toBe(true)
  })
})

describe('splitForPhone', () => {
  const list = ['a', 'b', 'c', 'd', 'e']
  it('pins the first `max` items and spills the rest', () => {
    expect(splitForPhone(list, 3)).toEqual({ pinned: ['a', 'b', 'c'], spill: ['d', 'e'] })
  })
  it('spills nothing when everything fits', () => {
    expect(splitForPhone(['a', 'b'], 3)).toEqual({ pinned: ['a', 'b'], spill: [] })
  })
  it('does not mutate the input', () => {
    const input = [...list]
    splitForPhone(input, 2)
    expect(input).toEqual(list)
  })
})

describe('splitForPhone edge cases', () => {
  it('handles an empty list', () => {
    expect(splitForPhone([], 3)).toEqual({ pinned: [], spill: [] })
  })
  it('spills everything with max 0', () => {
    expect(splitForPhone(['a', 'b'], 0)).toEqual({ pinned: [], spill: ['a', 'b'] })
  })
  it('pins everything when max exceeds the list', () => {
    expect(splitForPhone(['a'], 10)).toEqual({ pinned: ['a'], spill: [] })
  })
})

describe('real nav composition (navLayout + splitForPhone)', () => {
  const labels = (xs: { label: string }[]) => xs.map((i) => i.label)
  const compose = (isAdmin: boolean, casTrips = false) => {
    const { inline, more } = navLayout(NAV_ITEMS, { isAdmin, casTrips })
    return { ...splitForPhone(inline, PHONE_INLINE), more }
  }

  it('admin: pins En vivo, Historial and Reportes; Flota spills; Más holds Compartidos, Vencimientos, Esperando and Auditoría', () => {
    const r = compose(true)
    expect(labels(r.pinned)).toEqual(['En vivo', 'Historial', 'Reportes'])
    expect(labels(r.spill)).toEqual(['Flota'])
    expect(labels(r.more)).toEqual(['Compartidos', 'Vencimientos', 'Esperando', 'Auditoría'])
  })

  it('non-admin: same pinned items; Flota spills; Más holds Compartidos, Vencimientos and Esperando', () => {
    const r = compose(false)
    expect(labels(r.pinned)).toEqual(['En vivo', 'Historial', 'Reportes'])
    expect(labels(r.spill)).toEqual(['Flota'])
    expect(labels(r.more)).toEqual(['Compartidos', 'Vencimientos', 'Esperando'])
  })

  it('shows Viajes after Flota (spilling on phone) only with the casTrips flag, for admins and non-admins alike', () => {
    for (const isAdmin of [true, false]) {
      expect(labels(compose(isAdmin, true).spill)).toEqual(['Flota', 'Viajes'])
      expect(labels(compose(isAdmin, true).pinned)).toEqual(['En vivo', 'Historial', 'Reportes'])
      const off = compose(isAdmin, false)
      expect(labels([...off.pinned, ...off.spill, ...off.more])).not.toContain('Viajes')
    }
  })

  it('never exposes adminOnly items to a non-admin', () => {
    const r = compose(false)
    const all = [...r.pinned, ...r.spill, ...r.more]
    expect(all.some((i) => (i as { adminOnly?: boolean }).adminOnly)).toBe(false)
    expect(labels(all)).not.toContain('Auditoría')
  })
})
