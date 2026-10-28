import { dayjs, formatDateTime } from '@/lib/format'
import { cellText, dailyGrid, periodText, TRIP_HEAD, tripGrid, tripsTotal, type DailyMatrix } from '@/features/odometer/kmRows'
import { formatKm } from '@/features/odometer/partial'
import type { Trip } from '@/features/odometer/service'
import { pdfLimitNote, routeHead, routePdfRows, routeSummaryLines, type RouteMeta, type RouteRow } from './routeRows'

// PDF export of the Kilometraje report. jsPDF is loaded only when the user exports, like the Excel library.

export interface KmPdfInput {
  scopeName: string
  fleet: boolean
  matrix: DailyMatrix
  trips: Trip[]
  deviceName: (id: number) => string
  fileName: string
}

const MARGIN = 12
const BRAND: [number, number, number] = [224, 24, 40]
const HEAD_FILL: [number, number, number] = [230, 237, 246]

export async function downloadKmPdf(input: KmPdfInput) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  // The fleet matrix has one column per day, so it needs the wide page
  const doc = new jsPDF({ orientation: input.fleet ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' })

  doc.setFontSize(16)
  doc.setTextColor(...BRAND)
  doc.text('CAS Tecnología — Kilometraje', MARGIN, 16)
  doc.setFontSize(9)
  doc.setTextColor(60)
  doc.text(
    [
      `${input.fleet ? 'Flota' : 'Unidad'}: ${input.scopeName}`,
      `Período: ${periodText(input.matrix)}${input.matrix.cut ? ' (hasta el último día cerrado)' : ''}`,
      `Generado: ${dayjs().format('DD/MM/YYYY HH:mm')}`,
    ],
    MARGIN,
    22,
  )

  const style = {
    styles: { fontSize: input.fleet ? 6 : 8, cellPadding: input.fleet ? 0.8 : 1.5 },
    headStyles: { fillColor: HEAD_FILL, textColor: 20, fontStyle: 'bold' as const },
    margin: { left: MARGIN, right: MARGIN },
  }
  const grid = dailyGrid(input.matrix, input.fleet)
  // Totals go in as a last body row: a foot row can be dropped when the table splits across pages sideways
  const lastRow = grid.body.length
  autoTable(doc, {
    ...style,
    startY: 38,
    head: [grid.head],
    body: [...grid.body, grid.foot].map((r) => r.map(cellText)),
    horizontalPageBreak: true,
    horizontalPageBreakRepeat: 0,
    columnStyles: Object.fromEntries(grid.head.map((_, i) => [i, { halign: i > 0 ? ('right' as const) : ('left' as const) }])),
    didParseCell: (d) => {
      if (d.section === 'body' && d.row.index === lastRow) {
        d.cell.styles.fontStyle = 'bold'
        d.cell.styles.fillColor = HEAD_FILL
      }
    },
  })

  // The trips table follows the daily one, on a new page when there is no room
  let afterDaily = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 38
  if (afterDaily > doc.internal.pageSize.getHeight() - 40) {
    doc.addPage()
    afterDaily = MARGIN
  }
  doc.setFontSize(11)
  doc.setTextColor(40)
  doc.text(`Viajes · ${formatKm(tripsTotal(input.trips))}`, MARGIN, afterDaily + 10)
  autoTable(doc, {
    ...style,
    startY: afterDaily + 13,
    styles: { fontSize: 8, cellPadding: 1.5 },
    head: [TRIP_HEAD],
    body: tripGrid(input.trips, input.deviceName).map((r) =>
      r.map((v, i) => (i === 1 || i === 2 ? formatDateTime(v as string) : cellText(v))),
    ),
    columnStyles: { 3: { halign: 'right' } },
  })

  doc.save(input.fileName)
}

export interface RoutePdfInput {
  meta: RouteMeta
  /** Already capped with capForPdf */
  rows: RouteRow[]
  /** Rows of the whole report, to say so when the PDF carries fewer */
  total: number
  fileName: string
}

export async function downloadRoutePdf({ meta, rows, total, fileName }: RoutePdfInput) {
  const note = total > rows.length ? pdfLimitNote(total) : null
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })

  doc.setFontSize(16)
  doc.setTextColor(...BRAND)
  doc.text('CAS Tecnología — Recorrido', MARGIN, 16)
  doc.setFontSize(9)
  doc.setTextColor(60)
  const header = [...routeSummaryLines(meta), ...(note ? [note] : []), `Generado: ${dayjs().format('DD/MM/YYYY HH:mm')}`]
  doc.text(header, MARGIN, 22)

  autoTable(doc, {
    startY: 22 + header.length * 4 + 3,
    styles: { fontSize: 7, cellPadding: 1.2 },
    headStyles: { fillColor: HEAD_FILL, textColor: 20, fontStyle: 'bold' },
    margin: { left: MARGIN, right: MARGIN },
    head: [routeHead(meta.hasTemp)],
    body: routePdfRows(rows, meta.hasTemp),
    columnStyles: meta.hasTemp ? { 1: { halign: 'right' }, 2: { halign: 'right' } } : { 1: { halign: 'right' } },
  })

  doc.save(fileName)
}
