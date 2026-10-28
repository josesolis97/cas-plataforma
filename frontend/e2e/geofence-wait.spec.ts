import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

// These tests set their own viewport, so they only need to run once: in the project flagged `runsOnce`.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})
test.use({ viewport: { width: 1366, height: 768 } })

interface Sent {
  traccar: unknown[]
  wait: unknown[]
}

const geofences = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 'geofences.json'), 'utf8')) as { id: number }[]
const reply = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Traccar geofence reads/writes and the wait-api PUT; records what was sent. `waitStatus` is read per request. */
async function record(page: Page, waitStatus: () => number = () => 200): Promise<Sent> {
  const sent: Sent = { traccar: [], wait: [] }
  await page.route('**/api/geofences/*', async (route) => {
    const id = Number(new URL(route.request().url()).pathname.split('/').pop())
    const current = geofences.find((g) => g.id === id)
    if (route.request().method() === 'PUT') {
      sent.traccar.push(route.request().postDataJSON())
      return route.fulfill(reply(200, { ...current, ...route.request().postDataJSON() }))
    }
    return route.fulfill(reply(200, current))
  })
  await page.route('**/wait-api/geofences/*', async (route) => {
    sent.wait.push(route.request().postDataJSON())
    const status = waitStatus()
    return route.fulfill(status === 200 ? reply(200, { ok: true }) : reply(status, { error: 'traccar_unavailable' }))
  })
  return sent
}

async function openGeofences(page: Page) {
  await page.goto('/')
  await page.getByTestId('live-list').getByRole('button', { name: /^Geocercas/ }).click()
}

const edit = async (page: Page, name: string) => {
  await page.getByRole('listitem').filter({ hasText: name }).getByTitle('Editar').click()
}
const toggle = (page: Page) => page.getByRole('switch', { name: 'Controlar tiempo de espera' })
const max = (page: Page) => page.getByLabel('Máximo (min)')

test.describe('editor', () => {
  test.use({ role: 'user' })

  test('the toggle is off by default and the threshold is disabled until it is on', async ({ page }) => {
    await record(page)
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await expect(toggle(page)).toHaveAttribute('aria-checked', 'false')
    await expect(max(page)).toBeDisabled()
    await toggle(page).click()
    await expect(max(page)).toBeEnabled()
  })

  test('saves the geofence in Traccar first, then the config in the wait service', async ({ page }) => {
    const sent = await record(page)
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await toggle(page).click()
    await max(page).fill('45')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeHidden()
    expect(sent.traccar).toHaveLength(1)
    expect(sent.wait).toEqual([{ controlled: true, thresholdMin: 45 }])
  })

  test('does not call the wait service when the toggle stayed off', async ({ page }) => {
    const sent = await record(page)
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeHidden()
    expect(sent.traccar).toHaveLength(1)
    expect(sent.wait).toEqual([])
  })

  test('an invalid threshold blocks the whole save, geofence included', async ({ page }) => {
    const sent = await record(page)
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await toggle(page).click()
    await max(page).fill('0')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'entre 1 y 1440' })).toBeVisible()
    expect(sent.traccar).toEqual([])
    expect(sent.wait).toEqual([])
  })

  const FAILED = 'La geocerca se guardó, pero no se pudo guardar el control de tiempo de espera'

  test('a failed config save after the geofence was saved says so and can be retried', async ({ page }) => {
    let status = 503
    const sent = await record(page, () => status)
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await toggle(page).click()
    await max(page).fill('30')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    const alert = page.getByRole('alert').filter({ hasText: FAILED })
    await expect(alert).toBeVisible()
    await expect(max(page)).toHaveValue('30')
    await expect.poll(() => sent.traccar.length).toBe(1)
    status = 200
    await alert.getByRole('button', { name: 'Reintentar' }).click()
    await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeHidden()
    await expect.poll(() => sent.traccar.length).toBe(1)
    await expect.poll(() => sent.wait).toEqual([{ controlled: true, thresholdMin: 30 }, { controlled: true, thresholdMin: 30 }])
  })

  test('retrying sends the CURRENT form, not the values of the failed attempt', async ({ page }) => {
    let status = 503
    const sent = await record(page, () => status)
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await toggle(page).click()
    await max(page).fill('30')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    const alert = page.getByRole('alert').filter({ hasText: FAILED })
    await expect(alert).toBeVisible()
    await max(page).fill('60')
    status = 200
    await alert.getByRole('button', { name: 'Reintentar' }).click()
    await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeHidden()
    await expect.poll(() => sent.wait).toEqual([{ controlled: true, thresholdMin: 30 }, { controlled: true, thresholdMin: 60 }])
    expect(sent.traccar).toHaveLength(1)
  })

  test('retrying with an invalid threshold sends nothing and explains', async ({ page }) => {
    const sent = await record(page, () => 503)
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await toggle(page).click()
    await max(page).fill('30')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    const alert = page.getByRole('alert').filter({ hasText: FAILED })
    await expect(alert).toBeVisible()
    await max(page).fill('0')
    await alert.getByRole('button', { name: 'Reintentar' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'entre 1 y 1440' })).toBeVisible()
    expect(sent.wait).toHaveLength(1)
  })

  test('routes cannot be controlled: the toggle is disabled and says why', async ({ page }) => {
    await record(page)
    await openGeofences(page)
    await edit(page, 'Ruta nacional 9 tramo norte')
    await expect(toggle(page)).toBeDisabled()
    await expect(page.getByText('Las rutas y las geocercas con huecos no se pueden controlar.')).toBeVisible()
  })

  test('with the wait service down the editor still saves the geofence', async ({ page }) => {
    const sent = await record(page)
    await page.route('**/wait-api/geofences', (route) => route.fulfill(reply(503, { error: 'traccar_unavailable' })))
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await expect(page.getByText('El control de tiempo de espera no está disponible ahora.')).toBeVisible()
    await expect(toggle(page)).toBeDisabled()
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeHidden()
    expect(sent.traccar).toHaveLength(1)
    expect(sent.wait).toEqual([])
  })

  test('an already controlled geofence shows its stored state', async ({ page }) => {
    await record(page)
    await page.route('**/wait-api/geofences', (route) =>
      route.fulfill(reply(200, { canEdit: true, items: [{ geofenceId: 1, controlled: true, thresholdMin: 25 }] })),
    )
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await expect(toggle(page)).toHaveAttribute('aria-checked', 'true')
    await expect(max(page)).toHaveValue('25')
  })

  test('clicking the toggle never submits the form (already controlled geofence)', async ({ page }) => {
    const sent = await record(page)
    await page.route('**/wait-api/geofences', (route) =>
      route.fulfill(reply(200, { canEdit: true, items: [{ geofenceId: 1, controlled: true, thresholdMin: 25 }] })),
    )
    await openGeofences(page)
    await edit(page, 'Depósito central')
    await expect(toggle(page)).toHaveAttribute('aria-checked', 'true')
    await toggle(page).click()
    await expect(toggle(page)).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeVisible()
    await expect(max(page)).toBeDisabled()
    await toggle(page).click()
    await expect(toggle(page)).toHaveAttribute('aria-checked', 'true')
    expect(sent.traccar).toEqual([])
    expect(sent.wait).toEqual([])
  })
})
