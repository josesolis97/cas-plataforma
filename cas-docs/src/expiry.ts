import { localDate, nextLocalMidnight } from "./localdate";

/** Per-type rules. Adding a type or changing a threshold is configuration, not logic. */
export interface TypeRule {
  label: string;
  /** Dated documents with `daysLeft <= proximoDays` are "proximo". */
  proximoDays: number;
  /** Dated documents with `daysLeft <= criticoDays` are "critico". */
  criticoDays: number;
  /** Whether the type carries an issuer; for the others a sent issuer is ignored. */
  issuer: boolean;
}

export const DOC_TYPES = {
  VTV: { label: "VTV", proximoDays: 30, criticoDays: 7, issuer: false },
  SEGURO: { label: "Seguro", proximoDays: 30, criticoDays: 7, issuer: false },
  ANMAT: { label: "ANMAT", proximoDays: 60, criticoDays: 7, issuer: true },
} as const satisfies Record<string, TypeRule>;

export type DocType = keyof typeof DOC_TYPES;
export const DOC_TYPE_ORDER = Object.keys(DOC_TYPES) as DocType[];
export type DocStatus = "vigente" | "proximo" | "critico" | "vencido" | "no_expiry";
export type ExpiryStatus = DocStatus | "missing";

export function isDocType(value: unknown): value is DocType {
  return typeof value === "string" && Object.hasOwn(DOC_TYPES, value);
}

const DAY_MS = 86_400_000;

function utcDay(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

/** Whole calendar days from `today` to `expiresOn` (negative once past); null when there is no date. Both are YYYY-MM-DD. */
export function daysLeft(expiresOn: string | null, today: string): number | null {
  return expiresOn === null ? null : Math.round((utcDay(expiresOn) - utcDay(today)) / DAY_MS);
}

/** `daysLeft` against the local calendar day of `now` in `tz`. */
export function daysLeftAt(expiresOn: string | null, now: Date, tz: string): number | null {
  return daysLeft(expiresOn, localDate(now, tz));
}

/** ISO instant of the next local midnight: when every daysLeft changes. */
export function nextRolloverAt(now: Date, tz: string): string {
  return nextLocalMidnight(now, tz).toISOString();
}

export function docStatus(type: DocType, days: number | null): DocStatus {
  if (days === null) return "no_expiry";
  const rule: TypeRule = DOC_TYPES[type];
  if (days < 0) return "vencido";
  if (days <= rule.criticoDays) return "critico";
  if (days <= rule.proximoDays) return "proximo";
  return "vigente";
}

export const isAlert = (s: ExpiryStatus): boolean => s === "proximo" || s === "critico" || s === "vencido";

export interface Sortable {
  deviceName: string;
  type: DocType;
  daysLeft: number | null;
  status: ExpiryStatus;
}

/** Dated rows first by daysLeft asc, then no_expiry, then missing; ties by device name (es) then type order. */
export function compareExpiry(a: Sortable, b: Sortable): number {
  const group = (s: Sortable): number => (s.status === "missing" ? 2 : s.status === "no_expiry" ? 1 : 0);
  return (
    group(a) - group(b) ||
    (a.daysLeft ?? 0) - (b.daysLeft ?? 0) ||
    a.deviceName.localeCompare(b.deviceName, "es") ||
    DOC_TYPE_ORDER.indexOf(a.type) - DOC_TYPE_ORDER.indexOf(b.type)
  );
}
