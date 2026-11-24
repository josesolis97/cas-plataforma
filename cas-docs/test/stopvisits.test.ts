import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MIN_DWELL_MS,
  evaluateStops,
  finishStops,
  foldStops,
  GAP_THRESHOLD_MS,
  initStops,
  MERGE_GAP_MS,
  PROXIMITY_M,
  type PlannedStop,
  type StopResult,
  type StopsOptions,
} from "../src/stopvisits";
import { finishAccumulator, foldWindow, initAccumulator, type PositionInput } from "../src/tripsnapshot";
import { haversineMeters } from "../src/geo";
import { parseWkt, type Area } from "../src/wkt";

const T0 = Date.parse("2026-10-28T10:00:00.000Z");
const MIN = 60_000;
const iso = (offsetMin: number) => new Date(T0 + offsetMin * MIN).toISOString();

const LON = -58.38;
const S_LAT = -34.6;
const FAR_LAT = -34.65; // ~5.5 km south of S
const NEAR_LAT = -34.6015; // ~167 m south: outside a 100 m circle, ~67 m from its edge
const circle = (lat = S_LAT, lon = LON, radiusM = 100): Area => ({ shape: "circle", lat, lon, radiusM });
const stop = (id: number, area: Area | null, position = id): PlannedStop => ({ id, position, area });

let nextId = 1;
const fix = (offsetMin: number, lat: number, lon = LON, id = nextId++): PositionInput => ({ id, fixTime: iso(offsetMin), latitude: lat, longitude: lon });
const inS = (m: number) => fix(m, S_LAT);
const far = (m: number) => fix(m, FAR_LAT);

function run(stops: PlannedStop[], durationMin: number, windows: PositionInput[][], opts: StopsOptions = {}): StopResult[] {
  let acc = initStops(stops, iso(0), iso(durationMin), opts);
  for (const w of windows) acc = foldStops(acc, w);
  return finishStops(acc).stops;
}
const one = (area: Area | null, durationMin: number, fixes: PositionInput[], opts: StopsOptions = {}) => run([stop(1, area)], durationMin, [fixes], opts)[0]!;

test("constants are the specified named values", () => {
  assert.equal(MERGE_GAP_MS, 10 * MIN);
  assert.equal(GAP_THRESHOLD_MS, 10 * MIN);
  assert.equal(PROXIMITY_M, 200);
  assert.equal(DEFAULT_MIN_DWELL_MS, 2 * MIN);
});

test("a stay is visited with arrival, departure and dwell", () => {
  const r = one(circle(), 60, [far(0), inS(10), inS(16), inS(22), far(24)]);
  assert.equal(r.status, "visited");
  assert.equal(r.firstArrival, iso(10));
  assert.equal(r.lastDeparture, iso(22));
  assert.equal(r.visitCount, 1);
  assert.equal(r.totalDwellMs, 12 * MIN);
  assert.deepEqual(r.visits, [{ arrival: iso(10), departure: iso(22), dwellMs: 12 * MIN, arrivalClipped: false, departureClipped: false }]);
});

test("dwell boundary: exactly the minimum counts, one second less does not", () => {
  const at = (sec: number): PositionInput[] => [far(0), inS(5), { ...inS(0), fixTime: new Date(T0 + 5 * MIN + sec * 1000).toISOString() }, far(10)];
  assert.equal(one(circle(), 30, at(120)).status, "visited");
  assert.equal(one(circle(), 30, at(119)).status, "not_visited");
});

test("pass-through with dense sampling is not_visited and never insufficient", () => {
  const dense = [far(0), far(1), { ...inS(0), fixTime: new Date(T0 + 2 * MIN).toISOString() }, { ...inS(0), fixTime: new Date(T0 + 2 * MIN + 40_000).toISOString() }, far(3), far(4)];
  const r = one(circle(), 4, dense);
  assert.equal(r.status, "not_visited");
  assert.equal(r.visitCount, 0);
  assert.equal(r.firstArrival, null);
});

test("min dwell is configurable", () => {
  const stay = [far(0), inS(5), inS(10), far(12)];
  assert.equal(one(circle(), 20, stay).status, "visited");
  assert.equal(one(circle(), 20, stay, { minDwellMs: 10 * MIN }).status, "not_visited");
});

test("edge bounce within the merge gap is one visit", () => {
  const r = one(circle(), 30, [inS(0), inS(2), far(5), inS(8), inS(10), far(12)]);
  assert.equal(r.visitCount, 1);
  assert.equal(r.firstArrival, iso(0));
  assert.equal(r.lastDeparture, iso(10));
  assert.equal(r.totalDwellMs, 10 * MIN);
});

test("an exit longer than the merge gap splits visits: first arrival, last departure, count, total dwell", () => {
  const r = one(circle(), 40, [inS(0), inS(3), far(6), far(12), inS(16), inS(19), far(22)]);
  assert.equal(r.status, "visited");
  assert.equal(r.visitCount, 2);
  assert.equal(r.firstArrival, iso(0));
  assert.equal(r.lastDeparture, iso(19));
  assert.equal(r.totalDwellMs, 6 * MIN);
  assert.equal(r.visits.length, 2);
});

test("sub-minimum visits do not count toward the total", () => {
  const r = one(circle(), 60, [inS(0), inS(1), far(3), far(12), far(20), inS(25), inS(30), far(32)]);
  assert.equal(r.visitCount, 1);
  assert.equal(r.firstArrival, iso(25));
  assert.equal(r.totalDwellMs, 5 * MIN);
});

test("clipped flags mark a stay already running at the first fix or still running at the last", () => {
  const r = one(circle(), 20, [inS(0), inS(5), inS(10)]);
  assert.equal(r.visits[0]!.arrivalClipped, true);
  assert.equal(r.visits[0]!.departureClipped, true);
  const r2 = one(circle(), 30, [far(0), inS(5), inS(10), far(12), far(20)]);
  assert.equal(r2.visits[0]!.arrivalClipped, false);
  assert.equal(r2.visits[0]!.departureClipped, false);
});

test("fixes outside the trip window are ignored", () => {
  const r = one(circle(), 20, [inS(-30), inS(-20), far(0), far(5), far(10), far(15), far(20), inS(25), inS(40)]);
  assert.equal(r.status, "not_visited");
});

test("circle boundary counts as inside", () => {
  const p = fix(0, S_LAT + 0.0009);
  const r = haversineMeters(S_LAT, LON, p.latitude!, LON);
  const onEdge = [{ ...p }, { ...p, id: 999, fixTime: iso(5) }, fix(6, FAR_LAT)];
  assert.equal(one(circle(S_LAT, LON, r), 10, onEdge).status, "visited");
  assert.equal(one(circle(S_LAT, LON, r - 0.5), 10, onEdge).status, "not_visited");
});

test("polygon stops are supported and parsed areas drive visits", () => {
  const parsed = parseWkt("POLYGON ((-34.599 -58.381, -34.599 -58.379, -34.601 -58.379, -34.601 -58.381))");
  assert.ok(parsed.ok);
  assert.equal(one(parsed.area, 30, [far(0), inS(5), inS(10), far(12)]).status, "visited");
});

test("LINESTRING stop is unsupported_geometry, even with no positions", () => {
  const parsed = parseWkt("LINESTRING (-34.6 -58.38, -34.61 -58.39)");
  assert.equal(parsed.ok, false);
  assert.equal(one(null, 30, [inS(0), inS(5), inS(10)]).status, "unsupported_geometry");
  assert.equal(one(null, 30, []).status, "unsupported_geometry");
});

test("no positions at all: every supported stop is insufficient_data", () => {
  const rs = run([stop(1, circle()), stop(2, null), stop(3, circle(FAR_LAT))], 30, [[]]);
  assert.deepEqual(rs.map((r) => r.status), ["insufficient_data", "unsupported_geometry", "insufficient_data"]);
});

test("fixes without usable coordinates count as no positions", () => {
  const bad: PositionInput[] = [{ id: 1, fixTime: iso(5), latitude: NaN, longitude: LON }, { id: 2, fixTime: iso(6), latitude: 0, longitude: 0 }];
  assert.equal(one(circle(), 30, bad).status, "insufficient_data");
});

test("sparse unit passing far from S is not_visited", () => {
  const r = one(circle(), 120, [far(0), fix(40, FAR_LAT - 0.01), fix(80, FAR_LAT - 0.02), fix(120, FAR_LAT - 0.03)]);
  assert.equal(r.status, "not_visited");
});

test("gap whose bracketing fix is within 200 m of S is insufficient_data", () => {
  assert.equal(one(circle(), 120, [far(0), fix(5, NEAR_LAT), fix(60, FAR_LAT), far(65)]).status, "insufficient_data");
  assert.equal(one(circle(), 120, [far(0), far(5), fix(60, NEAR_LAT), far(65)]).status, "insufficient_data");
});

test("gap whose a->b segment passes within 200 m of S is insufficient_data", () => {
  const north = fix(5, S_LAT + 0.05);
  const south = fix(60, S_LAT - 0.05);
  const r = one(circle(), 70, [fix(0, S_LAT + 0.05), north, south, fix(65, S_LAT - 0.05)]);
  assert.equal(r.status, "insufficient_data");
});

test("a segment that crosses a polygon between two far fixes is insufficient_data", () => {
  const parsed = parseWkt("POLYGON ((-34.599 -58.381, -34.599 -58.379, -34.601 -58.379, -34.601 -58.381))");
  assert.ok(parsed.ok);
  const r = one(parsed.area, 70, [fix(0, S_LAT + 0.05), fix(5, S_LAT + 0.05), fix(60, S_LAT - 0.05), fix(65, S_LAT - 0.05)]);
  assert.equal(r.status, "insufficient_data");
});

test("gap far from S while parked is not_visited, and does not affect S", () => {
  const rs = run([stop(1, circle()), stop(2, circle(FAR_LAT))], 120, [[far(0), far(5), far(60), far(65)]]);
  assert.equal(rs[0]!.status, "not_visited");
  assert.equal(rs[1]!.status, "visited"); // the unit is parked inside stop 2 across the gap
});

test("edge pass shorter than min dwell with dense data is not_visited", () => {
  const r = one(circle(), 10, [far(0), far(2), fix(4, NEAR_LAT), { ...inS(0), fixTime: new Date(T0 + 5 * MIN).toISOString() }, fix(6, NEAR_LAT), far(8), far(10)]);
  assert.equal(r.status, "not_visited");
});

test("a sub-threshold stay that an adjacent gap could extend is insufficient_data", () => {
  const r = one(circle(), 70, [far(0), far(4), inS(8), inS(9), far(60), far(65)]);
  assert.equal(r.status, "insufficient_data");
});

test("a gap at a trip window edge counts like any other gap", () => {
  assert.equal(one(circle(), 60, [fix(40, NEAR_LAT), far(45), far(50), far(55), far(60)]).status, "insufficient_data");
  assert.equal(one(circle(), 60, [far(0), far(5), far(10), fix(15, NEAR_LAT)]).status, "insufficient_data");
  assert.equal(one(circle(), 60, [far(40), far(45), far(50), far(55), far(60)]).status, "not_visited");
});

test("a confirmed visit wins over a gap near the stop", () => {
  const r = one(circle(), 120, [far(0), inS(5), inS(10), inS(15), far(20), inS(70), far(75)]);
  assert.equal(r.status, "visited");
});

test("a non-finite fix inside a gap near S does not shorten the gap: insufficient_data", () => {
  const nan = { id: 500, fixTime: iso(8), latitude: NaN, longitude: NaN } as PositionInput;
  const withNan = one(circle(), 40, [fix(0, S_LAT + 0.05), nan, fix(16, S_LAT - 0.05), fix(20, S_LAT - 0.05)]);
  assert.equal(withNan.status, "insufficient_data");
  const nanNear = { id: 501, fixTime: iso(5), latitude: NaN, longitude: LON } as PositionInput;
  assert.equal(one(circle(), 40, [far(0), nanNear, fix(20, NEAR_LAT), far(25)]).status, "insufficient_data");
});

test("(0,0) fixes are ignored", () => {
  const zero = { id: 600, fixTime: iso(3), latitude: 0, longitude: 0 };
  const r = one(circle(), 12, [far(0), zero, far(6), far(12)]);
  assert.equal(r.status, "not_visited");
});

test("windows fold incrementally, with out-of-order and duplicate fixes dropped", () => {
  const w1 = [far(0), inS(5), inS(8)];
  const w2 = [inS(8), inS(11), far(14), far(15), inS(2)];
  const rs = run([stop(1, circle())], 20, [w1, w2]);
  assert.equal(rs[0]!.status, "visited");
  assert.equal(rs[0]!.firstArrival, iso(5));
  assert.equal(rs[0]!.lastDeparture, iso(11));
});

test("folding does not mutate the previous accumulator", () => {
  const a0 = initStops([stop(1, circle())], iso(0), iso(30));
  foldStops(a0, [inS(5), inS(10)]);
  assert.equal(finishStops(a0).stops[0]!.status, "insufficient_data");
});

const seq = (arrivals: Record<number, number>): StopResult[] => {
  const stops = [stop(1, circle(S_LAT)), stop(2, circle(S_LAT - 0.02)), stop(3, circle(S_LAT - 0.04))];
  const at = (id: number, m: number): PositionInput[] => {
    const lat = stops[id - 1]!.area!.shape === "circle" ? (stops[id - 1]!.area as { lat: number }).lat : 0;
    return [fix(m, lat), fix(m + 3, lat), fix(m + 6, lat)];
  };
  const fixes: PositionInput[] = [];
  for (const [id, m] of Object.entries(arrivals)) fixes.push(...at(Number(id), m));
  fixes.sort((a, b) => a.fixTime.localeCompare(b.fixTime));
  return run(stops, 200, [fixes]);
};

test("out-of-sequence: plan A,B,C with first arrivals C,A,B flags exactly C", () => {
  const rs = seq({ 3: 0, 1: 20, 2: 40 });
  assert.deepEqual(rs.filter((r) => r.outOfSequence).map((r) => r.stopId), [3]);
});

test("out-of-sequence: in-order arrivals flag nothing; unvisited stops are ignored", () => {
  assert.equal(seq({ 1: 0, 2: 20, 3: 40 }).some((r) => r.outOfSequence), false);
  const rs = seq({ 1: 0, 3: 40 });
  assert.equal(rs.some((r) => r.outOfSequence), false);
  assert.notEqual(rs[1]!.status, "visited");
});

function withTemps(temps: unknown[], extra: PositionInput[] = []) {
  const stays: PositionInput[] = [far(0), ...temps.map((t, i) => ({ ...inS(5 + i * 2), attributes: { temp1: t } })), far(5 + temps.length * 2 + 2), ...extra];
  const end = 60;
  let trip = initAccumulator(iso(0), iso(end));
  let st = initStops([stop(1, circle())], iso(0), iso(end));
  trip = foldWindow(trip, stays);
  st = foldStops(st, stays);
  const finished = finishAccumulator(trip);
  return { result: evaluateStops(st, finished.segments).stops[0]!, tripVerdictInputs: finished };
}

test("stop temperature summarizes the stay window from the trip segments", () => {
  const { result } = withTemps([3, 4, 5, 4, 4]);
  assert.equal(result.status, "visited");
  assert.ok(result.temp);
  assert.equal(result.temp.min, 3);
  assert.equal(result.temp.max, 5);
  assert.equal(result.temp.segments > 0, true);
  assert.equal(result.temp.avg !== null && result.temp.avg > 3.9 && result.temp.avg < 4.2, true);
  assert.equal(result.temp.gapMinutes, 0);
});

test("stop temperature with only junk readings has no data", () => {
  const { result } = withTemps(["0000", "0000", "0000"]);
  assert.equal(result.status, "visited");
  assert.deepEqual(result.temp, { segments: 0, min: null, max: null, avg: null, gapMinutes: result.temp!.gapMinutes });
  assert.equal(result.temp!.gapMinutes > 0, true);
});

test("stop temperature is informational: the trip-level summary is the same with or without stops", () => {
  const { tripVerdictInputs } = withTemps([3, 4, 5]);
  assert.equal(tripVerdictInputs.summary.temp.samples, 3);
});

test("unvisited stops carry no temperature", () => {
  const trip = initAccumulator(iso(0), iso(30));
  const st = foldStops(initStops([stop(1, circle())], iso(0), iso(30)), [far(0), far(5)]);
  assert.equal(evaluateStops(st, finishAccumulator(trip).segments).stops[0]!.temp, null);
});

test("performance: a week of 60k fixes against 25 sixty-vertex polygons stays bounded", () => {
  const WEEK_MS = 7 * 24 * 60 * MIN;
  const N = 60_000;
  const base = { lat: -34.6, lon: -58.4 };
  const stops: PlannedStop[] = [];
  for (let k = 0; k < 25; k++) {
    const cLat = base.lat + (Math.floor(k / 5) - 2) * 0.01;
    const cLon = base.lon + ((k % 5) - 2) * 0.012;
    const ring = Array.from({ length: 60 }, (_, v) => {
      const ang = (2 * Math.PI * v) / 60;
      const r = 0.0012 * (1 + 0.2 * Math.sin(5 * ang));
      return { lat: cLat + r * Math.sin(ang), lon: cLon + r * Math.cos(ang) };
    });
    stops.push(stop(k + 1, { shape: "polygon", ring }));
  }
  const fixes: PositionInput[] = Array.from({ length: N }, (_, i) => ({
    id: 1_000_000 + i,
    fixTime: new Date(T0 + Math.floor((i * WEEK_MS) / N)).toISOString(),
    latitude: base.lat + 0.03 * Math.sin(i / 700),
    longitude: base.lon + 0.04 * Math.sin(i / 530),
  }));
  const started = performance.now();
  let acc = initStops(stops, iso(0), new Date(T0 + WEEK_MS).toISOString());
  for (let i = 0; i < N; i += 1000) acc = foldStops(acc, fixes.slice(i, i + 1000));
  const out = finishStops(acc).stops;
  const elapsed = performance.now() - started;
  console.log(`stopvisits perf: ${elapsed.toFixed(0)} ms`);
  assert.equal(out.length, 25);
  assert.equal(out.some((r) => r.status === "visited"), true);
  assert.ok(elapsed < 1500, `took ${elapsed.toFixed(0)} ms`);
});

test("a parked unit that stops reporting between two in-area fixes still counts as a visit with the full dwell", () => {
  const r = one(circle(), 240, [inS(0), inS(180)]);
  assert.equal(r.status, "visited");
  assert.equal(r.totalDwellMs, 180 * MIN);
  assert.equal(r.visits[0]!.arrival, iso(0));
  assert.equal(r.visits[0]!.departure, iso(180));
});

test("a trip whose first fix is already inside the stop long after it started flags the arrival as clipped", () => {
  const r = one(circle(), 120, [inS(15), inS(25), far(30)]);
  assert.equal(r.status, "visited");
  assert.equal(r.visits[0]!.arrival, iso(15));
  assert.equal(r.visits[0]!.arrivalClipped, true);
});

test("two stops first reached at the same instant are not flagged out of sequence", () => {
  const otherLat = S_LAT - 0.02;
  const both: PositionInput[] = [fix(5, S_LAT), fix(5, otherLat, LON), fix(10, S_LAT), fix(10, otherLat, LON), far(20)];
  const rs = run([stop(1, circle(), 1), stop(2, circle(otherLat), 2)], 30, [both]);
  assert.equal(rs[0]!.status, "visited");
  assert.equal(rs[1]!.status, "visited");
  assert.equal(rs[0]!.firstArrival, rs[1]!.firstArrival);
  assert.deepEqual(rs.map((r) => r.outOfSequence), [false, false]);
});

// --- accumulator purity and proximity box ---

const M_PER_DEG = (6378137 * Math.PI) / 180;
const dLatOf = (m: number) => m / M_PER_DEG;
const dLonOf = (m: number, lat: number) => m / (M_PER_DEG * Math.cos((lat * Math.PI) / 180));
const square = (lat: number, lon: number, halfM: number): Area => ({
  shape: "polygon",
  ring: [
    { lat: lat - dLatOf(halfM), lon: lon - dLonOf(halfM, lat) },
    { lat: lat - dLatOf(halfM), lon: lon + dLonOf(halfM, lat) },
    { lat: lat + dLatOf(halfM), lon: lon + dLonOf(halfM, lat) },
    { lat: lat + dLatOf(halfM), lon: lon - dLonOf(halfM, lat) },
    { lat: lat - dLatOf(halfM), lon: lon - dLonOf(halfM, lat) },
  ],
});

test("foldStops is pure: the input accumulator is untouched and results share no state with it", () => {
  const acc0 = foldStops(initStops([stop(1, circle())], iso(0), iso(60)), [far(0), inS(5), inS(10)]);
  assert.equal(acc0.states[0]!.visits.length, 1);
  const snap = structuredClone(acc0);
  const win = [inS(12), inS(14)];
  const more = foldStops(acc0, win);
  const gone = foldStops(acc0, [far(20)]);
  assert.deepEqual(acc0, snap);
  for (const r of [more, gone]) {
    assert.notEqual(r.states, acc0.states);
    assert.notEqual(r.states[0], acc0.states[0]);
    assert.notEqual(r.states[0]!.visits, acc0.states[0]!.visits);
  }
  assert.deepEqual(foldStops(acc0, win), more);
  assert.deepEqual(acc0, snap);
});

for (const lat of [S_LAT, -38]) {
  test(`polygon proximity box at lat ${lat}: a gap ending 150 m and 199 m beyond the edge is insufficient, 260 m is not`, () => {
    const lon = LON;
    const poly = square(lat, lon, 50);
    const topEdge = lat + dLatOf(50); // north: the side away from the (south) pole
    const status = (edgeDistM: number) => {
      const b = topEdge + dLatOf(edgeDistM);
      const a = topEdge + dLatOf(5000);
      const fixes = [fix(0, a, lon), fix(15, b, lon), fix(20, a, lon), fix(25, a, lon), fix(30, a, lon)];
      return one(poly, 30, fixes).status;
    };
    assert.equal(status(150), "insufficient_data");
    assert.equal(status(199), "insufficient_data");
    assert.equal(status(260), "not_visited");
  });
}

test("circle proximity box on the longitude axis: a gap ending 150 m due east of the edge is insufficient", () => {
  const lat = -38;
  const c = circle(lat, LON, 100);
  const east = (m: number) => LON + dLonOf(m, lat);
  const a = east(5000);
  const near = one(c, 30, [fix(0, lat, a), fix(15, lat, east(250)), fix(20, lat, a), fix(25, lat, a), fix(30, lat, a)]);
  assert.equal(near.status, "insufficient_data");
  const farOff = one(c, 30, [fix(0, lat, a), fix(15, lat, east(100 + 260)), fix(20, lat, a), fix(25, lat, a), fix(30, lat, a)]);
  assert.equal(farOff.status, "not_visited");
});
