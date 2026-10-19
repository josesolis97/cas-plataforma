import { expect, test } from './test.ts'
import type { Page } from '@playwright/test'

// These tests set their own viewport, so they only need to run once: in the project flagged
// `runsOnce` in playwright.config.ts (not matched by name, so renaming projects is safe).
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})

const WIDTHS = [640, 768, 900, 1023]
const HEIGHT = 1024
/** The map must keep at least this share of the viewport width free of the list and the panel */
const MIN_FREE_MAP = 0.4

const UNIT = /Furgón Renault Master/

/** Widest horizontal span of the viewport that neither floating panel covers */
async function freeMapWidth(page: Page) {
  return page.evaluate(() => {
    const width = window.innerWidth
    const covered: [number, number][] = []
    for (const aside of document.querySelectorAll('aside')) {
      const r = aside.getBoundingClientRect()
      // A closed drawer sits off-screen: clip to the viewport so it counts as zero
      const from = Math.max(0, r.left)
      const to = Math.min(width, r.right)
      if (to > from) covered.push([from, to])
    }
    covered.sort((a, b) => a[0] - b[0])
    let best = 0
    let cursor = 0
    for (const [from, to] of covered) {
      best = Math.max(best, from - cursor)
      cursor = Math.max(cursor, to)
    }
    return Math.max(best, width - cursor)
  })
}

const noOverflow = (page: Page, width: number) =>
  page.evaluate(() => document.documentElement.scrollWidth).then((sw) => expect(sw).toBeLessThanOrEqual(width))

async function open(page: Page, width: number, url: string) {
  await page.setViewportSize({ width, height: HEIGHT })
  await page.goto(url)
  await expect(page.locator('.maplibregl-map')).toBeVisible()
  await page.waitForLoadState('networkidle')
}

/** The docked list, the drawer or neither: the aside that holds the units tab */
const listAside = (page: Page) => page.locator('aside').filter({ has: page.getByRole('button', { name: /^Unidades/ }) })
const panel = (page: Page) => page.locator('aside').filter({ has: page.getByTitle('Cerrar', { exact: true }) })

for (const width of WIDTHS) {
  test.describe(`live page at ${width}px`, () => {
    test('without a unit the map keeps its room and the list is shown', async ({ page }) => {
      await open(page, width, '/')
      await expect(panel(page)).toHaveCount(0)
      const list = listAside(page)
      await expect(list).toHaveCount(1)
      // From md the list is docked; below it, it is a drawer opened from the toggle
      if (width >= 768) await expect(list).toBeInViewport()
      else {
        await expect(list).not.toBeInViewport()
        await page.getByRole('button', { name: 'Unidades', exact: true }).click()
        await expect(list).toBeInViewport()
      }
      await noOverflow(page, width)
      if (width >= 768) expect(await freeMapWidth(page)).toBeGreaterThanOrEqual(width * MIN_FREE_MAP)
    })

    test('with a unit the panel opens, the map keeps its room and closing brings the list back', async ({ page }) => {
      await open(page, width, '/units/1')
      const p = panel(page)
      await expect(p).toHaveCount(1)
      await expect(p).toBeInViewport()
      await expect(p.getByRole('heading', { name: UNIT })).toBeVisible()
      const close = p.getByTitle('Cerrar', { exact: true })
      await expect(close).toBeVisible()
      const box = await close.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      if (width >= 768) {
        // Tablet: the list is a closed drawer while the panel is open
        expect(box!.width).toBeGreaterThanOrEqual(40)
        expect(box!.height).toBeGreaterThanOrEqual(40)
        await expect(listAside(page)).toHaveCount(1)
        await expect(listAside(page)).not.toBeInViewport()
        expect(await freeMapWidth(page)).toBeGreaterThanOrEqual(width * MIN_FREE_MAP)
      }
      await noOverflow(page, width)

      // The drawer is reachable and does not leave a horizontal scroll behind
      if (width >= 768) {
        await page.getByRole('button', { name: 'Unidades', exact: true }).click()
        await expect(listAside(page)).toBeInViewport()
        await noOverflow(page, width)
        // The scrim over the map (and the panel) closes the drawer
        await page.mouse.click(width - 10, HEIGHT / 2)
        await expect(listAside(page)).not.toBeInViewport()
        await expect(panel(page)).toBeInViewport()
      }

      await close.click()
      await expect(page).toHaveURL(/\/$/)
      await expect(panel(page)).toHaveCount(0)
      if (width >= 768) {
        await expect(listAside(page)).toBeInViewport()
        expect(await freeMapWidth(page)).toBeGreaterThanOrEqual(width * MIN_FREE_MAP)
      }
      await noOverflow(page, width)
    })
  })
}

test('keeps the list docked next to the panel from 1024px', async ({ page }) => {
  await open(page, 1024, '/units/1')
  await expect(panel(page)).toBeInViewport()
  await expect(listAside(page)).toBeInViewport()
})
