import { describe, expect, it } from 'vitest'
import { ApiError } from '../types'
import { isRetryable } from './retry'

describe('isRetryable', () => {
  it.each([
    [new ApiError(0, 'network', 'x'), true],
    [new ApiError(503, 'unavailable', 'x'), true],
    [new ApiError(500, 'server', 'x'), true],
    [new ApiError(502, 'server', 'x'), true],
    [new ApiError(401, 'unauthorized', 'x'), false],
    [new ApiError(401, 'totp_required', 'x'), false],
    [new ApiError(400, 'server', 'x'), false],
    [new ApiError(404, 'server', 'x'), false],
    [new Error('boom'), false],
    ['boom', false],
  ])('decides %j', (error, expected) => {
    expect(isRetryable(error)).toBe(expected)
  })
})
