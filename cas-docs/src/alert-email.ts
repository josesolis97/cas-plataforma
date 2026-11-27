import { CAP } from "./alert-machine";
import type { AlertIntent } from "./alert-machine";
import type { AlertKind, AlertLine } from "./alert-store";

/** Most addresses one alert goes to; extra valid ones are dropped and counted. */
export const MAX_RECIPIENTS = 10;

const MAX_ADDRESS = 254;
const MAX_LOCAL = 64;
// Deliberately narrow: `local@domain.tld`. No quotes, brackets, display names or whitespace of any kind.
const ADDRESS = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export interface Recipients {
  valid: string[];
  /** Entries that are not a plain `local@domain.tld` (or carry CR/LF or other control characters). */
  invalidCount: number;
  /** Valid, distinct addresses beyond MAX_RECIPIENTS. */
  truncated: number;
}

/** Parses the Traccar `alertEmails` attribute: comma or semicolon separated, trimmed, lowercased, deduped. */
export function parseRecipients(raw: unknown): Recipients {
  const out: Recipients = { valid: [], invalidCount: 0, truncated: 0 };
  if (typeof raw !== "string") return out;
  const seen = new Set<string>();
  for (const segment of raw.split(/[,;]/)) {
    if (segment.trim() === "") continue;
    // Checked BEFORE trimming: a trailing CR/LF must reject the entry, not be silently stripped.
    if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(segment)) {
      out.invalidCount++;
      continue;
    }
    const address = segment.trim().toLowerCase();
    if (address.length > MAX_ADDRESS || address.indexOf("@") > MAX_LOCAL || !ADDRESS.test(address)) {
      out.invalidCount++;
      continue;
    }
    if (seen.has(address)) continue;
    seen.add(address);
    if (out.valid.length < MAX_RECIPIENTS) out.valid.push(address);
    else out.truncated++;
  }
  return out;
}

/**
 * Links into the web app. The routes are the real ones in frontend/src/App.tsx: `units/:unitId` (the live map; the
 * id is the Traccar deviceId, see WaitsPage and ExpiriesPage) and `trips/:tripId`.
 */
export function alertLinks(publicUrl: string, deviceId: number, tripId: number): { map: string; trip: string } {
  const base = publicUrl.replace(/\/+$/, "");
  return { map: `${base}/units/${encodeURIComponent(String(deviceId))}`, trip: `${base}/trips/${encodeURIComponent(String(tripId))}` };
}

export interface AlertEmailInput {
  intent: Pick<AlertIntent, "kind" | "violated" | "tempC" | "fixTime" | "since" | "notice">;
  unitName: string;
  deviceId: number;
  trip: { id: number; startedAt: string; notes: string | null; remitos: { number: string; customer: string }[] };
  publicUrl: string;
  tz: string;
  nowMs: number;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const HEADLINE: Record<AlertKind, string> = {
  excursion: "Temperatura fuera de rango",
  excursion_repeat: "Temperatura fuera de rango (continúa)",
  excursion_recovered: "Temperatura normalizada",
  no_data: "Sin datos de temperatura",
  no_data_repeat: "Sin datos de temperatura (continúa)",
  no_data_recovered: "Datos de temperatura restablecidos",
};

const SINCE_LABEL: Record<"excursion" | "no_data", string> = { excursion: "Fuera de rango desde", no_data: "Sin datos desde" };

const formatters = new Map<string, Intl.DateTimeFormat>();

const FALLBACK_TZ = "America/Argentina/Buenos_Aires";

const make = (tz: string): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/** An invalid zone must never stop an alert from going out: it falls back to Buenos Aires (config rejects it at startup anyway). */
function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    try {
      f = make(tz);
    } catch {
      f = formatterFor(FALLBACK_TZ);
    }
    formatters.set(tz, f);
  }
  return f;
}

export function formatTime(ms: number | string | null, tz: string): string {
  const t = typeof ms === "string" ? Date.parse(ms) : ms;
  if (t === null || !Number.isFinite(t)) return typeof ms === "string" ? ms : "";
  const f = formatterFor(tz);
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(new Date(t))) if (part.type !== "literal") p[part.type] = part.value;
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

function formatAgo(fromMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - fromMs) / 60_000));
  return minutes < 60 ? `hace ${minutes} min` : `hace ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const num = (n: number): string => String(Math.round(n * 100) / 100).replace(".", ",");

/** Header-safe single line: every control or line-separator run becomes one space. */
export const oneLine = (s: string): string => s.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ").trim();

export const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const family = (kind: AlertKind): "excursion" | "no_data" => (kind.startsWith("no_data") ? "no_data" : "excursion");

function lineText(l: AlertLine): string {
  return `${l.product}${l.lot ? `, lote ${l.lot}` : ""}, rango permitido ${num(l.tempMin)} a ${num(l.tempMax)} °C (remito ${l.remitoNumber})`;
}

export function renderAlertEmail(input: AlertEmailInput): RenderedEmail {
  const { intent, trip } = input;
  const headline = HEADLINE[intent.kind];
  const links = alertLinks(input.publicUrl, input.deviceId, trip.id);
  const unit = oneLine(input.unitName);
  const subject = `[CAS] ${headline} - ${unit} - Viaje #${trip.id}`;

  const reading =
    intent.tempC !== null && intent.fixTime !== null
      ? `${num(intent.tempC)} °C`
      : "sin lectura válida";
  const fix = intent.fixTime !== null ? `${formatTime(intent.fixTime, input.tz)} (${formatAgo(intent.fixTime, input.nowMs)})` : null;
  const sinceText = intent.since !== null && !intent.kind.endsWith("recovered") ? formatTime(intent.since, input.tz) : null;
  const sinceLabel = SINCE_LABEL[family(intent.kind)];
  const notice = intent.notice !== null ? `Este es el aviso ${intent.notice} de ${CAP}.` : null;
  const started = formatTime(trip.startedAt, input.tz);
  const note = trip.notes && trip.notes.trim() ? trip.notes : null;

  const text = [
    headline,
    "",
    `Unidad: ${unit}`,
    `Viaje: #${trip.id} (inicio ${started})`,
    ...(note ? [`Nota del despachante: ${note}`] : []),
    ...(trip.remitos.length ? ["Remitos:", ...trip.remitos.map((r) => `  - ${r.number} (${r.customer})`)] : []),
    ...(intent.violated.length ? ["Líneas fuera de rango:", ...intent.violated.map((l) => `  - ${lineText(l)}`)] : []),
    `Temperatura: ${reading}`,
    ...(fix ? [`Última lectura: ${fix}`] : []),
    ...(sinceText ? [`${sinceLabel}: ${sinceText}`] : []),
    ...(notice ? ["", notice] : []),
    "",
    `Mapa: ${links.map}`,
    `Detalle del viaje: ${links.trip}`,
    "",
  ].join("\n");

  const li = (s: string): string => `<li>${esc(s)}</li>`;
  const row = (label: string, value: string): string => `<p><strong>${esc(label)}:</strong> ${esc(value)}</p>`;
  const link = (label: string, url: string): string => `<p>${esc(label)}: <a href="${esc(url)}">${esc(url)}</a></p>`;
  const html = [
    "<!doctype html>",
    `<html lang="es"><body style="font-family: sans-serif">`,
    `<h2>${esc(headline)}</h2>`,
    row("Unidad", unit),
    row("Viaje", `#${trip.id} (inicio ${started})`),
    ...(note ? [row("Nota del despachante", note)] : []),
    ...(trip.remitos.length ? ["<p><strong>Remitos:</strong></p>", `<ul>${trip.remitos.map((r) => li(`${r.number} (${r.customer})`)).join("")}</ul>`] : []),
    ...(intent.violated.length ? ["<p><strong>Líneas fuera de rango:</strong></p>", `<ul>${intent.violated.map((l) => li(lineText(l))).join("")}</ul>`] : []),
    row("Temperatura", reading),
    ...(fix ? [row("Última lectura", fix)] : []),
    ...(sinceText ? [row(sinceLabel, sinceText)] : []),
    ...(notice ? [`<p>${esc(notice)}</p>`] : []),
    link("Mapa", links.map),
    link("Detalle del viaje", links.trip),
    "</body></html>",
  ].join("\n");

  return { subject, text, html };
}

/** The outbox keeps one TEXT body; text and html travel together as JSON. */
export function packBody(body: { text: string; html: string }): string {
  return JSON.stringify({ v: 1, text: body.text, html: body.html });
}

/** Reads a packed body; anything else is a plain-text body. */
export function unpackBody(raw: string): { text: string; html?: string } {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const o = parsed as Record<string, unknown>;
      if (o.v === 1 && typeof o.text === "string") return typeof o.html === "string" ? { text: o.text, html: o.html } : { text: o.text };
    }
  } catch {
    // not packed
  }
  return { text: raw };
}
