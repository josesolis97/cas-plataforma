import { describe, expect, it } from 'vitest'
import { isGroupActive, isNavActive, navLayout, splitForPhone } from './navLayout'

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
    const l = navLayout(items, true)
    expect(l.inline.map((i) => i.to)).toEqual(['/'])
    expect(l.more.map((i) => i.to)).toEqual(['/shared', '/audit'])
  })
  it('renders a single visible group item inline, without "more"', () => {
    const l = navLayout(items, false)
    expect(l.inline.map((i) => i.to)).toEqual(['/', '/shared'])
    expect(l.more).toEqual([])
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
