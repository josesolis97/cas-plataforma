import { alertLinks, esc, formatTime, oneLine, type RenderedEmail } from "./alert-email";

export interface StopEmailInput {
  kind: "arrival" | "departure";
  unitName: string;
  deviceId: number;
  trip: { id: number; startedAt: string };
  /** `position` is the stored 0-based order; the email shows it 1-based like the app does. */
  stop: { position: number; name: string; remitos: { number: string; customer: string }[] };
  arrivalMs: number;
  /** Last in-area fix of the visit; required for a departure email. */
  departureMs: number | null;
  publicUrl: string;
  tz: string;
}

const HEADLINE: Record<StopEmailInput["kind"], string> = { arrival: "Llegada a parada", departure: "Salida de parada" };

function formatDwell(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Spanish arrival / departure email for the first visit to a planned stop, same style as the temperature alerts. */
export function renderStopEmail(input: StopEmailInput): RenderedEmail {
  const { kind, trip, stop } = input;
  const headline = HEADLINE[kind];
  const links = alertLinks(input.publicUrl, input.deviceId, trip.id);
  const unit = oneLine(input.unitName);
  const subject = `[CAS] ${headline} - ${unit} - Viaje #${trip.id}`;
  const started = formatTime(trip.startedAt, input.tz);
  const stopText = `#${stop.position + 1} ${oneLine(stop.name)}`;

  const details: [string, string][] = [["Llegada", formatTime(input.arrivalMs, input.tz)]];
  if (kind === "departure" && input.departureMs !== null) {
    details.push(["Salida", formatTime(input.departureMs, input.tz)], ["Permanencia", formatDwell(input.departureMs - input.arrivalMs)]);
  }
  const remitos = stop.remitos.map((r) => `${r.number} (${r.customer})`);

  const text = [
    headline,
    "",
    `Unidad: ${unit}`,
    `Viaje: #${trip.id} (inicio ${started})`,
    `Parada: ${stopText}`,
    ...details.map(([label, value]) => `${label}: ${value}`),
    ...(remitos.length ? ["Remitos de la parada:", ...remitos.map((r) => `  - ${r}`)] : []),
    "",
    `Mapa: ${links.map}`,
    `Detalle del viaje: ${links.trip}`,
    "",
  ].join("\n");

  const row = (label: string, value: string): string => `<p><strong>${esc(label)}:</strong> ${esc(value)}</p>`;
  const link = (label: string, url: string): string => `<p>${esc(label)}: <a href="${esc(url)}">${esc(url)}</a></p>`;
  const html = [
    "<!doctype html>",
    `<html lang="es"><body style="font-family: sans-serif">`,
    `<h2>${esc(headline)}</h2>`,
    row("Unidad", unit),
    row("Viaje", `#${trip.id} (inicio ${started})`),
    row("Parada", stopText),
    ...details.map(([label, value]) => row(label, value)),
    ...(remitos.length ? ["<p><strong>Remitos de la parada:</strong></p>", `<ul>${remitos.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`] : []),
    link("Mapa", links.map),
    link("Detalle del viaje", links.trip),
    "</body></html>",
  ].join("\n");

  return { subject, text, html };
}
