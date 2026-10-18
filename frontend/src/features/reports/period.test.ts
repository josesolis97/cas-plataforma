import { describe, expect, it } from 'vitest'
import { dayjs } from '@/lib/format'
import { presetRange, rangeProblem, type PeriodPreset } from './period'

const NOW = dayjs('2026-03-10T15:30')
const FORMAT = 'YYYY-MM-DDTHH:mm'

describe('presetRange', () => {
  const today: PeriodPreset = { label: 'Hoy', range: (now) => [now.startOf('day'), now] }

  it('formats the preset range with the given input format', () => {
    expect(presetRange(today, FORMAT, NOW)).toEqual({ from: '2026-03-10T00:00', to: '2026-03-10T15:30' })
    expect(presetRange(today, 'YYYY-MM-DD', NOW)).toEqual({ from: '2026-03-10', to: '2026-03-10' })
  })
})

describe('rangeProblem', () => {
  it('rejects invalid dates', () => {
    expect(rangeProblem('', '2026-03-10T10:00', 7)).toBe('Fechas no válidas.')
  })

  it('requires "to" after "from"', () => {
    expect(rangeProblem('2026-03-10T10:00', '2026-03-10T10:00', 7)).toBe('La fecha "hasta" debe ser posterior a "desde".')
  })

  it('enforces the day cap and appends the optional suffix', () => {
    expect(rangeProblem('2026-03-01T00:00', '2026-03-09T00:00', 7)).toBe('El rango máximo es de 7 días.')
    expect(rangeProblem('2026-03-01T00:00', '2026-03-09T00:00', 3, ' para un grupo')).toBe(
      'El rango máximo es de 3 días para un grupo.',
    )
  })

  it('accepts a range exactly at the cap', () => {
    expect(rangeProblem('2026-03-01T00:00', '2026-03-08T00:00', 7)).toBeNull()
  })
})
