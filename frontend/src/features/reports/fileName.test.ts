import { describe, expect, it } from 'vitest'
import { exportFileName } from './fileName'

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
