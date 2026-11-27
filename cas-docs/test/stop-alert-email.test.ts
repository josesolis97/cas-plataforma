import { test } from "node:test";
import assert from "node:assert/strict";
import { renderStopEmail, type StopEmailInput } from "../src/stop-alert-email";

// 2026-03-10T15:30:00Z is 12:30 in America/Argentina/Buenos_Aires (UTC-3).
const ARRIVAL = Date.UTC(2026, 2, 10, 15, 30, 0);
const BASE: StopEmailInput = {
  kind: "arrival",
  unitName: "Camion 12",
  deviceId: 42,
  trip: { id: 7, startedAt: "2026-03-10T11:00:00.000Z" },
  stop: { position: 1, name: "Deposito Norte", remitos: [{ number: "0001-00001234", customer: "ACME" }] },
  arrivalMs: ARRIVAL,
  departureMs: null,
  publicUrl: "https://cas.example.com/",
  tz: "America/Argentina/Buenos_Aires",
};

test("arrival email: Spanish subject, trip, stop (1-based), arrival time in the configured zone, remitos and links", () => {
  const m = renderStopEmail(BASE);
  assert.equal(m.subject, "[CAS] Llegada a parada - Camion 12 - Viaje #7");
  assert.match(m.text, /^Llegada a parada\n/);
  assert.match(m.text, /Unidad: Camion 12/);
  assert.match(m.text, /Viaje: #7 \(inicio 10\/03\/2026 08:00\)/);
  assert.match(m.text, /Parada: #2 Deposito Norte/);
  assert.match(m.text, /Llegada: 10\/03\/2026 12:30/);
  assert.doesNotMatch(m.text, /Salida:|Permanencia:/);
  assert.match(m.text, /Remitos de la parada:\n {2}- 0001-00001234 \(ACME\)/);
  assert.match(m.text, /Mapa: https:\/\/cas\.example\.com\/units\/42/);
  assert.match(m.text, /Detalle del viaje: https:\/\/cas\.example\.com\/trips\/7/);
  assert.match(m.html, /<html lang="es">/);
  assert.match(m.html, /<strong>Parada:<\/strong> #2 Deposito Norte/);
  assert.match(m.html, /<a href="https:\/\/cas\.example\.com\/trips\/7">/);
});

test("departure email: subject, exit time and dwell", () => {
  const m = renderStopEmail({ ...BASE, kind: "departure", departureMs: ARRIVAL + 80 * 60_000 });
  assert.equal(m.subject, "[CAS] Salida de parada - Camion 12 - Viaje #7");
  assert.match(m.text, /^Salida de parada\n/);
  assert.match(m.text, /Llegada: 10\/03\/2026 12:30/);
  assert.match(m.text, /Salida: 10\/03\/2026 13:50/);
  assert.match(m.text, /Permanencia: 1 h 20 min/);
  assert.match(m.html, /<strong>Permanencia:<\/strong> 1 h 20 min/);
});

test("dwell under an hour is shown in minutes", () => {
  const m = renderStopEmail({ ...BASE, kind: "departure", departureMs: ARRIVAL + 45 * 60_000 });
  assert.match(m.text, /Permanencia: 45 min/);
});

test("a stop without remitos omits the remitos block", () => {
  const m = renderStopEmail({ ...BASE, stop: { ...BASE.stop, remitos: [] } });
  assert.doesNotMatch(m.text, /Remitos/);
  assert.doesNotMatch(m.html, /Remitos/);
});

test("untrusted names are single-line in the subject and escaped in the html", () => {
  const m = renderStopEmail({
    ...BASE,
    unitName: "Cam\r\nBcc: evil@z.com",
    stop: { position: 0, name: `<b>"Norte"</b>`, remitos: [{ number: "R<1>", customer: "A&B" }] },
  });
  assert.doesNotMatch(m.subject, /[\r\n]/);
  assert.match(m.subject, /Cam Bcc: evil@z\.com/);
  assert.match(m.html, /&lt;b&gt;&quot;Norte&quot;&lt;\/b&gt;/);
  assert.match(m.html, /R&lt;1&gt; \(A&amp;B\)/);
  assert.doesNotMatch(m.html, /<b>/);
});
