import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './test.ts'

// These tests set their own viewport, so they only need to run once: in the project flagged `runsOnce`.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.runsOnce, 'sets its own viewport; runs once')
})
test.use({ viewport: { width: 1366, height: 768 } })

const devices = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 'devices.json'), 'utf8')) as { attributes: Record<string, unknown> }[]
const reply = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

interface Sent {
  puts: unknown[]
  deletes: number
}

/** The sensor routes of one unit, stateful like the service: PUT stores, DELETE clears. */
async function sensorService(page: Page, initial: unknown = null, putStatus: () => number = () => 200): Promise<Sent> {
  const sent: Sent = { puts: [], deletes: 0 }
  let current = initial
  await page.route('**/wait-api/devices/*/sensor', async (route) => {
    const method = route.request().method()
    if (method === 'PUT') {
      const body = route.request().postDataJSON() as unknown
      sent.puts.push(body)
      const status = putStatus()
      if (status !== 200) return route.fulfill(reply(status, { error: 'invalid_value', field: 'value' }))
      current = body
      return route.fulfill(reply(200, { deviceId: 1, ...(body as object) }))
    }
    if (method === 'DELETE') {
      sent.deletes += 1
      current = null
      return route.fulfill({ status: 204 })
    }
    return route.fulfill(reply(200, { sensor: current }))
  })
  return sent
}

async function open(page: Page) {
  await page.goto('/units/1')
  await page.getByRole('button', { name: 'Sensor de operación' }).click()
}

test.describe('admin', () => {
  test.use({ role: 'admin' })

  test('shows the explanation, the GPS note and the reported attributes with their current values', async ({ page }) => {
    await sensorService(page)
    await open(page)
    await expect(page.getByText('La espera termina cuando este sensor se activa. Sin sensor, se mide el tiempo total en la geocerca.')).toBeVisible()
    await expect(page.getByText('Si la unidad no tiene señal GPS al abrir, Traccar descarta esa posición y la apertura puede no registrarse.')).toBeVisible()
    const hint = page.getByTestId('filter-invalid-hint')
    await expect(hint).toHaveText('No encontramos filter.invalid = false en esta unidad. Si está definido en el grupo o en el servidor, podés ignorar este aviso.')
    await expect(hint).toHaveAttribute('role', 'status')
    await expect(page.getByRole('option', { name: 'in1 (ahora: true)' })).toBeAttached()
    await expect(page.getByRole('option', { name: 'power (ahora: 12.6)' })).toBeAttached()
    await expect(page.getByLabel('Condición')).toHaveValue('rising')
    await expect(page.getByRole('option', { name: 'Cuando cambia a (recomendado)' })).toBeAttached()
  })

  test('no warning when the unit already keeps fixes without GPS (filter.invalid = false)', async ({ page }) => {
    await sensorService(page)
    await page.route('**/api/devices', (route) =>
      route.fulfill(reply(200, devices.map((d) => ({ ...d, attributes: { ...d.attributes, 'filter.invalid': false } })))),
    )
    await open(page)
    await expect(page.getByLabel('Condición')).toBeVisible()
    await expect(page.getByTestId('filter-invalid-hint')).toHaveCount(0)
  })

  test('an attribute whose sample was cut cannot be an "equals" target', async ({ page }) => {
    await sensorService(page)
    await open(page)
    const cut = page.getByRole('option', { name: /^descripcion \(ahora: d+…\)$/ })
    await expect(cut).toBeEnabled()
    await page.getByLabel('Condición').selectOption('equals')
    await expect(cut).toBeDisabled()
    await page.getByLabel('Condición').selectOption('rising')
    await expect(cut).toBeEnabled()
  })

  test('in1 is true: picking it preselects false, and saving sends in1 / rising / false', async ({ page }) => {
    const sent = await sensorService(page)
    await open(page)
    await page.getByLabel('Atributo').selectOption('in1')
    await expect(page.getByLabel('Valor')).toHaveValue('false')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByText('Sensor guardado')).toBeVisible()
    expect(sent.puts).toEqual([{ attributeKey: 'in1', mode: 'rising', value: false }])
    await expect(page.getByTestId('sensor-saved')).toContainText('in1 · Cuando cambia a · false')
  })

  test('the equals mode explains that it fires at once when the value already matches', async ({ page }) => {
    const sent = await sensorService(page)
    await open(page)
    await page.getByLabel('Atributo').selectOption('io252')
    await page.getByLabel('Condición').selectOption('equals')
    await expect(page.getByText('Se activa enseguida si el valor ya coincide cuando la unidad entra en la geocerca.')).toBeVisible()
    await page.getByLabel('Valor').fill('1')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByText('Sensor guardado')).toBeVisible()
    expect(sent.puts).toEqual([{ attributeKey: 'io252', mode: 'equals', value: 1 }])
  })

  test('an invalid form sends nothing', async ({ page }) => {
    const sent = await sensorService(page)
    await open(page)
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Elegí el atributo')
    await page.getByLabel('Atributo').selectOption('power')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Indicá el valor')
    expect(sent.puts).toEqual([])
  })

  test('a saved sensor is shown and can be removed', async ({ page }) => {
    const sent = await sensorService(page, { attributeKey: 'in1', mode: 'rising', value: false })
    await open(page)
    await expect(page.getByTestId('sensor-saved')).toContainText('in1 · Cuando cambia a · false')
    await expect(page.getByLabel('Atributo')).toHaveValue('in1')
    await expect(page.getByLabel('Valor')).toHaveValue('false')
    await page.getByRole('button', { name: 'Quitar sensor' }).click()
    await expect(page.getByTestId('sensor-saved')).toHaveCount(0)
    expect(sent.deletes).toBe(1)
  })

  test('a service error keeps the form and shows the message', async ({ page }) => {
    const sent = await sensorService(page, null, () => 400)
    await open(page)
    await page.getByLabel('Atributo').selectOption('in1')
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('El valor no es válido')
    await expect(page.getByLabel('Valor')).toHaveValue('false')
    expect(sent.puts).toHaveLength(1)
  })

  test('when the service is down the section says so', async ({ page }) => {
    await page.route('**/wait-api/devices/*/sensor', (route) => route.fulfill({ status: 503, body: '' }))
    await open(page)
    await expect(page.getByRole('alert')).toContainText('no responde')
  })
})

test.describe('everybody else', () => {
  for (const role of ['user', 'readonly'] as const) {
    test.describe(role, () => {
      test.use({ role })
      test(`${role} has no sensor section and the service is never asked`, async ({ page }) => {
        const asked: string[] = []
        page.on('request', (r) => {
          if (r.url().includes('/wait-api/devices')) asked.push(r.url())
        })
        await page.goto('/units/1')
        await expect(page.getByRole('button', { name: 'Documentos' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Sensor de operación' })).toHaveCount(0)
        expect(asked).toEqual([])
      })
    })
  }
})
