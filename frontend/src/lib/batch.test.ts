import { describe, expect, it } from 'vitest'
import { runBatch } from './batch'

describe('runBatch', () => {
  it('returns ok results and failed items with their error', async () => {
    const boom = new Error('boom')
    const r = await runBatch([1, 2, 3], async (n) => {
      if (n === 2) throw boom
      return n * 10
    }, { limit: 4 })
    expect(r.ok).toEqual([{ item: 1, value: 10 }, { item: 3, value: 30 }])
    expect(r.failed).toEqual([{ item: 2, error: boom }])
  })

  it('never runs more than `limit` at once', async () => {
    let running = 0
    let peak = 0
    await runBatch([1, 2, 3, 4, 5, 6, 7, 8, 9], async () => {
      peak = Math.max(peak, ++running)
      await new Promise((r) => setTimeout(r, 1))
      running--
    }, { limit: 4 })
    expect(peak).toBe(4)
  })

  it('reports progress after every item, failures included', async () => {
    const seen: [number, number][] = []
    await runBatch([1, 2, 3], async (n) => {
      if (n === 1) throw new Error('x')
    }, { limit: 1, onProgress: (done, total) => seen.push([done, total]) })
    expect(seen).toEqual([[1, 3], [2, 3], [3, 3]])
  })

  it('retrying only the failed items leaves the successful ones alone', async () => {
    const calls: number[] = []
    let flaky = true
    const fn = async (n: number) => {
      calls.push(n)
      if (n === 2 && flaky) throw new Error('x')
    }
    const first = await runBatch([1, 2, 3], fn, { limit: 2 })
    flaky = false
    const second = await runBatch(first.failed.map((f) => f.item), fn, { limit: 2 })
    expect(second.failed).toEqual([])
    expect(calls.filter((n) => n === 1)).toHaveLength(1)
    expect(calls.filter((n) => n === 2)).toHaveLength(2)
  })

  it('stops scheduling new items once a fatal error shows up and reports it', async () => {
    const fatal = new Error('401')
    const calls: number[] = []
    const r = await runBatch([1, 2, 3, 4, 5], async (n) => {
      calls.push(n)
      if (n === 2) throw fatal
      return n
    }, { limit: 1, fatal: (e) => e === fatal })
    expect(r.fatal).toBe(fatal)
    expect(calls).toEqual([1, 2])
    expect(r.ok).toEqual([{ item: 1, value: 1 }])
    expect(r.failed.map((f) => f.item)).toEqual([2])
  })

  it('treats non-fatal errors as ordinary failures and keeps going', async () => {
    const r = await runBatch([1, 2, 3], async (n) => {
      if (n === 1) throw new Error('x')
    }, { limit: 1, fatal: () => false })
    expect(r.fatal).toBeUndefined()
    expect(r.ok).toHaveLength(2)
  })
})
