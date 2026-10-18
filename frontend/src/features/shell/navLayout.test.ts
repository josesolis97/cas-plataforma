import { describe, expect, it } from 'vitest'
import { isGroupActive, navLayout } from './navLayout'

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
