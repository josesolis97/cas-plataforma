import type { Page, Route } from '@playwright/test'
import { expect, test } from './test.ts'
import { NOW } from './mock.ts'

// These tests set their own viewport, so they only need to run once: in the project flagged
// `runsOnce` in playwright.config.ts.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})
test.use({ viewport: { width: 1366, height: 768 } })

const MIN = 60_000
const T0 = Date.parse(NOW)
const ago = (min: number) => T0 - min * MIN

interface Spec {
  id: number
  deviceId: number
  deviceName: string
  /** null: the caller cannot see the geofence */
  geofenceId: number | null
  geofenceName?: string
  startedAt: number
  sensorAt?: number
  endedAt?: number
  thresholdMin?: number
  exceeded?: boolean
  noSignal?: boolean
  lowConfidence?: boolean
}

const HIDDEN = 'Geocerca de otro cliente'

// Open ones first (oldest entry first), then the ones closed by an exit: the order the service sends
const FLEET = (): Spec[] => [
  { id: 1, deviceId: 6, deviceName: 'Camión Mercedes', geofenceId: 10, geofenceName: 'Planta Norte', startedAt: ago(50), exceeded: true, noSignal: true },
  { id: 2, deviceId: 1, deviceName: 'Furgón Renault', geofenceId: 10, geofenceName: 'Planta Norte', startedAt: ago(20), lowConfidence: true },
  { id: 3, deviceId: 2, deviceName: 'Camioneta Toyota', geofenceId: null, startedAt: ago(15), sensorAt: ago(5), exceeded: false },
  { id: 4, deviceId: 3, deviceName: 'Utilitario Fiat', geofenceId: 12, geofenceName: 'Depósito Sur', startedAt: ago(40), endedAt: ago(3), exceeded: true },
]

/** In-memory stand-in for GET /wait-api/waits/live. Like the service it derives minutes and counts from the PAGE's clock. */
async function fakeLive(page: Page, initial: Spec[], opts: { detector?: boolean; hold?: Promise<void> } = {}) {
  let specs = [...initial]
  let failure: { status: number; body?: unknown } | undefined
  const requests = {
    reads: 0,
    set: (next: Spec[]) => void (specs = [...next]),
    break: (f: { status: number; body?: unknown } = { status: 503, body: { error: 'traccar_unavailable' } }) => void (failure = f),
    heal: () => void (failure = undefined),
  }
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route(/\/wait-api\/waits\/live$/, async (route) => {
    requests.reads++
    if (opts.hold) await opts.hold
    if (failure) return failure.body === undefined ? route.fulfill({ status: failure.status, body: '' }) : json(route, failure.status, failure.body)
    const now = await page.evaluate(() => Date.now())
    const items = specs.map((s) => {
      const closed = s.endedAt !== undefined
      const end = s.sensorAt ?? s.endedAt ?? now
      return {
        id: s.id,
        status: closed ? 'closed' : 'open',
        deviceId: s.deviceId,
        deviceName: s.deviceName,
        geofenceId: s.geofenceId,
        geofenceName: s.geofenceId === null ? HIDDEN : (s.geofenceName ?? 'Geocerca'),
        startedAt: new Date(s.startedAt).toISOString(),
        sensorAt: s.sensorAt === undefined ? null : new Date(s.sensorAt).toISOString(),
        endedAt: closed ? new Date(s.endedAt!).toISOString() : null,
        waitMinutes: Math.floor((end - s.startedAt) / MIN),
        thresholdMin: s.thresholdMin ?? 30,
        exceeded: s.exceeded ?? false,
        phase: s.sensorAt === undefined ? 'waiting' : 'operation',
        noSignal: !closed && (s.noSignal ?? false),
        lowConfidence: s.lowConfidence ?? false,
      }
    })
    const open = items.filter((i) => i.status === 'open')
    return json(route, 200, {
      asOf: new Date(now).toISOString(),
      detector: { enabled: opts.detector ?? true },
      counts: { waiting: open.length, exceeded: open.filter((i) => i.exceeded).length },
      items,
    })
  })
  return requests
}

const rows = (page: Page) => page.getByRole('list').getByRole('listitem').filter({ has: page.getByRole('link') })
const row = (page: Page, name: string) => rows(page).filter({ has: page.getByRole('link', { name }) })
const indicator = (page: Page) => page.getByRole('link', { name: /superó el tiempo máximo|superaron el tiempo máximo/ })

test.describe('Esperando page', () => {
  test('quiet by default: nothing waiting, no indicator in the header', async ({ page }) => {
    await page.goto('/esperando')
    await expect(page.getByRole('heading', { name: 'Esperando' })).toBeVisible()
    await expect(page.getByText('No hay unidades esperando ahora.')).toBeVisible()
    await expect(indicator(page)).toHaveCount(0)
  })

  test('lists the open waits first, then the one that just left, with phase, flags and the hidden geofence name', async ({ page }) => {
    await fakeLive(page, FLEET())
    await page.goto('/esperando')
    await expect(rows(page)).toHaveCount(4)
    const texts = await rows(page).allInnerTexts()
    const order = [['Camión Mercedes', 'Planta Norte'], ['Furgón Renault', 'Planta Norte'], ['Camioneta Toyota', HIDDEN], ['Utilitario Fiat', 'Depósito Sur']]
    order.forEach(([unit, geofence], i) => {
      expect(texts[i]).toContain(unit)
      expect(texts[i]).toContain(geofence)
    })

    const over = row(page, 'Camión Mercedes')
    await expect(over).toHaveAttribute('data-wait-tone', 'over')
    await expect(over).toContainText('Pasada del límite')
    await expect(over).toContainText('50 min de espera · límite 30 min')
    await expect(over).toContainText('Entró 15/10 14:10')
    await expect(over).toContainText('Sin señal')
    await expect(over.getByRole('link', { name: 'Camión Mercedes' })).toHaveAttribute('href', '/units/6')

    const waiting = row(page, 'Furgón Renault')
    await expect(waiting).toHaveAttribute('data-wait-tone', 'wait')
    await expect(waiting).toContainText('Esperando')
    await expect(waiting).toContainText('20 min de espera')
    await expect(waiting).toContainText('Hora de entrada aproximada')
    await expect(waiting.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '20')
    await expect(waiting.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '20 min de 30 min')

    const operating = row(page, 'Camioneta Toyota')
    await expect(operating).toHaveAttribute('data-wait-tone', 'operation')
    await expect(operating).toContainText('En operación')
    await expect(operating).toContainText('10 min de espera')
    await expect(operating.getByRole('progressbar')).toHaveCount(0)

    const closed = row(page, 'Utilitario Fiat')
    await expect(closed).toHaveAttribute('data-wait-status', 'closed')
    await expect(closed).toContainText('Salió hace 3 min')
    await expect(closed).toContainText('Salió')
    await expect(page.getByRole('status')).toHaveText('3 unidades esperando · 1 pasada del límite')
  })

  test('the indicator counts open waits over the limit and takes you to the filtered list', async ({ page }) => {
    await fakeLive(page, FLEET())
    await page.goto('/')
    await expect(indicator(page)).toHaveAccessibleName('1 espera superó el tiempo máximo')
    await indicator(page).click()
    await expect(page).toHaveURL(/\/esperando\?over=1$/)
    await expect(page.getByRole('button', { name: 'Pasadas del límite' })).toHaveAttribute('aria-pressed', 'true')
    // Over the limit: the open one and the closed one that had been over
    await expect(rows(page)).toHaveCount(2)
    await page.getByRole('button', { name: 'Pasadas del límite' }).click()
    await expect(rows(page)).toHaveCount(4)
    await expect(page).toHaveURL(/\/esperando$/)
  })

  test('filters by geofence and can clear the filters', async ({ page }) => {
    await fakeLive(page, FLEET())
    await page.goto('/esperando')
    const select = page.getByRole('combobox', { name: 'Geocerca' })
    // The hidden geofence has no id: it cannot be picked
    await expect(select.locator('option')).toHaveText(['Todas las geocercas', 'Depósito Sur', 'Planta Norte'])
    await select.selectOption({ label: 'Planta Norte' })
    await expect(rows(page)).toHaveCount(2)
    await expect(page).toHaveURL(/geofence=10/)
    await page.getByRole('button', { name: 'Pasadas del límite' }).click()
    await expect(rows(page)).toHaveCount(1)
    await select.selectOption({ label: 'Depósito Sur' })
    await expect(rows(page)).toHaveCount(1)
    await expect(row(page, 'Utilitario Fiat')).toBeVisible()
  })

  test('the indicator follows the polls: 1, then 2, then hidden', async ({ page }) => {
    const live = await fakeLive(page, FLEET())
    await page.clock.install({ time: new Date(NOW) })
    await page.goto('/')
    await expect(indicator(page)).toHaveAccessibleName('1 espera superó el tiempo máximo')
    live.set([{ ...FLEET()[0]!, exceeded: true }, { ...FLEET()[1]!, startedAt: ago(45), exceeded: true }])
    await page.clock.fastForward(31_000)
    await expect(indicator(page)).toHaveAccessibleName('2 esperas superaron el tiempo máximo')
    live.set([])
    await page.clock.fastForward(31_000)
    await expect(indicator(page)).toHaveCount(0)
  })

  test('the minutes keep moving between polls and the state flips at the limit', async ({ page }) => {
    await fakeLive(page, [{ id: 1, deviceId: 1, deviceName: 'Furgón Renault', geofenceId: 10, geofenceName: 'Planta Norte', startedAt: ago(28) }])
    await page.clock.install({ time: new Date(NOW) })
    await page.goto('/esperando')
    const r = row(page, 'Furgón Renault')
    await expect(r).toContainText('28 min de espera')
    await expect(r).toHaveAttribute('data-wait-tone', 'wait')
    await page.clock.fastForward(3 * MIN)
    await expect(r).toContainText('31 min de espera')
    await expect(r).toHaveAttribute('data-wait-tone', 'over')
    await expect(r.getByRole('progressbar')).toHaveAttribute('aria-valuetext', '31 min de 30 min, 1 min por encima del límite')
  })

  test('shows a spinner while loading', async ({ page }) => {
    let release!: () => void
    await fakeLive(page, FLEET(), { hold: new Promise<void>((r) => (release = r)) })
    await page.goto('/esperando')
    await expect(page.getByRole('status', { name: 'Cargando esperas' })).toBeVisible()
    await expect(indicator(page)).toHaveCount(0)
    release()
    await expect(rows(page)).toHaveCount(4)
  })

  test('with no data and a failing service: an error with a retry that recovers', async ({ page }) => {
    const live = await fakeLive(page, FLEET())
    live.break()
    await page.goto('/esperando')
    await expect(page.getByRole('alert')).toContainText('No se pudo verificar tu acceso')
    await expect(indicator(page)).toHaveCount(0)
    live.heal()
    await page.getByRole('button', { name: 'Reintentar' }).click()
    await expect(rows(page)).toHaveCount(4)
  })

  test('a failed refresh keeps the rows and the count, shows a banner and recovers by itself', async ({ page }) => {
    const live = await fakeLive(page, FLEET())
    await page.clock.install({ time: new Date(NOW) })
    await page.goto('/esperando')
    await expect(rows(page)).toHaveCount(4)
    live.break({ status: 502 })
    await page.clock.fastForward(31_000)
    await expect(page.getByRole('alert')).toContainText('No se pudo actualizar.')
    await expect(rows(page)).toHaveCount(4)
    await expect(indicator(page)).toHaveAccessibleName('1 espera superó el tiempo máximo')
    live.heal()
    // Retries every minute while failing, with no click
    await page.clock.fastForward(61_000)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(4)
  })

  test('the service not deployed (HTML 200) is an error, not an empty list', async ({ page }) => {
    await page.route(/\/wait-api\/waits\/live$/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }))
    await page.goto('/esperando')
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByText('No hay unidades esperando ahora.')).toHaveCount(0)
  })
})

test.describe('detector disabled', () => {
  test.describe('as admin', () => {
    test.use({ role: 'admin' })
    test('explains why there is nothing to show', async ({ page }) => {
      await fakeLive(page, [], { detector: false })
      await page.goto('/esperando')
      await expect(page.getByRole('note')).toHaveText('La detección está desactivada. Revisá la configuración del servicio cas-wait.')
      await expect(page.getByText('No hay unidades esperando ahora.')).toBeVisible()
    })
  })
  test.describe('as a regular user', () => {
    test.use({ role: 'user' })
    test('just sees no waits, without the technical note', async ({ page }) => {
      await fakeLive(page, [], { detector: false })
      await page.goto('/esperando')
      await expect(page.getByText('No hay unidades esperando ahora.')).toBeVisible()
      await expect(page.getByRole('note')).toHaveCount(0)
      await expect(page.getByText(/cas-wait/)).toHaveCount(0)
    })
  })
})
