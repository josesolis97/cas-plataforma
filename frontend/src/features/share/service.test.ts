import { afterEach, describe, expect, it, vi } from 'vitest'
import { createShare, fetchMyShares } from './service'

const stub = (status: number, body: unknown = {}) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
const fail = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as Error

afterEach(() => vi.unstubAllGlobals())

describe('share errors', () => {
  it('identity conflict message does not name the vendor', async () => {
    stub(409, { error: 'identity_conflict' })
    const err = await fail(createShare({ kind: 'device', id: 1 }, 1))
    expect(err.message).toBe('Ya existe un usuario con la misma identidad en la plataforma: no se eliminó nada')
    expect(err.message).not.toMatch(/traccar/i)
  })

  it('other failures use the mapped copy', async () => {
    stub(500)
    const err = await fail(fetchMyShares())
    expect(err.message).toBe('No pudimos completar la acción. Intentá de nuevo más tarde.')
    stub(400)
    expect((await fail(fetchMyShares())).message).toBe('Los datos no son válidos. Revisalos e intentá de nuevo.')
  })
})
