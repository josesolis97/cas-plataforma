import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

const UNIT = 'Furgón Renault Master - 01 AB101CD'

/** Traccar position for the route report; `temp` undefined leaves the attribute out */
const position = (i: number, temp?: number, distinctPlace = false) => ({
  id: 5000 + i,
  protocol: 'teltonika',
  deviceId: 1,
  fixTime: new Date(Date.UTC(2026, 9, 15, 10, 0, 0) + i * 1000).toISOString(),
  serverTime: '2026-10-15T10:00:00.000Z',
  latitude: distinctPlace ? -34.6 - i * 0.001 : -34.6,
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

/** Entries of a zip (an .xlsx) by name, read from the central directory */
function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let p = buf.readUInt32LE(eocd + 16)
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString()
    const data = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const raw = buf.subarray(data, data + size)
    out.set(name, method === 8 ? inflateRawSync(raw) : raw)
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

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

  test('replaces the coordinates with the geocoded address, one lookup per distinct place', async ({ page }) => {
    const lookups: string[] = []
    await page.route('**/nominatim/reverse*', (route) => {
      const q = new URL(route.request().url()).searchParams
      lookups.push(`${q.get('lat')},${q.get('lon')}`)
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ address: { road: 'Calle Falsa', house_number: '123', city: 'Buenos Aires' } }),
      })
    })
    // position(0) has an address from Traccar; the other three share one place
    await answer(page, [position(0, 2), position(1, 3), position(2, 4), position(3, 5)])
    await generate(page)
    const rows = page.getByRole('table', { name: `Recorrido de ${UNIT}` }).locator('tbody tr')
    await expect(rows.nth(0)).toContainText('Av. Del Libertador 6562')
    for (const i of [1, 2, 3]) {
      await expect(rows.nth(i)).toContainText('Calle Falsa 123, Buenos Aires')
      await expect(rows.nth(i)).not.toContainText('-34.600000')
    }
    expect(lookups).toEqual(['-34.6000,-58.4000'])
  })

  test('keeps the coordinates when the lookup fails', async ({ page }) => {
    await page.route('**/nominatim/reverse*', (route) => route.fulfill({ status: 500, body: 'no' }))
    await answer(page, [position(1, 3)])
    await generate(page)
    await expect(page.getByRole('table', { name: `Recorrido de ${UNIT}` }).locator('tbody tr').first()).toContainText('-34.600000, -58.400000')
  })

  test('pages the table at 100 rows with controls', async ({ page }) => {
    await answer(page, Array.from({ length: 250 }, (_, i) => position(i, 5)))
    await generate(page)
    const rows = page.getByRole('table', { name: `Recorrido de ${UNIT}` }).locator('tbody tr')
    const prev = page.getByRole('button', { name: 'Página anterior' })
    const next = page.getByRole('button', { name: 'Página siguiente' })
    await expect(rows).toHaveCount(100)
    await expect(page.getByText('Página 1 de 3')).toBeVisible()
    await expect(page.getByText('Mostrando 1–100 de 250 posiciones')).toBeVisible()
    await expect(prev).toBeDisabled()
    await next.click()
    await expect(page.getByText('Página 2 de 3')).toBeVisible()
    await expect(page.getByText('Mostrando 101–200 de 250 posiciones')).toBeVisible()
    await expect(rows).toHaveCount(100)
    await expect(prev).toBeEnabled()
    await next.click()
    await expect(rows).toHaveCount(50)
    await expect(page.getByText('Mostrando 201–250 de 250 posiciones')).toBeVisible()
    await expect(next).toBeDisabled()
  })

  test('goes back to page 1 when a new report loads', async ({ page }) => {
    await answer(page, Array.from({ length: 250 }, (_, i) => position(i, 5)))
    await generate(page)
    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await expect(page.getByText('Página 2 de 3')).toBeVisible()
    await answer(page, Array.from({ length: 130 }, (_, i) => position(i, 6)))
    await page.getByRole('button', { name: 'Generar' }).click()
    await expect(page.getByText('Página 1 de 2')).toBeVisible()
    await expect(page.getByText('Mostrando 1–100 de 130 posiciones')).toBeVisible()
  })

  test('shows no pagination controls with 100 rows or fewer', async ({ page }) => {
    await answer(page, Array.from({ length: 100 }, (_, i) => position(i, 5)))
    await generate(page)
    await expect(page.getByRole('table', { name: `Recorrido de ${UNIT}` }).locator('tbody tr')).toHaveCount(100)
    await expect(page.getByRole('button', { name: 'Página siguiente' })).toHaveCount(0)
    await expect(page.getByText(/Página \d+ de/)).toHaveCount(0)
  })

  test('goes back to page 1 when the report is regenerated with identical data', async ({ page }) => {
    await answer(page, Array.from({ length: 250 }, (_, i) => position(i, 5)))
    await generate(page)
    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await expect(page.getByText('Página 2 de 3')).toBeVisible()
    const again = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/reports/route')
    await page.getByRole('button', { name: 'Generar' }).click()
    await again
    await expect(page.getByText('Página 1 de 3')).toBeVisible()
  })

  test('geocodes only the rows of the visible page', async ({ page }) => {
    const lookups: number[] = []
    await page.route('**/nominatim/reverse*', (route) => {
      const lat = Number(new URL(route.request().url()).searchParams.get('lat'))
      lookups.push(Math.round((-34.6 - lat) / 0.001))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ address: { road: 'Calle', house_number: '1' } }) })
    })
    await answer(page, Array.from({ length: 250 }, (_, i) => position(i, 5, true)))
    await generate(page)
    // Rows 1..99 need a lookup (row 0 has its address from Traccar); wait for the first ones
    await expect.poll(() => lookups.length).toBeGreaterThanOrEqual(4)
    expect(lookups.every((i) => i >= 1 && i < 100)).toBe(true)

    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await expect.poll(() => lookups.some((i) => i >= 100)).toBe(true)
    // Page-1 requests that were already on the wire may still land; after that only page 2 is asked for
    const settled = lookups.length
    await expect.poll(() => lookups.length).toBeGreaterThanOrEqual(settled + 4)
    expect(lookups.slice(settled).every((i) => i >= 100 && i < 200)).toBe(true)
    // Nothing is asked twice
    expect(new Set(lookups).size).toBe(lookups.length)
  })

  test('says the exports carry every position and the Excel really has all of them', async ({ page }) => {
    await page.route('**/nominatim/reverse*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ address: { road: 'Calle', house_number: '1' } }) }),
    )
    await answer(page, Array.from({ length: 250 }, (_, i) => position(i, 5)))
    await generate(page)
    await expect(page.getByText('Las exportaciones incluyen las 250 posiciones')).toBeVisible()
    await expect(page.getByRole('table', { name: `Recorrido de ${UNIT}` }).locator('tbody tr')).toHaveCount(100)

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel' }).click()])
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/)
    const stream = await download.createReadStream()
    const chunks: Buffer[] = []
    for await (const c of stream) chunks.push(c as Buffer)
    const files = unzip(Buffer.concat(chunks))
    const sheet = files.get('xl/worksheets/sheet1.xml')!.toString()
    // Header row + one row per position
    expect(sheet.match(/<row[ >]/g)).toHaveLength(251)
  })
})
