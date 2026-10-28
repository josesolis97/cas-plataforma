import { describe, expect, it } from 'vitest'
import { isAppNavigation } from './swNavigation'

describe('isAppNavigation', () => {
  it.each(['/', '/units/409', '/expiries', '/reports/route', '/shared'])('serves the app shell for %s', (path) => {
    expect(isAppNavigation(path)).toBe(true)
  })

  it.each([
    '/api/session',
    '/audit/',
    '/share-api/links',
    '/odometer-api/devices/1',
    '/docs-api/documents/1/file',
    '/docs-api/documents/1/file?download=1',
    '/wait-api/waits/live',
    '/wait-api/geofences',
    '/swagger/',
  ])('lets %s reach the network', (path) => {
    expect(isAppNavigation(path)).toBe(false)
  })
})
