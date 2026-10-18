import { dayjs } from '@/lib/format'

type Dayjs = ReturnType<typeof dayjs>

/** Atajo de período: devuelve [desde, hasta] a partir de "ahora" */
export interface PeriodPreset {
  label: string
  range: (now: Dayjs) => readonly [Dayjs, Dayjs]
}

export const DATETIME_FORMAT = 'YYYY-MM-DDTHH:mm'

/** Rango del atajo con el formato del input (datetime-local o date) */
export function presetRange(preset: PeriodPreset, format: string, now = dayjs()) {
  const [from, to] = preset.range(now)
  return { from: from.format(format), to: to.format(format) }
}

/** Valida un rango datetime-local con tope de días; `suffix` aclara el tope ("para un grupo") */
export function rangeProblem(from: string, to: string, maxDays: number, suffix = ''): string | null {
  const f = dayjs(from)
  const t = dayjs(to)
  if (!f.isValid() || !t.isValid()) return 'Fechas no válidas.'
  if (!t.isAfter(f)) return 'La fecha "hasta" debe ser posterior a "desde".'
  if (t.diff(f, 'day', true) > maxDays) return `El rango máximo es de ${maxDays} días${suffix}.`
  return null
}
