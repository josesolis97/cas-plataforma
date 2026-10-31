import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

const visit = (id: number, userId = 1) => ({
  id,
  ts: new Date(Date.UTC(2026, 9, 15, 18, 0, 0) - id * 60_000).toISOString(),
  kind: 'open',
  userId,
  email: `user${userId}@example.com`,
  name: `Usuario ${userId}`,
  ip: '190.1.2.3',
  country: 'AR',
  userAgent: 'Mozilla/5.0',
  deviceType: 'desktop',
  os: 'Windows',
  osVersion: '11',
  browser: 'Chrome',
  browserVersion: '150',
  model: null,
  standalone: false,
  screen: '1920x1080',
  language: 'es-AR',
  timezone: 'America/Argentina/Buenos_Aires',
})

const action = (id: number) => ({
  id,
  actionTime: new Date(Date.UTC(2026, 9, 15, 18, 0, 0) - id * 60_000).toISOString(),
  address: '190.1.2.3',
  userId: 1,
  userEmail: 'admin@example.com',
  actionType: 'edit',
  objectType: 'device',
  objectId: id,
})

async function answer(page: Page, visits: unknown[], actions: unknown[] = []) {
  await page.route(/\/audit\/visits\?/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(visits) }),
  )
  await page.route(/\/api\/audit\?/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(actions) }),
  )
}

const rows = (page: Page) => page.locator('table tbody tr')

test.describe('audit pagination', () => {
  test('pages the visits 100 at a time and every row is reachable', async ({ page }) => {
    await answer(page, Array.from({ length: 1150 }, (_, i) => visit(i + 1)))
    await page.goto('/audit')
    await expect(rows(page)).toHaveCount(100)
    await expect(page.getByText('Mostrando 1–100 de 1.150 visitas')).toBeVisible()
    await expect(page.getByText('Página 1 de 12')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Página anterior' })).toBeDisabled()
    for (let i = 1; i < 12; i++) await page.getByRole('button', { name: 'Página siguiente' }).click()
    await expect(rows(page)).toHaveCount(50)
    await expect(page.getByText('Mostrando 1.101–1.150 de 1.150 visitas')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Página siguiente' })).toBeDisabled()
  })

  test('hides the pager when everything fits on one page', async ({ page }) => {
    await answer(page, Array.from({ length: 40 }, (_, i) => visit(i + 1)))
    await page.goto('/audit')
    await expect(rows(page)).toHaveCount(40)
    await expect(page.getByRole('navigation', { name: 'Paginación' })).toHaveCount(0)
  })

  test('changing the user filter goes back to page 1', async ({ page }) => {
    await answer(page, [
      ...Array.from({ length: 250 }, (_, i) => visit(i + 1, 1)),
      ...Array.from({ length: 150 }, (_, i) => visit(i + 251, 2)),
    ])
    await page.goto('/audit')
    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await expect(page.getByText('Página 3 de 4')).toBeVisible()
    await page.locator('#a-user').click()
    await page.getByRole('option', { name: /user2@example\.com/ }).click()
    await expect(page.getByText('Página 1 de 2')).toBeVisible()
    await expect(page.getByText('Mostrando 1–100 de 150 visitas')).toBeVisible()
  })

  test('pages the actions too', async ({ page }) => {
    await answer(page, [visit(1)], Array.from({ length: 230 }, (_, i) => action(i + 1)))
    await page.goto('/audit')
    await page.getByRole('button', { name: 'Acciones' }).click()
    await expect(rows(page)).toHaveCount(100)
    await expect(page.getByText('Mostrando 1–100 de 230 acciones')).toBeVisible()
    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await page.getByRole('button', { name: 'Página siguiente' }).click()
    await expect(rows(page)).toHaveCount(30)
  })
})
