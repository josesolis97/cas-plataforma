import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_LINES, MAX_QUANTITY, parseClose, parseLine, parseNotesPatch, parseOpenTrip, parseRemito, parseRemitoPatch, parseStopBody, parseStopIds, parseStopLink, parseStopOrder, parseTripListQuery } from "../src/trips-validate";
import { LIMITS } from "../src/trips-store";

const NOW = new Date("2026-03-10T12:00:00.000Z");
const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

function errs(r: { ok: boolean; errors?: { code: string; field: string }[] }): string[] {
  assert.equal(r.ok, false);
  return (r.errors ?? []).map((e) => `${e.field}:${e.code}`);
}
function val<T>(r: { ok: boolean; value?: T }): T {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.value as T;
}

test("open trip: startedAt defaults to now and notes are trimmed", () => {
  const v = val(parseOpenTrip({ notes: "  hi " }, NOW));
  assert.deepEqual(v, { startedAt: NOW.toISOString(), notes: "hi" });
  assert.deepEqual(val(parseOpenTrip({}, NOW)), { startedAt: NOW.toISOString(), notes: null });
});

test("open trip: startedAt is normalized to UTC ISO", () => {
  assert.equal(val(parseOpenTrip({ startedAt: "2026-03-10T08:00:00-03:00" }, NOW)).startedAt, "2026-03-10T11:00:00.000Z");
});

test("open trip: startedAt window is [now-72h, now]", () => {
  assert.equal(val(parseOpenTrip({ startedAt: iso(NOW.getTime() - 72 * H) }, NOW)).startedAt, iso(NOW.getTime() - 72 * H));
  assert.deepEqual(errs(parseOpenTrip({ startedAt: iso(NOW.getTime() - 72 * H - 1000) }, NOW)), ["startedAt:too_old"]);
  assert.deepEqual(errs(parseOpenTrip({ startedAt: iso(NOW.getTime() + 5 * 60_000) }, NOW)), ["startedAt:in_future"]);
});

test("open trip: startedAt must be an ISO timestamp with an explicit zone", () => {
  for (const bad of ["yesterday", "2026-03-10", "2026-03-10T08:00:00", "", 123, null, {}]) {
    assert.deepEqual(errs(parseOpenTrip({ startedAt: bad }, NOW)), ["startedAt:invalid_date"], String(bad));
  }
});

test("bodies must be JSON objects", () => {
  for (const bad of [null, [], "x", 3, undefined]) assert.deepEqual(errs(parseOpenTrip(bad, NOW)), [":invalid_body"]);
});

test("notes are bounded and must be strings", () => {
  assert.deepEqual(errs(parseOpenTrip({ notes: "x".repeat(LIMITS.notes + 1) }, NOW)), ["notes:too_long"]);
  assert.deepEqual(errs(parseOpenTrip({ notes: 5 }, NOW)), ["notes:invalid_type"]);
  assert.equal(val(parseNotesPatch({ notes: "   " })).notes, null);
  assert.deepEqual(errs(parseNotesPatch({})), ["notes:required"]);
});

test("close: endedAt defaults to now, must be >= startedAt and within 7 days", () => {
  const started = iso(NOW.getTime() - 2 * H);
  assert.equal(val(parseClose({}, started, NOW)).endedAt, NOW.toISOString());
  assert.equal(val(parseClose({ endedAt: started }, started, NOW)).endedAt, started);
  assert.deepEqual(errs(parseClose({ endedAt: iso(NOW.getTime() - 3 * H) }, started, NOW)), ["endedAt:before_start"]);
  assert.deepEqual(errs(parseClose({ endedAt: iso(NOW.getTime() + 10 * 60_000) }, started, NOW)), ["endedAt:in_future"]);
  assert.deepEqual(errs(parseClose({ endedAt: "nope" }, started, NOW)), ["endedAt:invalid_date"]);
  assert.deepEqual(errs(parseClose({}, iso(NOW.getTime() - 7 * 24 * H - 1000), NOW)), ["endedAt:trip_too_long"]);
});

test("remito: number and customer are required, optional text is trimmed, blank becomes null", () => {
  const v = val(parseRemito({ number: " 0001-123 ", customer: "ACME", destination: " ", notes: "n" }));
  assert.deepEqual(v, { number: "0001-123", customer: "ACME", destination: null, notes: "n", lines: [] });
  assert.deepEqual(errs(parseRemito({})), ["number:required", "customer:required"]);
  assert.deepEqual(errs(parseRemito({ number: "  ", customer: "A" })), ["number:required"]);
});

test("remito: every text field respects the store limits", () => {
  const r = parseRemito({
    number: "n".repeat(LIMITS.number + 1), customer: "c".repeat(LIMITS.customer + 1),
    destination: "d".repeat(LIMITS.destination + 1), notes: "x".repeat(LIMITS.notes + 1),
  });
  assert.deepEqual(errs(r), ["number:too_long", "customer:too_long", "destination:too_long", "notes:too_long"]);
  assert.equal(val(parseRemito({ number: "n".repeat(LIMITS.number), customer: "c" })).number.length, LIMITS.number);
});

test("line: valid cold-chain line", () => {
  assert.deepEqual(val(parseLine({ product: " Yogur ", quantity: 12.5, unit: "kg", lot: "L1", tempMin: 2, tempMax: 8 }, "lines[0]")), {
    product: "Yogur", quantity: 12.5, unit: "kg", lot: "L1", tempMin: 2, tempMax: 8,
  });
  assert.deepEqual(val(parseLine({ product: "Seco", quantity: 1 }, "lines[0]")), { product: "Seco", quantity: 1, unit: null, lot: null, tempMin: null, tempMax: null });
});

test("line: quantity must be finite, > 0 and <= the upper bound", () => {
  for (const q of [0, -1, Infinity, NaN, "3", null, MAX_QUANTITY + 1]) {
    assert.deepEqual(errs(parseLine({ product: "p", quantity: q }, "lines[1]")), ["lines[1].quantity:invalid_quantity"], String(q));
  }
  assert.equal(val(parseLine({ product: "p", quantity: MAX_QUANTITY }, "l")).quantity, MAX_QUANTITY);
  assert.deepEqual(errs(parseLine({ product: "p" }, "lines[0]")), ["lines[0].quantity:invalid_quantity"]);
});

test("line: product required and bounded, unit and lot bounded", () => {
  assert.deepEqual(errs(parseLine({ quantity: 1 }, "lines[0]")), ["lines[0].product:required"]);
  assert.deepEqual(
    errs(parseLine({ product: "p".repeat(LIMITS.product + 1), quantity: 1, unit: "u".repeat(LIMITS.unit + 1), lot: "l".repeat(LIMITS.lot + 1) }, "lines[0]")),
    ["lines[0].product:too_long", "lines[0].unit:too_long", "lines[0].lot:too_long"],
  );
});

test("line: temperature range is both-or-none, numeric, within -40..60 and min <= max", () => {
  const f = (o: object) => errs(parseLine({ product: "p", quantity: 1, ...o }, "l"));
  assert.deepEqual(f({ tempMin: 2 }), ["l.tempMax:pair_required"]);
  assert.deepEqual(f({ tempMax: 2 }), ["l.tempMin:pair_required"]);
  assert.deepEqual(f({ tempMin: "2", tempMax: 8 }), ["l.tempMin:invalid_type"]);
  assert.deepEqual(f({ tempMin: 2, tempMax: NaN }), ["l.tempMax:invalid_type"]);
  assert.deepEqual(f({ tempMin: -41, tempMax: 8 }), ["l.tempMin:out_of_range"]);
  assert.deepEqual(f({ tempMin: 2, tempMax: 61 }), ["l.tempMax:out_of_range"]);
  assert.deepEqual(f({ tempMin: 9, tempMax: 8 }), ["l.tempMin:invalid_range"]);
  assert.deepEqual(val(parseLine({ product: "p", quantity: 1, tempMin: -40, tempMax: 60 }, "l")).tempMin, -40);
  assert.deepEqual(val(parseLine({ product: "p", quantity: 1, tempMin: 4, tempMax: 4 }, "l")).tempMax, 4);
  assert.deepEqual(val(parseLine({ product: "p", quantity: 1, tempMin: null, tempMax: null }, "l")).tempMin, null);
});

test("remito: lines are validated with indexed fields, errors from every line are reported", () => {
  const r = parseRemito({ number: "1", customer: "c", lines: [{ product: "ok", quantity: 1 }, { product: "", quantity: 0 }, { product: "x", quantity: 1, tempMin: 1 }] });
  assert.deepEqual(errs(r), ["lines[1].product:required", "lines[1].quantity:invalid_quantity", "lines[2].tempMax:pair_required"]);
});

test("remito: lines must be an array with at most MAX_LINES entries of objects", () => {
  assert.deepEqual(errs(parseRemito({ number: "1", customer: "c", lines: "x" })), ["lines:invalid_type"]);
  assert.deepEqual(errs(parseRemito({ number: "1", customer: "c", lines: [1] })), ["lines[0]:invalid_body"]);
  const many = Array.from({ length: MAX_LINES + 1 }, () => ({ product: "p", quantity: 1 }));
  assert.deepEqual(errs(parseRemito({ number: "1", customer: "c", lines: many })), ["lines:too_many_lines"]);
  assert.equal(val(parseRemito({ number: "1", customer: "c", lines: many.slice(1) })).lines?.length, MAX_LINES);
});

test("remito patch: only provided fields are returned; lines replace when present", () => {
  assert.deepEqual(val(parseRemitoPatch({ customer: " B " })), { customer: "B" });
  assert.deepEqual(val(parseRemitoPatch({ destination: null, lines: [] })), { destination: null, lines: [] });
  assert.deepEqual(errs(parseRemitoPatch({})), [":empty_patch"]);
  assert.deepEqual(errs(parseRemitoPatch({ number: "" })), ["number:required"]);
  assert.deepEqual(errs(parseRemitoPatch({ number: null })), ["number:required"]);
});

test("validated output feeds the store contract (limits are the store's)", () => {
  assert.equal(MAX_LINES, 100);
});

// --- stops ---

test("stop add body: a positive integer geofenceId and nothing else", () => {
  assert.equal(parseStopBody({ geofenceId: 7 }), 7);
  for (const bad of [undefined, null, [], {}, { geofenceId: 0 }, { geofenceId: -1 }, { geofenceId: 1.5 }, { geofenceId: "7" }, { geofenceId: null }, { geofenceId: Number.MAX_SAFE_INTEGER + 2 }]) {
    assert.equal(parseStopBody(bad), null, JSON.stringify(bad));
  }
});

test("planned stop ids at trip create: undefined is none, otherwise an array of positive integers", () => {
  assert.deepEqual(parseStopIds(undefined), []);
  assert.deepEqual(parseStopIds([3, 1, 2]), [3, 1, 2]);
  for (const bad of [null, "1", {}, [0], [1, "2"], [1.2], [null]]) assert.equal(parseStopIds(bad), null, JSON.stringify(bad));
});

test("reorder body: stopIds is an array of positive integers", () => {
  assert.deepEqual(parseStopOrder({ stopIds: [2, 1] }), [2, 1]);
  assert.deepEqual(parseStopOrder({ stopIds: [] }), []);
  for (const bad of [undefined, [], {}, { stopIds: "1" }, { stopIds: [1, "x"] }, { stopIds: [0] }, { order: [1] }]) assert.equal(parseStopOrder(bad), null, JSON.stringify(bad));
});

test("remito stop link: absent, null (trip-level) or a positive integer", () => {
  assert.deepEqual(parseStopLink({}), { ok: true, present: false, value: null });
  assert.deepEqual(parseStopLink({ stopId: null }), { ok: true, present: true, value: null });
  assert.deepEqual(parseStopLink({ stopId: 4 }), { ok: true, present: true, value: 4 });
  for (const bad of [{ stopId: "4" }, { stopId: 0 }, { stopId: 1.5 }, { stopId: true }, { stopId: [] }]) assert.deepEqual(parseStopLink(bad), { ok: false }, JSON.stringify(bad));
  assert.deepEqual(parseStopLink(undefined), { ok: true, present: false, value: null });
});

const NOWQ = new Date("2026-10-28T15:00:00.000Z");
const q = (s: string) => parseTripListQuery(new URLSearchParams(s));

test("trip list query: a closed or unfiltered-status query needs a range of at most 31 days", () => {
  const ok = q("status=closed&from=2026-10-01T00:00:00Z&to=2026-10-31T00:00:00Z");
  assert.deepEqual(ok, { ok: true, value: { status: "closed", from: "2026-10-01T00:00:00.000Z", to: "2026-10-31T00:00:00.000Z", deviceIds: undefined } });
  assert.deepEqual(q("status=closed&from=2026-10-01T00:00:00Z&to=2026-11-01T00:00:00Z").ok, true, "exactly 31 days");
  for (const bad of [
    "status=closed", "from=2026-10-01T00:00:00Z&to=2026-10-02T00:00:00Z&status=bogus", "",
    "status=closed&from=2026-10-01T00:00:00Z", "status=closed&to=2026-10-01T00:00:00Z",
    "status=closed&from=2026-10-01T00:00:00Z&to=2026-11-01T00:00:01Z",
    "status=closed&from=2026-10-10T00:00:00Z&to=2026-10-01T00:00:00Z",
    "status=closed&from=junk&to=2026-10-01T00:00:00Z",
  ]) assert.equal(q(bad).ok, false, bad);
});

test("trip list query: open trips need no range; a given range is still validated; deviceIds is a list of ids", () => {
  assert.deepEqual(q("status=open"), { ok: true, value: { status: "open", from: undefined, to: undefined, deviceIds: undefined } });
  assert.equal(q("status=open&from=2026-01-01T00:00:00Z&to=2026-12-01T00:00:00Z").ok, false);
  assert.deepEqual((q("status=open&deviceIds=2,1,2") as any).value.deviceIds, [2, 1]);
  for (const bad of ["status=open&deviceIds=a", "status=open&deviceIds=1,,2", "status=open&deviceIds=0", "status=open&deviceIds="]) assert.equal(q(bad).ok, false, bad);
});
