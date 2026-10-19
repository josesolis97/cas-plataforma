import { expect, test } from './test.ts'
import type { Page } from '@playwright/test'

// Runs on every viewport project: the dialog must fit 360x640 up to 1920x1080 without horizontal overflow.

/** Records the PUT to /api/users/:id and answers the password check: only "vieja123" is accepted */
async function mockPasswordApi(page: Page) {
  const puts: Record<string, unknown>[] = []
  await page.route('**/api/session', async (route) => {
    const req = route.request()
    if (req.method() !== 'POST') return route.fallback()
    const ok = new URLSearchParams(req.postData() ?? '').get('password') === 'vieja123'
    if (!ok) return route.fulfill({ status: 401, body: '' })
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: 1, name: 'Admin', email: 'admin@example.com', administrator: true, readonly: false, attributes: {} }) })
  })
  await page.route('**/api/users/*', async (route) => {
    const req = route.request()
    if (req.method() !== 'PUT') return route.fallback()
    puts.push(req.postDataJSON() as Record<string, unknown>)
    return route.fulfill({ contentType: 'application/json', body: '{}' })
  })
  return puts
}

async function openDialog(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: /^Cuenta de/ }).click()
  await page.getByRole('button', { name: 'Cambiar contraseña' }).click()
  const dialog = page.getByRole('dialog', { name: 'Cambiar contraseña' })
  await expect(dialog).toBeVisible()
  // The account popover closes when the dialog opens
  await expect(page.getByText('Salir')).toBeHidden()
  return dialog
}

test('shows inline errors, rejects a wrong current password, then changes it', async ({ page }) => {
  const puts = await mockPasswordApi(page)
  const dialog = await openDialog(page)

  await dialog.getByRole('button', { name: 'Cambiar contraseña' }).click()
  await expect(dialog.getByText('Ingresá tu contraseña actual')).toBeVisible()
  await expect(dialog.getByText('Ingresá la nueva contraseña')).toBeVisible()

  await dialog.getByLabel('Contraseña actual').fill('mala')
  await dialog.getByLabel('Nueva contraseña', { exact: true }).fill('nueva123')
  await dialog.getByLabel('Confirmar nueva contraseña').fill('otra1234')
  await expect(dialog.getByText('Las contraseñas no coinciden')).toBeVisible()
  await dialog.getByLabel('Confirmar nueva contraseña').fill('nueva123')

  await dialog.getByRole('button', { name: 'Cambiar contraseña' }).click()
  await expect(dialog.getByText('La contraseña actual es incorrecta')).toBeVisible()
  expect(puts).toHaveLength(0)

  await dialog.getByLabel('Contraseña actual').fill('vieja123')
  await dialog.getByRole('button', { name: 'Cambiar contraseña' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Tu contraseña se cambió correctamente.')
  expect(puts).toHaveLength(1)
  // Untouched round-trip of the raw user: the password is the only addition
  expect(puts[0]).toEqual({ id: 1, name: 'Admin', email: 'admin@example.com', administrator: true, readonly: false, attributes: {}, password: 'nueva123' })

  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).first().click()
  await expect(dialog).toBeHidden()
})

test('fits the viewport with big touch targets', async ({ page }) => {
  await mockPasswordApi(page)
  const dialog = await openDialog(page)
  const vw = page.viewportSize()!.width
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw)
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(vw)
  if (vw < 640) {
    for (const el of [dialog.getByLabel('Contraseña actual'), dialog.getByRole('button', { name: 'Cancelar' }), dialog.getByRole('button', { name: 'Cambiar contraseña' })]) {
      expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(40)
    }
  }
})

test('Escape closes the dialog without errors', async ({ page }) => {
  await mockPasswordApi(page)
  const dialog = await openDialog(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})
