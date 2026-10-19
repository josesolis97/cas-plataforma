import { expect, test } from './test.ts'
import type { Page } from '@playwright/test'

// Dialog layout runs on every viewport project. The behaviour tests run once (they do not depend on the viewport).

// Raw Traccar user with a field the app does not map and nested attributes: the PUT must send it back untouched
const RAW_USER = {
  id: 1,
  name: 'Administrador de la Flota Norte',
  email: 'admin@example.com',
  administrator: true,
  readonly: false,
  extraField: { keep: 'me' },
  attributes: { notificationTokens: 'tok1,tok2', nested: { list: [1, 2, 3] } },
}

interface Backend {
  puts: { url: string; body: Record<string, unknown> }[]
  posts: URLSearchParams[]
  /** Status the PUT answers with */
  putStatus: number
  /** The check answers 401 + TOTP header until a code arrives */
  totp: boolean
  temporary: boolean
  /** Delay of the PUT, to test double submits */
  putDelayMs: number
}

/** Mocks the password check (only "vieja123" is accepted) and records the PUT to /api/users/:id */
async function mockPasswordApi(page: Page, overrides: Partial<Backend> = {}) {
  const b: Backend = { puts: [], posts: [], putStatus: 200, totp: false, temporary: false, putDelayMs: 0, ...overrides }
  await page.route('**/api/session', async (route) => {
    const req = route.request()
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) })
    if (req.method() === 'GET') return json({ ...RAW_USER, temporary: b.temporary || undefined })
    if (req.method() !== 'POST') return route.fallback()
    const form = new URLSearchParams(req.postData() ?? '')
    b.posts.push(form)
    if (b.totp && !form.get('code')) return json({}, 401, { 'WWW-Authenticate': 'TOTP' })
    if (form.get('password') !== 'vieja123') return route.fulfill({ status: 401, body: '' })
    return json(RAW_USER)
  })
  await page.route('**/api/users/*', async (route) => {
    const req = route.request()
    if (req.method() !== 'PUT') return route.fallback()
    b.puts.push({ url: new URL(req.url()).pathname, body: req.postDataJSON() as Record<string, unknown> })
    if (b.putDelayMs) await new Promise((r) => setTimeout(r, b.putDelayMs))
    return route.fulfill({ status: b.putStatus, contentType: 'application/json', body: '{}' })
  })
  return b
}

const account = (page: Page) => page.getByRole('button', { name: /^Cuenta de/ })

async function openDialog(page: Page) {
  await page.goto('/')
  await account(page).click()
  await page.getByRole('menuitem', { name: 'Cambiar contraseña' }).or(page.getByRole('button', { name: 'Cambiar contraseña' })).click()
  const dialog = page.getByRole('dialog', { name: 'Cambiar contraseña' })
  await expect(dialog).toBeVisible()
  // The account popover closes when the dialog opens
  await expect(page.getByRole('button', { name: 'Salir' })).toBeHidden()
  return dialog
}

async function fill(dialog: ReturnType<Page['getByRole']>, current = 'vieja123', next = 'nueva123', confirm = next) {
  await dialog.getByLabel('Contraseña actual').fill(current)
  await dialog.getByLabel('Nueva contraseña', { exact: true }).fill(next)
  await dialog.getByLabel('Confirmar nueva contraseña').fill(confirm)
}

const submitButton = (dialog: ReturnType<Page['getByRole']>) => dialog.locator('form').getByRole('button', { name: 'Cambiar contraseña' })

test('fits the viewport with big touch targets', async ({ page }) => {
  await mockPasswordApi(page)
  const dialog = await openDialog(page)
  const vw = page.viewportSize()!.width
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw)
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(vw)
  if (vw < 640) {
    for (const el of [dialog.getByLabel('Contraseña actual'), dialog.getByRole('button', { name: 'Cancelar' }), submitButton(dialog)]) {
      expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(40)
    }
  }
})

test('phone: every account menu entry is a 40px touch target', async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 640, 'phone only')
  await mockPasswordApi(page)
  await page.goto('/')
  await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })))
  await account(page).click()
  for (const name of ['Cambiar contraseña', 'Salir', 'Instalar app']) {
    expect((await page.getByRole('button', { name }).boundingBox())!.height, name).toBeGreaterThanOrEqual(40)
  }
})

test.describe('behaviour', () => {
  test.beforeEach(({}, info) => {
    test.skip(!info.project.metadata.runsOnce, 'viewport independent; runs once')
  })

  test('validates inline, rejects a wrong current password, then changes it with an untouched round trip', async ({ page }) => {
    const b = await mockPasswordApi(page)
    const dialog = await openDialog(page)

    await submitButton(dialog).click()
    await expect(dialog.getByText('Ingresá tu contraseña actual')).toBeVisible()
    await expect(dialog.getByText('Ingresá la nueva contraseña')).toBeVisible()

    await fill(dialog, 'mala', 'nueva123', 'otra1234')
    await expect(dialog.getByText('Las contraseñas no coinciden')).toBeVisible()
    await dialog.getByLabel('Confirmar nueva contraseña').fill('nueva123')

    await submitButton(dialog).click()
    await expect(dialog.getByText('La contraseña actual es incorrecta')).toBeVisible()
    expect(b.puts).toHaveLength(0)

    await dialog.getByLabel('Contraseña actual').fill('vieja123')
    await submitButton(dialog).click()
    await expect(dialog.getByRole('status')).toHaveText('Tu contraseña se cambió correctamente.')
    expect(b.puts).toHaveLength(1)
    expect(b.puts[0].url).toBe('/api/users/1')
    expect(b.puts[0].body).toEqual({ ...RAW_USER, password: 'nueva123' })

    // The "Cerrar" of the body, not the X of the header
    await dialog.getByRole('status').locator('xpath=following-sibling::div').getByRole('button', { name: 'Cerrar' }).click()
    await expect(dialog).toBeHidden()
    await expect(account(page)).toBeFocused()
  })

  test.describe('failures keep the form editable', () => {
    test('PUT 403 after a verified password shows the retry message', async ({ page }) => {
      const b = await mockPasswordApi(page, { putStatus: 403 })
      const dialog = await openDialog(page)
      await fill(dialog)
      await submitButton(dialog).click()
      await expect(dialog.getByRole('alert')).toHaveText('No se pudo guardar la contraseña. Reintentá.')
      await expect(dialog.getByLabel('Contraseña actual')).toBeEditable()
      await expect(submitButton(dialog)).toBeEnabled()
      // A retry goes through once the server accepts it
      b.putStatus = 200
      await submitButton(dialog).click()
      await expect(dialog.getByRole('status')).toBeVisible()
    })

    test('a 5xx on the PUT shows the generic message', async ({ page }) => {
      await mockPasswordApi(page, { putStatus: 500 })
      const dialog = await openDialog(page)
      await fill(dialog)
      await submitButton(dialog).click()
      await expect(dialog.getByRole('alert')).toContainText('Intentá de nuevo más tarde')
      await expect(submitButton(dialog)).toBeEnabled()
    })

    test('an unreachable server shows an error and leaves the form editable', async ({ page }) => {
      await mockPasswordApi(page)
      const dialog = await openDialog(page)
      await page.route('**/api/session', (route) => (route.request().method() === 'GET' ? route.abort() : route.fallback()))
      await fill(dialog)
      await submitButton(dialog).click()
      await expect(dialog.getByRole('alert')).toContainText('No se pudo conectar')
      await expect(dialog.getByLabel('Contraseña actual')).toBeEditable()
    })

    test('two-step verification: asks for the code and retries with it', async ({ page }) => {
      const b = await mockPasswordApi(page, { totp: true })
      const dialog = await openDialog(page)
      await expect(dialog.getByLabel('Código de verificación')).toHaveCount(0)
      await fill(dialog)
      await submitButton(dialog).click()
      await expect(dialog.getByLabel('Código de verificación')).toBeVisible()
      await expect(dialog.getByRole('alert')).toContainText('verificación en dos pasos')
      await dialog.getByLabel('Código de verificación').fill('123456')
      await submitButton(dialog).click()
      await expect(dialog.getByRole('status')).toBeVisible()
      expect(b.posts.at(-1)!.get('code')).toBe('123456')
      expect(b.puts).toHaveLength(1)
    })
  })

  test('a double submit produces a single PUT', async ({ page }) => {
    const b = await mockPasswordApi(page, { putDelayMs: 400 })
    const dialog = await openDialog(page)
    await fill(dialog)
    await dialog.getByLabel('Confirmar nueva contraseña').press('Enter')
    await dialog.getByLabel('Confirmar nueva contraseña').press('Enter', { noWaitAfter: true }).catch(() => undefined)
    await submitButton(dialog).click({ force: true, noWaitAfter: true }).catch(() => undefined)
    await expect(dialog.getByRole('status')).toBeVisible()
    expect(b.puts).toHaveLength(1)
  })

  test('reopening the dialog shows empty fields and no previous error', async ({ page }) => {
    await mockPasswordApi(page)
    const dialog = await openDialog(page)
    await fill(dialog, 'mala')
    await submitButton(dialog).click()
    await expect(dialog.getByRole('alert')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(account(page)).toBeFocused()

    await account(page).click()
    await page.getByRole('button', { name: 'Cambiar contraseña' }).click()
    await expect(dialog.getByLabel('Contraseña actual')).toHaveValue('')
    await expect(dialog.getByLabel('Nueva contraseña', { exact: true })).toHaveValue('')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
  })

  test('temporary users do not get the entry', async ({ page }) => {
    await page.route('**/api/session', (route) => (route.request().method() === 'GET' ? route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...RAW_USER, temporary: true }) }) : route.fallback()))
    await page.goto('/')
    await account(page).click()
    await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cambiar contraseña' })).toHaveCount(0)
  })

  test('Escape closes the dialog and returns the focus to the account button', async ({ page }) => {
    await mockPasswordApi(page)
    const dialog = await openDialog(page)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(account(page)).toBeFocused()
  })

  test('Cancelar returns the focus to the account button', async ({ page }) => {
    await mockPasswordApi(page)
    const dialog = await openDialog(page)
    await dialog.getByRole('button', { name: 'Cancelar' }).click()
    await expect(dialog).toBeHidden()
    await expect(account(page)).toBeFocused()
  })
})
