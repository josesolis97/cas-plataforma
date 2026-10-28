import { test } from "node:test";
import assert from "node:assert/strict";
import { DOC_TYPES, DOC_TYPE_ORDER, compareExpiry, daysLeft, daysLeftAt, docStatus, isAlert, isDocType, nextRolloverAt } from "../src/expiry";
import { addDays } from "../src/localdate";

const BA = "America/Argentina/Buenos_Aires";
const TODAY = "2026-10-28";

test("daysLeft counts calendar days, negative when past, null without date", () => {
  assert.equal(daysLeft(TODAY, TODAY), 0);
  assert.equal(daysLeft("2026-10-27", TODAY), -1);
  assert.equal(daysLeft("2026-11-04", TODAY), 7);
  assert.equal(daysLeft("2027-10-28", TODAY), 365);
  assert.equal(daysLeft(null, TODAY), null);
});

test("daysLeftAt flips at 00:00 Buenos Aires (03:00Z)", () => {
  assert.equal(daysLeftAt("2026-10-28", new Date("2026-10-29T02:59:00Z"), BA), 0);
  assert.equal(daysLeftAt("2026-10-28", new Date("2026-10-29T03:00:00Z"), BA), -1);
});

test("nextRolloverAt is the next BA midnight as an ISO instant", () => {
  assert.equal(nextRolloverAt(new Date("2026-10-29T02:59:00Z"), BA), "2026-10-29T03:00:00.000Z");
  assert.equal(nextRolloverAt(new Date("2026-10-29T03:00:00Z"), BA), "2026-10-30T03:00:00.000Z");
});

const bands: [keyof typeof DOC_TYPES, [number, string][]][] = [
  ["ANMAT", [[61, "vigente"], [60, "proximo"], [8, "proximo"], [7, "critico"], [0, "critico"], [-1, "vencido"]]],
  ["VTV", [[31, "vigente"], [30, "proximo"], [8, "proximo"], [7, "critico"], [0, "critico"], [-1, "vencido"]]],
  ["SEGURO", [[31, "vigente"], [30, "proximo"], [8, "proximo"], [7, "critico"], [0, "critico"], [-1, "vencido"]]],
];
for (const [type, cases] of bands) {
  for (const [days, status] of cases) {
    test(`docStatus ${String(type)} at ${days} days is ${status}`, () => assert.equal(docStatus(type, days), status));
  }
}

test("docStatus: null days is no_expiry for every type", () => {
  for (const t of DOC_TYPE_ORDER) assert.equal(docStatus(t, null), "no_expiry");
});

test("isAlert only for proximo, critico and vencido", () => {
  for (const s of ["proximo", "critico", "vencido"] as const) assert.equal(isAlert(s), true);
  for (const s of ["vigente", "no_expiry", "missing"] as const) assert.equal(isAlert(s), false);
});

test("isDocType and config: issuer only for ANMAT, ANMAT window is longer", () => {
  assert.equal(isDocType("VTV"), true);
  assert.equal(isDocType("LICENCIA"), false);
  assert.equal(isDocType("toString"), false);
  assert.deepEqual(DOC_TYPE_ORDER, ["VTV", "SEGURO", "ANMAT"]);
  assert.equal(DOC_TYPES.ANMAT.issuer, true);
  assert.equal(DOC_TYPES.VTV.issuer, false);
  assert.equal(DOC_TYPES.ANMAT.proximoDays, 60);
});

const item = (deviceName: string, type: "VTV" | "SEGURO" | "ANMAT", expiresOn: string | null, missing = false) => {
  const d = missing ? null : daysLeft(expiresOn, TODAY);
  return { deviceName, type, daysLeft: d, status: missing ? ("missing" as const) : docStatus(type, d) };
};

test("compareExpiry: dated asc (vencido first), then no_expiry, then missing", () => {
  const list = [
    item("A", "VTV", null, true),
    item("A", "SEGURO", null),
    item("A", "ANMAT", addDays(TODAY, 90)),
    item("A", "VTV", addDays(TODAY, -3)),
    item("B", "VTV", addDays(TODAY, 20)),
    item("B", "SEGURO", addDays(TODAY, 5)),
  ];
  const sorted = [...list].sort(compareExpiry).map((i) => `${i.status}:${i.daysLeft}`);
  assert.deepEqual(sorted, ["vencido:-3", "critico:5", "proximo:20", "vigente:90", "no_expiry:null", "missing:null"]);
});

test("compareExpiry: ties break on device name (es locale) then type order", () => {
  const d = addDays(TODAY, 10);
  const list = [item("Ñandú", "VTV", d), item("Zeta", "VTV", d), item("alfa", "SEGURO", d), item("alfa", "VTV", d), item("Nube", "VTV", d)];
  assert.deepEqual([...list].sort(compareExpiry).map((i) => `${i.deviceName}/${i.type}`), ["alfa/VTV", "alfa/SEGURO", "Nube/VTV", "Ñandú/VTV", "Zeta/VTV"]);
});

test("compareExpiry: ties also break within no_expiry and missing groups", () => {
  const list = [item("B", "VTV", null, true), item("A", "ANMAT", null, true), item("A", "VTV", null, true)];
  assert.deepEqual([...list].sort(compareExpiry).map((i) => `${i.deviceName}/${i.type}`), ["A/VTV", "A/ANMAT", "B/VTV"]);
});
