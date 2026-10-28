import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api'
import {
  createDocument,
  deleteFile,
  DocsError,
  fetchDocuments,
  fetchExpiries,
  fileUrl,
  MAX_FILE_BYTES,
  updateDocument,
  uploadFile,
  validateFile,
} from './service'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const stub = (res: Response) => {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => res)
  vi.stubGlobal('fetch', fn)
  return fn
}
const fail = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as DocsError

afterEach(() => vi.unstubAllGlobals())

const file = (type: string, size = 10, name = 'doc.pdf') => new File([new Uint8Array(size)], name, { type })

describe('requests', () => {
  it('reads the documents of a device with the session cookie', async () => {
    const body = { asOf: '2026-10-28', nextRolloverAt: 'x', canEdit: true, documents: [], missingTypes: ['VTV'] }
    const fn = stub(json(200, body))
    expect(await fetchDocuments(7)).toEqual(body)
    expect(fn.mock.calls[0]![0]).toBe('/docs-api/devices/7/documents')
    expect(fn.mock.calls[0]![1]).toMatchObject({ credentials: 'same-origin' })
  })

  it('reads the fleet expiries from the same service', async () => {
    const body = { asOf: '2026-10-28', nextRolloverAt: 'x', canEdit: false, alertCount: 1, items: [] }
    const fn = stub(json(200, body))
    expect(await fetchExpiries()).toEqual(body)
    expect(fn.mock.calls[0]![0]).toBe('/docs-api/expiries')
    expect(fn.mock.calls[0]![1]).toMatchObject({ credentials: 'same-origin' })
  })

  it('creates a document with JSON, with a null expiry for "Sin vencimiento"', async () => {
    const fn = stub(json(201, {}))
    await createDocument(7, { type: 'SEGURO', expiresOn: null, number: '123' })
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe('/docs-api/devices/7/documents')
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' })
    expect((init!.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect(JSON.parse(init!.body as string)).toEqual({ type: 'SEGURO', expiresOn: null, number: '123' })
  })

  it('patches a document', async () => {
    const fn = stub(json(200, {}))
    await updateDocument(3, { expiresOn: null })
    expect(fn.mock.calls[0]![0]).toBe('/docs-api/documents/3')
    expect(fn.mock.calls[0]![1]).toMatchObject({ method: 'PATCH', body: '{"expiresOn":null}' })
  })

  it('uploads the raw file with its type and an encoded name', async () => {
    const fn = stub(json(200, {}))
    const f = file('application/pdf', 10, 'Póliza 2026 ñ.pdf')
    await uploadFile(3, f)
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe('/docs-api/documents/3/file')
    expect(init).toMatchObject({ method: 'PUT', body: f, credentials: 'same-origin' })
    const headers = init!.headers as Record<string, string>
    expect(headers['Content-Type']).toBe('application/pdf')
    expect(headers['X-File-Name']).toBe(encodeURIComponent('Póliza 2026 ñ.pdf'))
  })

  it('removes a file and tolerates the empty 204 answer', async () => {
    const fn = stub(new Response(null, { status: 204 }))
    await expect(deleteFile(3)).resolves.toBeUndefined()
    expect(fn.mock.calls[0]![1]).toMatchObject({ method: 'DELETE' })
  })

  it('builds view and download URLs', () => {
    expect(fileUrl(3)).toBe('/docs-api/documents/3/file')
    expect(fileUrl(3, true)).toBe('/docs-api/documents/3/file?download=1')
  })
})

describe('errors', () => {
  it.each([
    [409, 'duplicate_type', 'Este vehículo ya tiene un documento de ese tipo. Editá el existente.'],
    [415, 'unsupported_file', 'El archivo debe ser PDF, JPG o PNG y su contenido tiene que coincidir con ese formato.'],
    [415, 'content_type', 'El archivo debe ser PDF, JPG o PNG.'],
    [413, 'file_too_large', 'El archivo supera el máximo de 10 MB.'],
    [503, 'busy', 'El servidor está recibiendo otras subidas. Probá de nuevo en unos segundos.'],
    [507, 'insufficient_storage', 'No hay espacio de almacenamiento disponible. Avisá a un administrador.'],
    [400, 'empty_file', 'El archivo está vacío.'],
    [503, 'traccar_unavailable', 'No se pudo verificar tu acceso a la unidad. Probá de nuevo en unos minutos.'],
    [403, 'forbidden_origin', 'La solicitud fue rechazada. Recargá la página e intentá de nuevo.'],
    [403, 'readonly', 'Tu usuario es de solo lectura.'],
    [400, 'invalid_date', 'La fecha de vencimiento no es válida.'],
    [400, 'invalid_field', 'Alguno de los datos es demasiado largo o no es válido.'],
    [400, 'invalid_type', 'El tipo de documento no es válido.'],
    [400, 'invalid_file_name', 'El nombre del archivo no es válido.'],
    [404, 'not_found', 'El documento ya no existe o no tenés acceso a esta unidad.'],
  ])('%i %s has its own Spanish message', async (status, code, message) => {
    stub(json(status, { error: code }))
    const err = await fail(createDocument(1, { type: 'VTV' }))
    expect(err).toBeInstanceOf(DocsError)
    expect(err.reason).toBe(code)
    expect(err.message).toBe(message)
  })

  it('a 404 on the list of a device speaks about access to the documents, not about one document', async () => {
    stub(json(404, { error: 'not_found' }))
    const err = await fail(fetchDocuments(1))
    expect(err.reason).toBe('not_found')
    expect(err.message).toBe('No tenés acceso a los documentos de esta unidad.')
  })

  it.each([
    ['no items', { asOf: 'x', nextRolloverAt: 'x', canEdit: true, alertCount: 1 }],
    ['items that is not a list', { asOf: 'x', nextRolloverAt: 'x', canEdit: true, alertCount: 1, items: {} }],
    ['no alertCount', { asOf: 'x', nextRolloverAt: 'x', canEdit: true, items: [] }],
    ['a text alertCount', { asOf: 'x', nextRolloverAt: 'x', canEdit: true, alertCount: '3', items: [] }],
    ['a JSON null', null],
  ])('rejects a 200 expiries answer with %s as the service being down', async (_name, body) => {
    stub(json(200, body))
    const err = await fail(fetchExpiries())
    expect(err).toBeInstanceOf(DocsError)
    expect(err.code).toBe('unavailable')
  })

  it('a 503 on the expiries speaks about the list, not about one unit', async () => {
    stub(json(503, { error: 'traccar_unavailable' }))
    const err = await fail(fetchExpiries())
    expect(err.reason).toBe('traccar_unavailable')
    expect(err.message).toBe('No se pudieron cargar los vencimientos ahora. Probá de nuevo en unos minutos.')
  })

  it('a bodyless 502 on the expiries is the service being down', async () => {
    stub(new Response('', { status: 502 }))
    expect((await fail(fetchExpiries())).code).toBe('unavailable')
  })

  it('maps any invalid_* code that has no dedicated copy to a generic validation message', async () => {
    stub(json(400, { error: 'invalid_whatever' }))
    expect((await fail(fetchDocuments(1))).message).toBe('Los datos no son válidos. Revisalos e intentá de nuevo.')
  })

  it('maps the nginx 413 and 415 answers that carry no JSON body', async () => {
    stub(new Response('<html>413</html>', { status: 413 }))
    expect((await fail(uploadFile(1, file('application/pdf')))).message).toBe('El archivo supera el máximo de 10 MB.')
    stub(new Response('', { status: 415 }))
    expect((await fail(uploadFile(1, file('application/pdf')))).reason).toBe('unsupported_file')
  })

  it('treats 502/504 as the service being down', async () => {
    stub(new Response('', { status: 502 }))
    const err = await fail(fetchDocuments(1))
    expect(err.code).toBe('unavailable')
    expect(err.message).toBe('El servicio de documentos no responde ahora, probá de nuevo en unos minutos')
  })

  it('rejects the SPA index.html that nginx answers when the service is not deployed', async () => {
    stub(new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect((await fail(fetchDocuments(1))).code).toBe('unavailable')
  })

  it('401 is an ApiError unauthorized', async () => {
    stub(json(401, { error: 'unauthorized' }))
    const err = await fetchDocuments(1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).code).toBe('unauthorized')
  })

  it('network failures say the service could not be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('x'))))
    const err = await fail(fetchDocuments(1))
    expect(err.code).toBe('network')
  })
})

describe('validateFile', () => {
  it.each(['application/pdf', 'image/jpeg', 'image/png'])('accepts %s', (type) => {
    expect(validateFile(file(type))).toBeNull()
  })

  it('accepts exactly 10 MB and rejects one byte more', () => {
    expect(validateFile(file('application/pdf', MAX_FILE_BYTES))).toBeNull()
    expect(validateFile(file('application/pdf', MAX_FILE_BYTES + 1))).toBe('El archivo supera el máximo de 10 MB.')
  })

  it('rejects other types, a missing type and empty files', () => {
    expect(validateFile(file('image/gif'))).toMatch(/PDF, JPG o PNG/)
    expect(validateFile(file(''))).toMatch(/PDF, JPG o PNG/)
    expect(validateFile(file('application/pdf', 0))).toBe('El archivo está vacío.')
  })
})
