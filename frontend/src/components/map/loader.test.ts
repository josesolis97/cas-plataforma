import { describe, expect, it, vi } from 'vitest'
import { createLoader } from './loader'

describe('createLoader', () => {
  it('runs the import once however many times it is requested', async () => {
    const importer = vi.fn(async () => ({ ok: true }))
    const loader = createLoader(importer)
    const [a, b] = await Promise.all([loader.load(), loader.load()])
    loader.prefetch()
    expect(importer).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
  })

  it('prefetch warms the same promise that load returns', async () => {
    const importer = vi.fn(async () => 'mod')
    const loader = createLoader(importer)
    loader.prefetch()
    await expect(loader.load()).resolves.toBe('mod')
    expect(importer).toHaveBeenCalledTimes(1)
  })

  it('does not throw on a failed prefetch and retries on the next load', async () => {
    const importer = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('mod')
    const loader = createLoader(importer)
    loader.prefetch()
    await new Promise((r) => setTimeout(r))
    await expect(loader.load()).resolves.toBe('mod')
    expect(importer).toHaveBeenCalledTimes(2)
  })
})
