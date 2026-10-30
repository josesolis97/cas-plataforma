import { describe, expect, it } from 'vitest'
import { boundsOf } from './bounds'

describe('boundsOf', () => {
  it('returns null without points', () => {
    expect(boundsOf([])).toBeNull()
  })

  it('collapses a single point into a degenerate box', () => {
    expect(boundsOf([[-58.4, -34.6]])).toEqual([
      [-58.4, -34.6],
      [-58.4, -34.6],
    ])
  })

  it('returns southwest and northeast corners', () => {
    expect(
      boundsOf([
        [-58.4, -34.6],
        [-58.1, -34.9],
        [-58.7, -34.5],
      ]),
    ).toEqual([
      [-58.7, -34.9],
      [-58.1, -34.5],
    ])
  })
})
