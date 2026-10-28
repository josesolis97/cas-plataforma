import { describe, expect, it } from 'vitest'
import { PAGE_SIZE, paginate } from './pagination'

describe('paginate', () => {
  it('uses 100 rows per page', () => expect(PAGE_SIZE).toBe(100))

  it('covers a partial last page', () => {
    expect(paginate(250, 3)).toEqual({ page: 3, totalPages: 3, start: 200, end: 250, from: 201, to: 250 })
  })

  it('covers a full first page', () => {
    expect(paginate(250, 1)).toEqual({ page: 1, totalPages: 3, start: 0, end: 100, from: 1, to: 100 })
  })

  it('has a single page for exactly one page of rows', () => {
    expect(paginate(100, 1)).toMatchObject({ totalPages: 1, start: 0, end: 100 })
  })

  it('adds a page for one extra row', () => {
    expect(paginate(101, 2)).toMatchObject({ totalPages: 2, start: 100, end: 101, from: 101, to: 101 })
  })

  it('clamps out-of-range and invalid pages', () => {
    expect(paginate(250, 99).page).toBe(3)
    expect(paginate(250, 0).page).toBe(1)
    expect(paginate(250, -4).page).toBe(1)
    expect(paginate(250, Number.NaN).page).toBe(1)
  })

  it('handles no rows', () => {
    expect(paginate(0, 1)).toEqual({ page: 1, totalPages: 1, start: 0, end: 0, from: 0, to: 0 })
  })

  it('accepts a custom page size', () => {
    expect(paginate(25, 2, 10)).toMatchObject({ totalPages: 3, start: 10, end: 20 })
  })
})
