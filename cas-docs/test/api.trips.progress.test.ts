import { test } from "node:test";
import assert from "node:assert/strict";
import { COOKIES, closedData, withApp, type Harness } from "./helpers";

const { w, n } = COOKIES;
const P = "/docs-api";
const circle = (id: number) => ({ id, name: `Depot ${id}`, area: `CIRCLE (-34.6 -58.4, ${100 + id})` });
const line = { id: 99, name: "Corridor", area: "LINESTRING (-34 -58, -34.1 -58.1)" };

const openTrip = async (h: Harness, body: unknown = {}, device = 1) => (await h.call("POST", `${P}/devices/${device}/trips`, { cookie: w, body })).json;
const seed = (h: Harness) => {
  h.user.geofences[w] = [circle(1), circle(2), circle(3), line];
};
const at = (m: number) => new Date(Date.parse("2026-10-28T10:00:00.000Z") + m * 60_000).toISOString();
const entry = (stopId: number, over: Record<string, unknown> = {}) => ({
  stopId,
  status: "pending",
  supported: true,
  arrivalAt: null,
  arrivalClipped: false,
  departureAt: null,
  extraVisits: [],
  ...over,
});
const save = (h: Harness, tripId: number, stops: unknown[], updatedAt = at(90)) => h.store.stopAlerts.upsert(tripId, { v: 1 }, { stops }, updatedAt);
const detail = async (h: Harness, id: number, cookie: string = w) => (await h.call("GET", `${P}/trips/${id}`, { cookie })).json;
const listOpen = async (h: Harness, cookie: string = w) => (await h.call("GET", `${P}/trips?status=open`, { cookie })).json.trips;

test("GET /trips: an open trip reports stopProgress {completed, total} from the saved progress, no Traccar position call (S20)", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h, { stops: [1, 2, 3] });
    const [a, b, c] = trip.stops as { id: number }[];
    save(h, trip.id, [entry(a!.id, { status: "completed", arrivalAt: at(10), departureAt: at(30) }), entry(b!.id, { status: "completed", arrivalAt: at(40), departureAt: at(50) }), entry(c!.id)]);
    const item = (await listOpen(h)).find((t: any) => t.id === trip.id);
    assert.deepEqual(item.stopProgress, { completed: 2, total: 3 });
    assert.equal(item.stopCount, 3, "existing fields are preserved");
    assert.equal(h.positions.calls.length, 0);
  });
});

test("GET /trips: stopProgress is null without a saved state, without stops and for closed trips; total follows the CURRENT stops", async () => {
  await withApp(async (h) => {
    seed(h);
    const unevaluated = await openTrip(h, { stops: [1, 2] }, 1);
    const noStops = await openTrip(h, {}, 2);
    let items = await listOpen(h);
    assert.equal(items.find((t: any) => t.id === unevaluated.id).stopProgress, null);
    assert.equal(items.find((t: any) => t.id === noStops.id).stopProgress, null);

    // The saved progress knows stops that were removed and ignores a stop added afterwards.
    const [a, b] = unevaluated.stops as { id: number }[];
    save(h, unevaluated.id, [entry(a!.id, { status: "completed" }), entry(9999, { status: "completed" })]);
    await h.call("DELETE", `${P}/trips/${unevaluated.id}/stops/${b!.id}`, { cookie: w });
    await h.call("POST", `${P}/trips/${unevaluated.id}/stops`, { cookie: w, body: { geofenceId: 3 } });
    items = await listOpen(h);
    assert.deepEqual(items.find((t: any) => t.id === unevaluated.id).stopProgress, { completed: 1, total: 2 });

    h.store.trips.close(unevaluated.id, 1, () => closedData());
    const closed = (await h.call("GET", `${P}/trips?status=closed&from=2026-10-01T00:00:00Z&to=2026-10-31T00:00:00Z`, { cookie: w })).json.trips;
    assert.equal(closed.find((t: any) => t.id === unevaluated.id).stopProgress, null);
  });
});

test("GET /trips: an unreadable saved progress is reported as null, never as an error", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h, { stops: [1] });
    (h.store as unknown as { db: import("node:sqlite").DatabaseSync }).db
      .prepare("INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (?, '{}', ?, ?)")
      .run(trip.id, "{broken", at(1));
    assert.equal((await listOpen(h)).find((t: any) => t.id === trip.id).stopProgress, null);
    assert.equal((await detail(h, trip.id)).trip.stopProgress.available, false);
  });
});

test("GET /trips/:id: per-stop progress in plan order with later visits; stops unknown to the tracker are pending (S21)", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h, { stops: [1, 2, 3, 99] });
    const [a, b, c, d] = trip.stops as { id: number }[];
    save(
      h,
      trip.id,
      [
        // saved out of plan order on purpose
        entry(b!.id, { status: "inside", arrivalAt: at(40), arrivalClipped: true }),
        entry(a!.id, { status: "completed", arrivalAt: at(10), departureAt: at(30), extraVisits: [{ arrivalAt: at(60), departureAt: null }] }),
      ],
      at(95),
    );
    const view = (await detail(h, trip.id)).trip;
    assert.equal(view.stopProgress.available, true);
    assert.equal(view.stopProgress.updatedAt, at(95));
    assert.deepEqual(view.stopProgress.stops, [
      entry(a!.id, { status: "completed", arrivalAt: at(10), departureAt: at(30), extraVisits: [{ arrivalAt: at(60), departureAt: null }] }),
      entry(b!.id, { status: "inside", arrivalAt: at(40), arrivalClipped: true }),
      entry(c!.id),
      entry(d!.id, { supported: false }),
    ]);
    assert.deepEqual(view.stops.map((s: any) => s.id), [a!.id, b!.id, c!.id, d!.id], "the planned stops are still returned as before");
  });
});

test("GET /trips/:id: an unsupported planned stop is pending with supported:false", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h, { stops: [1, 99] });
    const [, unsupported] = trip.stops as { id: number }[];
    save(h, trip.id, [entry(trip.stops[0].id)]);
    const view = (await detail(h, trip.id)).trip;
    assert.deepEqual(view.stopProgress.stops[1], entry(unsupported!.id, { supported: false }));
  });
});

test("GET /trips/:id: progress is unavailable without a saved state, and the response is still 200 with the planned stops (S22, S24)", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h, { stops: [1, 2] });
    const res = await h.call("GET", `${P}/trips/${trip.id}`, { cookie: w });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.trip.stopProgress, { available: false, updatedAt: null, stops: [] });
    assert.equal(res.json.trip.stops.length, 2);
  });
});

test("GET /trips/:id: a trip without stops has stopProgress null", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    assert.equal((await detail(h, trip.id)).trip.stopProgress, null);
  });
});

test("GET /trips/:id: a closed trip keeps its snapshot and has stopProgress null (S23, R-A4)", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h, { stops: [1] });
    save(h, trip.id, [entry(trip.stops[0].id, { status: "inside" })]);
    const snapshot = { summaryJson: '{"frozen":true}', lines: [], stops: { minDwellMinutes: 2, mergeGapMinutes: 10, outOfSequence: [], items: [] } };
    h.store.trips.close(trip.id, 1, () => closedData({ snapshot }));
    const view = (await detail(h, trip.id)).trip;
    assert.equal(view.stopProgress, null);
    assert.deepEqual(view.snapshot, { summary: { frozen: true }, lines: [], stops: snapshot.stops });
  });
});

test("stopProgress is additive and behind the casTrips gate (R-A5)", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h, { stops: [1] });
    save(h, trip.id, [entry(trip.stops[0].id, { status: "completed" })]);
    assert.deepEqual((await h.call("GET", `${P}/trips/${trip.id}`, { cookie: n })).json, { error: "trips_forbidden" });
    assert.deepEqual((await h.call("GET", `${P}/trips?status=open`, { cookie: n })).json, { error: "trips_forbidden" });
    const view = (await detail(h, trip.id)).trip;
    for (const key of ["id", "deviceId", "startedAt", "remitos", "stops", "snapshot"]) assert.ok(key in view, key);
    assert.equal(view.snapshot, null, "snapshot stays null while open");
    assert.equal(h.positions.calls.length, 0);
  });
});
