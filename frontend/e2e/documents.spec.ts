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
type Type = keyof typeof RULES

interface Doc {
  id: number
  deviceId: number
  type: Type
  expiresOn: string | null
  daysLeft: number | null
  status: string
  number: string | null
  issuer: string | null
  notes: string | null
  file: { name: string; mime: string; size: number; uploadedAt: string } | null
}

/** Same bands as the server (cas-docs/src/expiry.ts); the real service is not part of the e2e run */
function view(type: Type, expiresOn: string | null) {
  if (!expiresOn) return { daysLeft: null, status: 'no_expiry' }
  const [y, m, d] = expiresOn.split('-').map(Number)
  const daysLeft = Math.round((Date.UTC(y!, m! - 1, d!) - TODAY) / 86_400_000)
  const [proximo, critico] = RULES[type]
  const status = daysLeft < 0 ? 'vencido' : daysLeft <= critico ? 'critico' : daysLeft <= proximo ? 'proximo' : 'vigente'
  return { daysLeft, status }
}

const dateIn = (days: number) => new Date(TODAY + days * 86_400_000).toISOString().slice(0, 10)

function doc(type: Type, days: number | null, extra: Partial<Doc> = {}): Doc {
  const expiresOn = days === null ? null : dateIn(days)
  return { id: ({ VTV: 1, SEGURO: 2, ANMAT: 3 } as const)[type], deviceId: 1, type, expiresOn, ...view(type, expiresOn), number: null, issuer: null, notes: null, file: null, ...extra }
}

interface Requests {
  posts: Record<string, unknown>[]
  patches: Record<string, unknown>[]
  puts: { contentType: string | undefined; fileName: string | undefined; bytes: number; credentials?: never }[]
  deletes: string[]
}

interface Options {
  canEdit?: boolean
  /** Forces the answer to the next file upload */
  uploadError?: { status: number; body?: unknown }
}

/** In-memory stand-in for the cas-docs service, with the same routes and error codes */
async function fakeDocs(page: Page, initial: Doc[], opts: Options = {}) {
  let docs = [...initial]
  let nextId = 10
  const requests: Requests = { posts: [], patches: [], puts: [], deletes: [] }
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const idOf = (path: string) => Number(/documents\/(\d+)/.exec(path)![1])

  await page.route(/\/docs-api\//, async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const method = req.method()
    const file = path.endsWith('/file')

    if (method === 'GET' && /\/devices\/1\/documents$/.test(path)) {
      const present = new Set(docs.map((d) => d.type))
      return json(route, 200, {
        asOf: '2026-10-15',
        nextRolloverAt: '2026-10-16T03:00:00.000Z',
        canEdit: opts.canEdit ?? true,
        documents: [...docs].sort((a, b) => Object.keys(RULES).indexOf(a.type) - Object.keys(RULES).indexOf(b.type)),
        missingTypes: Object.keys(RULES).filter((t) => !present.has(t as Type)),
      })
    }
    if (method === 'POST') {
      const body = req.postDataJSON() as { type: Type; expiresOn: string | null; number: string | null; issuer?: string | null; notes: string | null }
      requests.posts.push(body)
      if (docs.some((d) => d.type === body.type)) return json(route, 409, { error: 'duplicate_type' })
      const created = doc(body.type, null, { id: nextId++, expiresOn: body.expiresOn, ...view(body.type, body.expiresOn), number: body.number, issuer: body.issuer ?? null, notes: body.notes })
      docs.push(created)
      return json(route, 201, created)
    }
    if (method === 'PATCH') {
      const body = req.postDataJSON() as Record<string, unknown>
      requests.patches.push(body)
      const current = docs.find((d) => d.id === idOf(path))!
      const merged = { ...current, ...body } as Doc
      Object.assign(merged, view(merged.type, merged.expiresOn))
      docs = docs.map((d) => (d === current ? merged : d))
      return json(route, 200, merged)
    }
    if (method === 'PUT' && file) {
      const headers = req.headers()
      requests.puts.push({ contentType: headers['content-type'], fileName: headers['x-file-name'], bytes: req.postDataBuffer()?.length ?? 0 })
      if (opts.uploadError) return json(route, opts.uploadError.status, opts.uploadError.body ?? {})
      const current = docs.find((d) => d.id === idOf(path))!
      current.file = { name: decodeURIComponent(headers['x-file-name']!), mime: headers['content-type']!, size: req.postDataBuffer()!.length, uploadedAt: '2026-10-15T18:00:00.000Z' }
      return json(route, 200, current)
    }
    if (method === 'DELETE') {
      requests.deletes.push(path)
      if (file) docs.find((d) => d.id === idOf(path))!.file = null
      else docs = docs.filter((d) => d.id !== idOf(path))
      return route.fulfill({ status: 204 })
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_found"}' })
  })
  return requests
}

async function open(page: Page) {
  await page.goto('/units/1')
  await page.getByRole('button', { name: 'Documentos' }).click()
}

const row = (page: Page, label: string) => page.getByRole('listitem', { name: label, exact: true })
const PDF = { name: 'póliza.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') }

test.describe('Documentos section', () => {
  test('shows ANMAT at 60 days as próximo and VTV at 45 days as vigente', async ({ page }) => {
    await fakeDocs(page, [doc('VTV', 45), doc('ANMAT', 60)])
    await open(page)
    await expect(row(page, 'VTV').getByText('Vigente', { exact: true })).toBeVisible()
    await expect(row(page, 'ANMAT').getByText('Próximo a vencer', { exact: true })).toBeVisible()
    await expect(row(page, 'VTV')).toContainText('Vence en 45 días')
    await expect(row(page, 'ANMAT')).toContainText('Vence en 60 días')
  })

  test('uses the status the server sends from the default fixture, and the missing type as Falta cargar', async ({ page }) => {
    await open(page)
    await expect(row(page, 'VTV').locator('[data-status="vigente"]')).toBeVisible()
    await expect(row(page, 'ANMAT').locator('[data-status="proximo"]')).toBeVisible()
    await expect(row(page, 'Seguro').locator('[data-status="missing"]')).toHaveText('Falta cargar')
  })

  const CASES: [string, number | null, string, string | null][] = [
    ['vigente', 45, 'Vigente', 'Vence en 45 días'],
    ['proximo', 20, 'Próximo a vencer', 'Vence en 20 días'],
    ['critico', 3, 'Crítico', 'Vence en 3 días'],
    ['critico', 0, 'Crítico', 'Vence hoy'],
    ['vencido', -3, 'Vencido', 'Vencido hace 3 días'],
    ['no_expiry', null, 'Sin vencimiento', null],
  ]
  for (const [status, days, label, text] of CASES) {
    test(`badge ${status} (${days === null ? 'no date' : `${days} days`})`, async ({ page }) => {
      await fakeDocs(page, [doc('VTV', days)])
      await open(page)
      const badge = row(page, 'VTV').locator(`[data-status="${status}"]`)
      await expect(badge).toHaveText(label)
      if (text) await expect(row(page, 'VTV')).toContainText(text)
      else await expect(row(page, 'VTV')).not.toContainText(/Vence|Vencido hace/)
    })
  }

  test('shows the expiry date, number, issuer and notes, and links to view and download the file', async ({ page }) => {
    await fakeDocs(page, [doc('ANMAT', 60, { number: 'A-77', issuer: 'ANMAT SA', notes: 'Renovar', file: { name: 'anmat.pdf', mime: 'application/pdf', size: 10, uploadedAt: '2026-10-01T00:00:00Z' } })])
    await open(page)
    const anmat = row(page, 'ANMAT')
    await expect(anmat).toContainText('14/12/2026')
    await expect(anmat).toContainText('A-77')
    await expect(anmat).toContainText('ANMAT SA')
    await expect(anmat).toContainText('Renovar')
    await expect(anmat.getByRole('link', { name: 'Ver archivo de ANMAT' })).toHaveAttribute('href', '/docs-api/documents/3/file')
    await expect(anmat.getByRole('link', { name: 'Descargar archivo de ANMAT' })).toHaveAttribute('href', '/docs-api/documents/3/file?download=1')
  })

  test('readonly users see everything and no edit controls', async ({ page }) => {
    await fakeDocs(page, [doc('VTV', 45, { file: { name: 'vtv.pdf', mime: 'application/pdf', size: 10, uploadedAt: '2026-10-01T00:00:00Z' } })], { canEdit: false })
    await open(page)
    await expect(row(page, 'VTV').getByRole('link', { name: 'Ver archivo de VTV' })).toBeVisible()
    await expect(row(page, 'Seguro').getByText('Falta cargar')).toBeVisible()
    for (const name of [/^Agregar (VTV|Seguro|ANMAT)/, /^Editar (VTV|Seguro|ANMAT)/, /^Eliminar (VTV|Seguro|ANMAT)/, /(Subir|Reemplazar) archivo/, /Quitar archivo/]) await expect(page.getByRole('button', { name })).toHaveCount(0)
    await expect(page.locator('input[type="file"]')).toHaveCount(0)
    await expect(page.getByText(/hasta 10 MB/)).toHaveCount(0)
  })

  test('a writer adds a document with a date', async ({ page }) => {
    const requests = await fakeDocs(page, [doc('VTV', 45)])
    await open(page)
    await row(page, 'Seguro').getByRole('button', { name: 'Agregar Seguro' }).click()
    const dialog = page.getByRole('dialog', { name: 'Agregar documento' })
    await expect(dialog.getByLabel('Tipo')).toHaveValue('SEGURO')
    await dialog.getByLabel('Vencimiento', { exact: true }).fill(dateIn(5))
    await dialog.getByLabel('Número (opcional)').fill(' 123 ')
    await dialog.getByRole('button', { name: 'Guardar' }).click()
    await expect(dialog).toBeHidden()
    expect(requests.posts).toEqual([{ type: 'SEGURO', expiresOn: dateIn(5), number: '123', notes: null }])
    await expect(row(page, 'Seguro').locator('[data-status="critico"]')).toBeVisible()
    await expect(row(page, 'Seguro')).toContainText('Vence en 5 días')
  })

  test('a writer adds a document with "Sin vencimiento"', async ({ page }) => {
    const requests = await fakeDocs(page, [])
    await open(page)
    await row(page, 'VTV').getByRole('button', { name: 'Agregar VTV' }).click()
    const dialog = page.getByRole('dialog', { name: 'Agregar documento' })
    await dialog.getByLabel('Sin vencimiento').check()
    await expect(dialog.getByLabel('Vencimiento', { exact: true })).toBeDisabled()
    await dialog.getByRole('button', { name: 'Guardar' }).click()
    await expect(dialog).toBeHidden()
    expect(requests.posts[0]).toMatchObject({ type: 'VTV', expiresOn: null })
    await expect(row(page, 'VTV').locator('[data-status="no_expiry"]')).toHaveText('Sin vencimiento')
    await expect(row(page, 'VTV')).not.toContainText('Vence')
  })

  test('asks for a date, or "Sin vencimiento", before saving', async ({ page }) => {
    const requests = await fakeDocs(page, [])
    await open(page)
    await row(page, 'VTV').getByRole('button', { name: 'Agregar VTV' }).click()
    const dialog = page.getByRole('dialog', { name: 'Agregar documento' })
    await dialog.getByRole('button', { name: 'Guardar' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Sin vencimiento')
    expect(requests.posts).toHaveLength(0)
  })

  test('shows the duplicate_type message from the server', async ({ page }) => {
    await fakeDocs(page, [])
    await open(page)
    await row(page, 'VTV').getByRole('button', { name: 'Agregar VTV' }).click()
    // Someone else adds the same type while the dialog is open
    await fakeDocs(page, [doc('VTV', 45)])
    const dialog = page.getByRole('dialog', { name: 'Agregar documento' })
    await dialog.getByLabel('Vencimiento', { exact: true }).fill(dateIn(40))
    await dialog.getByRole('button', { name: 'Guardar' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('Este vehículo ya tiene un documento de ese tipo. Editá el existente.')
  })

  test('a writer edits a document, adds an ANMAT issuer and clears the date', async ({ page }) => {
    const requests = await fakeDocs(page, [doc('ANMAT', 60, { issuer: 'ANMAT SA' })])
    await open(page)
    await row(page, 'ANMAT').getByRole('button', { name: 'Editar ANMAT' }).click()
    const dialog = page.getByRole('dialog', { name: 'Editar ANMAT' })
    await expect(dialog.getByLabel('Emisor (opcional)')).toHaveValue('ANMAT SA')
    await dialog.getByLabel('Sin vencimiento').check()
    await dialog.getByRole('button', { name: 'Guardar' }).click()
    await expect(dialog).toBeHidden()
    expect(requests.patches).toEqual([{ expiresOn: null, number: null, notes: null, issuer: 'ANMAT SA' }])
    await expect(row(page, 'ANMAT').locator('[data-status="no_expiry"]')).toBeVisible()
  })

  test('the issuer field exists only for ANMAT', async ({ page }) => {
    await fakeDocs(page, [])
    await open(page)
    await row(page, 'VTV').getByRole('button', { name: 'Agregar VTV' }).click()
    await expect(page.getByLabel('Emisor (opcional)')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await row(page, 'ANMAT').getByRole('button', { name: 'Agregar ANMAT' }).click()
    await expect(page.getByLabel('Emisor (opcional)')).toBeVisible()
  })

  test('returns the focus to the button that opened the dialog', async ({ page }) => {
    await fakeDocs(page, [doc('VTV', 45)])
    await open(page)
    const trigger = row(page, 'VTV').getByRole('button', { name: 'Editar VTV' })
    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Editar VTV' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test('a writer deletes a document after confirming', async ({ page }) => {
    const requests = await fakeDocs(page, [doc('VTV', 45)])
    await open(page)
    await row(page, 'VTV').getByRole('button', { name: 'Eliminar VTV' }).click()
    const dialog = page.getByRole('dialog', { name: 'Eliminar VTV' })
    await dialog.getByRole('button', { name: 'Cancelar' }).click()
    expect(requests.deletes).toHaveLength(0)
    await row(page, 'VTV').getByRole('button', { name: 'Eliminar VTV' }).click()
    await dialog.getByRole('button', { name: 'Eliminar', exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(requests.deletes).toEqual(['/docs-api/documents/1'])
    await expect(row(page, 'VTV').locator('[data-status="missing"]')).toBeVisible()
  })

  test('uploads a file with its type and an encoded name, then removes it', async ({ page }) => {
    const requests = await fakeDocs(page, [doc('VTV', 45)])
    await open(page)
    await expect(page.getByText('Archivos: PDF, JPG o PNG · hasta 10 MB')).toBeVisible()
    await page.getByLabel('Archivo de VTV').setInputFiles(PDF)
    await expect(row(page, 'VTV').getByText('póliza.pdf')).toBeVisible()
    expect(requests.puts).toEqual([{ contentType: 'application/pdf', fileName: encodeURIComponent('póliza.pdf'), bytes: PDF.buffer.length }])
    await expect(row(page, 'VTV').getByRole('button', { name: 'Reemplazar archivo' })).toBeVisible()
    await row(page, 'VTV').getByRole('button', { name: 'Quitar archivo' }).click()
    await expect(row(page, 'VTV').getByRole('button', { name: 'Subir archivo' })).toBeVisible()
    expect(requests.deletes).toEqual(['/docs-api/documents/1/file'])
  })

  test('shows the 415 message when the server rejects the file type', async ({ page }) => {
    await fakeDocs(page, [doc('VTV', 45)], { uploadError: { status: 415, body: { error: 'unsupported_file' } } })
    await open(page)
    await page.getByLabel('Archivo de VTV').setInputFiles(PDF)
    await expect(row(page, 'VTV').getByRole('alert')).toHaveText('El archivo debe ser PDF, JPG o PNG y su contenido tiene que coincidir con ese formato.')
  })

  test('shows the 413 message when the server rejects the size', async ({ page }) => {
    await fakeDocs(page, [doc('VTV', 45)], { uploadError: { status: 413, body: { error: 'file_too_large' } } })
    await open(page)
    await page.getByLabel('Archivo de VTV').setInputFiles(PDF)
    await expect(row(page, 'VTV').getByRole('alert')).toHaveText('El archivo supera el máximo de 10 MB.')
  })

  test('refuses a wrong type or an oversized file before sending anything', async ({ page }) => {
    const requests = await fakeDocs(page, [doc('VTV', 45)])
    await open(page)
    await page.getByLabel('Archivo de VTV').setInputFiles({ name: 'a.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') })
    await expect(row(page, 'VTV').getByRole('alert')).toHaveText('El archivo debe ser PDF, JPG o PNG.')
    await page.getByLabel('Archivo de VTV').setInputFiles({ name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) })
    await expect(row(page, 'VTV').getByRole('alert')).toHaveText('El archivo supera el máximo de 10 MB.')
    expect(requests.puts).toHaveLength(0)
  })
})
