import { test } from "node:test";
import assert from "node:assert/strict";
import { PositionsError } from "../src/positions";
import type { PositionInput } from "../src/tripsnapshot";
import { COOKIES, NOW, withApp, type Harness } from "./helpers";

const { w, r, x } = COOKIES;
const P = "/docs-api";
const START = "2026-10-28T10:00:00.000Z";
const cold = { product: "Vacuna", quantity: 10, tempMin: 2, tempMax: 8 };

/** One position every 5 minutes from START to NOW with the given temperature (and a rising odometer). */
function series(temp: string | number, every = 5): PositionInput[] {
  const out: PositionInput[] = [];
  const span = (NOW.getTime() - Date.parse(START)) / 60_000;
  for (let m = 0, i = 0; m <= span; m += every, i++) {
    out.push({ id: i + 1, fixTime: new Date(Date.parse(START) + m * 60_000).toISOString(), latitude: -34, longitude: -58, attributes: { temp1: temp, totalDistance: 100_000 + i * 100 } });
  }
  return out;
}

async function openWith(h: Harness, lines: unknown[] = [cold]) {
  const trip = (await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { startedAt: START } })).json;
  const remito = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R-1", customer: "ACME", lines } })).json;
  return { trip, remito };
}
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((res) => setTimeout(res, 5));
  assert.ok(cond(), "condition not reached in time");
}
const close = (h: Harness, id: number, body: unknown = {}, cookie: string = w) => h.call("POST", `${P}/trips/${id}/close`, { cookie, body });

test("close guards: session, readonly, CSRF, invisible device", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    assert.equal((await h.call("POST", `${P}/trips/${trip.id}/close`, { body: {} })).status, 401);
    const ro = await close(h, trip.id, {}, r);
    assert.equal(ro.status, 403);
    assert.deepEqual(ro.json, { error: "readonly" });
    const csrf = await h.call("POST", `${P}/trips/${trip.id}/close`, { cookie: w, body: {}, headers: { origin: "https://evil.test" } });
    assert.equal(csrf.status, 403);
    assert.equal((await close(h, trip.id, {}, x)).status, 404);
    const hidden = h.store.trips.open({ deviceId: 3, startedAt: START, userId: 1 }, NOW);
    assert.equal((await close(h, hidden.id)).status, 404);
    assert.equal((await close(h, 9999)).status, 404);
    assert.equal((await h.call("POST", `${P}/trips/abc/close`, { cookie: w, body: {} })).status, 400);
    assert.equal((await h.call("GET", `${P}/trips/${trip.id}/close`, { cookie: w })).status, 404);
    assert.equal(h.positions.calls.length, 0);
    assert.equal(h.store.trips.get(trip.id)!.closedAt, null);
  });
});

test("close happy path: reads with the caller's cookie, stores verdict, distance, coverage and a frozen snapshot", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    const res = await close(h, trip.id);
    assert.equal(res.status, 200);
    assert.deepEqual(h.positions.calls, [{ cookie: w, deviceId: 1, startedAt: START, endedAt: NOW.toISOString() }]);
    const t = res.json;
    assert.equal(t.closedAt, NOW.toISOString());
    assert.equal(t.closedBy, 10);
    assert.equal(t.verdict, "compliant");
    assert.equal(t.distanceM, 6000); // 60 steps of 100 m
    assert.ok(t.coverage > 0.95);
    assert.equal(t.snapshotVersion, 1);
    assert.equal(t.snapshot.summary.positions, 61);
    assert.equal(t.snapshot.summary.km, 6);
    assert.ok(t.snapshot.summary.temp.buckets.length > 0);
    assert.equal(t.snapshot.lines[0].verdict, "compliant");
    assert.equal("segments" in t.snapshot, false);
    assert.equal("distinct" in t.snapshot, false);
    assert.equal("segments" in t.snapshot.summary, false);
    // Persisted: a later read returns the same frozen data.
    const again = (await h.call("GET", `${P}/trips/${trip.id}`, { cookie: w })).json.trip;
    assert.equal(again.verdict, "compliant");
    assert.deepEqual(again.snapshot, t.snapshot);
  });
});

test("close verdicts: deviation, insufficient coverage, not applicable and missing distance", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(12);
    assert.equal((await close(h, trip.id)).json.verdict, "deviation");
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5).slice(0, 5); // only the first 20 min of a 5 h trip
    const res = await close(h, trip.id);
    assert.equal(res.json.verdict, "insufficient_coverage");
    assert.ok(res.json.coverage < 0.8);
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h, [{ product: "Caja", quantity: 1 }]);
    h.positions.window = series(5).map((p) => ({ ...p, attributes: { temp1: 5 } })); // no odometer
    const res = await close(h, trip.id);
    assert.equal(res.json.verdict, "not_applicable");
    assert.equal(res.json.distanceM, null);
    assert.equal(res.json.snapshot.summary.km, null);
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    assert.equal((await close(h, trip.id)).json.verdict, "no_data"); // trip with no positions at all
  });
});

test("a reader error writes nothing: the trip stays open and the error is mapped", async () => {
  const cases: [PositionsError["kind"], number, unknown][] = [
    ["unauthorized", 401, { error: "unauthorized" }],
    ["not_found", 404, { error: "not_found" }],
    ["unavailable", 503, { error: "traccar_unavailable" }],
    ["trip_too_long", 422, { errors: [{ code: "trip_too_long", field: "endedAt" }] }],
  ];
  for (const [kind, status, body] of cases) {
    await withApp(async (h) => {
      const { trip } = await openWith(h);
      h.positions.error = new PositionsError(kind, "boom");
      const res = await close(h, trip.id);
      assert.equal(res.status, status, kind);
      assert.deepEqual(res.json, body, kind);
      const after = h.store.trips.get(trip.id)!;
      assert.equal(after.closedAt, null);
      assert.equal(after.verdict, null);
      assert.equal(after.snapshot, null);
      // The trip is still editable and can be closed once Traccar is back.
      h.positions.error = null;
      h.positions.window = series(5);
      assert.equal((await close(h, trip.id)).status, 200);
    });
  }
});

test("without a positions reader closing answers 503 and writes nothing", async () => {
  await withApp(
    async (h) => {
      const { trip } = await openWith(h);
      const res = await close(h, trip.id);
      assert.equal(res.status, 503);
      assert.equal(h.store.trips.get(trip.id)!.closedAt, null);
    },
    { deps: { positions: undefined } },
  );
});

test("closing twice: the second is 409 trip_closed and never reads Traccar", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    assert.equal((await close(h, trip.id)).status, 200);
    const again = await close(h, trip.id);
    assert.equal(again.status, 409);
    assert.deepEqual(again.json, { error: "trip_closed" });
    assert.equal(h.positions.calls.length, 1);
  });
});

test("two concurrent closes: exactly one succeeds, the other gets 409", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    let release!: () => void;
    h.positions.gate = new Promise<void>((res) => (release = res));
    const a = close(h, trip.id);
    const b = close(h, trip.id);
    await until(() => h.positions.calls.length >= 2);
    release();
    const statuses = [(await a).status, (await b).status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const loser = [await a, await b].find((x) => x.status === 409)!;
    assert.deepEqual(loser.json, { error: "trip_closed" });
    assert.equal(h.store.trips.get(trip.id)!.verdict, "compliant");
  });
});

test("lines edited while positions are being read are evaluated as stored at commit", async () => {
  await withApp(async (h) => {
    const { trip, remito } = await openWith(h); // range 2..8
    h.positions.window = series(12);
    let release!: () => void;
    h.positions.gate = new Promise<void>((res) => (release = res));
    const pending = close(h, trip.id);
    await until(() => h.positions.calls.length >= 1);
    const patch = await h.call("PATCH", `${P}/remitos/${remito.id}`, { cookie: w, body: { lines: [{ product: "Congelado", quantity: 1, tempMin: 10, tempMax: 14 }] } });
    assert.equal(patch.status, 200);
    release();
    const res = await pending;
    assert.equal(res.status, 200);
    assert.equal(res.json.verdict, "compliant"); // 12 is inside the NEW range
    assert.equal(res.json.snapshot.lines.length, 1);
    assert.equal(res.json.snapshot.lines[0].lineId, patch.json.lines[0].id);
  });
});

test("close accepts an earlier endedAt and validates it", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    const bad = await close(h, trip.id, { endedAt: "2026-10-28T09:00:00Z" });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.json, { errors: [{ code: "before_start", field: "endedAt" }] });
    const future = await close(h, trip.id, { endedAt: "2026-10-29T09:00:00Z" });
    assert.deepEqual(future.json, { errors: [{ code: "in_future", field: "endedAt" }] });
    assert.equal(h.positions.calls.length, 0);
    const ok = await close(h, trip.id, { endedAt: "2026-10-28T13:00:00Z" });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.closedAt, "2026-10-28T13:00:00.000Z");
    assert.equal(h.positions.calls[0]!.endedAt, "2026-10-28T13:00:00.000Z");
  });
});

test("a trip longer than 7 days is 422 trip_too_long and Traccar is not read", async () => {
  await withApp(async (h) => {
    const old = h.store.trips.open({ deviceId: 1, startedAt: "2026-10-10T10:00:00.000Z", userId: 1 }, NOW);
    const res = await close(h, old.id);
    assert.equal(res.status, 422);
    assert.deepEqual(res.json, { errors: [{ code: "trip_too_long", field: "endedAt" }] });
    assert.equal(h.positions.calls.length, 0);
    assert.equal(h.store.trips.get(old.id)!.closedAt, null);
  });
});

test("closing needs fresh device visibility", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.user.calls.length = 0;
    await close(h, trip.id);
    assert.ok(h.user.calls.some((c) => c.fn === "canSeeDevice" && c.deviceId === 1 && c.fresh));
  });
});
