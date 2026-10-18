import { dayjs } from '@/lib/format'

/** Deja letras, números, "_" y "-"; el resto (espacios, "/", ":", comillas…) pasa a "_" */
const safe = (s: string) => s.replace(/[^\p{L}\p{N}_-]+/gu, '_')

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
