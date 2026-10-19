import { expect, test } from './test.ts'
import type { Page } from '@playwright/test'

// These tests set their own viewport, so they only need to run once: in the project flagged
// `runsOnce` in playwright.config.ts (not matched by name, so renaming projects is safe).
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})

const WIDTHS = [640, 767, 768, 900, 1023, 1024]
const HEIGHT = 1024
/** The map must keep at least this share of the viewport width free of the list and the panel */
const MIN_FREE_MAP = 0.4
/** Unit 1 in the fixtures (devices.json / positions.json) */
const UNIT = /Furgón Renault Master/
const UNIT_LNGLAT: [number, number] = [-58.37333333333333, -34.5075]

const list = (page: Page) => page.getByTestId('live-list')
const panel = (page: Page) => page.getByTestId('live-panel')
const toggle = (page: Page) => page.getByRole('button', { name: 'Unidades', exact: true })

/** Widest horizontal span of the viewport that neither the list nor the panel covers */
async function freeMapWidth(page: Page) {
  return page.evaluate(() => {
    const width = window.innerWidth
    const covered: [number, number][] = []
    for (const el of document.querySelectorAll('[data-testid="live-list"], [data-testid="live-panel"]')) {
      const r = el.getBoundingClientRect()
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

/** Screen x of unit 1 once the camera has stopped moving */
async function unitX(page: Page) {
  return page.evaluate((lngLat) => {
    // The hook exists only in builds made with VITE_E2E=1 (see webServer in playwright.config.ts)
    const host = document.querySelector('.maplibregl-map') as (Element & { __map?: import('maplibre-gl').Map }) | null
    const map = host?.__map
    if (!map) throw new Error('map hook missing: was the app built with VITE_E2E=1?')
    return map.isMoving() ? null : map.project(lngLat).x
  }, UNIT_LNGLAT)
}

/** Waits for the list rows (the page's own data), so there is no need to wait for the network to go idle */
async function open(page: Page, width: number, url: string) {
  await page.setViewportSize({ width, height: HEIGHT })
  await page.goto(url)
  await expect(page.locator('.maplibregl-map')).toBeVisible()
  await expect(list(page).getByText(UNIT).first()).toBeAttached()
  if (url !== '/') await expect(panel(page).getByRole('heading', { name: UNIT })).toBeVisible()
}

/** Tablet range where the list becomes a drawer while a unit is open */
const isTabletDrawer = (w: number) => w >= 768 && w < 1024

for (const width of WIDTHS) {
  test.describe(`live page at ${width}px`, () => {
    test('without a unit the map keeps its room and the list is shown', async ({ page }) => {
      await open(page, width, '/')
      await expect(panel(page)).toHaveCount(0)
      await expect(list(page)).toHaveCount(1)
      // From md the list is docked; below it, it is a drawer opened from the toggle
      if (width >= 768) await expect(list(page)).toBeInViewport()
      else {
        await expect(list(page)).not.toBeInViewport()
        await toggle(page).click()
        await expect(list(page)).toBeInViewport()
      }
      await noOverflow(page, width)
      if (width >= 768) expect(await freeMapWidth(page)).toBeGreaterThanOrEqual(width * MIN_FREE_MAP)
    })

    test('with a unit the panel opens, the map keeps its room and closing brings the list back', async ({ page }) => {
      await open(page, width, '/units/1')
      await expect(panel(page)).toHaveCount(1)
      await expect(panel(page)).toBeInViewport()
      const close = panel(page).getByTitle('Cerrar', { exact: true })
      await expect(close).toBeVisible()
      const box = await close.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      if (isTabletDrawer(width)) {
        // Tablet: the list is a closed drawer while the panel is open
        expect(box!.width).toBeGreaterThanOrEqual(40)
        expect(box!.height).toBeGreaterThanOrEqual(40)
        await expect(list(page)).toHaveCount(1)
        await expect(list(page)).not.toBeInViewport()
        expect(await freeMapWidth(page)).toBeGreaterThanOrEqual(width * MIN_FREE_MAP)
        const tb = await toggle(page).boundingBox()
        expect(tb!.height).toBeGreaterThanOrEqual(40)
      }
      if (width >= 1024) await expect(list(page)).toBeInViewport()
      await noOverflow(page, width)

      // The drawer is reachable and the scrim over the map (and the panel) closes it
      if (isTabletDrawer(width)) {
        await toggle(page).click()
        await expect(list(page)).toBeInViewport()
        await noOverflow(page, width)
        await page.mouse.click(width - 10, HEIGHT / 2)
        await expect(list(page)).not.toBeInViewport()
        await expect(panel(page)).toBeInViewport()
      }

      await close.click()
      await expect(page).toHaveURL(/\/$/)
      await expect(panel(page)).toHaveCount(0)
      if (width >= 768) {
        await expect(list(page)).toBeInViewport()
        expect(await freeMapWidth(page)).toBeGreaterThanOrEqual(width * MIN_FREE_MAP)
      }
      await noOverflow(page, width)
    })
  })
}

test.describe('drawer behaviour', () => {
  test('the drawer starts closed after Back and Forward', async ({ page }) => {
    await open(page, 800, '/')
    await list(page).getByText(UNIT).first().click()
    await expect(page).toHaveURL(/\/units\/1$/)
    await expect(panel(page)).toBeInViewport()
    await toggle(page).click()
    await expect(list(page)).toBeInViewport()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')

    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
    await expect(panel(page)).toHaveCount(0)
    await page.goForward()
    await expect(page).toHaveURL(/\/units\/1$/)
    await expect(panel(page)).toBeInViewport()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(list(page)).not.toBeInViewport()
  })

  test('an open drawer does not come back open after crossing to the docked layout', async ({ page }) => {
    await open(page, 800, '/units/1')
    await toggle(page).click()
    await expect(list(page)).toBeInViewport()
    await page.setViewportSize({ width: 1200, height: HEIGHT })
    await expect(list(page)).toBeInViewport()
    await page.setViewportSize({ width: 800, height: HEIGHT })
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(list(page)).not.toBeInViewport()
  })

  test('Escape closes an inner menu first and the drawer on the second press', async ({ page }) => {
    await open(page, 768, '/units/1')
    await toggle(page).click()
    await expect(list(page)).toBeInViewport()
    await list(page).getByTitle('Filtros', { exact: true }).click()
    const menu = list(page).getByTitle('Filtros', { exact: true })
    await expect(menu).toHaveClass(/border-brand/)
    await page.keyboard.press('Escape')
    await expect(menu).not.toHaveClass(/border-brand/)
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(list(page)).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(list(page)).not.toBeInViewport()
  })

  test('choosing a unit from the drawer moves focus into the panel', async ({ page }) => {
    await open(page, 768, '/')
    await list(page).getByText(UNIT).first().click()
    await expect(page).toHaveURL(/\/units\/1$/)
    await expect(panel(page).getByTitle('Cerrar', { exact: true })).toBeFocused()
    await toggle(page).click()
    await list(page).getByText(/Camioneta Toyota/).first().click()
    await expect(page).toHaveURL(/\/units\/2$/)
    await expect(panel(page).getByTitle('Cerrar', { exact: true })).toBeFocused()
  })

  for (const width of [360, 768]) {
    test(`keyboard cannot reach the closed drawer at ${width}px`, async ({ page }) => {
      await open(page, width, '/units/1')
      await expect(list(page)).not.toBeInViewport()
      await expect(list(page)).toHaveAttribute('inert', '')
      await expect(toggle(page)).toHaveAttribute('aria-controls', 'live-list')
      await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press('Tab')
        const inside = await page.evaluate(() => !!document.activeElement?.closest('[data-testid="live-list"]'))
        expect(inside, `Tab ${i + 1} landed inside the closed drawer`).toBe(false)
      }
    })

    test(`Escape closes the drawer and focuses the toggle at ${width}px`, async ({ page }) => {
      await open(page, width, '/units/1')
      await toggle(page).click()
      await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
      await expect(list(page)).toBeInViewport()
      await expect(list(page)).not.toHaveAttribute('inert', '')
      await page.keyboard.press('Escape')
      await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
      await expect(list(page)).not.toBeInViewport()
      await expect(toggle(page)).toBeFocused()
    })
  }
})

test.describe('camera follows the viewport', () => {
  // Center of the area left free by the panels: padding (list?, panel) from layout.ts, with the map as wide as the viewport
  const expectX = (page: Page, x: number) =>
    expect.poll(async () => unitX(page), { timeout: 15_000 }).toBeGreaterThan(x - 20)
  const expectXMax = (page: Page, x: number) =>
    expect.poll(async () => unitX(page), { timeout: 15_000 }).toBeLessThan(x + 20)

  test('rotating from 1024 to 768 re-centres the unit in the free map area', async ({ page }) => {
    await open(page, 1024, '/units/1')
    // 1024: list (360) on the left, panel (420) on the right
    await expectX(page, (360 + 1024 - 420) / 2)
    await expectXMax(page, (360 + 1024 - 420) / 2)
    await page.setViewportSize({ width: 768, height: HEIGHT })
    // 768: no list inset, panel only
    await expectX(page, (768 - 420) / 2)
    await expectXMax(page, (768 - 420) / 2)
    const panelLeft = await panel(page).evaluate((el) => el.getBoundingClientRect().left)
    expect(await unitX(page)).toBeLessThan(panelLeft)
  })

  test('a resize in the middle of the flight does not abort it', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: HEIGHT })
    await page.goto('/units/1')
    await expect(panel(page)).toBeVisible()
    // Resize right away, while the selection flight is still running
    await page.setViewportSize({ width: 768, height: HEIGHT })
    await expectX(page, (768 - 420) / 2)
    await expectXMax(page, (768 - 420) / 2)
  })

  test('rotating from 768 to 1024 re-centres the unit in the free map area', async ({ page }) => {
    await open(page, 768, '/units/1')
    await expectX(page, (768 - 420) / 2)
    await expectXMax(page, (768 - 420) / 2)
    await page.setViewportSize({ width: 1024, height: HEIGHT })
    await expectX(page, (360 + 1024 - 420) / 2)
    await expectXMax(page, (360 + 1024 - 420) / 2)
    const listRight = await list(page).evaluate((el) => el.getBoundingClientRect().right)
    expect(await unitX(page)).toBeGreaterThan(listRight)
  })
})
