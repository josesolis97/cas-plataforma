import { describe, expect, it } from 'vitest'
import { errorMessage } from './errors'

const cases: [string, number, Parameters<typeof errorMessage>[1], string][] = [
  ['400 write', 400, { write: true }, 'No se pudo guardar. Puede que no tengas permiso para este cambio o que los datos no sean válidos.'],
  ['400 permissions write', 400, { write: true, permissions: true }, 'No tenés permiso para hacer este cambio.'],
  ['400 read', 400, undefined, 'Los datos no son válidos. Revisalos e intentá de nuevo.'],
  ['409', 409, { write: true }, 'Los datos no son válidos. Revisalos e intentá de nuevo.'],
  ['422', 422, { write: true }, 'Los datos no son válidos. Revisalos e intentá de nuevo.'],
  ['401', 401, undefined, 'Tu sesión expiró. Iniciá sesión de nuevo.'],
  ['403', 403, { write: true }, 'No tenés permiso para realizar esta acción.'],
  ['404', 404, undefined, 'Este elemento ya no existe. Actualizá la pantalla.'],
  ['network', 0, undefined, 'No pudimos completar la acción. Intentá de nuevo más tarde.'],
  ['500', 500, undefined, 'No pudimos completar la acción. Intentá de nuevo más tarde.'],
  ['503', 503, { write: true }, 'No pudimos completar la acción. Intentá de nuevo más tarde.'],
]

describe('errorMessage', () => {
  it.each(cases)('%s', (_n, status, ctx, expected) => {
    expect(errorMessage(status, ctx)).toBe(expected)
  })

  it('never names the vendor nor the old duplicate wording', () => {
    for (const status of [0, 400, 401, 403, 404, 409, 422, 500, 502, 503, 418]) {
      for (const ctx of [undefined, { write: true }, { write: true, permissions: true }]) {
        const msg = errorMessage(status, ctx)
        expect(msg).not.toMatch(/traccar/i)
        expect(msg).not.toMatch(/ya existe un registro igual/i)
      }
    }
  })
})
