import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

const URL = `/history?unit=1&from=${encodeURIComponent('2026-10-15T08:00')}&to=${encodeURIComponent('2026-10-15T15:00')}`

const position = (i: number, temp?: number) => ({
  id: 7000 + i,
  protocol: 'teltonika',
  deviceId: 1,
  fixTime: new Date(Date.UTC(2026, 9, 15, 12, 0, 0) + i * 60_000).toISOString(),
  serverTime: '2026-10-15T12:00:00.000Z',
  latitude: -34.6 + i * 0.001,
  longitude: -58.4,
  speed: 10,
  course: 0,
  altitude: 0,
  valid: true,
  address: null,
  attributes: { ignition: true, ...(temp === undefined ? {} : { temp1: temp }) },
})

const answer = (page: Page, body: unknown[]) =>
  page.route('**/api/positions?*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }))

test.describe('history temperature', () => {
  test('shows the temperature in the detail, the summary and the chart when the unit has a sensor', async ({ page }) => {
    await answer(page, [position(0, 4.2), position(1, 6), position(2), position(3, 2)])
    await page.goto(URL)
    await expect(page.getByText('Temp. mín · máx')).toBeVisible()
    await expect(page.getByText('2,0 · 6,0')).toBeVisible()
    await expect(page.getByText('Temp. promedio')).toBeVisible()
    await expect(page.getByText('4,2 °C').first()).toBeVisible()

    await page.getByRole('button', { name: 'Temperatura', exact: true }).click()
    await expect(page.getByRole('img', { name: 'Perfil de temperatura del recorrido' })).toBeVisible()
    // Seek to the position with no reading
    await page.getByRole('slider', { name: 'Posición de la reproducción' }).fill('2')
    await expect(page.getByText('Sin lectura')).toBeVisible()
  })

  test('shows nothing about temperature when the unit has no sensor', async ({ page }) => {
    await answer(page, [position(0), position(1)])
    await page.goto(URL)
    await expect(page.getByText('Vel. máxima')).toBeVisible()
    await expect(page.getByText(/temp/i)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Temperatura' })).toHaveCount(0)
  })
})
