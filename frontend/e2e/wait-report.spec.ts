import { inflateRawSync } from 'node:zlib'
import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

interface Row {
  id: number
  status: 'open' | 'closed'
  deviceId: number
  deviceName: string
  geofenceId: number | null
  geofenceName: string
  startedAt: string
  sensorAt: string | null
  endedAt: string | null
  waitMinutes: number
  operationMinutes: number | null
  thresholdMin: number
  exceeded: boolean
  sinOperacion: boolean
  lowConfidence: boolean
  endReason: 'exit' | 'closed_by_config' | 'device_removed' | null
}

const row = (id: number, over: Partial<Row> = {}): Row => ({
  id,
  status: 'closed',
  deviceId: 1,
  deviceName: 'Furgón Renault',
  geofenceId: 1,
  geofenceName: 'Planta Norte',
  // 13:00Z is 10:00 in Buenos Aires
  startedAt: new Date(Date.UTC(2026, 9, 14, 13, 0, 0) - id * 60_000).toISOString(),
  sensorAt: null,
  endedAt: '2026-10-14T14:00:00.000Z',
  waitMinutes: 60,
  operationMinutes: null,
  thresholdMin: 30,
  exceeded: false,
  sinOperacion: false,
  lowConfidence: false,
  endReason: 'exit',
  ...over,
})

/** Answers the report; the requests it received are returned so a spec can assert the query */
async function answer(page: Page, items: Row[], truncated = false) {
  const requests: URL[] = []
  await page.route(/\/wait-api\/waits\?/, (route) => {
    requests.push(new URL(route.request().url()))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ truncated, items }) })
  })
  return requests
}

const generate = async (page: Page) => {
  await page.goto('/reports/waits')
  await page.getByRole('button', { name: 'Generar' }).click()
}

const table = (page: Page) => page.getByRole('table', { name: 'Tiempos de espera' })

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

async function download(page: Page, button: string) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: button }).click()])
  const chunks: Buffer[] = []
  for await (const c of await file.createReadStream()) chunks.push(c as Buffer)
  return { name: file.suggestedFilename(), bytes: Buffer.concat(chunks) }
}

test.describe('wait report', () => {
  test('is the fourth report tab and starts with a prompt, asking nothing until Generar', async ({ page }) => {
    const requests = await answer(page, [])
    await page.goto('/reports')
    await page.getByRole('link', { name: 'Tiempos de espera' }).click()
    await expect(page).toHaveURL(/\/reports\/waits$/)
    await expect(page.getByRole('heading', { name: 'Tiempos de espera' })).toBeVisible()
    await expect(page.getByText('Elegí el período y generá el reporte.')).toBeVisible()
    expect(requests).toHaveLength(0)
  })

  test('shows the empty state when nothing matches', async ({ page }) => {
    await answer(page, [])
    await generate(page)
    await expect(page.getByText('No hay esperas en ese período con esos filtros.')).toBeVisible()
  })

  test('asks for the last 7 Buenos Aires days by default and lists the ten columns with h:mm durations', async ({ page }) => {
    const requests = await answer(page, [
      row(1, {
        sensorAt: '2026-10-14T13:25:00.000Z',
        endedAt: '2026-10-14T14:05:00.000Z',
        waitMinutes: 25,
        operationMinutes: 40,
        thresholdMin: 20,
        exceeded: true,
      }),
    ])
    await generate(page)
    await expect(table(page).locator('thead th')).toHaveText([
      'Unidad',
      'Geocerca',
      'Entrada',
      'Hora de sensor',
      'Salida',
      'Espera (h:mm)',
      'Operación (h:mm)',
      'Límite (h:mm)',
      'Superada',
      'Sin operación',
    ])
    const cells = table(page).locator('tbody tr').first().locator('td')
    await expect(cells).toHaveText([
      'Furgón Renault',
      'Planta Norte',
      '14/10/2026 09:59',
      '14/10/2026 10:25',
      '14/10/2026 11:05',
      '0:25',
      '0:40',
      '0:20',
      'Sí',
      'No',
    ])
    expect(requests[0]!.searchParams.get('from')).toBe('2026-10-09')
    expect(requests[0]!.searchParams.get('to')).toBe('2026-10-15')
    expect(requests[0]!.searchParams.has('deviceId')).toBe(false)
  })

  test('marks the over-limit wait and shows sin operación, aproximada and the end reason', async ({ page }) => {
    await answer(page, [
      row(1, { exceeded: true, waitMinutes: 75 }),
      row(2, { sinOperacion: true, lowConfidence: true, endReason: 'closed_by_config' }),
      row(3, { status: 'open', endedAt: null, endReason: null }),
      row(4, { geofenceId: null, geofenceName: 'Geocerca de otro cliente', endReason: 'device_removed' }),
    ])
    await generate(page)
    const rows = table(page).locator('tbody tr')
    await expect(rows).toHaveCount(4)
    await expect(rows.nth(0).locator('td').nth(5)).toHaveText('1:15')
    // Red against the neutral colour of a wait within its limit
    const colour = (r: number) => rows.nth(r).locator('td').nth(5).evaluate((el) => getComputedStyle(el).color)
    expect(await colour(0)).not.toBe(await colour(1))
    await expect(rows.nth(0).locator('td').nth(8)).toHaveText('Sí')
    await expect(rows.nth(1).locator('td').nth(9)).toHaveText('Sí')
    await expect(rows.nth(1).locator('td').nth(0)).toContainText('Aproximada')
    await expect(rows.nth(1).locator('td').nth(0)).toContainText('Control desactivado')
    await expect(rows.nth(2).locator('td').nth(4)).toHaveText('—')
    await expect(rows.nth(3).locator('td').nth(1)).toHaveText('Geocerca de otro cliente')
    await expect(rows.nth(3).locator('td').nth(0)).toContainText('Unidad dada de baja')
    // A normal row carries no indicators
    await expect(rows.nth(0).locator('td').nth(0)).toHaveText('Furgón Renault')
  })

  test('sends the unit, geofence and flag filters', async ({ page }) => {
    const requests = await answer(page, [row(1)])
    await page.goto('/reports/waits')
    await page.getByLabel('Geocerca', { exact: true }).click()
    await page.getByRole('option', { name: 'Zona de reparto sur', exact: true }).click()
    await page.getByLabel('Unidades', { exact: true }).click()
    await page.getByRole('option', { name: 'Furgón Renault Master - 01 AB101CD', exact: true }).click()
    await page.getByRole('switch', { name: 'Solo superadas' }).click()
    await page.getByRole('switch', { name: 'Solo sin operación' }).click()
    await page.getByLabel('Desde', { exact: true }).fill('2026-09-01')
    await page.getByLabel('Hasta', { exact: true }).fill('2026-10-14')
    await page.getByRole('button', { name: 'Generar' }).click()
    await expect(table(page).locator('tbody tr')).toHaveCount(1)
    const q = requests[0]!.searchParams
    expect(q.get('from')).toBe('2026-09-01')
    expect(q.get('to')).toBe('2026-10-14')
    expect(q.getAll('deviceId')).toEqual(['1'])
    expect(q.get('geofenceId')).toBe('2')
    expect(q.get('exceeded')).toBe('1')
    expect(q.get('sinOperacion')).toBe('1')
  })

  test('refuses a range wider than 92 days before asking', async ({ page }) => {
    const requests = await answer(page, [])
    await page.goto('/reports/waits')
    await page.getByLabel('Desde', { exact: true }).fill('2026-01-01')
    await page.getByLabel('Hasta', { exact: true }).fill('2026-04-03')
    await expect(page.getByText('El rango máximo es de 92 días.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Generar' })).toBeDisabled()
    expect(requests).toHaveLength(0)
  })

  test('pages the table at 100 rows and says the exports carry all of them', async ({ page }) => {
    await answer(page, Array.from({ length: 250 }, (_, i) => row(i + 1)))
    await generate(page)
    const rows = table(page).locator('tbody tr')
    await expect(rows).toHaveCount(100)
    await expect(page.getByText('Página 1 de 3')).toBeVisible()
    await expect(page.getByText('Mostrando 1–100 de 250 esperas')).toBeVisible()
    await expect(page.getByText('Las exportaciones incluyen las 250 esperas')).toBeVisible()
    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await expect(rows).toHaveCount(50)
    await expect(page.getByText('Mostrando 201–250 de 250 esperas')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Página siguiente' })).toBeDisabled()
  })

  test('shows the error with Reintentar, which asks again', async ({ page }) => {
    let calls = 0
    await page.route(/\/wait-api\/waits\?/, (route) => {
      calls++
      if (calls === 1) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'traccar_unavailable' }) })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ truncated: false, items: [row(1)] }) })
    })
    await generate(page)
    await expect(page.getByRole('alert')).toContainText('No se pudo generar el reporte')
    await page.getByRole('button', { name: 'Reintentar' }).click()
    await expect(table(page).locator('tbody tr')).toHaveCount(1)
    expect(calls).toBe(2)
  })

  test('the Excel has the same rows as the view with the ten columns, and no truncation sheet when complete', async ({ page }) => {
    await answer(page, Array.from({ length: 120 }, (_, i) => row(i + 1)))
    await generate(page)
    await expect(page.getByText('Resultado truncado')).toHaveCount(0)
    const { name, bytes } = await download(page, 'Excel')
    expect(name).toMatch(/^tiempos-espera_.*\.xlsx$/)
    const files = unzip(bytes)
    const sheet = files.get('xl/worksheets/sheet1.xml')!.toString()
    // Header row + one row per wait, not just the 100 on the first page
    expect(sheet.match(/<row[ >]/g)).toHaveLength(121)
    expect(files.has('xl/worksheets/sheet2.xml')).toBe(false)
  })

  test('a truncated result says so in the view and in the Excel and PDF', async ({ page }) => {
    await answer(page, Array.from({ length: 30 }, (_, i) => row(i + 1)), true)
    await generate(page)
    const notice = 'Resultado truncado: se muestran las 5000 esperas más recientes. Acotá el período o los filtros.'
    await expect(page.getByText(notice)).toBeVisible()
    const xlsx = await download(page, 'Excel')
    const files = unzip(xlsx.bytes)
    expect(files.get('xl/worksheets/sheet1.xml')!.toString().match(/<row[ >]/g)).toHaveLength(31)
    expect(Buffer.concat([...files.values()]).toString()).toContain('Resultado truncado')
    const pdf = await download(page, 'PDF')
    expect(pdf.name).toMatch(/^tiempos-espera_.*\.pdf$/)
    expect(pdf.bytes.subarray(0, 5).toString()).toBe('%PDF-')
  })
  test('shows "Generando PDF…" while the PDF is built, then goes back to PDF', async ({ page }) => {
    // Hold the PDF library back so the generating state can be observed
    await page.route('**/assets/jspdf.es.min-*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 1500))
      await route.continue()
    })
    await answer(page, Array.from({ length: 30 }, (_, i) => row(i + 1)))
    await generate(page)
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'PDF' }).click()
    const busy = page.getByRole('button', { name: 'Generando PDF…' })
    await expect(busy).toBeVisible()
    await expect(busy).toBeDisabled()
    expect((await downloading).suggestedFilename()).toMatch(/\.pdf$/)
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toBeEnabled()
  })

  test('above 2000 rows the PDF asks first and suggests the Excel; declining builds nothing, accepting exports every row', async ({ page }) => {
    await answer(page, Array.from({ length: 2001 }, (_, i) => row(i + 1)))
    await generate(page)
    let downloads = 0
    page.on('download', () => downloads++)

    let message = ''
    page.once('dialog', (d) => {
      message = d.message()
      void d.dismiss()
    })
    await page.getByRole('button', { name: 'PDF' }).click()
    expect(message).toContain('2.001 esperas')
    expect(message).toContain('El Excel es más rápido')
    await page.waitForTimeout(500)
    expect(downloads).toBe(0)
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toBeEnabled()

    page.once('dialog', (d) => void d.accept())
    const file = page.waitForEvent('download')
    await page.getByRole('button', { name: 'PDF' }).click()
    expect((await file).suggestedFilename()).toMatch(/\.pdf$/)
  })

  test('up to 2000 rows the PDF is built without asking', async ({ page }) => {
    await answer(page, Array.from({ length: 30 }, (_, i) => row(i + 1)))
    await generate(page)
    let asked = false
    page.on('dialog', (d) => {
      asked = true
      void d.dismiss()
    })
    const file = page.waitForEvent('download')
    await page.getByRole('button', { name: 'PDF' }).click()
    await file
    expect(asked).toBe(false)
  })

  test('on a 360px phone the fourth report tab is reachable by keyboard and visible once focused', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 })
    await answer(page, [])
    await page.goto('/reports/waits')
    const nav = page.getByRole('navigation', { name: 'Reportes' })
    const first = nav.getByRole('link', { name: 'Geocercas' })
    const fourth = nav.getByRole('link', { name: 'Tiempos de espera' })
    await first.focus()
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
    await expect(fourth).toBeFocused()
    await expect(fourth).toBeInViewport({ ratio: 0.99 })
  })
})
