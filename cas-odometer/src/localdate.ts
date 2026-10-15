/** Calendar-day helpers for a fixed IANA zone. Dates are `YYYY-MM-DD` strings. */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

function parts(instant: Date, tz: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(instant)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

/** Offset of the zone from UTC at the given instant, in ms. */
function offsetMs(instant: Date, tz: string): number {
  const p = parts(instant, tz);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

const pad = (n: number): string => String(n).padStart(2, "0");

export function localDate(instant: Date, tz: string): string {
  const p = parts(instant, tz);
  return `${p.year}-${pad(p.month!)}-${pad(p.day!)}`;
}

/** The instant at which the given local date starts. */
export function localMidnight(date: string, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d);
  // Two passes settle the offset when the guess lands on the other side of a DST transition.
  let guess = wall - offsetMs(new Date(wall), tz);
  guess = wall - offsetMs(new Date(guess), tz);
  return new Date(guess);
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** `[from, to)` instants of a local day. */
export function dayRange(date: string, tz: string): { from: Date; to: Date } {
  return { from: localMidnight(date, tz), to: localMidnight(addDays(date, 1), tz) };
}

/** The first local midnight strictly after `now`. */
export function nextLocalMidnight(now: Date, tz: string): Date {
  return localMidnight(addDays(localDate(now, tz), 1), tz);
}

/** Inclusive list of dates, oldest first. Empty when `from` is after `to`. */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
