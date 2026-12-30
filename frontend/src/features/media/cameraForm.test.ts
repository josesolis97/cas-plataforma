import { describe, expect, it } from 'vitest'
import { isPending, videoStart } from './cameraForm'
import type { CameraRequest } from './cameraService'

const NOW = Date.parse('2026-12-30T12:00:00Z')

describe('videoStart', () => {
  it('cuenta los minutos hacia atrás desde ahora', () => {
    expect(videoStart('2', '', NOW)).toBe(NOW / 1000 - 120)
  })

  it('toma la hora elegida en la zona del navegador', () => {
    expect(videoStart('custom', '2026-12-30T08:30', NOW)).toBe(new Date(2026, 11, 30, 8, 30).getTime() / 1000)
  })

  it('rechaza una fecha vacía', () => {
    expect(videoStart('custom', '', NOW)).toBeNull()
  })
})

describe('isPending', () => {
  it('solo mientras el archivo no llegó', () => {
    const r = (state: CameraRequest['state']) => ({ state }) as CameraRequest
    expect([r('waiting'), r('sending'), r('done'), r('failed'), null].map(isPending)).toEqual([true, true, false, false, false])
  })
})
