import { dayjs } from '@/lib/format'

/** Largo máximo de cada parte del nombre, ya saneada */
const MAX_PART = 40

/** Deja letras, números, "_" y "-"; el resto (espacios, "/", ":", comillas…) pasa a "_". Acota el largo */
const safe = (s: string) => s.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, MAX_PART)

/** Alcance del reporte para el nombre del archivo; un grupo sin resolver no deja "Grupo_" colgando */
export function scopeFileName(scope: { kind: 'fleet' } | { kind: 'group' | 'unit'; name?: string }): string {
  if (scope.kind === 'fleet') return 'flota'
  if (scope.kind === 'group') return scope.name ? `Grupo ${scope.name}` : 'grupo'
  return scope.name ?? ''
}

/** Geocerca del reporte para el nombre del archivo */
export const geofenceFileName = (which: 'all' | 'single', name?: string): string =>
  which === 'all' ? 'todas' : (name ?? 'geocerca')

/** Nombre de archivo de un reporte: `<reporte>_<partes>_<desde>-<hasta>.<ext>` */
export function exportFileName(
  report: string,
  parts: string[],
  from: string | Date,
  to: string | Date,
  ext: string,
): string {
  const day = (d: string | Date) => dayjs(d).format('YYYYMMDD')
  return [report, ...parts.map(safe), `${day(from)}-${day(to)}`].join('_') + `.${ext}`
}
