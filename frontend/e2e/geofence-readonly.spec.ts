import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

// These tests set their own viewport, so they only need to run once: in the project flagged `runsOnce`.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})
test.use({ viewport: { width: 1366, height: 768 } })

const NO_PERMISSION = 'No tenés permisos, pedile al administrador'

async function openGeofences(page: Page) {
  await page.goto('/')
  await page.getByTestId('live-list').getByRole('button', { name: /^Geocercas/ }).click()
}

test.describe('readonly users', () => {
  test.use({ role: 'readonly' })

  test('see create, edit and assign, but get the alert instead of the editor', async ({ page }) => {
    await openGeofences(page)
    const row = page.getByRole('listitem').filter({ hasText: 'Depósito central' })
    for (const open of [page.getByTitle('Crear geocerca'), row.getByTitle('Editar'), row.getByTitle('Asignar unidades')]) {
      await expect(open).toBeVisible()
      await open.click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByText(NO_PERMISSION)).toBeVisible()
      await expect(page.getByRole('heading', { name: /geocerca$/i })).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Entendido' }).click()
      await expect(dialog).toBeHidden()
    }
  })
})
