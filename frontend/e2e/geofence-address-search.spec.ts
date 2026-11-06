import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

// These tests set their own viewport, so they only need to run once: in the project flagged `runsOnce`.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})
test.use({ viewport: { width: 1366, height: 768 }, role: 'user' })

const FIRST = 'Avenida del Libertador 6562, Núñez, Buenos Aires'

async function newGeofence(page: Page) {
  await page.goto('/')
  await page.getByTestId('live-list').getByRole('button', { name: /^Geocercas/ }).click()
  await page.getByTitle('Crear geocerca').click()
}

const search = (page: Page) => page.getByRole('combobox', { name: 'Buscar dirección' })

test.describe('address search in the geofence editor', () => {
  test('expands abbreviations, lists the options and fills a circle and the name', async ({ page }) => {
    await newGeofence(page)
    await page.getByRole('button', { name: 'Círculo' }).click()

    const request = page.waitForRequest((r) => new URL(r.url()).pathname === '/nominatim/search')
    await search(page).fill('Av del Libertador 6562')
    expect(new URL((await request).url()).searchParams.get('q')).toBe('Avenida del Libertador 6562')

    const options = page.getByRole('option')
    await expect(options).toHaveCount(2)
    await expect(options.first()).toHaveText(FIRST)

    await options.first().click()
    await expect(page.getByLabel('Radio (m)')).toHaveValue('100')
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(FIRST)
    await expect(page.getByTestId('address-pin')).toBeVisible()
    await expect(page.getByRole('option')).toHaveCount(0)
  })

  test('keeps the radius and the typed name when another address is chosen', async ({ page }) => {
    await newGeofence(page)
    await page.getByRole('button', { name: 'Círculo' }).click()
    await page.getByLabel('Nombre', { exact: true }).fill('Mi depósito')
    await search(page).fill('Libertador 6562')
    await page.getByRole('option').first().click()
    await page.getByLabel('Radio (m)').fill('250')

    await search(page).fill('Libertador 6562 Vicente')
    await page.getByRole('option').nth(1).click()
    await expect(page.getByLabel('Radio (m)')).toHaveValue('250')
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue('Mi depósito')
    await expect(page.getByTestId('address-pin')).toHaveCount(1)
  })

  test('with a polygon it only centers the map and drops a pin', async ({ page }) => {
    await newGeofence(page)
    await search(page).fill('Libertador 6562')
    await page.getByRole('option').first().click()

    await expect(page.getByTestId('address-pin')).toBeVisible()
    await expect(page.getByLabel('Radio (m)')).toHaveCount(0)
    await expect(page.getByText('Llevás 0.')).toBeVisible()
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(FIRST)
  })

  test('says so when nothing matches', async ({ page }) => {
    await page.route('**/nominatim/search*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
    await newGeofence(page)
    await search(page).fill('zzzzzz 99')
    await expect(page.getByText('Sin resultados')).toBeVisible()
  })

  test('shows an error when the search is rate limited', async ({ page }) => {
    await page.route('**/nominatim/search*', (route) => route.fulfill({ status: 429, body: 'slow down' }))
    await newGeofence(page)
    await search(page).fill('Corrientes 1000')
    await expect(page.getByRole('alert')).toContainText('Demasiadas búsquedas')
  })

  test('arrow keys and Enter pick an option without saving the form', async ({ page }) => {
    await newGeofence(page)
    await search(page).fill('Libertador 6562')
    await expect(page.getByRole('option')).toHaveCount(2)
    await search(page).press('ArrowDown')
    await expect(page.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true')
    await search(page).press('Enter')
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue('Avenida del Libertador 6562, Vicente López')
    await expect(page.getByRole('heading', { name: 'Nueva geocerca' })).toBeVisible()
  })

  test('Escape closes the list', async ({ page }) => {
    await newGeofence(page)
    await search(page).fill('Libertador 6562')
    await expect(page.getByRole('option')).toHaveCount(2)
    await search(page).press('Escape')
    await expect(page.getByRole('option')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Nueva geocerca' })).toBeVisible()
  })

  test('replaces the auto-filled name when a second address is picked', async ({ page }) => {
    await newGeofence(page)
    await search(page).fill('Libertador 6562')
    await page.getByRole('option').first().click()
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(FIRST)
    await search(page).fill('Libertador 6562 Vicente')
    await page.getByRole('option').nth(1).click()
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue('Avenida del Libertador 6562, Vicente López')
  })

  test('retries the same search after an error', async ({ page }) => {
    let calls = 0
    await page.route('**/nominatim/search*', (route) => {
      calls++
      return calls === 1
        ? route.fulfill({ status: 429, body: 'slow down' })
        : route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    })
    await newGeofence(page)
    await search(page).fill('Corrientes 1000')
    await expect(page.getByRole('alert')).toContainText('Demasiadas búsquedas')
    // Same search again (a trailing space is a new keystroke but the same normalized query)
    await search(page).fill('Corrientes 1000 ')
    await expect(page.getByText('Sin resultados')).toBeVisible()
    expect(calls).toBe(2)
  })

  test('a click on the pin does not add a vertex', async ({ page }) => {
    await newGeofence(page)
    await search(page).fill('Libertador 6562')
    await page.getByRole('option').first().click()
    await expect(page.getByText('Llevás 0.')).toBeVisible()
    await page.getByTestId('address-pin').click()
    await expect(page.getByText('Llevás 0.')).toBeVisible()
  })

  test('switching to circle after picking an address creates the 100 m circle there', async ({ page }) => {
    await newGeofence(page)
    await search(page).fill('Libertador 6562')
    await page.getByRole('option').first().click()
    await expect(page.getByLabel('Radio (m)')).toHaveCount(0)
    await page.getByRole('button', { name: 'Círculo' }).click()
    await expect(page.getByLabel('Radio (m)')).toHaveValue('100')
    await expect(page.getByText('Arrastrá el centro')).toBeVisible()
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 } })

  test('picking an address closes the drawer so the pin is visible', async ({ page }) => {
    await page.goto('/')
    await page.locator('button[aria-controls="live-list"]').click()
    await page.getByTestId('live-list').getByRole('button', { name: /^Geocercas/ }).click()
    await page.getByTitle('Crear geocerca').click()
    await search(page).fill('Libertador 6562')
    await page.getByRole('option').first().click()
    await expect(page.getByTestId('live-list')).toHaveAttribute('inert', '')
    await expect(page.getByTestId('address-pin')).toBeVisible()
    // The drawer comes back with the form intact
    await page.locator('button[aria-controls="live-list"]').click()
    await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue(FIRST)
  })
})
