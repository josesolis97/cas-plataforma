import type { LiveWait } from './service'

// Pure display math for the live list and the shell indicator. The server decides what is waiting, closed or
// exceeded; the client only ticks the elapsed time between polls so the minutes move without a request.

const MIN = 60_000

/**
 * The server's clock at `now`: the time of the answer plus what has passed on this device since it arrived. Using the
 * difference (not the device's absolute time) keeps a wrong device clock from shifting the minutes.
 */
export function serverNow(asOf: string, receivedAt: number, now: number): number | null {
  const at = Date.parse(asOf)
  return Number.isNaN(at) ? null : at + Math.max(0, now - receivedAt)
}

/** Waiting time in ms at the server time `now`. Only an open wait that is still waiting ticks; the rest keep the server value. */
export function waitMs(w: LiveWait, now: number): number {
  if (w.status === 'open' && w.phase === 'waiting') {
    const start = Date.parse(w.startedAt)
    if (!Number.isNaN(start)) return Math.max(0, now - start)
  }
  return w.waitMinutes * MIN
}

/** Over the limit: the server mark, or an open wait that is still waiting and strictly past its threshold */
export function isOver(w: LiveWait, now: number): boolean {
  if (w.exceeded) return true
  return w.status === 'open' && w.phase === 'waiting' && waitMs(w, now) > w.thresholdMin * MIN
}

/** Share of the limit used, 0 to 1 */
export function progress(w: LiveWait, now: number): number {
  if (w.exceeded) return 1
  return Math.min(1, waitMs(w, now) / (w.thresholdMin * MIN))
}

/** Spoken form of the progress bar: the wait against the limit, and the overage when there is one */
export function progressText(w: LiveWait, now: number): string {
  const ms = waitMs(w, now)
  const limit = w.thresholdMin * MIN
  const base = `${formatWait(ms)} de ${formatWait(limit)}`
  if (ms > limit) return `${base}, ${formatWait(ms - limit)} por encima del límite`
  return w.exceeded ? `${base}, límite superado` : base
}

/** "45 min", "1 h", "1 h 5 min" */
export function formatWait(ms: number): string {
  const total = Math.max(0, Math.floor(ms / MIN))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

/** "Salió hace 3 min" for a wait closed by an exit */
export function exitedText(endedAt: string | null, now: number): string {
  if (!endedAt) return ''
  const at = Date.parse(endedAt)
  if (Number.isNaN(at)) return ''
  const minutes = Math.floor(Math.max(0, now - at) / MIN)
  return minutes < 1 ? 'Salió hace menos de 1 min' : `Salió hace ${minutes} min`
}

export interface LiveFilters {
  over: boolean
  /** A geofence id, '' for all */
  geofence: string
}

export function filterLive(items: LiveWait[], f: LiveFilters, now: number): LiveWait[] {
  return items.filter((w) => (!f.over || isOver(w, now)) && (f.geofence === '' || String(w.geofenceId) === f.geofence))
}

/** One option per geofence the caller can see; hidden ones have no id to filter by */
export function geofenceOptions(items: LiveWait[]): { value: string; label: string }[] {
  const seen = new Map<number, string>()
  for (const w of items) if (w.geofenceId !== null) seen.set(w.geofenceId, w.geofenceName)
  return [...seen].map(([id, name]) => ({ value: String(id), label: name })).sort((a, b) => a.label.localeCompare(b.label, 'es'))
}

export const parseGeofence = (raw: string | null): string => (raw !== null && /^[1-9]\d*$/.test(raw) ? raw : '')

/** Label of the shell indicator */
export const waitAlertLabel = (n: number): string => (n === 1 ? '1 espera superó el tiempo máximo' : `${n} esperas superaron el tiempo máximo`)
