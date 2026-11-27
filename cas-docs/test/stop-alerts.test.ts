import { test } from "node:test";
import assert from "node:assert/strict";
import { finishStops, foldStops, initStops, MERGE_GAP_MS, type PlannedStop, type StopVisit } from "../src/stopvisits";
import { advance, initTrack, nextRange, planFingerprint, progressOf, reconcilePlan, visitsOf, type StopTrackState, type TrackedStop } from "../src/stop-alerts";
import type { PositionInput } from "../src/tripsnapshot";
import { parseWkt } from "../src/wkt";

const T0 = Date.parse("2026-10-28T10:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (offsetMin: number) => new Date(T0 + offsetMin * MIN).toISOString();
const STARTED = iso(0);

const LON = -58.38;
const S_LAT = -34.6;
const FAR_LAT = -34.65;
const WKT_S = `CIRCLE (${S_LAT} ${LON}, 100)`;
const WKT_T = `CIRCLE (-34.7 ${LON}, 100)`;
const stopS = (id = 1, position = 0, areaWkt: string | null = WKT_S): TrackedStop => ({ id, position, areaWkt });

let nextId = 1;
const fix = (offsetMin: number, lat: number, id = nextId++): PositionInput => ({ id, fixTime: iso(offsetMin), latitude: lat, longitude: LON });
const inS = (m: number, id?: number) => fix(m, S_LAT, id);
const far = (m: number, id?: number) => fix(m, FAR_LAT, id);

const mk = (stops: TrackedStop[] = [stopS()], nowMs = T0): StopTrackState => initTrack(stops, STARTED, nowMs);

test("planFingerprint ignores position and order, reacts to area, id set and min dwell", () => {
  const a = planFingerprint([stopS(1, 0), stopS(2, 1, WKT_T)], 120_000);
  assert.equal(planFingerprint([stopS(2, 0, WKT_T), stopS(1, 1)], 120_000), a);
  assert.notEqual(planFingerprint([stopS(1, 0), stopS(2, 1, WKT_S)], 120_000), a);
  assert.notEqual(planFingerprint([stopS(1, 0)], 120_000), a);
  assert.notEqual(planFingerprint([stopS(1, 0), stopS(2, 1, WKT_T)], 60_000), a);
});

test("initTrack starts at startedAt with baselines at nowMs and no handled events", () => {
  const s = initTrack([stopS(1), stopS(2, 1, WKT_T)], STARTED, T0 + 5 * MIN);
  assert.equal(s.v, 1);
  assert.equal(s.readToMs, T0);
  assert.equal(s.acc.startMs, T0);
  assert.deepEqual(s.marks["1"], { baselineMs: T0 + 5 * MIN, arrival: null, departure: null });
  assert.deepEqual(s.marks["2"], { baselineMs: T0 + 5 * MIN, arrival: null, departure: null });
  assert.equal(s.fingerprint, planFingerprint([stopS(1), stopS(2, 1, WKT_T)], s.acc.minDwellMs));
});

test("initTrack rejects an invalid startedAt", () => {
  assert.throws(() => initTrack([stopS()], "not-a-date", T0), RangeError);
});

test("reconcilePlan with the same fingerprint keeps the state and refreshes positions", () => {
  const s = advance(mk(), [far(0), inS(10), inS(16)], T0 + 20 * MIN);
  const same = reconcilePlan(s, [stopS(1, 3)], STARTED, T0 + HOUR);
  assert.equal(same.readToMs, s.readToMs);
  assert.equal(same.acc.states[0]!.stop.position, 3);
  assert.deepEqual(same.acc.states[0]!.visits, s.acc.states[0]!.visits);
});

test("reconcilePlan on a fingerprint change rebuilds from startedAt, keeps kept marks, baselines new stops, drops removed", () => {
  let s = mk([stopS(1), stopS(2, 1, WKT_T)], T0);
  s = advance(s, [inS(10), inS(16)], T0 + 20 * MIN);
  s = { ...s, marks: { ...s.marks, "1": { baselineMs: T0, arrival: { atMs: T0 + 12 * MIN, how: "queued" }, departure: null } } };
  const now = T0 + 3 * HOUR;
  const r = reconcilePlan(s, [stopS(1), stopS(3, 1, WKT_T)], STARTED, now);
  assert.notEqual(r.fingerprint, s.fingerprint);
  assert.equal(r.readToMs, T0);
  assert.equal(r.acc.startMs, T0);
  assert.equal(r.acc.cursor.lastFixMs, null);
  assert.deepEqual(r.acc.states.map((x) => x.stop.id), [1, 3]);
  assert.deepEqual(r.marks["1"], s.marks["1"]);
  assert.deepEqual(r.marks["3"], { baselineMs: now, arrival: null, departure: null });
  assert.equal(r.marks["2"], undefined);
});

test("reconcilePlan with a null state initializes", () => {
  const r = reconcilePlan(null, [stopS()], STARTED, T0 + MIN);
  assert.equal(r.marks["1"]!.baselineMs, T0 + MIN);
});

test("nextRange: first read starts at the trip start, capped to 6 h", () => {
  const s = mk();
  assert.deepEqual(nextRange(s, T0 + 2 * HOUR), { fromMs: T0, toMs: T0 + 2 * HOUR });
  assert.deepEqual(nextRange(s, T0 + 10 * HOUR), { fromMs: T0, toMs: T0 + 6 * HOUR });
});

test("nextRange: later reads overlap the previous window by 5 minutes", () => {
  const s = { ...mk(), readToMs: T0 + 2 * HOUR };
  assert.deepEqual(nextRange(s, T0 + 2 * HOUR + MIN), { fromMs: T0 + 2 * HOUR - 5 * MIN, toMs: T0 + 2 * HOUR + MIN });
  assert.deepEqual(nextRange(s, T0 + 20 * HOUR), { fromMs: T0 + 2 * HOUR - 5 * MIN, toMs: T0 + 2 * HOUR - 5 * MIN + 6 * HOUR });
});

test("nextRange never goes before the trip start and returns null when there is nothing new", () => {
  const s = { ...mk(), readToMs: T0 + 2 * MIN };
  assert.equal(nextRange(s, T0 + 30 * MIN)!.fromMs, T0);
  assert.equal(nextRange(s, T0 + 2 * MIN), null);
  assert.equal(nextRange(mk(), T0 - MIN), null);
});

test("advance moves readToMs and the accumulator end, never backwards", () => {
  const s = advance(mk(), [inS(5)], T0 + 30 * MIN);
  assert.equal(s.readToMs, T0 + 30 * MIN);
  assert.equal(s.acc.endMs, T0 + 30 * MIN);
  const back = advance(s, [], T0 + 10 * MIN);
  assert.equal(back.readToMs, T0 + 30 * MIN);
  assert.equal(back.acc.endMs, T0 + 30 * MIN);
});

test("advance does not mutate its input and the state survives a JSON round trip", () => {
  const s0 = mk();
  const frozen = JSON.stringify(s0);
  const s1 = advance(s0, [inS(10), inS(16)], T0 + 20 * MIN);
  assert.equal(JSON.stringify(s0), frozen);
  const back = JSON.parse(JSON.stringify(s1)) as StopTrackState;
  const next = [inS(22)];
  const a = advance(back, next, T0 + 25 * MIN);
  const b = advance(s1, next, T0 + 25 * MIN);
  assert.deepEqual(a, b);
});

test("advance dedupes the overlap between consecutive windows", () => {
  const fixes = [far(0, 1), inS(10, 2), inS(16, 3), inS(22, 4)];
  let s = mk();
  s = advance(s, fixes.slice(0, 3), T0 + 18 * MIN);
  s = advance(s, fixes, T0 + 30 * MIN); // full re-read: fixes 1..3 are admitted-dedupe
  const v = visitsOf(s)[0]!;
  assert.equal(v.length, 1);
  assert.equal(v[0]!.arrival, iso(10));
  assert.equal(v[0]!.departure, iso(22));
});

test("progressOf: pending without visits, inside after a qualifying dwell, ignoring short passes", () => {
  let s = mk([stopS(1), stopS(2, 1, WKT_T)]);
  s = advance(s, [far(0), inS(10), far(11)], T0 + 15 * MIN); // 1 min pass < min dwell
  assert.deepEqual(progressOf(s).stops.map((x) => x.status), ["pending", "pending"]);
  s = advance(s, [inS(30), inS(36), inS(42)], T0 + 43 * MIN);
  const p = progressOf(s);
  const st = p.stops[0]!;
  assert.equal(st.stopId, 1);
  assert.equal(st.status, "inside");
  assert.equal(st.arrivalAt, iso(30));
  assert.equal(st.departureAt, null);
  assert.equal(st.arrivalClipped, false);
  assert.equal(p.stops[1]!.status, "pending");
});

test("progressOf: completed only when the departure mark is handled, with departure time", () => {
  let s = mk();
  s = advance(s, [far(0), inS(10), inS(16), far(40)], T0 + 41 * MIN);
  assert.equal(progressOf(s).stops[0]!.status, "inside");
  s = { ...s, marks: { "1": { baselineMs: T0, arrival: { atMs: T0 + 12 * MIN, how: "queued" }, departure: { atMs: T0 + 26 * MIN, how: "silent", reason: "baseline" } } } };
  const st = progressOf(s).stops[0]!;
  assert.equal(st.status, "completed");
  assert.equal(st.arrivalAt, iso(10));
  assert.equal(st.departureAt, iso(16));
});

test("progressOf: arrivalClipped when the stay was already running at the first fix", () => {
  const s = advance(mk(), [inS(0), inS(6)], T0 + 7 * MIN);
  const st = progressOf(s).stops[0]!;
  assert.equal(st.status, "inside");
  assert.equal(st.arrivalClipped, true);
});

test("progressOf: unsupported geometry is pending with supported false", () => {
  const s = mk([stopS(1, 0, null), stopS(2, 1)]);
  const p = progressOf(s);
  assert.deepEqual([p.stops[0]!.supported, p.stops[0]!.status], [false, "pending"]);
  assert.equal(p.stops[1]!.supported, true);
});

test("progressOf: later qualifying visits are extraVisits, the open tail has a null departure", () => {
  let s = mk();
  s = advance(s, [inS(0), inS(6), far(10), far(20), far(30), inS(50), inS(56), far(70), inS(100), inS(106)], T0 + 107 * MIN);
  const st = progressOf(s).stops[0]!;
  assert.equal(st.arrivalAt, iso(0));
  assert.deepEqual(st.extraVisits, [
    { arrivalAt: iso(50), departureAt: iso(56) },
    { arrivalAt: iso(100), departureAt: null },
  ]);
});

test("progressOf: plan order follows the current positions and updatedAt-free shape", () => {
  const s = mk([stopS(1, 1), stopS(2, 0, WKT_T)]);
  assert.deepEqual(progressOf(s).stops.map((x) => x.stopId), [2, 1]);
});

// --- W1 parity against finishStops (R3, S19) ---

const planned = (stops: TrackedStop[]): PlannedStop[] =>
  stops.map((s) => {
    const r = s.areaWkt ? parseWkt(s.areaWkt) : null;
    return { id: s.id, position: s.position, area: r && r.ok ? r.area : null };
  });

function reference(stops: TrackedStop[], endMs: number, fixes: PositionInput[]): StopVisit[][] {
  const acc = foldStops(initStops(planned(stops), STARTED, new Date(endMs).toISOString()), fixes);
  return finishStops(acc).stops.map((r) => r.visits);
}

function tracked(stops: TrackedStop[], windows: Array<{ fixes: PositionInput[]; toMin: number }>): StopTrackState {
  let s = mk(stops);
  for (const w of windows) s = advance(s, w.fixes, T0 + w.toMin * MIN);
  return s;
}

test("parity: split and overlapping windows equal one finishStops pass (visits, arrival, departure, clipped flags)", () => {
  const fixes = [inS(0, 1), inS(6, 2), far(10, 3), inS(20, 4), inS(27, 5), inS(33, 6), far(60, 7), far(75, 8), inS(90, 9), inS(97, 10), far(120, 11)];
  const stops = [stopS(1, 0)];
  const s = tracked(stops, [
    { fixes: fixes.slice(0, 4), toMin: 22 },
    { fixes: fixes.slice(2, 7), toMin: 62 }, // overlaps two fixes of the previous window
    { fixes: fixes.slice(5), toMin: 121 },
  ]);
  assert.deepEqual(visitsOf(s), reference(stops, T0 + 121 * MIN, fixes));
});

test("parity: every fix delivered one by one (extreme split) matches finishStops", () => {
  const fixes = [far(0, 1), inS(5, 2), inS(9, 3), inS(14, 4), far(40, 5)];
  const stops = [stopS(1, 0)];
  const s = tracked(stops, fixes.map((f, i) => ({ fixes: [f], toMin: Date.parse(f.fixTime) / MIN - T0 / MIN + (i === fixes.length - 1 ? 1 : 0) })));
  assert.deepEqual(visitsOf(s), reference(stops, T0 + 41 * MIN, fixes));
});

test("parity: a visit with the gap kept inside MERGE_GAP_MS merges exactly like finishStops", () => {
  const gap = MERGE_GAP_MS / MIN; // exactly at the merge boundary
  const fixes = [inS(0, 1), inS(6, 2), far(8, 3), inS(6 + gap, 4), inS(6 + gap + 5, 5)];
  const stops = [stopS(1, 0)];
  const s = tracked(stops, [{ fixes: fixes.slice(0, 3), toMin: 10 }, { fixes, toMin: 30 }]);
  const ref = reference(stops, T0 + 30 * MIN, fixes);
  assert.deepEqual(visitsOf(s), ref);
  assert.equal(ref[0]!.length, 1);
});

test("parity gapNear: a long hole near the stop leaves visits identical; the tracker does not read gapNear", () => {
  // The 40 min hole between a fix south and a fix north of the stop passes through it (gapNear in stopvisits). No qualifying visit exists on either side.
  const fixes = [far(0, 1), fix(40, -34.55, 2)];
  const stops = [stopS(1, 0)];
  const s = tracked(stops, [{ fixes, toMin: 41 }]);
  assert.deepEqual(visitsOf(s), reference(stops, T0 + 41 * MIN, fixes));
  assert.deepEqual(visitsOf(s)[0], []);
  assert.equal(progressOf(s).stops[0]!.status, "pending"); // never "inside"/event from a hole
  assert.equal(s.acc.states[0]!.gapNear, finishStops(foldStops(initStops(planned(stops), STARTED, iso(41)), fixes)).stops[0]!.status === "insufficient_data");
});

test("parity departureClipped: a stay still running at the last fix has departureClipped and a null departureAt", () => {
  const fixes = [far(0, 1), inS(10, 2), inS(16, 3)];
  const stops = [stopS(1, 0)];
  const s = tracked(stops, [{ fixes, toMin: 20 }]);
  const v = visitsOf(s)[0]!;
  assert.deepEqual(v, reference(stops, T0 + 20 * MIN, fixes)[0]);
  assert.equal(v[0]!.departureClipped, true);
  assert.equal(progressOf(s).stops[0]!.departureAt, null);
});

test("parity arrivalClipped: first fix inside reports arrivalClipped like finishStops", () => {
  const fixes = [inS(0, 1), inS(6, 2), far(30, 3)];
  const stops = [stopS(1, 0)];
  const s = tracked(stops, [{ fixes, toMin: 31 }]);
  assert.deepEqual(visitsOf(s), reference(stops, T0 + 31 * MIN, fixes));
  assert.equal(visitsOf(s)[0]![0]!.arrivalClipped, true);
});

test("parity: a pass-through under the minimum dwell yields no visit on either side", () => {
  const fixes = [far(0, 1), inS(10, 2), inS(11, 3), far(12, 4), far(30, 5)];
  const stops = [stopS(1, 0)];
  const s = tracked(stops, [{ fixes, toMin: 31 }]);
  assert.deepEqual(visitsOf(s), reference(stops, T0 + 31 * MIN, fixes));
  assert.deepEqual(visitsOf(s)[0], []);
  assert.equal(progressOf(s).stops[0]!.status, "pending");
});

test("parity: an exit and re-entry just over the merge gap are two separate visits", () => {
  const gap = MERGE_GAP_MS / MIN + 1;
  const fixes = [far(0, 1), inS(5, 2), inS(11, 3), far(14, 7), inS(11 + gap, 4), inS(11 + gap + 6, 5), far(11 + gap + 20, 6)];
  const stops = [stopS(1, 0)];
  const s = tracked(stops, [{ fixes: fixes.slice(0, 4), toMin: 15 }, { fixes: fixes.slice(2), toMin: 11 + gap + 21 }]);
  const ref = reference(stops, T0 + (11 + gap + 21) * MIN, fixes);
  assert.deepEqual(visitsOf(s), ref);
  assert.equal(ref[0]!.length, 2);
  assert.equal(progressOf(s).stops[0]!.extraVisits.length, 1);
});

test("parity: several stops are tracked independently and in plan order", () => {
  const north = (m: number, id: number) => fix(m, -34.7, id);
  const fixes = [far(0, 1), inS(10, 2), inS(16, 3), far(25, 4), north(40, 5), north(46, 6), far(60, 7)];
  const stops = [stopS(1, 0), stopS(2, 1, WKT_T)];
  const s = tracked(stops, [{ fixes: fixes.slice(0, 4), toMin: 30 }, { fixes: fixes.slice(3), toMin: 61 }]);
  const ref = reference(stops, T0 + 61 * MIN, fixes);
  assert.deepEqual(visitsOf(s), ref);
  assert.deepEqual(ref.map((v) => v.length), [1, 1]);
});

test("parity after reconcilePlan rebuilds because an area changed", () => {
  const fixes = [far(0, 1), inS(10, 2), inS(16, 3), far(25, 4)];
  let s = tracked([stopS(1, 0, WKT_T)], [{ fixes: fixes.slice(0, 2), toMin: 12 }]);
  const moved = [stopS(1, 0)];
  s = reconcilePlan(s, moved, STARTED, T0 + 13 * MIN);
  assert.equal(s.readToMs, T0); // rebuilt from the trip start
  s = advance(s, fixes, T0 + 26 * MIN); // the caller re-reads from the start after a rebuild
  assert.deepEqual(visitsOf(s), reference(moved, T0 + 26 * MIN, fixes));
  assert.equal(visitsOf(s)[0]!.length, 1);
});

test("a fix older than the cursor is dropped (late-buffered fixes), as admitWindow does", () => {
  const s = advance(mk(), [far(0, 1), inS(20, 2), inS(26, 3)], T0 + 30 * MIN);
  const late = advance(s, [inS(10, 9)], T0 + 35 * MIN); // older than the last admitted fix (26 min)
  assert.deepEqual(visitsOf(late), visitsOf(s));
  assert.deepEqual(late.acc.cursor, s.acc.cursor);
  assert.equal(visitsOf(late)[0]![0]!.arrival, iso(20));
});
