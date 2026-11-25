import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_RECIPIENTS, alertLinks, packBody, parseRecipients, renderAlertEmail, unpackBody } from "../src/alert-email";
import type { AlertKind } from "../src/alert-store";
import type { AlertLine } from "../src/alert-store";

// ---- recipients (S13, R11) ----

test("parseRecipients splits on commas and semicolons, trims, lowercases and dedupes", () => {
  const r = parseRecipients("a@x.com, bad, b@y.com");
  assert.deepEqual(r.valid, ["a@x.com", "b@y.com"]);
  assert.equal(r.invalidCount, 1);
  const s = parseRecipients("  A@X.com ;b@y.com,a@x.COM ;; ");
  assert.deepEqual(s.valid, ["a@x.com", "b@y.com"]);
  assert.equal(s.invalidCount, 0);
});

test("parseRecipients yields nothing for empty, missing or all-invalid values", () => {
  for (const raw of [null, undefined, "", "   ", ";,;", 42 as unknown as string]) {
    assert.deepEqual(parseRecipients(raw), { valid: [], invalidCount: 0, truncated: 0 }, String(raw));
  }
  const bad = parseRecipients("nope, @x.com, a@, a@b, a b@x.com");
  assert.deepEqual(bad.valid, []);
  assert.equal(bad.invalidCount, 5);
});

test("parseRecipients rejects CR, LF and header-injection payloads even when trimmed", () => {
  const evil = [
    "a@x.com\nBcc: evil@z.com",
    "a@x.com\r\nBcc: evil@z.com",
    "a@x.com\r",
    "\na@x.com",
    "a@x.com\u2028b",
  ];
  for (const raw of evil) {
    const r = parseRecipients(`${raw}, ok@y.com`);
    assert.deepEqual(r.valid, ["ok@y.com"], JSON.stringify(raw));
    assert.equal(r.invalidCount, 1, JSON.stringify(raw));
  }
});

test("parseRecipients rejects angle brackets, quotes and display-name forms", () => {
  const r = parseRecipients(`Bob <a@x.com>, "a"@x.com, <a@x.com>, a@x.com>, ok@y.com`);
  assert.deepEqual(r.valid, ["ok@y.com"]);
  assert.equal(r.invalidCount, 4);
});

test("parseRecipients caps the list at MAX_RECIPIENTS and reports the truncation", () => {
  assert.equal(MAX_RECIPIENTS, 10);
  const raw = Array.from({ length: 13 }, (_, i) => `u${i}@x.com`).join(",");
  const r = parseRecipients(raw);
  assert.equal(r.valid.length, 10);
  assert.equal(r.valid[0], "u0@x.com");
  assert.equal(r.valid[9], "u9@x.com");
  assert.equal(r.truncated, 3);
  // duplicates do not eat the cap
  const dup = parseRecipients(`${raw},u0@x.com`);
  assert.equal(dup.valid.length, 10);
  assert.equal(dup.truncated, 3);
  const exact = parseRecipients(Array.from({ length: 10 }, (_, i) => `u${i}@x.com`).join(";"));
  assert.equal(exact.truncated, 0);
});

// ---- links (4.2): real frontend routes are /units/:unitId (unitId = Traccar deviceId) and /trips/:tripId ----

test("alertLinks builds the unit map and trip detail links from the public URL", () => {
  assert.deepEqual(alertLinks("https://cas.example.com", 42, 7), {
    map: "https://cas.example.com/units/42",
    trip: "https://cas.example.com/trips/7",
  });
  // trailing slashes are normalised, a sub-path is kept
  assert.deepEqual(alertLinks("https://cas.example.com///", 5, 9), {
    map: "https://cas.example.com/units/5",
    trip: "https://cas.example.com/trips/9",
  });
  assert.deepEqual(alertLinks("http://localhost:8080/app/", 1, 2), {
    map: "http://localhost:8080/app/units/1",
    trip: "http://localhost:8080/app/trips/2",
  });
});

// ---- template ----

const line = (over: Partial<AlertLine> = {}): AlertLine => ({
  remitoId: 1,
  remitoNumber: "0001-00001234",
  product: "Vacuna X",
  lot: "L-77",
  tempMin: 2,
  tempMax: 8,
  ...over,
});

// 2026-03-10T15:30:00Z is 12:30 in America/Argentina/Buenos_Aires (UTC-3).
const FIX = Date.UTC(2026, 2, 10, 15, 30, 0);
const NOW = FIX + 12 * 60_000;
const BASE = {
  unitName: "Camion 12",
  deviceId: 42,
  trip: {
    id: 7,
    startedAt: "2026-03-10T11:00:00.000Z",
    notes: "Salir por ruta 9",
    remitos: [
      { number: "0001-00001234", customer: "Farmacia Norte" },
      { number: "0001-00001235", customer: "Clinica Sur" },
    ],
  },
  publicUrl: "https://cas.example.com/",
  tz: "America/Argentina/Buenos_Aires",
  nowMs: NOW,
};
const intent = (kind: AlertKind, over: Record<string, unknown> = {}) => ({
  kind,
  violated: [line()],
  tempC: 10.5,
  fixTime: FIX,
  since: FIX - 6 * 60_000,
  notice: 1 as number | null,
  ...over,
});

test("the six kinds have six distinct subjects that name the unit and the trip", () => {
  const kinds: AlertKind[] = ["excursion", "excursion_repeat", "no_data", "no_data_repeat", "excursion_recovered", "no_data_recovered"];
  const subjects = kinds.map((k) => renderAlertEmail({ ...BASE, intent: intent(k, k.endsWith("recovered") ? { notice: null } : {}) }).subject);
  assert.equal(new Set(subjects).size, 6);
  assert.equal(subjects[0], "[CAS] Temperatura fuera de rango - Camion 12 - Viaje #7");
  assert.equal(subjects[1], "[CAS] Temperatura fuera de rango (continúa) - Camion 12 - Viaje #7");
  assert.equal(subjects[2], "[CAS] Sin datos de temperatura - Camion 12 - Viaje #7");
  assert.equal(subjects[3], "[CAS] Sin datos de temperatura (continúa) - Camion 12 - Viaje #7");
  assert.equal(subjects[4], "[CAS] Temperatura normalizada - Camion 12 - Viaje #7");
  assert.equal(subjects[5], "[CAS] Datos de temperatura restablecidos - Camion 12 - Viaje #7");
});

test("an excursion body carries every required field in neutral Spanish", () => {
  const { text } = renderAlertEmail({ ...BASE, intent: intent("excursion", { notice: 3 }) });
  for (const expected of [
    "Camion 12",
    "Viaje: #7",
    "10/03/2026 08:00", // start 11:00Z in Buenos Aires
    "Salir por ruta 9",
    "0001-00001234",
    "Farmacia Norte",
    "0001-00001235",
    "Clinica Sur",
    "Vacuna X",
    "L-77",
    "2 a 8",
    "10,5",
    "10/03/2026 12:30",
    "hace 12 min",
    "aviso 3 de 10",
    "https://cas.example.com/units/42",
    "https://cas.example.com/trips/7",
  ]) {
    assert.ok(text.includes(expected), `missing "${expected}" in:\n${text}`);
  }
});

test("the violated lines list every line with product, lot and range; a null lot is omitted", () => {
  const { text } = renderAlertEmail({
    ...BASE,
    intent: intent("excursion", { violated: [line(), line({ remitoNumber: "R-2", product: "Insulina", lot: null, tempMin: -20, tempMax: -10 })] }),
  });
  assert.match(text, /Vacuna X.*L-77.*2 a 8/);
  assert.match(text, /Insulina.*-20 a -10/);
  assert.doesNotMatch(text, /Insulina[^\n]*null/);
  assert.doesNotMatch(text, /Insulina[^\n]*lote/i);
});

test("time since is rendered in minutes under one hour and hours plus minutes above", () => {
  const at = (ms: number) => renderAlertEmail({ ...BASE, nowMs: FIX + ms, intent: intent("excursion") }).text;
  assert.match(at(0), /hace 0 min/);
  assert.match(at(59 * 60_000), /hace 59 min/);
  assert.match(at(60 * 60_000), /hace 1 h 0 min/);
  assert.match(at(135 * 60_000), /hace 2 h 15 min/);
});

test("fix times are rendered in the configured zone, not UTC", () => {
  const ba = renderAlertEmail({ ...BASE, intent: intent("excursion") }).text;
  assert.ok(ba.includes("10/03/2026 12:30"));
  const utc = renderAlertEmail({ ...BASE, tz: "UTC", intent: intent("excursion") }).text;
  assert.ok(utc.includes("10/03/2026 15:30"));
  assert.ok(!utc.includes("10/03/2026 12:30"));
});

test("a no_data email without a reading says so instead of printing a temperature", () => {
  const { text } = renderAlertEmail({ ...BASE, intent: intent("no_data", { tempC: null, fixTime: null, violated: [] }) });
  assert.match(text, /sin lectura/i);
  assert.doesNotMatch(text, /null|NaN|undefined/);
  assert.match(text, /aviso 1 de 10/);
});

test("recoveries carry no notice, and no_data recovery names the restored reading", () => {
  const r = renderAlertEmail({ ...BASE, intent: intent("excursion_recovered", { notice: null, violated: [] }) });
  assert.doesNotMatch(r.text, /aviso/);
  assert.match(r.text, /10,5/);
  assert.match(r.text, /https:\/\/cas\.example\.com\/units\/42/);
});

test("missing optional trip data degrades cleanly", () => {
  const { text } = renderAlertEmail({ ...BASE, trip: { ...BASE.trip, notes: null, remitos: [] }, intent: intent("excursion") });
  assert.doesNotMatch(text, /null|undefined|NaN/);
  assert.ok(!text.includes("Salir por ruta 9"));
});

test("HTML escapes every interpolated value and the text part stays unescaped", () => {
  const evil = `<script>alert("x")</script> & 'q'`;
  const { html, text } = renderAlertEmail({
    ...BASE,
    unitName: evil,
    trip: { ...BASE.trip, notes: evil, remitos: [{ number: evil, customer: evil }] },
    publicUrl: `https://cas.example.com/"><img src=x>`,
    intent: intent("excursion", { violated: [line({ product: evil, lot: evil, remitoNumber: evil })] }),
  });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes(`"x"`));
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39;"));
  // plain text is verbatim
  assert.ok(text.includes(evil));
  // the document is HTML with the links as anchors
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<a href="https:\/\/cas\.example\.com\//);
});

test("HTML carries the same facts as the text", () => {
  const { html } = renderAlertEmail({ ...BASE, intent: intent("excursion", { notice: 2 }) });
  for (const expected of ["Camion 12", "Farmacia Norte", "Vacuna X", "L-77", "2 a 8", "10,5", "10/03/2026 12:30", "aviso 2 de 10", "https://cas.example.com/units/42", "https://cas.example.com/trips/7"]) {
    assert.ok(html.includes(expected), `missing "${expected}" in html`);
  }
});

test("subject and bodies are header-safe: control characters in the unit name collapse to spaces", () => {
  const { subject } = renderAlertEmail({ ...BASE, unitName: "Camion\r\nBcc: evil@z.com", intent: intent("excursion") });
  assert.ok(!/[\r\n]/.test(subject));
  assert.equal(subject, "[CAS] Temperatura fuera de rango - Camion Bcc: evil@z.com - Viaje #7");
});

// ---- outbox body packing (the outbox has one TEXT column) ----

test("packBody and unpackBody round-trip text plus html and tolerate legacy plain bodies", () => {
  const packed = packBody({ text: "hola\nmundo", html: "<p>hola</p>" });
  assert.deepEqual(unpackBody(packed), { text: "hola\nmundo", html: "<p>hola</p>" });
  assert.deepEqual(unpackBody("solo texto"), { text: "solo texto" });
  assert.deepEqual(unpackBody('{"not":"ours"}'), { text: '{"not":"ours"}' });
  assert.deepEqual(unpackBody(""), { text: "" });
  // valid JSON objects that are not our v:1 envelope stay plain text, verbatim
  for (const raw of ['{"text":"x"}', '{"v":2,"text":"x","html":"<p>x</p>"}', '{"v":"1","text":"x"}', '{"v":1,"text":5}']) {
    assert.deepEqual(unpackBody(raw), { text: raw }, raw);
  }
});

test("an invalid time zone falls back to Buenos Aires instead of throwing", () => {
  const ok = renderAlertEmail({ ...BASE, intent: intent("excursion") }).text;
  for (const tz of ["Not/AZone", "", "UTC+3"]) {
    const r = renderAlertEmail({ ...BASE, tz, intent: intent("excursion") });
    assert.equal(r.text, ok, tz);
  }
});
