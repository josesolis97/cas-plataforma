import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchOsrmMatch, retryDelayMs } from './osrm'

const reply = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })

describe('retryDelayMs', () => {
  it('honours Retry-After in seconds, capped', () => {
    expect(retryDelayMs('2', 0)).toBe(2000)
    expect(retryDelayMs('999', 0)).toBe(10_000)
  })
  it('backs off when there is no usable header', () => {
    expect(retryDelayMs(null, 0)).toBe(1000)
    expect(retryDelayMs('soon', 1)).toBe(2000)
    expect(retryDelayMs(null, 2)).toBe(4000)
  })
})

describe('fetchOsrmMatch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('retries a 429 up to 3 times and then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply(429, {}, { 'Retry-After': '1' }))
      .mockResolvedValueOnce(reply(429))
      .mockResolvedValueOnce(reply(429))
      .mockResolvedValueOnce(reply(200, { code: 'Ok' }))
    vi.stubGlobal('fetch', fetchMock)
    const p = fetchOsrmMatch('/osrm/match/x')
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(p).resolves.toEqual({ code: 'Ok' })
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('gives up after 3 retries', async () => {
    const fetchMock = vi.fn(async () => reply(429))
    vi.stubGlobal('fetch', fetchMock)
    const p = fetchOsrmMatch('/osrm/match/x')
    const assertion = expect(p).rejects.toThrow('OSRM 429')
    await vi.advanceTimersByTimeAsync(20_000)
    await assertion
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('does not retry other errors, but a 400 with an OSRM code is an answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(500)))
    await expect(fetchOsrmMatch('/osrm/match/x')).rejects.toThrow('OSRM 500')
    vi.stubGlobal('fetch', vi.fn(async () => reply(400, { code: 'NoMatch' })))
    await expect(fetchOsrmMatch('/osrm/match/x')).resolves.toEqual({ code: 'NoMatch' })
  })
})
