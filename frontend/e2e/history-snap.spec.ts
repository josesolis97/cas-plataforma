import type { Page } from '@playwright/test'
import { osrmMatch } from './mock.ts'
import { expect, test } from './test.ts'

const HISTORY = `/history?unit=1&from=${encodeURIComponent('2026-10-15T08:00')}&to=${encodeURIComponent('2026-10-15T15:00')}`
const SWITCH = 'Ajustar a calles'
const FAILED = 'No se pudo ajustar el recorrido a las calles'

const position = (i: number) => ({
  id: 8000 + i,
  protocol: 'teltonika',
  deviceId: 1,
  fixTime: new Date(Date.UTC(2026, 9, 15, 12, 0, 0) + i * 60_000).toISOString(),
  serverTime: '2026-10-15T12:00:00.000Z',
  latitude: -34.6 + i * 0.001,
  longitude: -58.4,
  speed: 10 * (i + 1),
  course: 0,
  altitude: 0,
  valid: true,
  address: null,
  attributes: { ignition: true },
})

const routePositions = (page: Page, count = 4) =>
  page.route('**/api/positions?*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(Array.from({ length: count }, (_, i) => position(i))) }),
  )

/** Matched geometry: one extra vertex between every pair of points */
const withDetour = (page: Page) =>
  page.route('**/osrm/match/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(osrmMatch(new URL(route.request().url()).pathname, 0.0002)) }),
  )

/** Vertices per segment of the drawn route (the hook exists only in VITE_E2E builds) */
const drawn = (page: Page) =>
  page.evaluate(() => {
    const host = document.querySelector('.maplibregl-map') as (Element & { __map?: import('maplibre-gl').Map }) | null
    const source = host?.__map?.getSource('route-segments') as { serialize(): { data: { features: { geometry: { coordinates: unknown[] } }[] } } } | undefined
    return source?.serialize().data.features.map((f) => f.geometry.coordinates.length) ?? []
  })

const snapSwitch = (page: Page) => page.getByRole('switch', { name: SWITCH })

test.describe('history: snap to roads', () => {
  test('is on by default and draws the matched geometry, keeping one segment per pair', async ({ page }) => {
    await routePositions(page)
    await withDetour(page)
    const request = page.waitForRequest((r) => new URL(r.url()).pathname.startsWith('/osrm/match/'))
    await page.goto(HISTORY)
    await expect(snapSwitch(page)).toHaveAttribute('aria-checked', 'true')

    const url = new URL((await request).url())
    expect(url.pathname).toBe('/osrm/match/-58.400000,-34.600000;-58.400000,-34.599000;-58.400000,-34.598000;-58.400000,-34.597000')
    expect(url.searchParams.get('timestamps')?.split(';')).toHaveLength(4)

    await expect.poll(() => drawn(page)).toEqual([3, 3, 3])
  })

  test('draws the straight line right away and goes back to it when switched off, without asking for positions again', async ({ page }) => {
    await routePositions(page)
    await withDetour(page)
    let routeRequests = 0
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/positions' && new URL(r.url()).searchParams.has('from')) routeRequests++
    })
    await page.goto(HISTORY)
    await expect.poll(() => drawn(page)).toEqual([3, 3, 3])

    await snapSwitch(page).click()
    await expect(snapSwitch(page)).toHaveAttribute('aria-checked', 'false')
    await expect.poll(() => drawn(page)).toEqual([2, 2, 2])

    // Back on: the answer is cached for this route, no new OSRM calls
    let osrmRequests = 0
    page.on('request', (r) => {
      if (new URL(r.url()).pathname.startsWith('/osrm/')) osrmRequests++
    })
    await snapSwitch(page).click()
    await expect.poll(() => drawn(page)).toEqual([3, 3, 3])
    expect(osrmRequests).toBe(0)
    expect(routeRequests).toBe(1)
  })

  test('with the switch off no OSRM request is made', async ({ page }) => {
    await routePositions(page)
    await page.addInitScript(() => localStorage.setItem('history.snapToRoads', 'false'))
    let osrm = 0
    page.on('request', (r) => {
      if (new URL(r.url()).pathname.startsWith('/osrm/')) osrm++
    })
    await page.goto(HISTORY)
    await expect(snapSwitch(page)).toHaveAttribute('aria-checked', 'false')
    await expect.poll(() => drawn(page)).toEqual([2, 2, 2])
    await expect(page.getByText('Vel. máxima')).toBeVisible()
    expect(osrm).toBe(0)
  })

  test('keeps the raw route and shows a quiet note when OSRM fails, with no error alerts', async ({ page }) => {
    await routePositions(page)
    await page.route('**/osrm/match/**', (route) => route.fulfill({ status: 500, body: 'boom' }))
    await page.goto(HISTORY)
    await expect(page.getByText(FAILED)).toBeVisible()
    await expect.poll(() => drawn(page)).toEqual([2, 2, 2])
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText('Vel. máxima')).toBeVisible()
  })

  test('says so when only some chunks could be matched', async ({ page }) => {
    await routePositions(page, 250)
    let calls = 0
    await page.route('**/osrm/match/**', (route) => {
      calls++
      if (calls === 2) return route.fulfill({ status: 500, body: 'boom' })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(osrmMatch(new URL(route.request().url()).pathname)) })
    })
    await page.goto(HISTORY)
    await expect(page.getByText('Ajustado parcialmente (2 de 3 tramos)')).toBeVisible()
    await expect(page.getByText(FAILED)).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('retries a 429 and then succeeds', async ({ page }) => {
    await routePositions(page)
    let calls = 0
    await page.route('**/osrm/match/**', (route) => {
      calls++
      if (calls === 1) return route.fulfill({ status: 429, body: 'slow down' })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(osrmMatch(new URL(route.request().url()).pathname, 0.0002)) })
    })
    await page.goto(HISTORY)
    await expect.poll(() => drawn(page)).toEqual([3, 3, 3])
    expect(calls).toBe(2)
    await expect(page.getByText(FAILED)).toHaveCount(0)
  })

  test('splits long routes into several requests of at most 100 points and shows the progress', async ({ page }) => {
    await routePositions(page, 250)
    const sizes: number[] = []
    await page.route('**/osrm/match/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname
      sizes.push(pathname.replace('/osrm/match/', '').split(';').length)
      await new Promise((r) => setTimeout(r, 300))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(osrmMatch(pathname)) })
    })
    await page.goto(HISTORY)
    await expect(page.getByText(/Ajustando… \d\/3/)).toBeVisible()
    await expect.poll(() => sizes.length).toBe(3)
    expect([...sizes].sort((a, b) => a - b)).toEqual([52, 100, 100])
    await expect(page.getByText(/Ajustando…/)).toHaveCount(0)
    await expect.poll(async () => (await drawn(page)).length).toBe(249)
  })

  test('remembers the preference after a reload', async ({ page }) => {
    await routePositions(page)
    await page.goto(HISTORY)
    await snapSwitch(page).click()
    await expect(snapSwitch(page)).toHaveAttribute('aria-checked', 'false')
    await page.reload()
    await expect(snapSwitch(page)).toHaveAttribute('aria-checked', 'false')
    await snapSwitch(page).click()
    await page.reload()
    await expect(snapSwitch(page)).toHaveAttribute('aria-checked', 'true')
  })
})
