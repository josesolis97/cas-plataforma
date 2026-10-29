import { expect, test } from './test.ts'
import type { Page } from '@playwright/test'

// These tests set their own viewport, so they only need to run once: in the project flagged
// `runsOnce` in playwright.config.ts (not matched by name, so renaming projects is safe).
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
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
    const label = (el: Element) => {
      // Popover triggers are wrapped in a div: the name lives on the inner button
      const named = el.matches('[aria-label],[title]') ? el : el.querySelector('[aria-label],[title]')
      return named?.getAttribute('aria-label') ?? named?.getAttribute('title') ?? el.tagName
    }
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
  // The socket pill changes its content when it connects; measure only once it is settled
  // (On a phone with both alert indicators the pill is hidden by design; then the nav item is the last visible one)
  await expect(page.locator('header [title="En vivo"]:visible').last()).toBeVisible()
}

/** Nav entries that must be visible: icons only, 3 pinned + Más on phone; Flota inline from sm. Más holds Compartidos, Vencimientos and Esperando for everyone. */
function expectedNav(width: number) {
  const pinned = ['En vivo', 'Historial', 'Reportes']
  if (width < 640) return [...pinned, 'Más secciones']
  return [...pinned, 'Flota', 'Más secciones']
}

/** The active style paints an inset ring (box-shadow) and a tinted background */
async function highlight(el: import('@playwright/test').Locator) {
  return el.evaluate((n) => {
    const c = getComputedStyle(n)
    return c.boxShadow !== 'none' && c.backgroundColor !== 'rgba(0, 0, 0, 0)'
  })
}

const INSTALL = 'Instalar la plataforma como aplicación'

for (const role of ['admin', 'user'] as const) {
  test.describe(`header layout as ${role}`, () => {
    test.use({ role })

    for (const width of WIDTHS) {
      test(`children do not overlap and stay inside their containers at ${width}px`, async ({ page }) => {
        await open(page, width)
        // The browser offers the PWA install: the widest the header gets
        await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })))
        if (width >= 640) await expect(page.locator(`button[title="${INSTALL}"]`)).toBeVisible()
        else await expect(page.locator(`button[title="${INSTALL}"]`)).toBeHidden()
        const b = await headerBoxes(page)
        // Overlap checks pass on missing elements, so pin what must be there first
        expect(b.nav.map((n) => n.name)).toEqual(expectedNav(width))
        expect(b.right.map((r) => r.name)).toContain('Notificaciones')
        expect(b.right.some((r) => r.name.startsWith('Cuenta de'))).toBe(true)
        expect(b.right.map((r) => r.name).includes(INSTALL)).toBe(width >= 640)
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

    for (const width of WIDTHS) {
      test(`the expiry indicator fits next to the other header buttons at ${width}px`, async ({ page }) => {
        await page.route('**/docs-api/expiries', (route) =>
          route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ asOf: '2026-10-15', nextRolloverAt: '2026-10-16T03:00:00.000Z', canEdit: true, alertCount: 123, items: [] }),
          }),
        )
        await open(page, width)
        await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })))
        await expect(page.getByRole('link', { name: '123 documentos por vencer o vencidos' })).toBeVisible()
        const b = await headerBoxes(page)
        expect(b.right.map((r) => r.name)).toContain('123 documentos por vencer o vencidos')
        expect(b.nav.map((n) => n.name)).toEqual(expectedNav(width))
        expect(b.scrollWidth).toBeLessThanOrEqual(width)
        for (const box of [...b.header, ...b.right]) expect(box.x + box.w, `${box.name} past the viewport`).toBeLessThanOrEqual(width)
        expectNoOverlap(b.header)
        expectNoOverlap(b.nav)
        expectNoOverlap(b.right)
      })
    }

    for (const width of WIDTHS) {
      test(`the expiry and wait indicators fit together with the other header buttons at ${width}px`, async ({ page }) => {
        await page.route('**/docs-api/expiries', (route) =>
          route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ asOf: '2026-10-15', nextRolloverAt: '2026-10-16T03:00:00.000Z', canEdit: true, alertCount: 123, items: [] }),
          }),
        )
        await page.route('**/wait-api/waits/live', (route) =>
          route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ asOf: '2026-10-15T18:00:00.000Z', detector: { enabled: true }, counts: { waiting: 130, exceeded: 123 }, items: [] }),
          }),
        )
        await open(page, width)
        await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })))
        await expect(page.getByRole('link', { name: '123 documentos por vencer o vencidos' })).toBeVisible()
        await expect(page.getByRole('link', { name: '123 esperas superaron el tiempo máximo' })).toBeVisible()
        const b = await headerBoxes(page)
        expect(b.right.map((r) => r.name)).toEqual(expect.arrayContaining(['123 documentos por vencer o vencidos', '123 esperas superaron el tiempo máximo']))
        expect(b.nav.map((n) => n.name)).toEqual(expectedNav(width))
        expect(b.scrollWidth).toBeLessThanOrEqual(width)
        for (const box of [...b.header, ...b.right]) expect(box.x + box.w, `${box.name} past the viewport`).toBeLessThanOrEqual(width)
        expectNoOverlap(b.header)
        expectNoOverlap(b.nav)
        expectNoOverlap(b.right)
      })
    }

    test('keeps the header intact at 360px with the install button available', async ({ page }) => {
      await open(page, 360)
      await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })))
      await expect(page.locator(`button[title="${INSTALL}"]`)).toBeHidden()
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
      await expect(page.getByRole('link', { name: 'Vencimientos' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Esperando' })).toBeVisible()
      if (role === 'admin') await expect(page.getByRole('link', { name: 'Auditoría' })).toBeVisible()
      else await expect(page.getByRole('link', { name: 'Auditoría' })).toHaveCount(0)
      await page.getByRole('link', { name: 'Flota' }).click()
      await expect(page).toHaveURL(/\/fleet/)
      await expect(page.getByRole('link', { name: 'Compartidos' })).toHaveCount(0)
      // Flota lives inside Más on phone, so the trigger shows the active highlight there...
      await expect.poll(() => highlight(trigger)).toBe(true)
      // ...and only there: from sm Flota is inline and the trigger must not leak the state
      await page.setViewportSize({ width: 700, height: 800 })
      await expect.poll(() => highlight(trigger)).toBe(false)
    })

    test('the logo takes you back to the start page', async ({ page }) => {
      await open(page, 360)
      await page.getByRole('link', { name: 'Reportes' }).click()
      await expect(page).toHaveURL(/\/reports$/)
      await page.getByRole('link', { name: 'Ir al inicio' }).click()
      await expect(page).toHaveURL(/\/$/)
    })
  })
}
