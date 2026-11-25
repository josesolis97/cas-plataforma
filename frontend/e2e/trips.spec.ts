import type { Page, Route } from '@playwright/test'
import { expect, test } from './test.ts'

// Own viewport: runs once, in the project flagged `runsOnce` (see playwright.config.ts)
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})
test.use({ viewport: { width: 1366, height: 768 } })

const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

interface SessionOptions {
  casTrips: boolean
  readonly?: boolean
}

/** Overrides the session of the role fixture: only the casTrips flag (and readonly) change */
async function session(page: Page, role: Record<string, unknown>, { casTrips, readonly = false }: SessionOptions) {
  const attributes = casTrips ? { casTrips: true } : {}
  await page.route('**/api/session', (route) => (route.request().method() === 'GET' ? json(route, 200, { ...role, readonly, attributes }) : route.fallback()))
}
const OPERATOR = { id: 2, name: 'Operador', email: 'operador@example.com', administrator: false }
const ADMIN = { id: 1, name: 'Administrador de la Flota Norte', email: 'admin@example.com', administrator: true }

const GEOFENCES = [
  { id: 1, name: 'Depósito central', shape: 'circle', supported: true },
  { id: 2, name: 'Zona de reparto sur', shape: 'polygon', supported: true },
  { id: 3, name: 'Ruta nacional 9', shape: null, supported: false, reason: 'unsupported_geometry' },
]

const STOP_1 = { id: 11, tripId: 5, position: 0, geofenceId: 1, name: 'Depósito central', shape: 'circle', addedAt: '2026-10-15T12:00:00.000Z', addedBy: 2 }
const STOP_2 = { id: 12, tripId: 5, position: 1, geofenceId: 2, name: 'Zona de reparto sur', shape: 'polygon', addedAt: '2026-10-15T12:00:00.000Z', addedBy: 2 }

interface Line {
  id: number
  position: number
  product: string
  quantity: number
  unit: string | null
  lot: string | null
  tempMin: number | null
  tempMax: number | null
  coldChain: boolean
}
interface Remito {
  id: number
  tripId: number
  number: string
  customer: string
  destination: string | null
  notes: string | null
  lines: Line[]
  files: unknown[]
  stopId: number | null
  createdAt: string
  createdBy: number | null
  updatedAt: string | null
  updatedBy: number | null
}
type Trip = Record<string, unknown> & { id: number; stops: Record<string, unknown>[]; remitos: Remito[] }

function openTrip(over: Partial<Trip> = {}): Trip {
  return {
    id: 5,
    deviceId: 1,
    startedAt: '2026-10-15T12:00:00.000Z',
    closedAt: null,
    notes: null,
    verdict: null,
    distanceM: null,
    coverage: null,
    snapshotVersion: null,
    snapshot: null,
    createdAt: '2026-10-15T12:00:00.000Z',
    createdBy: 2,
    closedBy: null,
    updatedAt: null,
    updatedBy: null,
    stops: [STOP_1, STOP_2],
    remitos: [],
    ...over,
  }
}

const stopItem = (stop: typeof STOP_1, over: Record<string, unknown>) => ({
  stopId: stop.id,
  position: stop.position,
  geofenceId: stop.geofenceId,
  name: stop.name,
  status: 'visited',
  firstArrival: null,
  lastDeparture: null,
  visitCount: 0,
  totalDwellMinutes: 0,
  arrivalClipped: false,
  departureClipped: false,
  outOfSequence: false,
  visits: [],
  temp: null,
  linkedRemitoIds: [],
  ...over,
})

/** Frozen result of a close: one visited stop and one without enough data to tell */
function closedSnapshot() {
  return {
    summary: {
      startedAt: '2026-10-15T12:00:00.000Z',
      endedAt: '2026-10-15T16:00:00.000Z',
      km: 84.2,
      start: { latitude: -34.6, longitude: -58.4 },
      end: { latitude: -34.7, longitude: -58.5 },
      temp: { coverage: 0.97, min: 2.1, max: 6.4, avg: 4.2, gapMinutes: 4, rejected: {}, constantReading: false },
    },
    lines: [],
    stops: {
      minDwellMinutes: 5,
      mergeGapMinutes: 10,
      outOfSequence: [],
      items: [
        stopItem(STOP_1, { firstArrival: '2026-10-15T13:00:00.000Z', lastDeparture: '2026-10-15T13:40:00.000Z', visitCount: 1, totalDwellMinutes: 40, temp: { segments: 3, min: 3, max: 5, avg: 4, gapMinutes: 0 } }),
        stopItem(STOP_2, { status: 'insufficient_data' }),
      ],
    },
  }
}

function closedTrip(over: Partial<Trip> = {}): Trip {
  return openTrip({ closedAt: '2026-10-15T16:00:00.000Z', closedBy: 2, verdict: 'compliant', distanceM: 84200, coverage: 0.97, snapshotVersion: 2, snapshot: closedSnapshot(), ...over })
}

interface Calls {
  /** [method, path, body] of every write */
  writes: { method: string; path: string; body: Record<string, unknown> | null }[]
  reads: string[]
}
interface Options {
  canEdit?: boolean
  /** The first close answers this error instead of closing */
  closeFirstError?: { status: number; body: unknown }
}

/** In-memory stand-in for the cas-docs trips routes. Anything outside trips/remitos/geofences falls back to the default mocks. */
async function fakeTrips(page: Page, initial: Trip[], opts: Options = {}) {
  const trips = new Map(initial.map((t) => [t.id, t]))
  let nextTrip = 90
  let nextRemito = 70
  let closeAttempts = 0
  const calls: Calls = { writes: [], reads: [] }

  await page.route(/\/docs-api\/(trips|devices\/\d+\/trips|remitos|geofences)/, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/docs-api/', '')
    const method = req.method()
    const tripId = Number(/^trips\/(\d+)/.exec(path)?.[1])
    const body = method === 'GET' || !req.postData() ? null : (req.postDataJSON() as Record<string, unknown>)

    if (method === 'GET') {
      calls.reads.push(path)
      if (path === 'geofences') return json(route, 200, { geofences: GEOFENCES })
      if (path === 'trips') {
        const status = url.searchParams.get('status')
        const rows = [...trips.values()]
          .filter((t) => (status === 'open' ? t.closedAt === null : status === 'closed' ? t.closedAt !== null : true))
          .map(({ snapshot: _s, remitos, stops, ...head }) => ({ ...head, deviceName: 'Furgón Renault Master - 01 AB101CD', remitoCount: remitos.length, stopCount: stops.length }))
        return json(route, 200, { trips: rows, truncated: false })
      }
      const t = trips.get(tripId)
      if (!t) return json(route, 404, { error: 'not_found' })
      return json(route, 200, { canEdit: opts.canEdit ?? true, trip: t })
    }

    calls.writes.push({ method, path, body })
    if (path.match(/^devices\/\d+\/trips$/)) {
      const stopIds = (body?.stops as number[] | undefined) ?? []
      const id = nextTrip++
      const trip = openTrip({
        id,
        deviceId: Number(/devices\/(\d+)/.exec(path)![1]),
        stops: stopIds.map((gid, position) => {
          const g = GEOFENCES.find((x) => x.id === gid)!
          return { id: 100 + position, tripId: id, position, geofenceId: gid, name: g.name, shape: g.shape, addedAt: '2026-10-15T18:00:00.000Z', addedBy: 2 }
        }),
      })
      trips.set(id, trip)
      return json(route, 201, trip)
    }
    const t = trips.get(tripId)
    if (/^trips\/\d+\/remitos$/.test(path) && t) {
      const input = body as Record<string, unknown>
      const remito: Remito = {
        id: nextRemito++,
        tripId: t.id,
        number: String(input.number),
        customer: String(input.customer),
        destination: (input.destination as string | null | undefined) ?? null,
        notes: (input.notes as string | null | undefined) ?? null,
        lines: ((input.lines as Record<string, unknown>[] | undefined) ?? []).map((l, i) => ({
          id: 500 + i,
          position: i,
          product: String(l.product),
          quantity: Number(l.quantity),
          unit: (l.unit as string | null | undefined) ?? null,
          lot: (l.lot as string | null | undefined) ?? null,
          tempMin: (l.tempMin as number | null | undefined) ?? null,
          tempMax: (l.tempMax as number | null | undefined) ?? null,
          coldChain: l.tempMin != null,
        })),
        files: [],
        stopId: (input.stopId as number | null | undefined) ?? null,
        createdAt: '2026-10-15T18:00:00.000Z',
        createdBy: 2,
        updatedAt: null,
        updatedBy: null,
      }
      t.remitos.push(remito)
      return json(route, 201, remito)
    }
    const remitoId = Number(/^remitos\/(\d+)$/.exec(path)?.[1])
    if (method === 'PATCH' && remitoId) {
      const remito = [...trips.values()].flatMap((x) => x.remitos).find((r) => r.id === remitoId)
      if (!remito) return json(route, 404, { error: 'not_found' })
      Object.assign(remito, body)
      return json(route, 200, remito)
    }
    if (/^trips\/\d+\/close$/.test(path) && t) {
      if (closeAttempts++ === 0 && opts.closeFirstError) return json(route, opts.closeFirstError.status, opts.closeFirstError.body)
      const closed = closedTrip({ id: t.id, remitos: t.remitos })
      trips.set(t.id, closed)
      return json(route, 200, closed)
    }
    return json(route, 404, { error: 'not_found' })
  })
  return calls
}

/** True for any request the trips pages would make to the service */
const tripsRequest = (url: string) => /\/docs-api\/(trips|geofences|devices\/\d+\/trips)/.test(url)
const nav = (page: Page) => page.getByRole('banner').getByRole('link', { name: 'Viajes' })

test.describe('Access', () => {
  for (const [label, user] of [['an admin', ADMIN], ['a regular user', OPERATOR]] as const) {
    test(`${label} without casTrips has no nav item and /trips makes no request to the service`, async ({ page }) => {
      const seen: string[] = []
      page.on('request', (r) => tripsRequest(r.url()) && seen.push(r.url()))
      await session(page, user, { casTrips: false })
      await page.goto('/')
      await expect(page.getByRole('banner')).toBeVisible()
      await expect(nav(page)).toHaveCount(0)

      await page.goto('/trips')
      await expect(page.getByText('Sin acceso', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Abrir viaje' })).toHaveCount(0)
      expect(seen).toEqual([])
    })
  }

  test('a user with casTrips sees the nav item and the list', async ({ page }) => {
    await session(page, OPERATOR, { casTrips: true })
    await fakeTrips(page, [openTrip()])
    await page.goto('/')
    await expect(nav(page)).toBeVisible()
    await nav(page).click()
    await expect(page).toHaveURL(/\/trips$/)
    await expect(page.getByRole('heading', { name: 'Viajes' })).toBeVisible()
    await expect(page.getByRole('listitem').filter({ hasText: 'Furgón Renault Master' })).toContainText('2 paradas')
    await expect(page.getByRole('button', { name: 'Abrir viaje' })).toBeVisible()
  })
})

test.describe('Read-only session', () => {
  test('sees the list without "Abrir viaje" and the open trip without edit controls', async ({ page }) => {
    await session(page, OPERATOR, { casTrips: true, readonly: true })
    await fakeTrips(page, [openTrip({ remitos: [{ id: 1, tripId: 5, number: 'R-1', customer: 'Farmacia Sur', destination: null, notes: null, lines: [], files: [], stopId: null, createdAt: '2026-10-15T12:30:00.000Z', createdBy: 2, updatedAt: null, updatedBy: null }] })], { canEdit: false })
    await page.goto('/trips')
    await expect(page.getByRole('listitem').filter({ hasText: 'Furgón Renault Master' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Abrir viaje' })).toHaveCount(0)

    await page.getByRole('link', { name: 'Furgón Renault Master - 01 AB101CD', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Paradas' })).toBeVisible()
    await expect(page.getByText('Depósito central')).toBeVisible()
    await expect(page.getByText('R-1 · Farmacia Sur')).toBeVisible()
    for (const name of ['Cerrar viaje', 'Agregar remito', /Editar remito/, /Eliminar remito/, /Quitar/, /Subir/, /Bajar/]) {
      await expect(page.getByRole('button', { name })).toHaveCount(0)
    }
    await expect(page.getByLabel('Notas')).toHaveCount(0)
    await expect(page.getByLabel('Agregar parada')).toHaveCount(0)
  })
})

test.describe('Open a trip', () => {
  test('plans two stops (one unsupported), reorders them and lands on the detail', async ({ page }) => {
    await session(page, OPERATOR, { casTrips: true })
    const calls = await fakeTrips(page, [])
    await page.goto('/trips')
    await page.getByRole('button', { name: 'Abrir viaje' }).click()
    const dialog = page.getByRole('dialog')

    await dialog.getByRole('button', { name: /Elegí una unidad/ }).click()
    await page.getByRole('option', { name: 'Furgón Renault Master - 01 AB101CD', exact: true }).click()

    await dialog.getByRole('button', { name: /Elegí una geocerca/ }).click()
    await page.getByRole('option', { name: 'Depósito central' }).click()
    await dialog.getByRole('button', { name: /Elegí una geocerca/ }).click()
    await page.getByRole('option', { name: /Ruta nacional 9/ }).click()
    await expect(dialog.getByText('Geometría no soportada: no se podrá verificar la visita')).toBeVisible()

    await dialog.getByRole('button', { name: 'Subir Ruta nacional 9' }).click()
    const order = dialog.getByRole('listitem')
    await expect(order.nth(0)).toContainText('Ruta nacional 9')
    await expect(order.nth(1)).toContainText('Depósito central')

    await dialog.getByRole('button', { name: 'Abrir viaje' }).click()
    await expect(page).toHaveURL(/\/trips\/90$/)
    const post = calls.writes.find((w) => w.method === 'POST' && /^devices\/\d+\/trips$/.test(w.path))!
    expect(post.path).toBe('devices/1/trips')
    expect(post.body?.stops).toEqual([3, 1])
    await expect(page.getByRole('heading', { name: 'Paradas' })).toBeVisible()
  })
})

test.describe('Remitos of an open trip', () => {
  test('creates a remito without stop (stopId null) and edits only the customer (no stopId in the PATCH)', async ({ page }) => {
    await session(page, OPERATOR, { casTrips: true })
    const calls = await fakeTrips(page, [openTrip()])
    await page.goto('/trips/5')
    await page.getByRole('button', { name: 'Agregar remito' }).click()
    await page.getByLabel('Número').fill('R-100')
    await page.getByLabel('Cliente').fill('Farmacia Norte')
    await expect(page.getByLabel('Parada', { exact: true })).toHaveValue('')
    await expect(page.getByLabel('Parada', { exact: true }).locator('option').first()).toHaveText('Sin parada')
    await page.getByRole('button', { name: 'Agregar línea' }).click()
    await page.getByLabel('Producto').fill('Vacuna')
    await page.getByLabel('Cantidad').fill('12,5')
    await page.getByLabel('Temp. mín. °C').fill('2')
    await page.getByLabel('Temp. máx. °C').fill('8')
    await page.getByRole('button', { name: 'Agregar remito' }).last().click()

    await expect(page.getByRole('listitem', { name: 'Remito R-100' })).toContainText('Farmacia Norte')
    const post = calls.writes.find((w) => w.path === 'trips/5/remitos')!
    expect(post.body).toMatchObject({ number: 'R-100', customer: 'Farmacia Norte' })
    expect(post.body?.stopId ?? null).toBeNull()
    expect(post.body?.lines).toEqual([expect.objectContaining({ product: 'Vacuna', quantity: 12.5, tempMin: 2, tempMax: 8 })])

    await page.getByRole('button', { name: 'Editar remito R-100' }).click()
    await page.getByLabel('Cliente').fill('Farmacia Centro')
    await page.getByRole('button', { name: 'Guardar cambios' }).click()
    await expect(page.getByRole('listitem', { name: 'Remito R-100' })).toContainText('Farmacia Centro')
    const patch = calls.writes.find((w) => w.method === 'PATCH')!
    expect(patch.path).toMatch(/^remitos\/\d+$/)
    expect(patch.body).toMatchObject({ number: 'R-100', customer: 'Farmacia Centro' })
    expect(Object.keys(patch.body ?? {})).not.toContain('stopId')
  })
})

test.describe('Close flow', () => {
  test('stops_changed offers Reintentar: refetches the trip, retries and shows the frozen result', async ({ page }) => {
    await session(page, OPERATOR, { casTrips: true })
    const calls = await fakeTrips(page, [openTrip()], { closeFirstError: { status: 409, body: { error: 'stops_changed' } } })
    await page.goto('/trips/5')
    await expect(page.getByRole('heading', { name: 'Paradas' })).toBeVisible()

    await page.getByRole('button', { name: 'Cerrar viaje' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Cerrar viaje' }).click()
    const retry = dialog.getByRole('button', { name: 'Reintentar' })
    await expect(retry).toBeVisible()
    expect(calls.writes.filter((w) => w.path === 'trips/5/close')).toHaveLength(1)

    const readsBefore = calls.reads.filter((r) => r === 'trips/5').length
    await retry.click()
    await expect(dialog).toHaveCount(0)
    expect(calls.reads.filter((r) => r === 'trips/5').length).toBeGreaterThan(readsBefore)
    expect(calls.writes.filter((w) => w.path === 'trips/5/close')).toHaveLength(2)

    // Read-only now, with the verdict and the stop results from the snapshot
    await expect(page.getByText('Cumple', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cerrar viaje' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Agregar remito' })).toHaveCount(0)
    const stops = page.getByRole('region', { name: 'Paradas' }).getByRole('listitem')
    await expect(stops.nth(0)).toContainText('Visitada')
    await expect(stops.nth(0)).toContainText('Llegada')
    await expect(stops.nth(0)).toContainText('Salida')
    await expect(stops.nth(1)).toContainText('Datos insuficientes')
    await expect(stops.nth(1)).not.toContainText('Llegada')
    await expect(page.getByText('No visitada')).toHaveCount(0)
  })
})

test.describe('Closed trips', () => {
  test('a legacy trip (snapshot v1) says "Sin paradas registradas"', async ({ page }) => {
    await session(page, OPERATOR, { casTrips: true })
    await fakeTrips(page, [closedTrip({ snapshotVersion: 1, snapshot: { summary: closedSnapshot().summary }, stops: [] })])
    await page.goto('/trips/5')
    await expect(page.getByText('Sin paradas registradas')).toBeVisible()
    await expect(page.getByText('No visitada')).toHaveCount(0)
  })

  test('the report states it is not a fiscal document and prints without the app chrome', async ({ page }) => {
    await session(page, OPERATOR, { casTrips: true })
    await fakeTrips(page, [closedTrip()])
    await page.goto('/trips/5/report')
    const report = page.getByRole('article')
    await expect(report.getByRole('heading', { name: 'Reporte de viaje' })).toBeVisible()
    await expect(report).toContainText('no es un documento fiscal')
    await expect(page.getByRole('banner')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Imprimir' })).toBeVisible()

    // Print media: the shell header and the page toolbar are hidden, the report stays
    await page.emulateMedia({ media: 'print' })
    await expect(page.getByRole('banner')).toBeHidden()
    await expect(page.getByRole('button', { name: 'Imprimir' })).toBeHidden()
    await expect(report).toBeVisible()
    await expect(report).toContainText('no es un documento fiscal')
    await expect(report.getByText('Datos insuficientes')).toBeVisible()
  })
})
