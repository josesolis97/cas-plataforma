import { describe, expect, it } from 'vitest'
import { shouldCloseMenu, shouldYieldTo } from './popover'

const node = (inside: boolean, inDialog = false, inPanel = false) => ({
  closest: (sel: string) => ((inDialog && sel.includes('[role="dialog"]')) || (inPanel && sel.includes('[data-floating-panel]')) ? {} : null),
  inside,
})
const menu = { contains: (t: { inside: boolean }) => t.inside }

describe('shouldCloseMenu', () => {
  it('closes on a mousedown outside the menu and any dialog', () => {
    expect(shouldCloseMenu({ type: 'mousedown', target: node(false) }, menu, false)).toBe(true)
  })
  it('keeps the menu open on a mousedown inside it', () => {
    expect(shouldCloseMenu({ type: 'mousedown', target: node(true) }, menu, false)).toBe(false)
  })
  it('keeps the menu open on a mousedown inside a portaled dialog', () => {
    expect(shouldCloseMenu({ type: 'mousedown', target: node(false, true) }, menu, true)).toBe(false)
  })
  it('keeps the menu open on a mousedown inside a floating panel', () => {
    expect(shouldCloseMenu({ type: 'mousedown', target: node(false, false, true) }, menu, false)).toBe(false)
  })
  it('closes on Escape only when no dialog is open', () => {
    expect(shouldCloseMenu({ type: 'keydown', key: 'Escape' }, menu, false)).toBe(true)
    expect(shouldCloseMenu({ type: 'keydown', key: 'Escape' }, menu, true)).toBe(false)
    expect(shouldCloseMenu({ type: 'keydown', key: 'a' }, menu, false)).toBe(false)
  })
})

describe('shouldYieldTo', () => {
  it('yields when another popover opened', () => {
    expect(shouldYieldTo('a', 'b')).toBe(true)
  })
  it('stays open on its own open event', () => {
    expect(shouldYieldTo('a', 'a')).toBe(false)
  })
})
