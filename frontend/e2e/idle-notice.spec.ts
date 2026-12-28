import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

const LAST = Date.UTC(2026, 9, 15, 17, 59)

/** Teltonika con el motor en marcha: `motion` queda en true aunque la velocidad sea 0 */
const position = (minutesBefore: number, speed = 0) => ({
  id: 7000 - minutesBefore,
  protocol: 'teltonika',
  deviceId: 1,
  fixTime: new Date(LAST - minutesBefore * 60_000).toISOString(),
  serverTime: new Date(LAST).toISOString(),
  latitude: -34.6,
  longitude: -58.4,
  speed,
  course: 0,
  altitude: 0,
  valid: true,
  address: null,
  attributes: { ignition: true, motion: true },
})

async function open(page: Page, idleMinutes: number, lastSpeed = 0) {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  const route = [position(idleMinutes + 1, 20), ...Array.from({ length: idleMinutes + 1 }, (_, i) => position(idleMinutes - i))]
  await page.route('**/api/positions', (r) => r.fulfill(json([position(0, lastSpeed)])))
  await page.route('**/api/positions?*', (r) => r.fulfill(json(route)))
  await page.route(/\/api\/groups(\?|$)/, (r) => r.fulfill(json([{ id: 2, name: 'Grupo con control', groupId: 0, attributes: { ralentiMinutos: 10 } }])))
  await page.goto('/units/1')
}

test.describe('idle notice', () => {
  test('shows how long the unit has been idling, apart from the age of the data', async ({ page }) => {
    await open(page, 4)
    await expect(page.getByText('Ralentí activado · hace 4 min')).toBeVisible()
    await expect(page.getByText('Último dato hace 1 min').first()).toBeVisible()
    await expect(page.getByText(/Superó el límite/)).toHaveCount(0)
  })

  test('warns when the group limit is exceeded', async ({ page }) => {
    await open(page, 12)
    await expect(page.getByText('Ralentí activado · hace 12 min')).toBeVisible()
    await expect(page.getByText('Superó el límite de 10 min del grupo')).toBeVisible()
  })

  test('is not shown while the unit moves', async ({ page }) => {
    await open(page, 4, 20)
    await expect(page.getByText('En movimiento').first()).toBeVisible()
    await expect(page.getByText(/Ralentí activado/)).toHaveCount(0)
  })
})
