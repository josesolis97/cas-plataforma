import type { Page, Route } from '@playwright/test'
import { expect, test } from './test.ts'

// These tests set their own viewport, so they only need to run once: in the project flagged
// `runsOnce` in playwright.config.ts.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})
test.use({ viewport: { width: 1366, height: 768 } })

// Fixed clock of the suite (see mock.ts): 2026-10-15 in Buenos Aires
const TODAY = Date.UTC(2026, 9, 15)
const RULES = { VTV: [30, 7], SEGURO: [30, 7], ANMAT: [60, 7] } as const
const ORDER = Object.keys(RULES)
type Type = keyof typeof RULES

const NAMES: Record<number, string> = {
  1: 'Furgón Renault Master - 01 AB101CD',
  2: 'Camioneta Toyota Hilux SRV - 02 AB102CD',
  3: 'Utilitario Fiat Fiorino - 03 AB103CD',
  6: 'Camión Mercedes-Benz Actros 2646 - 06 AB106CD',
}

interface Item {
  kind: 'document' | 'missing'
  id?: number
  deviceId: number
  deviceName: string
  type: Type
  expiresOn?: string | null
  daysLeft: number | null
  status: string
  number?: string | null
  issuer?: string | null
  notes?: string | null
  file?: null
}

const ALERTS = new Set(['proximo', 'critico', 'vencido'])
const dateIn = (days: number) => new Date(TODAY + days * 86_400_000).toISOString().slice(0, 10)

/** Same bands as the server (cas-docs/src/expiry.ts); the real service is not part of the e2e run */
function statusOf(type: Type, expiresOn: string | null) {
  if (!expiresOn) return { daysLeft: null, status: 'no_expiry' }
  const [y, m, d] = expiresOn.split('-').map(Number)
  const daysLeft = Math.round((Date.UTC(y!, m! - 1, d!) - TODAY) / 86_400_000)
  const [proximo, critico] = RULES[type]
  return { daysLeft, status: daysLeft < 0 ? 'vencido' : daysLeft <= critico ? 'critico' : daysLeft <= proximo ? 'proximo' : 'vigente' }
}

const doc = (id: number, deviceId: number, type: Type, days: number | null): Item => {
  const expiresOn = days === null ? null : dateIn(days)
  return { kind: 'document', id, deviceId, deviceName: NAMES[deviceId]!, type, expiresOn, ...statusOf(type, expiresOn), number: null, issuer: null, notes: null, file: null }
}
const missing = (deviceId: number, type: Type): Item => ({ kind: 'missing', deviceId, deviceName: NAMES[deviceId]!, type, status: 'missing', daysLeft: null })

/** Server order (cas-docs compareExpiry): dated by days left, then no expiry, then missing; ties by name, then type */
function rank(i: Item) {
  return i.status === 'missing' ? 2 : i.daysLeft === null ? 1 : 0
}
function sorted(items: Item[]) {
  return [...items].sort(
    (a, b) => rank(a) - rank(b) || (a.daysLeft ?? 0) - (b.daysLeft ?? 0) || a.deviceName.localeCompare(b.deviceName, 'es') || ORDER.indexOf(a.type) - ORDER.indexOf(b.type),
  )
}

const FLEET = (): Item[] => [
  doc(1, 6, 'VTV', -5), // vencido
  doc(2, 1, 'SEGURO', 3), // critico
  doc(3, 2, 'VTV', 20), // proximo
  doc(4, 2, 'ANMAT', 40), // proximo (ANMAT warns at 60 days)
  doc(5, 3, 'VTV', 200), // vigente
  doc(6, 3, 'SEGURO', null), // no_expiry
  missing(1, 'VTV'),
  missing(2, 'SEGURO'),
]

interface Options {
  canEdit?: boolean
  /** Replaces the answer of /expiries until `heal()` is called */
  fail?: { status: number; body?: unknown }
  /** Reads wait for this promise before answering, to observe the loading state */
  hold?: Promise<void>
}

/** In-memory stand-in for GET /docs-api/expiries and the POST that fills a missing row */
async function fakeExpiries(page: Page, initial: Item[], opts: Options = {}) {
  let items = [...initial]
  let nextId = 100
  let failure = opts.fail
  let nextRolloverAt = '2026-10-16T03:00:00.000Z'
  let tomorrow: { items: Item[]; rollover: string } | null = null
  const requests = {
    reads: 0,
    posts: [] as Record<string, unknown>[],
    heal: () => void (failure = undefined),
    /** Makes the next reads fail, as a service that goes down after the page loaded */
    break: (f: { status: number; body?: unknown }) => void (failure = f),
    /**
     * What the service answers once the day has changed. Like the real service it switches at the instant of the old rollover,
     * judged by the page's (fake) clock, not at the moment the test calls this: the 30 min poll may read at any time before.
     */
    nextDay: (next: Item[], rollover: string) => {
      tomorrow = { items: [...next], rollover }
    },
  }
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

  await page.route(/\/docs-api\//, async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() === 'GET' && path === '/docs-api/expiries') {
      requests.reads++
      if (opts.hold) await opts.hold
      if (tomorrow && (await page.evaluate(() => Date.now())) >= Date.parse(nextRolloverAt)) {
        items = tomorrow.items
        nextRolloverAt = tomorrow.rollover
        tomorrow = null
      }
      if (failure) return failure.body === undefined ? route.fulfill({ status: failure.status, body: '' }) : json(route, failure.status, failure.body)
      const list = sorted(items)
      return json(route, 200, {
        asOf: '2026-10-15',
        nextRolloverAt,
        canEdit: opts.canEdit ?? true,
        alertCount: list.filter((i) => ALERTS.has(i.status)).length,
        items: list,
      })
    }
    const create = /^\/docs-api\/devices\/(\d+)\/documents$/.exec(path)
    if (req.method() === 'POST' && create) {
      if (req.headers()['origin'] !== new URL(req.url()).origin) return json(route, 403, { error: 'forbidden_origin' })
      const body = req.postDataJSON() as { type: Type; expiresOn: string | null; number: string | null; notes: string | null }
      requests.posts.push(body)
      const deviceId = Number(create[1])
      const created = doc(nextId++, deviceId, body.type, null)
      Object.assign(created, { expiresOn: body.expiresOn, number: body.number, ...statusOf(body.type, body.expiresOn) })
      items = items.filter((i) => !(i.kind === 'missing' && i.deviceId === deviceId && i.type === body.type)).concat(created)
      return json(route, 201, created)
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_found"}' })
  })
  return requests
}

const rows = (page: Page) => page.getByRole('list').getByRole('listitem')
const row = (page: Page, device: string, type: string) => page.getByRole('listitem', { name: new RegExp(`${device}.* ${type}$`) })
const indicator = (page: Page) => page.getByRole('link', { name: /por vencer o vencidos?$/ })
const chip = (page: Page, name: string) => page.getByRole('group', { name: 'Estado' }).getByRole('button', { name, exact: true })

test.describe('Vencimientos page', () => {
  test('lists every row in the order the server sends, with type, badge, date and days wording', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await expect(page.getByRole('heading', { name: 'Vencimientos' })).toBeVisible()
    await expect(rows(page)).toHaveCount(8)
    await expect(rows(page).nth(0)).toHaveAccessibleName(`${NAMES[6]} VTV`)
    await expect(rows(page).nth(1)).toHaveAccessibleName(`${NAMES[1]} Seguro`)
    await expect(rows(page).nth(5)).toHaveAccessibleName(`${NAMES[3]} Seguro`)
    // Missing rows come last, by unit name
    await expect(rows(page).nth(6)).toHaveAccessibleName(`${NAMES[2]} Seguro`)
    await expect(rows(page).nth(7)).toHaveAccessibleName(`${NAMES[1]} VTV`)

    const expired = row(page, 'Camión Mercedes', 'VTV')
    await expect(expired).toContainText('Vencido hace 5 días')
    await expect(expired).toContainText('10/10/2026')
    await expect(expired.locator('[data-status="vencido"]')).toHaveText('Vencido')
    await expect(row(page, 'Furgón Renault', 'Seguro')).toContainText('Vence en 3 días')
    await expect(row(page, 'Furgón Renault', 'Seguro').locator('[data-status="critico"]')).toHaveText('Crítico')
    await expect(row(page, 'Camioneta Toyota', 'ANMAT').locator('[data-status="proximo"]')).toHaveText('Próximo a vencer')
    await expect(row(page, 'Utilitario Fiat', 'VTV').locator('[data-status="vigente"]')).toHaveText('Vigente')
    await expect(row(page, 'Utilitario Fiat', 'Seguro').locator('[data-status="no_expiry"]')).toHaveText('Sin vencimiento')
    await expect(row(page, 'Furgón Renault', 'VTV').locator('[data-status="missing"]')).toHaveText('Falta cargar')
    await expect(page.getByText('8 filas')).toBeVisible()
  })

  test('each row links to the unit', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await expect(row(page, 'Camión Mercedes', 'VTV').getByRole('link', { name: NAMES[6] })).toHaveAttribute('href', '/units/6')
    await row(page, 'Camión Mercedes', 'VTV').getByRole('link', { name: NAMES[6] }).click()
    await expect(page).toHaveURL(/\/units\/6$/)
  })

  test('filters by several statuses at once and keeps the server order', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await expect(rows(page)).toHaveCount(8)
    await chip(page, 'Vencido').click()
    await chip(page, 'Crítico').click()
    await expect(chip(page, 'Vencido')).toHaveAttribute('aria-pressed', 'true')
    await expect(chip(page, 'Vigente')).toHaveAttribute('aria-pressed', 'false')
    await expect(rows(page)).toHaveCount(2)
    await expect(rows(page).nth(0)).toHaveAccessibleName(`${NAMES[6]} VTV`)
    await expect(rows(page).nth(1)).toHaveAccessibleName(`${NAMES[1]} Seguro`)
    await expect(page.getByText('2 de 8 filas')).toBeVisible()
    await expect(page).toHaveURL(/status=critico(,|%2C)vencido/)
    await chip(page, 'Vencido').click()
    await expect(rows(page)).toHaveCount(1)
    await chip(page, 'Crítico').click()
    await expect(rows(page)).toHaveCount(8)
  })

  test('the two statuses without a date can be filtered too', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await chip(page, 'Falta cargar').click()
    await expect(rows(page)).toHaveCount(2)
    await chip(page, 'Falta cargar').click()
    await chip(page, 'Sin vencimiento').click()
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toHaveAccessibleName(`${NAMES[3]} Seguro`)
  })

  test('filters by document type', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await page.getByLabel('Tipo de documento').selectOption('ANMAT')
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toHaveAccessibleName(`${NAMES[2]} ANMAT`)
    await page.getByLabel('Tipo de documento').selectOption('VTV')
    await expect(rows(page)).toHaveCount(4)
  })

  test('searches by unit name, ignoring case and accents', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await page.getByLabel('Buscar unidad').fill('MERCEDES')
    await expect(rows(page)).toHaveCount(1)
    // "camion" is a prefix of Camioneta too
    await page.getByLabel('Buscar unidad').fill('camión')
    await expect(rows(page)).toHaveCount(4)
    await page.getByLabel('Buscar unidad').fill('furgon')
    await expect(rows(page)).toHaveCount(2)
  })

  test('combines the filters and offers to clear them when nothing matches', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await chip(page, 'Vigente').click()
    await page.getByLabel('Buscar unidad').fill('mercedes')
    await expect(page.getByText('Ninguna fila coincide con los filtros.')).toBeVisible()
    await page.getByRole('button', { name: 'Limpiar filtros' }).click()
    await expect(rows(page)).toHaveCount(8)
    await expect(page.getByLabel('Buscar unidad')).toHaveValue('')
    await expect(chip(page, 'Vigente')).toHaveAttribute('aria-pressed', 'false')
    await expect(page).toHaveURL(/\/expiries$/)
  })

  test('opens pre-filtered from the URL', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries?status=proximo,critico,vencido')
    await expect(rows(page)).toHaveCount(4)
    for (const name of ['Próximo a vencer', 'Crítico', 'Vencido']) await expect(chip(page, name)).toHaveAttribute('aria-pressed', 'true')
    await expect(chip(page, 'Vigente')).toHaveAttribute('aria-pressed', 'false')
  })

  test('a writer adds the missing document from its row', async ({ page }) => {
    const requests = await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await expect(indicator(page)).toHaveAccessibleName('4 documentos por vencer o vencidos')
    const missingRow = row(page, 'Furgón Renault', 'VTV')
    await missingRow.getByRole('button', { name: `Agregar VTV a ${NAMES[1]}` }).click()
    const dialog = page.getByRole('dialog', { name: 'Agregar documento' })
    await expect(dialog).toContainText(NAMES[1]!)
    await expect(dialog.getByLabel('Tipo')).toHaveValue('VTV')
    await expect(dialog.getByLabel('Tipo')).toBeDisabled()
    await dialog.getByLabel('Vencimiento', { exact: true }).fill(dateIn(5))
    await dialog.getByRole('button', { name: 'Guardar' }).click()
    await expect(dialog).toBeHidden()
    expect(requests.posts).toEqual([{ type: 'VTV', expiresOn: dateIn(5), number: null, notes: null }])
    // The list refetches: the row is now a dated document and the count in the header follows
    await expect(row(page, 'Furgón Renault', 'VTV')).toContainText('Vence en 5 días')
    await expect(row(page, 'Furgón Renault', 'VTV').getByRole('button', { name: /Agregar/ })).toHaveCount(0)
    await expect(indicator(page)).toHaveAccessibleName('5 documentos por vencer o vencidos')
  })

  test('a read-only user sees every row but no Agregar', async ({ page }) => {
    await fakeExpiries(page, FLEET(), { canEdit: false })
    await page.goto('/expiries')
    await expect(rows(page)).toHaveCount(8)
    await expect(row(page, 'Furgón Renault', 'VTV').locator('[data-status="missing"]')).toBeVisible()
    await expect(page.getByRole('button', { name: /Agregar/ })).toHaveCount(0)
  })

  test('shows the loading state', async ({ page }) => {
    let release!: () => void
    await fakeExpiries(page, FLEET(), { hold: new Promise<void>((r) => (release = r)) })
    await page.goto('/expiries')
    await expect(page.getByRole('status', { name: 'Cargando vencimientos' })).toBeVisible()
    release()
    await expect(rows(page)).toHaveCount(8)
    await expect(page.getByRole('status', { name: 'Cargando vencimientos' })).toBeHidden()
  })

  test('says so when there are no units', async ({ page }) => {
    await fakeExpiries(page, [])
    await page.goto('/expiries')
    await expect(page.getByText('No hay unidades para mostrar.')).toBeVisible()
  })

  test('an error shows its message and Reintentar recovers', async ({ page }) => {
    const requests = await fakeExpiries(page, FLEET(), { fail: { status: 503, body: { error: 'traccar_unavailable' } } })
    await page.goto('/expiries')
    await expect(page.getByRole('alert')).toContainText('No se pudieron cargar los vencimientos ahora. Probá de nuevo en unos minutos.')
    await expect(indicator(page)).toHaveCount(0)
    requests.heal()
    await page.getByRole('button', { name: 'Reintentar' }).click()
    await expect(rows(page)).toHaveCount(8)
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('a bodyless 502 (service down) is an error on the page and silent in the header', async ({ page }) => {
    await fakeExpiries(page, FLEET(), { fail: { status: 502 } })
    await page.goto('/expiries')
    await expect(page.getByRole('alert')).toContainText('El servicio de documentos no responde ahora')
    await expect(indicator(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible()
  })

  test('Vencimientos is reachable from the Más menu', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/')
    await page.getByRole('button', { name: 'Más secciones' }).click()
    await page.getByRole('link', { name: 'Vencimientos' }).click()
    await expect(page).toHaveURL(/\/expiries$/)
    await expect(rows(page)).toHaveCount(8)
  })

  test('is usable on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 })
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await expect(rows(page)).toHaveCount(8)
    const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }))
    expect(scrollWidth).toBeLessThanOrEqual(innerWidth)
    const button = await row(page, 'Furgón Renault', 'VTV').getByRole('button', { name: /Agregar/ }).boundingBox()
    expect(button!.x + button!.width).toBeLessThanOrEqual(360)
  })
})

test.describe('shell indicator', () => {
  test('shows the number of alerts and opens the page filtered to them', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/')
    await expect(indicator(page)).toHaveAccessibleName('4 documentos por vencer o vencidos')
    await expect(indicator(page)).toHaveText('4')
    await indicator(page).click()
    await expect(page).toHaveURL(/\/expiries\?status=proximo(,|%2C)critico(,|%2C)vencido$/)
    await expect(rows(page)).toHaveCount(4)
    await expect(chip(page, 'Crítico')).toHaveAttribute('aria-pressed', 'true')
  })

  test('uses the singular for one alert', async ({ page }) => {
    await fakeExpiries(page, [doc(1, 6, 'VTV', -1), doc(2, 3, 'VTV', 200)])
    await page.goto('/')
    await expect(indicator(page)).toHaveAccessibleName('1 documento por vencer o vencido')
  })

  test('is hidden when nothing needs action', async ({ page }) => {
    // Missing and undated documents never count
    await fakeExpiries(page, [doc(1, 3, 'VTV', 200), doc(2, 3, 'SEGURO', null), missing(3, 'ANMAT')])
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Notificaciones' })).toBeVisible()
    await expect(page.locator('header a[href^="/expiries"]')).toHaveCount(0)
  })

  test('is hidden with the default mock, which has no alerts', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Notificaciones' })).toBeVisible()
    await expect(page.locator('header a[href^="/expiries"]')).toHaveCount(0)
  })

  test('shares one request with the page', async ({ page }) => {
    const requests = await fakeExpiries(page, FLEET())
    await page.goto('/')
    await expect(indicator(page)).toBeVisible()
    await indicator(page).click()
    await expect(rows(page)).toHaveCount(4)
    expect(requests.reads).toBe(1)
  })

  test('hides quietly when the service answers 503', async ({ page }) => {
    await fakeExpiries(page, FLEET(), { fail: { status: 503, body: { error: 'traccar_unavailable' } } })
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Notificaciones' })).toBeVisible()
    await expect(page.locator('header a[href^="/expiries"]')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('a read-only user sees it too', async ({ page }) => {
    await fakeExpiries(page, FLEET(), { canEdit: false })
    await page.goto('/')
    await expect(indicator(page)).toHaveAccessibleName('4 documentos por vencer o vencidos')
    await indicator(page).click()
    await expect(rows(page)).toHaveCount(4)
    await expect(page.getByRole('button', { name: /Agregar/ })).toHaveCount(0)
  })

  test('is visible on a phone without overflowing the header', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 })
    await fakeExpiries(page, FLEET())
    await page.goto('/')
    await expect(indicator(page)).toBeVisible()
    const box = await indicator(page).boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(360)
    const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }))
    expect(scrollWidth).toBeLessThanOrEqual(innerWidth)
  })
})

// The app's clock is fixed by mock.ts (setFixedTime): these tests install a controllable one at the same instant
const NOW = '2026-10-15T15:00:00-03:00'
const HOUR = 3_600_000

test.describe('time and failures', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: new Date(NOW) })
  })

  test('at the next midnight the statuses and the indicator refresh from the new day', async ({ page }) => {
    const requests = await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await expect(indicator(page)).toHaveAccessibleName('4 documentos por vencer o vencidos')
    await expect(row(page, 'Utilitario Fiat', 'VTV').locator('[data-status="vigente"]')).toBeVisible()
    expect(requests.reads).toBe(1)
    // On the new day a VTV that was vigente has expired: five alerts instead of four
    requests.nextDay(FLEET().map((i) => (i.id === 5 ? doc(5, 3, 'VTV', -1) : i)), '2026-10-17T03:00:00.000Z')
    // 23:50: the 30 min poll has read (the service still answers with the old day), so the next poll is due after midnight
    await page.clock.fastForward(8 * HOUR + 50 * 60_000)
    await expect.poll(() => requests.reads).toBeGreaterThan(1)
    await expect(indicator(page)).toHaveAccessibleName('4 documentos por vencer o vencidos')
    await expect(row(page, 'Utilitario Fiat', 'VTV').locator('[data-status="vigente"]')).toBeVisible()
    const before = requests.reads
    // 00:05, only 15 min after that poll: it is the midnight rollover, not the poll, that asks for the new day
    await page.clock.fastForward(15 * 60_000)
    await expect(indicator(page)).toHaveAccessibleName('5 documentos por vencer o vencidos')
    await expect(row(page, 'Utilitario Fiat', 'VTV').locator('[data-status="vencido"]')).toBeVisible()
    expect(requests.reads).toBeGreaterThan(before)
  })

  test('a failed refresh keeps the rows, shows a banner and recovers on Reintentar', async ({ page }) => {
    const requests = await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await expect(rows(page)).toHaveCount(8)
    requests.break({ status: 503, body: { error: 'traccar_unavailable' } })
    await page.clock.fastForward(31 * 60_000)
    const banner = page.getByRole('alert')
    await expect(banner).toContainText('No se pudo actualizar.')
    await expect(rows(page)).toHaveCount(8)
    // The header keeps the last known count
    await expect(indicator(page)).toHaveAccessibleName('4 documentos por vencer o vencidos')
    requests.heal()
    await banner.getByRole('button', { name: 'Reintentar' }).click()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(8)
  })

  test('a failed refresh heals by itself on the next minute', async ({ page }) => {
    const requests = await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await expect(rows(page)).toHaveCount(8)
    requests.break({ status: 502 })
    await page.clock.fastForward(31 * 60_000)
    await expect(page.getByRole('alert')).toContainText('No se pudo actualizar.')
    requests.heal()
    await page.clock.fastForward(61_000)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(8)
  })

  test('the indicator keeps the last count when a refresh fails', async ({ page }) => {
    const requests = await fakeExpiries(page, FLEET())
    await page.goto('/')
    await expect(indicator(page)).toBeVisible()
    requests.break({ status: 503, body: { error: 'traccar_unavailable' } })
    await page.clock.fastForward(31 * 60_000)
    await expect.poll(() => requests.reads).toBeGreaterThan(1)
    await expect(indicator(page)).toHaveAccessibleName('4 documentos por vencer o vencidos')
  })
})

test.describe('filters in combination and in the URL', () => {
  test('search narrows the status chips and both can be cleared', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await chip(page, 'Crítico').click()
    await chip(page, 'Falta cargar').click()
    await expect(rows(page)).toHaveCount(3)
    await page.getByLabel('Buscar unidad').fill('furgon')
    await expect(rows(page)).toHaveCount(2)
    await expect(rows(page).nth(0)).toHaveAccessibleName(`${NAMES[1]} Seguro`)
    await expect(rows(page).nth(1)).toHaveAccessibleName(`${NAMES[1]} VTV`)
    await expect(page.getByText('2 de 8 filas')).toBeVisible()
    await chip(page, 'Falta cargar').click()
    await expect(rows(page)).toHaveCount(1)
    await page.getByLabel('Buscar unidad').fill('')
    await expect(rows(page)).toHaveCount(1)
    await chip(page, 'Crítico').click()
    await expect(rows(page)).toHaveCount(8)
  })

  test('the count stays announced when the filters leave no rows', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries')
    await page.getByLabel('Buscar unidad').fill('zzz')
    await expect(page.getByText('Ninguna fila coincide con los filtros.')).toBeVisible()
    await expect(page.locator('[aria-live="polite"]')).toHaveText('0 de 8 filas')
  })

  test('unknown or malformed status and type params are ignored', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries?status=bogus,VENCIDO,,&type=xyz')
    await expect(rows(page)).toHaveCount(8)
    await expect(page.getByLabel('Tipo de documento')).toHaveValue('')
    await expect(page.getByRole('group', { name: 'Estado' }).locator('[aria-pressed="true"]')).toHaveCount(0)
  })

  test('valid values are kept next to invalid ones, and surrounding blanks are trimmed', async ({ page }) => {
    await fakeExpiries(page, FLEET())
    await page.goto('/expiries?status=%20vencido%20,bogus&type=vtv')
    await expect(chip(page, 'Vencido')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByLabel('Tipo de documento')).toHaveValue('')
    await expect(rows(page)).toHaveCount(1)
  })
})
