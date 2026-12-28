import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

const episode = (deviceId: number, day: number, hour: number, minutes: number) => {
  const start = Date.UTC(2026, 9, day, hour + 3)
  return {
    deviceId,
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(start + minutes * 60_000).toISOString(),
    durationMs: minutes * 60_000,
    lat: -34.6 - minutes / 1000,
    lng: -58.4,
    date: `2026-10-${day}`,
  }
}

async function mock(page: Page) {
  await page.route(/\/api\/groups(\?|$)/, (r) => r.fulfill(json([{ id: 2, name: 'Grupo con control', groupId: 0, attributes: { ralentiMinutos: 10 } }])))
  const episodes = [episode(1, 14, 9, 45), episode(1, 14, 15, 12), episode(6, 14, 10, 80), episode(1, 13, 8, 20), episode(1, 13, 12, 3)]
  await page.route('**/odometer-api/idle?*', (r) => {
    const ids = new URL(r.request().url()).searchParams.get('deviceIds')!.split(',').map(Number)
    return r.fulfill(
      json({
        devices: ids.map((id) => ({ id, name: `U${id}`, processedDays: 7 })),
        episodes: episodes.filter((e) => ids.includes(e.deviceId)),
        closedDays: 7,
        lastClosedDate: '2026-10-14',
      }),
    )
  })
  await page.route('**/odometer-api/idle/today/1', (r) => r.fulfill(json({ deviceId: 1, date: '2026-10-15', episodes: [{ durationMs: 25 * 60_000 }, { durationMs: 5 * 60_000 }] })))
}

const COORDS = /-?\d{2}\.\d{4,}/

test.describe('idle report', () => {
  test('lists episodes and days with the address, never coordinates', async ({ page }) => {
    await mock(page)
    await page.goto('/reports/idle')
    await page.getByRole('button', { name: 'Generar' }).click()
    await expect(page.getByRole('columnheader', { name: 'Dirección' })).toBeVisible()
    await expect(page.getByRole('link', { name: /Libertador 6562/ })).toHaveCount(4)
    await expect(page.getByText('09:00 a 09:45')).toBeVisible()
    expect(await page.locator('table').innerText()).not.toMatch(COORDS)

    await page.getByRole('button', { name: 'Por día', exact: true }).click()
    await expect(page.getByRole('columnheader', { name: 'Dirección del más largo' })).toBeVisible()
    const row = page.getByRole('row', { name: /Mié 14\/10.*01 AB101CD/ })
    await expect(row).toContainText('57 min')
    await expect(row).toContainText('45 min')
    await expect(row).toContainText('Libertador 6562')
    expect(await page.locator('table').innerText()).not.toMatch(COORDS)

    await page.getByRole('button', { name: 'Resumen', exact: true }).click()
    await expect(page.getByRole('columnheader', { name: '14/10' })).toBeVisible()
  })
})

test.describe('idle in the odometer card', () => {
  test('shows time and count of today and the last 7 days', async ({ page }) => {
    await mock(page)
    await page.goto('/units/1')
    await expect(page.getByText('Ralentí · motor encendido sin moverse')).toBeVisible()
    await expect(page.getByText('2 veces · 1 de 10 min o más')).toBeVisible()
    await expect(page.getByText('6 veces · 4 de 10 min o más')).toBeVisible()
    await expect(page.getByText('1 h 50 min')).toBeVisible()
  })

  test('is not shown for units without the idle control', async ({ page }) => {
    await page.goto('/units/1')
    await expect(page.getByText('Odómetro total')).toBeVisible()
    await expect(page.getByText('Ralentí · motor encendido sin moverse')).toHaveCount(0)
  })
})
