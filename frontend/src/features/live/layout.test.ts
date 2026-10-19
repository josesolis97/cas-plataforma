import { describe, expect, it } from 'vitest'
import { listDocked, overlayInsets } from './layout'

describe('listDocked', () => {
  it('es un cajón en móvil, con o sin selección', () => {
    expect(listDocked(360, false)).toBe(false)
    expect(listDocked(767, true)).toBe(false)
  })

  it('en tablet queda fija solo mientras no hay panel de unidad', () => {
    expect(listDocked(768, false)).toBe(true)
    expect(listDocked(1023, false)).toBe(true)
    expect(listDocked(768, true)).toBe(false)
    expect(listDocked(1023, true)).toBe(false)
  })

  it('en laptop y escritorio siempre está fija', () => {
    expect(listDocked(1024, true)).toBe(true)
    expect(listDocked(1920, true)).toBe(true)
    expect(listDocked(1366, false)).toBe(true)
  })
})

describe('overlayInsets', () => {
  it('en móvil reserva la parte baja para la hoja de la unidad', () => {
    expect(overlayInsets(360, 640, false)).toEqual({ top: 0, left: 0, right: 0, bottom: 0 })
    expect(overlayInsets(360, 640, true)).toEqual({ top: 0, left: 0, right: 0, bottom: 352 })
  })

  it('en laptop reserva lista a la izquierda y panel a la derecha', () => {
    expect(overlayInsets(1366, 768, false)).toEqual({ top: 0, left: 360, right: 0, bottom: 0 })
    expect(overlayInsets(1366, 768, true)).toEqual({ top: 0, left: 360, right: 420, bottom: 0 })
  })

  it('en tablet con panel no reserva la lista, que pasa a ser un cajón', () => {
    expect(overlayInsets(768, 1024, true)).toEqual({ top: 0, left: 0, right: 420, bottom: 0 })
    expect(overlayInsets(768, 1024, false)).toEqual({ top: 0, left: 360, right: 0, bottom: 0 })
  })

  it('respeta los cortes exactos: 767 es móvil, 1023 tablet y 1024 laptop', () => {
    expect(overlayInsets(767, 1000, true)).toEqual({ top: 0, left: 0, right: 0, bottom: 550 })
    expect(overlayInsets(1023, 768, true)).toEqual({ top: 0, left: 0, right: 420, bottom: 0 })
    expect(overlayInsets(1023, 768, false)).toEqual({ top: 0, left: 360, right: 0, bottom: 0 })
    expect(overlayInsets(1024, 768, true)).toEqual({ top: 0, left: 360, right: 420, bottom: 0 })
  })
})
