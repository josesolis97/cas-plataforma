import { dayjs } from '@/lib/format'
import { downloadXlsx, type XlsxSheet } from '../reports/excel'
import { REPORT_HEAD, TRUNCATED_NOTICE, reportPdfRows, reportXlsxRows } from './reportView'
import type { WaitReportRow } from './service'

// Exports of the "Tiempos de espera" report. They take the rows already on screen (the same query result), so the
// file and the view cannot differ; jsPDF and the Excel library load only when the user exports.

const WIDTHS = [24, 26, 20, 20, 20, 14, 16, 14, 11, 14]

export function waitReportSheets(rows: WaitReportRow[], truncated: boolean): XlsxSheet[] {
  const data: XlsxSheet = {
    name: 'Tiempos de espera',
    columns: REPORT_HEAD.map((header, i) => ({ header, width: WIDTHS[i]! })),
    rows: reportXlsxRows(rows),
  }
  if (!truncated) return [data]
  // A separate sheet keeps the data sheet clean for filtering and says so in its tab
  return [data, { name: 'Resultado truncado', columns: [{ header: 'Aviso', width: 90 }], rows: [[TRUNCATED_NOTICE]] }]
}

export const downloadWaitXlsx = (fileName: string, rows: WaitReportRow[], truncated: boolean) =>
  downloadXlsx(fileName, waitReportSheets(rows, truncated))

export interface PdfHeader {
  from: string
  to: string
  unit: string
  geofence: string
  exceeded: boolean
  sinOperacion: boolean
  truncated: boolean
  generated: string
}

const dmy = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`

export function pdfHeaderLines(h: PdfHeader): string[] {
  const filters = [`Unidades: ${h.unit}`, `Geocerca: ${h.geofence}`, ...(h.exceeded ? ['Solo superadas'] : []), ...(h.sinOperacion ? ['Solo sin operación'] : [])]
  return [
    `Período: ${dmy(h.from)} al ${dmy(h.to)} (por la fecha de entrada)`,
    filters.join(' · '),
    ...(h.truncated ? [TRUNCATED_NOTICE] : []),
    `Generado: ${h.generated}`,
  ]
}

const MARGIN = 12
const BRAND: [number, number, number] = [224, 24, 40]
const HEAD_FILL: [number, number, number] = [230, 237, 246]

/** Lets the browser paint (the "Generando PDF…" state) before the synchronous jsPDF work blocks the page */
export const nextPaint = () =>
  new Promise<void>((resolve) => {
    const done = () => setTimeout(resolve, 0)
    // A hidden tab never fires a frame; the timer is the fallback
    const fallback = setTimeout(done, 100)
    requestAnimationFrame(() => {
      clearTimeout(fallback)
      done()
    })
  })

export async function downloadWaitPdf(input: { rows: WaitReportRow[]; header: Omit<PdfHeader, 'generated'>; fileName: string }) {
  await nextPaint()
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  doc.setFontSize(16)
  doc.setTextColor(...BRAND)
  doc.text('CAS Tecnología — Tiempos de espera', MARGIN, 16)
  doc.setFontSize(9)
  doc.setTextColor(60)
  const lines = pdfHeaderLines({ ...input.header, generated: dayjs().format('DD/MM/YYYY HH:mm') })
  doc.text(lines, MARGIN, 22)
  autoTable(doc, {
    startY: 22 + lines.length * 4 + 3,
    styles: { fontSize: 7, cellPadding: 1.2 },
    headStyles: { fillColor: HEAD_FILL, textColor: 20, fontStyle: 'bold' },
    margin: { left: MARGIN, right: MARGIN },
    head: [REPORT_HEAD],
    body: reportPdfRows(input.rows),
    columnStyles: { 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' } },
  })
  doc.save(input.fileName)
}
