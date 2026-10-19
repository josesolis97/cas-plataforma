import { expect, test } from './test.ts'
import type { Page } from '@playwright/test'

// These tests set their own viewport, so they only need to run once: in the laptop project.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'laptop', 'sets its own viewport; runs once')
})

const WIDTHS = [360, 640, 700, 768, 900, 1023, 1024, 1100, 1280]

interface Box {
  name: string
  x: number
  y: number
  w: number
  h: number
}

/** Rects of the visible children of each header container, plus the nav items */
async function headerBoxes(page: Page) {
  return page.evaluate(() => {
    const rect = (el: Element, name: string): Box | null => {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0 || getComputedStyle(el).display === 'none') return null
      return { name, x: r.x, y: r.y, w: r.width, h: r.height }
    }
    const label = (el: Element) => el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.tagName
    const visible = (els: Element[], name: (el: Element) => string) =>
      els.map((el) => rect(el, name(el))).filter((b): b is Box => b !== null)
    const header = document.querySelector('header')!
    const nav = header.querySelector('nav')!
    const right = header.querySelector(':scope > div:last-child')!
    return {
      header: visible([...header.children], (el) => (el === nav ? 'nav' : el === right ? 'right' : 'logo')),
      nav: visible([...nav.children], label),
      right: visible([...right.children], label),
      navBox: rect(nav, 'nav')!,
      scrollWidth: document.documentElement.scrollWidth,
    }
  })
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5

function expectNoOverlap(boxes: Box[]) {
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++)
      expect(overlaps(boxes[i], boxes[j]), `${boxes[i].name} overlaps ${boxes[j].name}`).toBe(false)
}

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await page.goto('/')
  await expect(page.locator('header')).toBeVisible()
  await page.waitForLoadState('networkidle')
}

for (const role of ['admin', 'user'] as const) {
  test.describe(`header layout as ${role}`, () => {
    test.use({ role })

    for (const width of WIDTHS) {
      test(`children do not overlap and stay inside their containers at ${width}px`, async ({ page }) => {
        await open(page, width)
        const b = await headerBoxes(page)
        expect(b.scrollWidth).toBeLessThanOrEqual(width)
        for (const box of [...b.header, ...b.right]) expect(box.x + box.w, `${box.name} past the viewport`).toBeLessThanOrEqual(width)
        expectNoOverlap(b.header)
        expectNoOverlap(b.nav)
        expectNoOverlap(b.right)
        for (const item of b.nav) {
          expect(item.x, `${item.name} left of nav`).toBeGreaterThanOrEqual(b.navBox.x - 0.5)
          expect(item.x + item.w, `${item.name} right of nav`).toBeLessThanOrEqual(b.navBox.x + b.navBox.w + 0.5)
        }
      })
    }

    test('keeps the header intact at 360px with the install button available', async ({ page }) => {
      await open(page, 360)
      await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })))
      const b = await headerBoxes(page)
      expect(b.scrollWidth).toBeLessThanOrEqual(360)
      expectNoOverlap(b.header)
      expectNoOverlap(b.right)
      // On phone the install action lives in the account menu
      await page.getByRole('button', { name: /^Cuenta de/ }).click()
      await expect(page.getByRole('button', { name: 'Instalar app' })).toBeVisible()
    })

    test('phone: Más lists the sections that do not fit and navigates to them', async ({ page }) => {
      await open(page, 360)
      const trigger = page.getByRole('button', { name: 'Más secciones' })
      await trigger.click()
      await expect(page.getByRole('link', { name: 'Flota' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Compartidos' })).toBeVisible()
      if (role === 'admin') await expect(page.getByRole('link', { name: 'Auditoría' })).toBeVisible()
      else await expect(page.getByRole('link', { name: 'Auditoría' })).toHaveCount(0)
      await page.getByRole('link', { name: 'Flota' }).click()
      await expect(page).toHaveURL(/\/fleet/)
      // The panel closes and the trigger reflects that the current section lives in the menu
      await expect(page.getByRole('link', { name: 'Compartidos' })).toHaveCount(0)
    })
  })
}
