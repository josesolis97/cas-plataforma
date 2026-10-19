import { expect, test } from './test.ts'
import type { Role } from './mock.ts'

interface PageCase {
  name: string
  url: string
  role?: Role
  /** Something that only exists once the page has rendered its real content */
  ready: (page: import('@playwright/test').Page) => import('@playwright/test').Locator
}

const HISTORY = `/history?unit=1&from=${encodeURIComponent('2026-10-15T08:00')}&to=${encodeURIComponent('2026-10-15T15:00')}`

const header = (page: import('@playwright/test').Page) => page.locator('header')

const PAGES: PageCase[] = [
  { name: 'live', url: '/', ready: header },
  { name: 'unit', url: '/units/1', ready: header },
  { name: 'history', url: HISTORY, ready: header },
  { name: 'reports', url: '/reports', ready: header },
  { name: 'reports-inputs', url: '/reports/inputs', ready: header },
  { name: 'reports-km', url: '/reports/km', ready: header },
  { name: 'fleet', url: '/fleet', ready: header },
  { name: 'fleet-drivers', url: '/fleet?tab=conductores', ready: header },
  { name: 'audit', url: '/audit', ready: header },
  { name: 'shared', url: '/shared', role: 'user', ready: header },
  { name: 'login', url: '/login', role: 'anonymous', ready: (page) => page.locator('form') },
]

for (const c of PAGES) {
  test.describe(c.name, () => {
    test.use({ role: c.role ?? 'admin' })

    test.beforeEach(async ({ page }) => {
      await page.goto(c.url)
      await expect(c.ready(page).first()).toBeVisible()
      await page.waitForLoadState('networkidle')
    })

    test('has no horizontal overflow', async ({ page }) => {
      const { scrollWidth, innerWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }))
      expect(scrollWidth).toBeLessThanOrEqual(innerWidth)
    })

    test('matches the screenshot', async ({ page }) => {
      // The map canvas is masked: its marker clustering and label placement are not deterministic,
      // and only the layout around it is under test
      await expect(page).toHaveScreenshot(`${c.name}.png`, { mask: [page.locator('.maplibregl-map')] })
    })

    if (c.name !== 'login') {
      test('keeps the user menu inside the viewport', async ({ page }) => {
        const box = await page.getByRole('button', { name: /^Cuenta de/ }).boundingBox()
        const width = page.viewportSize()!.width
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      })
    }
  })
}
