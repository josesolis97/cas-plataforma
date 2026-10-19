import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

// These tests set their own viewport, so they only need to run once: in the project flagged
// `runsOnce` in playwright.config.ts.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})

const GROUP = 'Grupo Distribución urbana'

/** Generates the report for a group over the default period (fixed clock: 8 to 15 Oct 2026) */
async function generate(page: Page) {
  await page.goto('/reports')
  await page.locator('#r-group').click()
  await page.getByRole('option', { name: GROUP, exact: true }).click()
  const request = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/reports/events')
  await page.getByRole('button', { name: 'Generar' }).click()
  return request
}

const rows = (page: Page) =>
  page
    .locator('section table tbody tr')
    .evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim() ?? '')))

test.describe('geofence report', () => {
  test.use({ viewport: { width: 1366, height: 768 } })

  test('asks the server once for the whole group', async ({ page }) => {
    const request = new URL((await generate(page)).url())
    expect(request.searchParams.getAll('groupId')).toEqual(['2'])
    expect(request.searchParams.has('deviceId')).toBe(false)
    expect(request.searchParams.getAll('type')).toEqual(['geofenceEnter', 'geofenceExit'])
  })

  test('shows the chronological table by default, sorted by entry time', async ({ page }) => {
    await generate(page)
    await expect(page.getByRole('button', { name: 'Cronológico' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('section table thead th')).toHaveText(['Unidad', 'Geocerca', 'Entrada', 'Salida', 'Duración'])
    const depot = 'Depósito central - Parque Industrial Pilar'
    const south = 'Zona de reparto sur'
    await expect
      .poll(() => rows(page))
      .toEqual([
        // Started before the period: the time is a lower bound
        ['Camioneta Toyota Hilux SRV - 02 AB102CD', depot, 'Antes del período', '08/10/2026 02:00:00', '≥ 2 h 0 min'],
        ['Furgón Renault Master - 01 AB101CD', depot, '13/10/2026 09:00:00', '13/10/2026 09:45:00', '45 min'],
        ['Camioneta Toyota Hilux SRV - 02 AB102CD', south, '14/10/2026 10:00:00', '14/10/2026 12:30:00', '2 h 30 min'],
        ['Furgón Renault Master - 01 AB101CD', south, '14/10/2026 13:00:00', '14/10/2026 13:20:00', '20 min'],
        // No end time: still inside, counted up to the end of the period
        ['Utilitario Fiat Fiorino - 03 AB103CD', depot, '15/10/2026 11:00:00', 'Sigue adentro', '≥ 4 h 0 min'],
      ])
  })

  test('hides the edge stays with "Solo visitas completas", leaving what the server reports', async ({ page }) => {
    await generate(page)
    await expect(page.locator('section table tbody tr')).toHaveCount(5)
    await page.getByRole('switch', { name: 'Solo visitas completas' }).click()
    const depot = 'Depósito central - Parque Industrial Pilar'
    const south = 'Zona de reparto sur'
    await expect
      .poll(() => rows(page))
      .toEqual([
        ['Furgón Renault Master - 01 AB101CD', depot, '13/10/2026 09:00:00', '13/10/2026 09:45:00', '45 min'],
        ['Camioneta Toyota Hilux SRV - 02 AB102CD', south, '14/10/2026 10:00:00', '14/10/2026 12:30:00', '2 h 30 min'],
        ['Furgón Renault Master - 01 AB101CD', south, '14/10/2026 13:00:00', '14/10/2026 13:20:00', '20 min'],
      ])
    // The export follows the toggle
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV' }).click()])
    const stream = await download.createReadStream()
    let text = ''
    for await (const chunk of stream) text += chunk
    expect(text.replace(/^\uFEFF/, '').split('\r\n')).toHaveLength(4)
  })

  test('downloads the CSV with the table columns', async ({ page }) => {
    await generate(page)
    await expect(page.locator('section table tbody tr')).toHaveCount(5)
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV' }).click()])
    expect(download.suggestedFilename()).toBe('geocercas_Grupo_Distribución_urbana_todas_20261008-20261015.csv')
    const stream = await download.createReadStream()
    let text = ''
    for await (const chunk of stream) text += chunk
    const lines = text.replace(/^﻿/, '').split('\r\n')
    expect(lines[0]).toBe('Unidad;Geocerca;Entrada;Salida;Duración')
    expect(lines).toHaveLength(6)
    expect(lines[1]).toBe('Camioneta Toyota Hilux SRV - 02 AB102CD;Depósito central - Parque Industrial Pilar;Antes del período;08/10/2026 02:00:00;≥ 2 h 0 min')
    expect(lines[5]).toBe('Utilitario Fiat Fiorino - 03 AB103CD;Depósito central - Parque Industrial Pilar;15/10/2026 11:00:00;Sigue adentro;≥ 4 h 0 min')
    expect(lines[2]).toBe(
      'Furgón Renault Master - 01 AB101CD;Depósito central - Parque Industrial Pilar;13/10/2026 09:00:00;13/10/2026 09:45:00;45 min',
    )
  })

  const stat = (page: Page, label: string) =>
    page
      .locator('div.eyebrow')
      .filter({ hasText: new RegExp(`^${label.replace(/[()]/g, (c) => `\\${c}`)}$`) })
      .locator('xpath=following-sibling::div[contains(@class,"data")]')
  const unitBlock = (page: Page, name: string) => page.locator('details', { hasText: name })
  const readDownload = async (page: Page, button: string) => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: button }).click()])
    const stream = await download.createReadStream()
    let text = ''
    for await (const chunk of stream) text += chunk
    return { name: download.suggestedFilename(), text }
  }

  test('Resumen shows the real numbers, with and without "Solo visitas completas"', async ({ page }) => {
    await generate(page)
    await page.getByRole('button', { name: 'Resumen' }).click()
    // 5 stays, 3 units; inside time is the per-unit union: 65 + 270 + 240 min, a lower bound
    await expect(stat(page, 'Visitas')).toHaveText('5')
    await expect(stat(page, 'Unidades')).toHaveText('3')
    await expect(stat(page, 'Adentro (sin solapar)')).toHaveText('≥ 9 h 35 min')
    const csv = await readDownload(page, 'CSV')
    expect(csv.name).toBe('geocercas-resumen_Grupo_Distribución_urbana_todas_20261008-20261015.csv')
    expect(csv.text.replace(/^\uFEFF/, '').split('\r\n')).toEqual([
      'Geocerca;Visitas;Unidades;Tiempo adentro',
      'Depósito central - Parque Industrial Pilar;3;3;≥ 6 h 45 min',
      'Zona de reparto sur;2;2;2 h 50 min',
    ])

    await page.getByRole('switch', { name: 'Solo visitas completas' }).click()
    await expect(stat(page, 'Visitas')).toHaveText('3')
    await expect(stat(page, 'Unidades')).toHaveText('2')
    await expect(stat(page, 'Adentro (sin solapar)')).toHaveText('3 h 35 min')
  })

  test('Por unidad shows the real entries, inside time and gap, with the gap unchanged by the toggle', async ({ page }) => {
    await generate(page)
    await page.getByRole('button', { name: 'Por unidad' }).click()
    const furgon = unitBlock(page, 'Furgón Renault Master - 01')
    const hilux = unitBlock(page, 'Camioneta Toyota Hilux SRV - 02')
    await expect(furgon.locator('summary')).toContainText('2 entradas · adentro 1 h 5 min · entre geocercas 27 h 15 min')
    // The stay that began before the period is not an entry, and its time is clipped to the period
    await expect(hilux.locator('summary')).toContainText('1 entrada · adentro 4 h 30 min · entre geocercas 152 h 0 min')

    // The gap is measured on the full timeline: the Hilux visit follows the stay that began before the period
    const hiluxGap = hilux.locator('tbody tr').last().locator('td').last()
    await expect(hiluxGap).toHaveText('152 h 0 min')
    await expect(hilux.getByRole('columnheader', { name: 'Entre geocercas' })).toHaveAttribute('title', /Incluye paradas fuera de geocercas/)

    await page.getByRole('switch', { name: 'Solo visitas completas' }).click()
    await expect(hiluxGap).toHaveText('152 h 0 min')
    await expect(furgon.locator('summary')).toContainText('2 entradas · adentro 1 h 5 min · entre geocercas 27 h 15 min')
    await expect(hilux.locator('summary')).toContainText('1 entrada · adentro 2 h 30 min · entre geocercas 152 h 0 min')
  })

  test('Resumen and Por unidad share the minimum duration', async ({ page }) => {
    await generate(page)
    await page.getByRole('button', { name: 'Resumen' }).click()
    await expect(stat(page, 'Visitas')).toHaveText('5')
    await page.getByLabel('Duración mínima').selectOption({ label: '5 min' })
    // The 20 min and 45 min visits stay; only complete visits shorter than 5 min would go
    await expect(stat(page, 'Visitas')).toHaveText('5')
    await page.getByLabel('Duración mínima').selectOption({ label: '10 min' })
    await expect(stat(page, 'Visitas')).toHaveText('5')
    await page.getByRole('button', { name: 'Por unidad' }).click()
    await expect(page.getByLabel('Duración mínima')).toHaveValue('600000')
    await expect(page.locator('details')).toHaveCount(3)
  })
})

test.describe('geofence report responsive', () => {
  test.use({ viewport: { width: 360, height: 640 } })

  test('scrolls the table inside its container, not the page', async ({ page }) => {
    await generate(page)
    await expect(page.locator('section table tbody tr')).toHaveCount(5)
    const m = await page.evaluate(() => {
      const wrap = document.querySelector('section table')!.parentElement!
      return {
        page: document.documentElement.scrollWidth,
        inner: window.innerWidth,
        wrapScroll: wrap.scrollWidth,
        wrapClient: wrap.clientWidth,
      }
    })
    expect(m.page).toBeLessThanOrEqual(m.inner)
    expect(m.wrapScroll).toBeGreaterThan(m.wrapClient)
  })

  test('has no horizontal page overflow in any view, at the four target widths', async ({ page }) => {
    await generate(page)
    for (const [width, height] of [[360, 640], [768, 1024], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height })
      for (const view of ['Cronológico', 'Por unidad', 'Resumen']) {
        await page.getByRole('button', { name: view }).click()
        const { scrollWidth, innerWidth } = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }))
        expect(scrollWidth, `${view} at ${width}`).toBeLessThanOrEqual(innerWidth)
      }
    }
  })
})
