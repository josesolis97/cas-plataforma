/** CSV con ";" y BOM para que Excel en español lo abra con columnas y acentos */
export function downloadCsv(filename: string, lines: string[][]) {
  const cell = (v: string) => (/[";\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v)
  const csv = '﻿' + lines.map((l) => l.map(cell).join(';')).join('\r\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
