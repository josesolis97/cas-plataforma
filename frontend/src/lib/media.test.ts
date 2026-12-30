import { describe, expect, it } from 'vitest'
import { needsConversion, playableFile } from './media'

describe('playableFile', () => {
  it('pide la copia .mp4 de los videos .h265', () => {
    expect(playableFile('20261230084123.h265')).toBe('20261230084123.mp4')
    expect(playableFile('A.H265')).toBe('A.mp4')
  })

  it('no toca los demás archivos', () => {
    expect(playableFile('20261229161407.jpg')).toBe('20261229161407.jpg')
    expect(playableFile('video.mp4')).toBe('video.mp4')
    expect(playableFile('x.h265.jpg')).toBe('x.h265.jpg')
  })
})

describe('needsConversion', () => {
  it('solo los .h265 esperan una copia', () => {
    expect(needsConversion('v.h265')).toBe(true)
    expect(needsConversion('v.mp4')).toBe(false)
    expect(needsConversion('f.jpg')).toBe(false)
  })
})
