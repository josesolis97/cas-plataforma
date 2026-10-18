import { describe, expect, it } from 'vitest'
import { exportFileName, geofenceFileName, scopeFileName } from './fileName'

describe('exportFileName', () => {
  it('joins report, parts and compact dates', () => {
    expect(exportFileName('geocercas', ['Flota', 'Todas'], '2026-03-01T08:00', '2026-03-08T09:00', 'csv')).toBe(
      'geocercas_Flota_Todas_20260301-20260308.csv',
    )
  })

  it('sanitizes file-system unsafe characters but keeps accents', () => {
    expect(exportFileName('entradas', ['Camión 5/Norte: "A"'], '2026-03-01', '2026-03-02', 'xlsx')).toBe(
      'entradas_Camión_5_Norte_A__20260301-20260302.xlsx',
    )
  })
})

describe('scopeFileName', () => {
  it('names the whole fleet, a group or a unit', () => {
    expect(scopeFileName({ kind: 'fleet' })).toBe('flota')
    expect(scopeFileName({ kind: 'group', name: 'Norte' })).toBe('Grupo Norte')
    expect(scopeFileName({ kind: 'unit', name: 'Camión 5' })).toBe('Camión 5')
  })

  it('falls back to "grupo" for an unresolved group, never "Grupo_"', () => {
    const name = exportFileName('geocercas', [scopeFileName({ kind: 'group' })], '2026-03-01', '2026-03-02', 'csv')
    expect(name).toBe('geocercas_grupo_20260301-20260302.csv')
  })
})

describe('geofenceFileName', () => {
  it('names all geofences, a known one or an unknown one', () => {
    expect(geofenceFileName('all')).toBe('todas')
    expect(geofenceFileName('single', 'Planta 1')).toBe('Planta 1')
    expect(geofenceFileName('single')).toBe('geocerca')
  })
})

describe('exportFileName part cap', () => {
  it('caps each part at 40 characters after sanitizing', () => {
    const long = 'A/'.repeat(40)
    const name = exportFileName('geocercas', [long, 'B'], '2026-03-01', '2026-03-02', 'csv')
    expect(name).toBe(`geocercas_${'A_'.repeat(20)}_B_20260301-20260302.csv`)
  })

  it('keeps short parts byte-identical (Entradas / Km)', () => {
    expect(exportFileName('kilometraje', ['Flota'], '2026-03-01', '2026-03-02', 'pdf')).toBe('kilometraje_Flota_20260301-20260302.pdf')
  })
})
