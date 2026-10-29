import type { Cell, Sheet } from 'write-excel-file/browser'
import { dayjs } from '@/lib/format'

// Exportación a Excel (.xlsx). La librería se carga recién al exportar, para no sumar peso a la app.

export interface XlsxColumn {
  header: string
  /** Ancho en caracteres */
  width: number
}

export interface XlsxSheet {
  name: string
  columns: XlsxColumn[]
  rows: Cell[][]
}

const HEADER = { fontWeight: 'bold', backgroundColor: '#E6EDF6', borderStyle: 'thin' } as const

/**
 * Fecha y hora como celda de Excel. Excel no maneja zonas horarias: se escribe la hora local
 * tal como se ve en la plataforma, para que coincida con la pantalla.
 */
export const xlsxDateTime = (iso: string): Cell => ({
  value: new Date(dayjs(iso).format('YYYY-MM-DDTHH:mm:ss') + 'Z'),
  type: Date,
  format: 'dd/mm/yyyy hh:mm:ss',
})

/** Calendar day (YYYY-MM-DD) as an Excel date, with no time */
export const xlsxDate = (ymd: string): Cell => ({
  value: new Date(ymd + 'T00:00:00Z'),
  type: Date,
  format: 'dd/mm/yyyy',
})

/** Km with two decimals, still a number so it can be summed */
export const xlsxKm = (km: number): Cell => ({ value: km, type: Number, format: '#,##0.00' })

/** Duración como tiempo de Excel ([h]:mm:ss, o el formato dado): se puede sumar y filtrar */
export const xlsxDuration = (ms: number, format = '[h]:mm:ss'): Cell => ({ value: ms / 86_400_000, type: Number, format })

export async function downloadXlsx(fileName: string, sheets: XlsxSheet[]) {
  const { default: writeXlsxFile } = await import('write-excel-file/browser')
  const data: Sheet<never>[] = sheets.map((s) => ({
    sheet: s.name,
    columns: s.columns.map((c) => ({ width: c.width })),
    stickyRowsCount: 1,
    data: [s.columns.map((c) => ({ value: c.header, ...HEADER })), ...s.rows],
  }))
  await writeXlsxFile(data).toFile(fileName)
}
