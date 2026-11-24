import { test } from "node:test";
import assert from "node:assert/strict";
import {
  admitWindow,
  buildCloseData,
  closeBuilder,
  kmToMeters,
  SNAPSHOT_VERSION,
  evaluateLines,
  finishAccumulator,
  foldWindow,
  initAccumulator,
  sanitizeTemp,
  STALE_GAP_MS,
  type PositionInput,
} from "../src/tripsnapshot";

const T0 = Date.parse("2026-10-28T10:00:00.000Z");
const MIN = 60_000;
const iso = (offsetMin: number) => new Date(T0 + offsetMin * MIN).toISOString();

let nextId = 1;
const pos = (offsetMin: number, attributes: Record<string, unknown> = {}, id = nextId++): PositionInput => ({
  id,
  fixTime: iso(offsetMin),
  latitude: -34.6,
  longitude: -58.4,
  attributes,
});
const temp = (offsetMin: number, t: unknown, extra: Record<string, unknown> = {}) => pos(offsetMin, { temp1: t, ...extra });

function run(durationMin: number, windows: PositionInput[][]) {
  let acc = initAccumulator(iso(0), iso(durationMin));
  for (const w of windows) acc = foldWindow(acc, w);
  return finishAccumulator(acc);
}

test("sanitizeTemp accepts numbers and numeric strings with a degree suffix", () => {
  assert.deepEqual(sanitizeTemp("4.5 °C"), { ok: true, value: 4.5 });
  assert.deepEqual(sanitizeTemp("-18"), { ok: true, value: -18 });
  assert.deepEqual(sanitizeTemp(7.25), { ok: true, value: 7.25 });
  assert.deepEqual(sanitizeTemp(" 3.0°C "), { ok: true, value: 3 });
});

test("sanitizeTemp rejects junk with a reason", () => {
  const table: [unknown, string][] = [
    ["0000", "all_zero"],
    [327.67, "sentinel"],
    ["327.67 °C", "sentinel"],
    ["Sin datos", "non_numeric"],
    ["abc", "non_numeric"],
    [Number.NaN, "non_numeric"],
    [75, "out_of_range"],
    [-41, "out_of_range"],
    [0, "zero"],
    ["0.0", "zero"],
    [undefined, "missing"],
    [null, "missing"],
    ["", "missing"],
  ];
  for (const [raw, reason] of table) assert.deepEqual(sanitizeTemp(raw), { ok: false, reason }, String(raw));
  assert.equal(sanitizeTemp(60).ok, true);
  assert.equal(sanitizeTemp(-40).ok, true);
});

test("junk-only readings yield zero samples and a per-reason tally", () => {
  const r = run(30, [[temp(0, "0000"), temp(5, 327.67), temp(10, "Sin datos"), temp(15, "abc"), temp(20, 0), temp(25, 75), temp(26, 75)]]);
  assert.equal(r.summary.temp.samples, 0);
  assert.equal(r.summary.temp.min, null);
  assert.equal(r.summary.temp.coverage, 0);
  assert.deepEqual(r.summary.temp.rejected, { all_zero: 1, sentinel: 1, non_numeric: 2, zero: 1, out_of_range: 2 });
});

test("sample-and-hold covers up to STALE_GAP, the rest is gap minutes", () => {
  // valid readings only in the first half of a 60 min trip
  const r = run(60, [[temp(0, 4), temp(5, 4.5), temp(10, 5)]]);
  // 0..5, 5..10 held; last sample holds 10 min (STALE_GAP) -> covered 20, gap 40
  assert.equal(STALE_GAP_MS, 10 * MIN);
  assert.equal(r.summary.temp.coveredMinutes, 20);
  assert.equal(r.summary.temp.gapMinutes, 40);
  assert.equal(r.summary.temp.coverage, 20 / 60);
});

test("a long silence in the middle counts only the excess over STALE_GAP as gap", () => {
  const r = run(40, [[temp(0, 4), temp(30, 4)]]);
  // 0..10 held, 10..30 gap, 30..40 held
  assert.equal(r.summary.temp.coveredMinutes, 20);
  assert.equal(r.summary.temp.gapMinutes, 20);
});

test("stats: min, max, avg, stddev, sample count", () => {
  const r = run(20, [[temp(0, 2), temp(5, 4), temp(10, 6), temp(15, 8)]]);
  const t = r.summary.temp;
  assert.equal(t.samples, 4);
  assert.equal(t.min, 2);
  assert.equal(t.max, 8);
  assert.equal(t.avg, 5);
  assert.equal(t.stddev, Math.sqrt(5));
  assert.equal(t.distinctValues, 4);
});

test("window folding: same result as one window and edge positions are deduped by id", () => {
  const a = temp(0, 4, { totalDistance: 1000 });
  const b = temp(5, 6, { totalDistance: 2000 });
  const c = temp(10, 5, { totalDistance: 3500 });
  const d = temp(15, 5, { totalDistance: 4000 });
  const one = run(20, [[a, b, c, d]]);
  const two = run(20, [[a, b, c], [c, d]]);
  assert.deepEqual(two, one);
  assert.equal(two.summary.temp.samples, 4);
});

test("fold is pure: the previous accumulator is not modified", () => {
  const a0 = initAccumulator(iso(0), iso(20));
  const a1 = foldWindow(a0, [temp(0, 4)]);
  foldWindow(a1, [temp(5, 9)]);
  assert.equal(finishAccumulator(a1).summary.temp.samples, 1);
  assert.equal(finishAccumulator(a0).summary.temp.samples, 0);
});

test("positions outside the trip interval and with invalid fixTime are ignored", () => {
  const bad: PositionInput = { id: 900, fixTime: "nope", attributes: { temp1: 4 } };
  const r = run(10, [[temp(-5, 4), bad, temp(1, 4), temp(30, 4)]]);
  assert.equal(r.summary.temp.samples, 1);
});

test("5 minute buckets keep min/max per bucket, sorted", () => {
  const r = run(20, [[temp(0, 4), temp(2, 6), temp(7, 5), temp(16, 3)]]);
  assert.deepEqual(r.summary.temp.buckets, [
    { t: iso(0), min: 4, max: 6 },
    { t: iso(5), min: 5, max: 5 },
    { t: iso(15), min: 3, max: 3 },
  ]);
});

test("km is last minus first totalDistance in km; null when missing or negative", () => {
  assert.equal(run(20, [[pos(0, { totalDistance: 10_000 }), pos(10, { totalDistance: 52_500 })]]).summary.km, 42.5);
  assert.equal(run(20, [[pos(0), pos(10)]]).summary.km, null);
  assert.equal(run(20, [[pos(0, { totalDistance: 9000 }), pos(10, { totalDistance: 1000 })]]).summary.km, null);
  assert.equal(run(20, [[pos(0, { totalDistance: 5000 })]]).summary.km, 0);
});

test("start/end positions and bateriaEye last/min", () => {
  const r = run(20, [[pos(1, { bateriaEye: 90 }), pos(5, { bateriaEye: 70 }), pos(9, { bateriaEye: 80 })]]);
  assert.equal(r.summary.start?.fixTime, iso(1));
  assert.equal(r.summary.end?.fixTime, iso(9));
  assert.equal(r.summary.start?.latitude, -34.6);
  assert.deepEqual(r.summary.bateriaEye, { last: 80, min: 70 });
  assert.equal(run(20, [[pos(1)]]).summary.bateriaEye, null);
  assert.equal(run(20, [[]]).summary.start, null);
});

test("constant reading flag: one distinct value and trip longer than 1h", () => {
  const long = run(90, [[temp(0, 4), temp(30, 4), temp(60, 4)]]);
  assert.equal(long.summary.temp.constantReading, true);
  assert.equal(run(60, [[temp(0, 4), temp(30, 4)]]).summary.temp.constantReading, false);
  assert.equal(run(90, [[temp(0, 4), temp(30, 5)]]).summary.temp.constantReading, false);
});

const line = (id: number, tempMin: number | null, tempMax: number | null) => ({ id, tempMin, tempMax });

test("evaluate: 20 minutes at 11 C on a 2..8 line is deviation with 20 min out", () => {
  const r = run(30, [[temp(0, 4), temp(5, 4), temp(10, 11), temp(15, 11), temp(20, 11), temp(25, 11)]]);
  const e = evaluateLines(r, [line(1, 2, 8)]);
  assert.equal(e.verdict, "deviation");
  assert.equal(e.lines[0]?.verdict, "deviation");
  assert.equal(e.lines[0]?.minutesOutOfRange, 20);
});

test("evaluate: range is inclusive and compliant needs coverage >= 0.8", () => {
  const ok = run(30, [[temp(0, 2), temp(5, 8), temp(10, 5), temp(15, 5), temp(20, 5), temp(25, 5)]]);
  assert.equal(evaluateLines(ok, [line(1, 2, 8)]).verdict, "compliant");
  const sparse = run(100, [[temp(0, 5)]]);
  const e = evaluateLines(sparse, [line(1, 2, 8)]);
  assert.equal(e.verdict, "insufficient_coverage");
  assert.equal(e.lines[0]?.minutesOutOfRange, 0);
});

test("evaluate: junk only is no_data, never compliant; deviations beat no_data", () => {
  const junk = run(30, [[temp(0, "0000"), temp(5, "Sin datos")]]);
  assert.equal(evaluateLines(junk, [line(1, 2, 8)]).verdict, "no_data");
  // a single out-of-range sample with poor coverage is still a deviation
  const dev = run(100, [[temp(0, 12)]]);
  assert.equal(evaluateLines(dev, [line(1, 2, 8)]).verdict, "deviation");
});

test("evaluate: trip verdict is the worst line; lines without range are skipped; none is not_applicable", () => {
  const r = run(30, [[temp(0, 5), temp(5, 5), temp(10, 5), temp(15, 12), temp(20, 12), temp(25, 12)]]);
  const e = evaluateLines(r, [line(1, null, null), line(2, 2, 15), line(3, 2, 8)]);
  assert.deepEqual(e.lines.map((l) => [l.lineId, l.verdict]), [[2, "compliant"], [3, "deviation"]]);
  assert.equal(e.verdict, "deviation");
  assert.deepEqual(evaluateLines(r, [line(1, null, null)]), { verdict: "not_applicable", lines: [] });
  assert.equal(evaluateLines(r, []).verdict, "not_applicable");
});

test("sanitizeTemp pins edge inputs: negative zero, decimal comma, padding, Infinity", () => {
  const zero = sanitizeTemp("-0");
  assert.equal(zero.ok, false);
  assert.deepEqual(sanitizeTemp("4,1"), { ok: false, reason: "non_numeric" });
  assert.deepEqual(sanitizeTemp("  7 "), { ok: true, value: 7 });
  assert.equal(sanitizeTemp("Infinity").ok, false);
});

test("km is null with distance_inconsistent when the odometer drops mid-trip, even if it ends higher", () => {
  const f = run(30, [[pos(0, { totalDistance: 100_000 }), pos(10, { totalDistance: 0 }), pos(20, { totalDistance: 150_000 })]]);
  assert.equal(f.summary.km, null);
  assert.equal(f.summary.kmUnavailable, "distance_inconsistent");
});

test("km is null with distance_inconsistent when the reset happens across a window boundary", () => {
  const f = run(30, [[pos(0, { totalDistance: 100_000 }), pos(5, { totalDistance: 120_000 })], [pos(10, { totalDistance: 500 }), pos(20, { totalDistance: 200_000 })]]);
  assert.equal(f.summary.km, null);
  assert.equal(f.summary.kmUnavailable, "distance_inconsistent");
});

test("km stays computed and has no reason when the odometer is monotonic or has gaps", () => {
  const f = run(30, [[pos(0, { totalDistance: 1000 }), pos(5), pos(10, { totalDistance: 1000 }), pos(20, { totalDistance: 4000 })]]);
  assert.equal(f.summary.km, 3);
  assert.equal(f.summary.kmUnavailable, undefined);
});

test("overall decrease still reports distance_inconsistent", () => {
  const f = run(20, [[pos(0, { totalDistance: 9000 }), pos(10, { totalDistance: 1000 })]]);
  assert.equal(f.summary.km, null);
  assert.equal(f.summary.kmUnavailable, "distance_inconsistent");
});

/** 13 readings 5 minutes apart over an hour (full coverage) with the odometer rising 3000 m. */
const closeInput = () => run(60, [Array.from({ length: 13 }, (_, i) => temp(i * 5, 5, { totalDistance: 1000 + i * 250 }))]);
const NO_STOPS = { minDwellMinutes: 2, mergeGapMinutes: 10, outOfSequence: [], items: [] };
const cold = (id: number, lo = 2, hi = 8) => ({ id, tempMin: lo, tempMax: hi });

test("kmToMeters rounds to whole meters and keeps unknown distance unknown", () => {
  assert.equal(kmToMeters(null), null);
  assert.equal(kmToMeters(0), 0);
  assert.equal(kmToMeters(6.0004), 6000);
  assert.equal(kmToMeters(1.2345), 1235);
});

test("buildCloseData assembles the frozen record: verdict, distance, coverage, version and a typed snapshot", () => {
  const f = closeInput();
  const data = buildCloseData(f, iso(60), [cold(1)], NO_STOPS);
  assert.equal(data.closedAt, iso(60));
  assert.equal(data.verdict, "compliant");
  assert.equal(data.distanceM, 3000);
  assert.equal(data.coverage, f.summary.temp.coverage);
  assert.equal(data.snapshotVersion, SNAPSHOT_VERSION);
  assert.deepEqual(JSON.parse(data.snapshot.summaryJson), JSON.parse(JSON.stringify(f.summary)));
  assert.deepEqual(data.snapshot.lines.map((l) => l.lineId), [1]);
  const none = buildCloseData(f, iso(60), [], NO_STOPS);
  assert.equal(none.verdict, "not_applicable");
  assert.deepEqual(none.snapshot.lines, []);
});

test("buildCloseData keeps an unknown distance as null", () => {
  const f = run(60, [[temp(0, 5), temp(60, 5)]]);
  assert.equal(buildCloseData(f, iso(60), [], NO_STOPS).distanceM, null);
});

test("closeBuilder reuses the pre-evaluated result when the lines did not change, and re-evaluates when they did", () => {
  const f = closeInput();
  const pre = [cold(1)];
  const build = closeBuilder(f, iso(60), pre, NO_STOPS);
  const same = build([cold(1)]);
  assert.equal(same.verdict, "compliant");
  assert.equal(same, build([cold(1)]), "unchanged lines return the same pre-built record");
  const edited = build([cold(1, 10, 14)]);
  assert.equal(edited.verdict, "deviation");
  assert.equal(edited.snapshot.summaryJson, same.snapshot.summaryJson, "the summary is serialized once");
  assert.equal(build([cold(1), cold(2)]).snapshot.lines.length, 2);
  assert.equal(build([]).verdict, "not_applicable");
});

test("admitWindow keeps in-range fixes sorted by time then id", () => {
  const start = T0;
  const end = T0 + 60 * MIN;
  const cursor = { lastFixMs: null, lastIds: [] as number[] };
  const out = admitWindow(start, end, cursor, [pos(5, {}, 3), pos(1, {}, 2), pos(5, {}, 1), pos(-1, {}, 9), pos(61, {}, 8), { id: 7, fixTime: "junk" }]);
  assert.deepEqual(out.admitted.map((a) => a.p.id), [2, 1, 3]);
  assert.deepEqual(out.admitted.map((a) => a.ms), [T0 + MIN, T0 + 5 * MIN, T0 + 5 * MIN]);
  assert.equal(out.cursor.lastFixMs, T0 + 5 * MIN);
  assert.deepEqual(out.cursor.lastIds, [1, 3]);
});

test("admitWindow drops out-of-order fixes and duplicate ids across windows, without mutating the cursor", () => {
  const cursor = { lastFixMs: T0 + 10 * MIN, lastIds: [4] };
  const out = admitWindow(T0, T0 + 60 * MIN, cursor, [pos(9, {}, 1), pos(10, {}, 4), pos(10, {}, 5), pos(11, {}, 6)]);
  assert.deepEqual(out.admitted.map((a) => a.p.id), [5, 6]);
  assert.deepEqual(out.cursor, { lastFixMs: T0 + 11 * MIN, lastIds: [6] });
  assert.deepEqual(cursor, { lastFixMs: T0 + 10 * MIN, lastIds: [4] });
});

test("SNAPSHOT_VERSION is 2 and buildCloseData writes the stops section it is given, empty or not", () => {
  assert.equal(SNAPSHOT_VERSION, 2);
  const f = closeInput();
  const data = buildCloseData(f, iso(60), [], NO_STOPS);
  assert.equal(data.snapshotVersion, 2);
  assert.deepEqual(data.snapshot.stops, NO_STOPS);
});

test("closeBuilder keeps the stops section and re-evaluates only the lines", () => {
  const f = closeInput();
  const section = { minDwellMinutes: 5, mergeGapMinutes: 10, outOfSequence: [], items: [] };
  const build = closeBuilder(f, iso(60), [cold(1)], section);
  assert.equal(build([cold(1, 10, 14)]).snapshot.stops, section);
  assert.equal(build([cold(1)]).snapshot.stops, section);
});
