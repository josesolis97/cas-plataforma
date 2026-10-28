import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

const UNIT = 'Furgón Renault Master - 01 AB101CD'

/** Traccar position for the route report; `temp` undefined leaves the attribute out */
const position = (i: number, temp?: number) => ({
  id: 5000 + i,
  protocol: 'teltonika',
  deviceId: 1,
  fixTime: new Date(Date.UTC(2026, 9, 15, 10, 0, 0) + i * 1000).toISOString(),
  serverTime: '2026-10-15T10:00:00.000Z',
  latitude: -34.6,
  longitude: -58.4,
  speed: 10,
  course: 0,
  altitude: 0,
  valid: true,
  address: i === 0 ? 'Av. Del Libertador 6562' : null,
  attributes: { ignition: true, ...(temp === undefined ? {} : { temp1: temp }) },
})

const answer = (page: Page, body: unknown, status = 200) =>
  page.route('**/api/reports/route*', (route) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }),
  )

async function generate(page: Page) {
  await page.goto('/reports/route')
  await page.locator('#r-target').click()
  await page.getByRole('option', { name: UNIT, exact: true }).click()
  await page.getByRole('button', { name: 'Generar' }).click()
}

test.describe('route report', () => {
  test('shows the rows and the temperature summary, asking the report endpoint', async ({ page }) => {
    await answer(page, [position(0, 2), position(1, 4), position(2), position(3, 6)])
    const request = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/reports/route')
    await generate(page)
    expect(new URL((await request).url()).searchParams.get('deviceId')).toBe('1')

    const table = page.getByRole('table', { name: `Recorrido de ${UNIT}` })
    await expect(table.locator('tbody tr')).toHaveCount(4)
    await expect(page.getByText('Temp. mín').locator('..')).toContainText('2,0 °C')
    await expect(page.getByText('Temp. máx').locator('..')).toContainText('6,0 °C')
    await expect(page.getByText('Temp. promedio').locator('..')).toContainText('4,0 °C')
    await expect(table.locator('tbody tr').nth(2)).toContainText('Sin lectura')
    await expect(table.locator('tbody tr').first()).toContainText('Av. Del Libertador 6562')
  })

  test('reads as a plain route report when the unit has no temperature sensor', async ({ page }) => {
    await answer(page, [position(0), position(1)])
    await generate(page)
    const table = page.getByRole('table', { name: `Recorrido de ${UNIT}` })
    await expect(table.locator('tbody tr')).toHaveCount(2)
    await expect(table.locator('thead th')).toHaveText(['Fecha/hora', 'Velocidad (km/h)', 'Encendido', 'Dirección', 'Evento'])
    await expect(page.getByText('Temp. mín')).toHaveCount(0)
    await expect(page.getByText('Temp. promedio')).toHaveCount(0)
    await expect(page.getByRole('status')).toHaveCount(0)
  })

  test('warns when the sensor is configured but silent, keeping the column', async ({ page }) => {
    await page.route('**/api/devices', async (route) => {
      const devices = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 'devices.json'), 'utf8')) as {
        id: number
        attributes?: Record<string, unknown>
      }[]
      const body = devices.map((d) => (d.id === 1 ? { ...d, attributes: { ...d.attributes, 'gauge.temp.source': 'temp1' } } : d))
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await answer(page, [position(0), position(1)])
    await generate(page)
    const table = page.getByRole('table', { name: `Recorrido de ${UNIT}` })
    await expect(table.locator('thead th')).toContainText(['Fecha/hora', 'Velocidad (km/h)', 'Temperatura (°C)'])
    await expect(table.locator('tbody tr').first()).toContainText('Sin lectura')
    await expect(page.getByRole('status')).toHaveText('El sensor de temperatura no reportó lecturas en este período.')
  })

  test('shows the error with Reintentar, which asks again', async ({ page }) => {
    // The app retries a failed query twice before showing the error, so the first 3 calls fail
    let calls = 0
    await page.route('**/api/reports/route*', (route) => {
      calls++
      if (calls <= 3) return route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([position(0, 3)]) })
    })
    await generate(page)
    await expect(page.getByText('No se pudo generar el reporte')).toBeVisible()
    await page.getByRole('button', { name: 'Reintentar' }).click()
    await expect(page.getByRole('table', { name: `Recorrido de ${UNIT}` }).locator('tbody tr')).toHaveCount(1)
    expect(calls).toBe(4)
  })

  test('draws at most 1000 rows and says the exports carry all of them', async ({ page }) => {
    await answer(page, Array.from({ length: 1200 }, (_, i) => position(i, 5)))
    await generate(page)
    await expect(page.getByRole('table', { name: `Recorrido de ${UNIT}` }).locator('tbody tr')).toHaveCount(1000)
    await expect(page.getByText('Se muestran las primeras 1.000 de 1.200 posiciones')).toBeVisible()
  })
})
