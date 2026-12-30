import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

// Lo que se prueba es que un usuario común pueda pedir, sin permiso para mandar comandos
test.use({ role: 'readonly' })

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function open(page: Page, caps = { photo: ['front', 'rear'], video: ['rear'] }, reply?: { status: number; body: unknown }) {
  const orders: Record<string, unknown>[] = []
  let request: Record<string, unknown> | null = null
  await page.route('**/camera-api/units/1', (r) => r.fulfill(json({ ...caps, request })))
  await page.route('**/camera-api/units/1/requests', (r) => {
    const order = r.request().postDataJSON() as Record<string, unknown>
    orders.push(order)
    if (reply) return r.fulfill(json(reply.body, reply.status))
    request = { from: null, duration: null, ...order, state: 'waiting', failure: null, sentAt: new Date().toISOString(), userName: 'Ana' }
    return r.fulfill(json(request, 202))
  })
  await page.goto('/units/1')
  return orders
}

test.describe('camera requests', () => {
  test('a read-only user asks for a video of the rear camera', async ({ page }, info) => {
    const orders = await open(page)
    await page.getByRole('button', { name: 'Pedir video' }).click()
    await expect(page.getByText('Cámara trasera')).toBeVisible()
    await page.getByLabel('Duración').selectOption('10')
    await expect(page.getByText('Puede tardar unos 10 minutos')).toBeVisible()
    await info.attach('form', { body: await page.screenshot(), contentType: 'image/png' })
    await page.locator('form').getByRole('button', { name: 'Pedir video' }).click()
    await expect(page.getByText('Pedido enviado, esperando a la cámara…')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Pedir foto' })).toBeDisabled()
    expect(orders).toHaveLength(1)
    expect(orders[0]).toMatchObject({ kind: 'video', cameras: ['rear'], duration: 10 })
    expect(typeof orders[0].from).toBe('number')
  })

  test('a photo can be asked to both cameras', async ({ page }) => {
    const orders = await open(page)
    await page.getByRole('button', { name: 'Pedir foto' }).click()
    await page.locator('form').getByRole('combobox').selectOption('both')
    await page.getByRole('button', { name: 'Sacar foto' }).click()
    await expect(page.getByText('Pedido enviado, esperando a la cámara…')).toBeVisible()
    expect(orders).toEqual([{ kind: 'photo', cameras: ['front', 'rear'] }])
  })

  test('explains why the request could not be sent', async ({ page }) => {
    await open(page, undefined, { status: 409, body: { error: 'unit_offline' } })
    await page.getByRole('button', { name: 'Pedir foto' }).click()
    await page.getByRole('button', { name: 'Sacar foto' }).click()
    await expect(page.getByRole('alert')).toHaveText(/no está conectada en este momento/)
  })

  test('units without a camera do not show the buttons', async ({ page }) => {
    await open(page, { photo: [], video: [] })
    await expect(page.getByText('Compartir ubicación').or(page.getByTitle('Compartir ubicación')).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Pedir foto' })).toHaveCount(0)
  })
})
