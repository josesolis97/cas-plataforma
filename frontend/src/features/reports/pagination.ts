/** Rows drawn per page in the paginated report tables */
export const PAGE_SIZE = 100

export interface PageInfo {
  /** Current page, clamped to 1..totalPages */
  page: number
  totalPages: number
  /** Slice bounds: rows.slice(start, end) */
  start: number
  end: number
  /** 1-based inclusive range for display ("Mostrando from–to"); 0 when empty */
  from: number
  to: number
}

export function paginate(total: number, page: number, pageSize = PAGE_SIZE): PageInfo {
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const current = Number.isFinite(page) ? Math.min(Math.max(Math.trunc(page), 1), totalPages) : 1
  const start = Math.min((current - 1) * pageSize, total)
  const end = Math.min(start + pageSize, total)
  return { page: current, totalPages, start, end, from: end > start ? start + 1 : 0, to: end }
}
