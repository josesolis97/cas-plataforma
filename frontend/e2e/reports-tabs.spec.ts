import { expect, test } from './test.ts'

test('Reportes offers Geocercas, Kilometraje, Recorrido and Tiempos de espera', async ({ page }) => {
  await page.goto('/reports')
  const tabs = page.locator('main nav, nav').filter({ has: page.getByRole('link', { name: 'Kilometraje' }) })
  await expect(tabs.getByRole('link')).toHaveText(['Geocercas', 'Kilometraje', 'Recorrido', 'Tiempos de espera'])
})

test('/reports/inputs redirects to Geocercas', async ({ page }) => {
  await page.goto('/reports/inputs')
  await expect(page).toHaveURL(/\/reports$/)
  await expect(page.getByRole('heading', { name: 'Visitas a geocercas' })).toBeVisible()
})
