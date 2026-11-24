import { test } from "node:test";
import assert from "node:assert/strict";
import { UpstreamError } from "../src/session";
import { MAX_STOPS } from "../src/trips-store";
import type { PositionInput } from "../src/tripsnapshot";
import { COOKIES, NOW, deferred, withApp, type Harness } from "./helpers";

const { w, r, x, n, a } = COOKIES;
const P = "/docs-api";
const START = "2026-10-28T10:00:00.000Z";
const circle = (id: number) => ({ id, name: `Depot ${id}`, area: `CIRCLE (-34.6 -58.4, ${100 + id})` });
const line = { id: 99, name: "Corridor", area: "LINESTRING (-34 -58, -34.1 -58.1)" };
const multiRing = { id: 98, name: "Donut", area: "POLYGON ((0 0, 0 4, 4 4, 4 0, 0 0), (1 1, 1 2, 2 2, 2 1, 1 1))" };

function seed(h: Harness, cookie: string = w, extra: ReturnType<typeof circle>[] = []) {
  h.user.geofences[cookie] = [circle(1), circle(2), circle(3), line, multiRing, ...extra];
}
const openTrip = async (h: Harness, body: unknown = {}, device = 1) => (await h.call("POST", `${P}/devices/${device}/trips`, { cookie: w, body })).json;
const addStop = (h: Harness, tripId: number, geofenceId: unknown, cookie: string = w) => h.call("POST", `${P}/trips/${tripId}/stops`, { cookie, body: { geofenceId } });

// --- GET /geofences ---

test("GET /geofences lists the visible geofences and flags shapes the planner cannot evaluate, without exposing the WKT", async () => {
  await withApp(async (h) => {
    seed(h);
    const res = await h.call("GET", `${P}/geofences`, { cookie: w });
    assert.equal(res.status, 200);
    const byId = new Map(res.json.geofences.map((g: any) => [g.id, g]));
    assert.deepEqual(byId.get(1), { id: 1, name: "Depot 1", shape: "circle", supported: true });
    assert.deepEqual(byId.get(99), { id: 99, name: "Corridor", shape: null, supported: false, reason: "unsupported_geometry" });
    assert.equal((byId.get(98) as any).supported, false, "a multi-ring polygon is unsupported");
    assert.equal(JSON.stringify(res.json).includes("CIRCLE"), false);
    assert.equal(h.user.calls.filter((c) => c.fn === "visibleGeofences").length, 1);
    assert.equal(h.positions.calls.length, 0);
  });
});

test("GET /geofences: Traccar down is 503, and the proxy is GET-only", async () => {
  await withApp(async (h) => {
    seed(h);
    assert.equal((await h.call("POST", `${P}/geofences`, { cookie: w, body: {} })).status, 404);
    assert.equal((await h.call("DELETE", `${P}/geofences`, { cookie: w })).status, 404);
    h.user.geofences[w] = [];
    assert.deepEqual((await h.call("GET", `${P}/geofences`, { cookie: w })).json, { geofences: [] });
    seed(h);
    const real = h.user.visibleGeofences.bind(h.user);
    h.user.visibleGeofences = async () => {
      throw new UpstreamError("down");
    };
    assert.equal((await h.call("GET", `${P}/geofences`, { cookie: w })).status, 503);
    h.user.visibleGeofences = real;
  });
});

// --- add / remove / reorder ---

test("adding a stop freezes name, area and shape from Traccar and answers with the stop", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    const res = await addStop(h, trip.id, 1);
    assert.equal(res.status, 201);
    assert.deepEqual(res.json.warnings, []);
    assert.deepEqual([res.json.stop.geofenceId, res.json.stop.name, res.json.stop.area, res.json.stop.shape, res.json.stop.position], [1, "Depot 1", "CIRCLE (-34.6 -58.4, 101)", "circle", 0]);
    assert.equal(res.json.stop.addedBy, 10);
    // Renaming it in Traccar later does not reach the stop.
    h.user.geofences[w] = [{ ...circle(1), name: "Renamed" }];
    assert.equal((await h.call("GET", `${P}/trips/${trip.id}`, { cookie: w })).json.trip.stops[0].name, "Depot 1");
    assert.equal((await addStop(h, trip.id, 1)).status, 409);
    const geofenceCall = h.user.calls.filter((c) => c.fn === "geofence");
    assert.ok(geofenceCall.every((c) => c.fresh), "planning reads the geofence fresh");
  });
});

test("an unsupported shape is planned with a warning, not rejected", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    for (const id of [99, 98]) {
      const res = await addStop(h, trip.id, id);
      assert.equal(res.status, 201);
      assert.deepEqual(res.json.warnings, ["unsupported_geometry"]);
      assert.equal(res.json.stop.shape, null);
    }
  });
});

test("stop add errors: unknown or invisible geofence, bad body, duplicate, too many, Traccar down", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    const hidden = await addStop(h, trip.id, 777);
    assert.equal(hidden.status, 400);
    assert.deepEqual(hidden.json, { error: "unknown_geofence" });
    for (const bad of [undefined, 0, "1", 1.5, null]) {
      const res = await addStop(h, trip.id, bad);
      assert.equal(res.status, 400, String(bad));
      assert.deepEqual(res.json, { error: "invalid_stop" });
    }
    assert.equal((await h.call("POST", `${P}/trips/${trip.id}/stops`, { cookie: w, body: [] })).status, 400);
    assert.equal((await addStop(h, trip.id, 1)).status, 201);
    const dup = await addStop(h, trip.id, 1);
    assert.equal(dup.status, 409);
    assert.deepEqual(dup.json, { error: "stop_duplicate" });
    assert.equal(h.store.trips.listStops(trip.id).length, 1);

    h.user.down = true;
    assert.equal((await addStop(h, trip.id, 2)).status, 503);
    h.user.down = false;
    assert.equal(h.store.trips.listStops(trip.id).length, 1, "nothing was created while Traccar was down");

    const many = Array.from({ length: MAX_STOPS }, (_, i) => circle(100 + i));
    seed(h, w, many);
    for (const g of many.slice(0, MAX_STOPS - 1)) assert.equal((await addStop(h, trip.id, g.id)).status, 201);
    const over = await addStop(h, trip.id, many[MAX_STOPS - 1]!.id);
    assert.equal(over.status, 409);
    assert.deepEqual(over.json, { error: "too_many_stops" });
  });
});

test("removing a stop renumbers; a stop with remitos is 409 stop_has_remitos; an unknown stop is 404", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    const s1 = (await addStop(h, trip.id, 1)).json.stop;
    const s2 = (await addStop(h, trip.id, 2)).json.stop;
    const s3 = (await addStop(h, trip.id, 3)).json.stop;
    const remito = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R", customer: "C", stopId: s2.id } })).json;
    const refused = await h.call("DELETE", `${P}/trips/${trip.id}/stops/${s2.id}`, { cookie: w });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.json, { error: "stop_has_remitos" });
    assert.equal(h.store.trips.stopIdOfRemito(remito.id), s2.id);
    assert.equal((await h.call("DELETE", `${P}/trips/${trip.id}/stops/${s1.id}`, { cookie: w })).status, 204);
    assert.deepEqual(h.store.trips.listStops(trip.id).map((s) => [s.id, s.position]), [[s2.id, 0], [s3.id, 1]]);
    assert.equal((await h.call("DELETE", `${P}/trips/${trip.id}/stops/${s1.id}`, { cookie: w })).status, 404);
    assert.equal((await h.call("DELETE", `${P}/trips/${trip.id}/stops/abc`, { cookie: w })).status, 400);
    // A stop of another trip is not found through this trip.
    const other = await openTrip(h, {}, 2);
    const foreign = (await addStop(h, other.id, 1)).json.stop;
    assert.equal((await h.call("DELETE", `${P}/trips/${trip.id}/stops/${foreign.id}`, { cookie: w })).status, 404);
    assert.equal(h.store.trips.listStops(other.id).length, 1);
  });
});

test("PUT /stops/order reorders; ids that are not exactly the trip's stops are 400 invalid_order", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    const ids = [(await addStop(h, trip.id, 1)).json.stop.id, (await addStop(h, trip.id, 2)).json.stop.id, (await addStop(h, trip.id, 3)).json.stop.id];
    const ok = await h.call("PUT", `${P}/trips/${trip.id}/stops/order`, { cookie: w, body: { stopIds: [ids[2], ids[0], ids[1]] } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.stops.map((s: any) => s.id), [ids[2], ids[0], ids[1]]);
    for (const bad of [[ids[0]], [ids[0], ids[0], ids[1]], [...ids, 9999], [ids[0], ids[1], 4242]]) {
      const res = await h.call("PUT", `${P}/trips/${trip.id}/stops/order`, { cookie: w, body: { stopIds: bad } });
      assert.deepEqual(res.json, { error: "invalid_order" }, JSON.stringify(bad));
      assert.equal(res.status, 400);
    }
    assert.equal((await h.call("PUT", `${P}/trips/${trip.id}/stops/order`, { cookie: w, body: { stopIds: "x" } })).status, 400);
    assert.deepEqual(h.store.trips.listStops(trip.id).map((s) => s.id), [ids[2], ids[0], ids[1]]);
  });
});

test("a closed trip's stops are immutable (409 trip_closed) on every stop and link write", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    const s = (await addStop(h, trip.id, 1)).json.stop;
    const remito = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R", customer: "C" } })).json;
    assert.equal((await h.call("POST", `${P}/trips/${trip.id}/close`, { cookie: w, body: {} })).status, 200);
    const results = [
      await addStop(h, trip.id, 2),
      await h.call("DELETE", `${P}/trips/${trip.id}/stops/${s.id}`, { cookie: w }),
      await h.call("PUT", `${P}/trips/${trip.id}/stops/order`, { cookie: w, body: { stopIds: [s.id] } }),
      await h.call("PATCH", `${P}/remitos/${remito.id}`, { cookie: w, body: { stopId: s.id } }),
      await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R2", customer: "C", stopId: s.id } }),
    ];
    for (const res of results) {
      assert.equal(res.status, 409);
      assert.deepEqual(res.json, { error: "trip_closed" });
    }
    assert.equal(h.store.trips.listStops(trip.id).length, 1);
    assert.equal(h.store.trips.stopIdOfRemito(remito.id), null);
  });
});

test("stop routes: readonly 403, trips_forbidden 403, invisible device 404, other trip 404, session 401", async () => {
  await withApp(async (h) => {
    seed(h);
    seed(h, r);
    seed(h, x);
    const trip = await openTrip(h);
    const s = (await addStop(h, trip.id, 1)).json.stop;
    const hidden = h.store.trips.open({ deviceId: 3, startedAt: START, userId: 1 }, NOW);
    const calls = (id: number, cookie?: string) => [
      h.call("POST", `${P}/trips/${id}/stops`, { cookie, body: { geofenceId: 2 } }),
      h.call("DELETE", `${P}/trips/${id}/stops/${s.id}`, { cookie }),
      h.call("PUT", `${P}/trips/${id}/stops/order`, { cookie, body: { stopIds: [s.id] } }),
    ];
    for (const res of await Promise.all(calls(trip.id, r))) assert.deepEqual(res.json, { error: "readonly" });
    for (const res of await Promise.all(calls(trip.id, n))) assert.deepEqual(res.json, { error: "trips_forbidden" });
    for (const res of await Promise.all(calls(trip.id))) assert.equal(res.status, 401);
    for (const res of await Promise.all(calls(trip.id, x))) assert.equal(res.status, 404);
    for (const res of await Promise.all(calls(hidden.id, w))) assert.equal(res.status, 404);
    for (const res of await Promise.all(calls(99999, w))) assert.equal(res.status, 404);
    assert.deepEqual(h.store.trips.listStops(trip.id).map((q) => q.id), [s.id]);
    assert.equal(h.store.trips.listStops(hidden.id).length, 0);
  });
});

// --- trip create with stops ---

test("trip create accepts planned stops in order, atomically, with frozen geofence data", async () => {
  await withApp(async (h) => {
    seed(h);
    const res = await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { startedAt: START, stops: [3, 1, 99] } });
    assert.equal(res.status, 201);
    assert.deepEqual(res.json.stops.map((s: any) => [s.geofenceId, s.position, s.name, s.shape]), [[3, 0, "Depot 3", "circle"], [1, 1, "Depot 1", "circle"], [99, 2, "Corridor", null]]);
    assert.deepEqual(res.json.warnings, ["unsupported_geometry"]);
    const plain = await h.call("POST", `${P}/devices/2/trips`, { cookie: w, body: {} });
    assert.deepEqual(plain.json.stops, []);
    assert.equal("warnings" in plain.json, false);
  });
});

test("trip create with a bad stops list creates nothing: unknown geofence, duplicate, too many, wrong type, Traccar down", async () => {
  await withApp(async (h) => {
    seed(h);
    const create = (stops: unknown) => h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { stops } });
    const unknown = await create([1, 777]);
    assert.deepEqual([unknown.status, unknown.json], [400, { error: "unknown_geofence" }]);
    const dup = await create([1, 2, 1]);
    assert.deepEqual([dup.status, dup.json], [409, { error: "stop_duplicate" }]);
    const many = await create(Array.from({ length: MAX_STOPS + 1 }, (_, i) => i + 1));
    assert.deepEqual([many.status, many.json], [409, { error: "too_many_stops" }]);
    for (const bad of [null, "1", [0], [1, "2"], {}]) {
      const res = await create(bad);
      assert.deepEqual([res.status, res.json], [400, { error: "invalid_stop" }], JSON.stringify(bad));
    }
    assert.deepEqual(h.store.trips.list(1), [], "no failed attempt left a trip behind");
    // Traccar down after the session was resolved: geofence read fails -> 503, nothing created
    const real = h.user.visibleGeofences.bind(h.user);
    h.user.visibleGeofences = async () => {
      throw new UpstreamError("down");
    };
    assert.equal((await create([1])).status, 503);
    h.user.visibleGeofences = real;
    assert.deepEqual(h.store.trips.list(1), []);
    // No stops requested: Traccar geofences are never read.
    h.user.calls.length = 0;
    assert.equal((await create(undefined)).status, 201);
    assert.equal(h.user.calls.some((c) => c.fn === "visibleGeofences" || c.fn === "geofence"), false);
  });
});

// --- remito stopId ---

test("remito create and patch accept stopId; null makes it trip-level; foreign or malformed stops are 400 and persist nothing", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    const other = await openTrip(h, {}, 2);
    const s1 = (await addStop(h, trip.id, 1)).json.stop;
    const s2 = (await addStop(h, trip.id, 2)).json.stop;
    const foreign = (await addStop(h, other.id, 1)).json.stop;
    const mk = (stopId?: unknown) => h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R", customer: "C", ...(stopId === undefined ? {} : { stopId }) } });
    const linked = await mk(s1.id);
    assert.equal(linked.status, 201);
    assert.equal(linked.json.stopId, s1.id);
    assert.equal((await mk()).json.stopId, null);
    assert.equal((await mk(null)).json.stopId, null);
    const before = h.store.trips.get(trip.id)!.remitos.length;
    for (const bad of [foreign.id, 99999]) {
      const res = await mk(bad);
      assert.deepEqual([res.status, res.json], [400, { error: "invalid_stop" }]);
    }
    for (const bad of ["1", 0, 1.5, true]) assert.deepEqual((await mk(bad)).json, { error: "invalid_stop" }, String(bad));
    assert.equal(h.store.trips.get(trip.id)!.remitos.length, before, "no remito persisted by a refused create");

    const patch = (stopId: unknown, extra: object = {}) => h.call("PATCH", `${P}/remitos/${linked.json.id}`, { cookie: w, body: { stopId, ...extra } });
    assert.equal((await patch(s2.id)).json.stopId, s2.id);
    assert.equal((await patch(null)).json.stopId, null);
    assert.equal((await patch(s1.id, { customer: "Z" })).json.customer, "Z");
    const bad = await patch(foreign.id, { customer: "Nope" });
    assert.deepEqual([bad.status, bad.json], [400, { error: "invalid_stop" }]);
    assert.equal(h.store.trips.getRemito(linked.json.id)!.customer, "Z");
    assert.equal(h.store.trips.stopIdOfRemito(linked.json.id), s1.id);
    assert.deepEqual((await patch("x")).json, { error: "invalid_stop" });
    // An untouched patch without stopId keeps the link; an empty patch is still invalid.
    assert.equal((await h.call("PATCH", `${P}/remitos/${linked.json.id}`, { cookie: w, body: { notes: "n" } })).json.stopId, s1.id);
    assert.equal((await h.call("PATCH", `${P}/remitos/${linked.json.id}`, { cookie: w, body: {} })).status, 400);
  });
});

test("GET /trips/:id includes the stops and each remito's stopId", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h, { stops: [1, 2] });
    const stops = trip.stops;
    await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "A", customer: "C", stopId: stops[1].id } });
    await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "B", customer: "C" } });
    const view = (await h.call("GET", `${P}/trips/${trip.id}`, { cookie: w })).json.trip;
    assert.deepEqual(view.stops.map((s: any) => s.id), stops.map((s: any) => s.id));
    assert.deepEqual(view.remitos.map((q: any) => q.stopId), [stops[1].id, null]);
  });
});

// --- close in progress ---

test("while a close is in flight every stop write and every remito link write is 409 close_in_progress before touching the store", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    const s1 = (await addStop(h, trip.id, 1)).json.stop;
    const s2 = (await addStop(h, trip.id, 2)).json.stop;
    const remito = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R", customer: "C", stopId: s1.id } })).json;
    const free = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "F", customer: "C" } })).json;
    h.positions.window = [] as PositionInput[];
    const gate = deferred();
    h.positions.gate = gate.promise;
    const pending = h.call("POST", `${P}/trips/${trip.id}/close`, { cookie: w, body: {} });
    await h.positions.reached(1);
    const snapshot = () => JSON.stringify([h.store.trips.listStops(trip.id), h.store.trips.remitoLinks(trip.id)]);
    const before = snapshot();
    h.user.calls.length = 0;
    try {
      const attempts: [string, Promise<{ status: number; json: any }>][] = [
        ["add stop", addStop(h, trip.id, 3)],
        ["remove stop", h.call("DELETE", `${P}/trips/${trip.id}/stops/${s2.id}`, { cookie: w })],
        ["reorder", h.call("PUT", `${P}/trips/${trip.id}/stops/order`, { cookie: w, body: { stopIds: [s2.id, s1.id] } })],
        ["create remito with stop", h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "N", customer: "C", stopId: s2.id } })],
        ["patch stopId to another stop", h.call("PATCH", `${P}/remitos/${remito.id}`, { cookie: w, body: { stopId: s2.id } })],
        ["patch stopId to null", h.call("PATCH", `${P}/remitos/${remito.id}`, { cookie: w, body: { stopId: null } })],
        ["patch stopId on an unlinked remito", h.call("PATCH", `${P}/remitos/${free.id}`, { cookie: w, body: { stopId: s1.id } })],
      ];
      for (const [name, p] of attempts) {
        const res = await p;
        assert.deepEqual([res.status, res.json], [409, { error: "close_in_progress" }], name);
      }
      assert.equal(h.user.calls.some((c) => c.fn === "geofence"), false, "a refused stop add does not even ask Traccar for the geofence");
      assert.equal(snapshot(), before, "no write reached the store");
      assert.equal(h.store.trips.get(trip.id)!.remitos.length, 2, "the refused create persisted no remito");
      // Reads and writes that do not touch stops or links are unaffected.
      assert.equal((await h.call("PATCH", `${P}/remitos/${free.id}`, { cookie: w, body: { notes: "ok" } })).status, 200);
      assert.equal((await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "P", customer: "C" } })).status, 201);
    } finally {
      gate.resolve();
    }
    assert.equal((await pending).status, 200);
    // Once closed the answer is trip_closed, not close_in_progress.
    assert.deepEqual((await addStop(h, trip.id, 3)).json, { error: "trip_closed" });
  });
});

// --- multi-unit listing ---

const insertClosed = (h: Harness, deviceId: number, startedAt: string) => {
  const db = (h.store as unknown as { db: import("node:sqlite").DatabaseSync }).db;
  db.prepare("INSERT INTO trips(device_id, started_at, closed_at, created_at) VALUES (?, ?, ?, ?)").run(deviceId, startedAt, startedAt, startedAt);
};
const list = (h: Harness, q: string, cookie: string = w) => h.call("GET", `${P}/trips${q}`, { cookie });
const RANGE = "from=2026-10-01T00:00:00Z&to=2026-10-31T00:00:00Z";

test("multi-unit list: only the caller's visible devices, with device name, status, counts, newest first; no Traccar position calls", async () => {
  await withApp(async (h) => {
    seed(h);
    const t1 = await openTrip(h, { stops: [1, 2] }, 1);
    await h.call("POST", `${P}/trips/${t1.id}/remitos`, { cookie: w, body: { number: "A", customer: "C" } });
    await openTrip(h, {}, 2);
    insertClosed(h, 1, "2026-10-10T08:00:00.000Z");
    insertClosed(h, 3, "2026-10-12T08:00:00.000Z");
    const open = await list(h, "?status=open");
    assert.equal(open.status, 200);
    assert.deepEqual(open.json.trips.map((t: any) => [t.deviceId, t.deviceName, t.closedAt === null]), [[2, "Beta", true], [1, "Alfa", true]]);
    const mine = open.json.trips.find((t: any) => t.id === t1.id);
    assert.deepEqual([mine.remitoCount, mine.stopCount], [1, 2]);
    assert.equal(open.json.truncated, false);
    assert.equal("snapshot" in mine, false);
    const closed = await list(h, `?status=closed&${RANGE}`);
    assert.deepEqual(closed.json.trips.map((t: any) => t.deviceId), [1], "the trip of the invisible device 3 never appears");
    assert.equal(h.positions.calls.length, 0);
  });
});

test("multi-unit list always scopes to the visible devices, administrators included; deviceIds only narrows", async () => {
  await withApp(async (h) => {
    seed(h);
    insertClosed(h, 1, "2026-10-10T08:00:00.000Z");
    insertClosed(h, 3, "2026-10-11T08:00:00.000Z");
    h.store.trips.open({ deviceId: 3, startedAt: START, userId: 1 }, NOW);
    const seen: unknown[] = [];
    const real = h.store.trips.listTrips.bind(h.store.trips);
    h.store.trips.listTrips = (f) => (seen.push(f.deviceIds), real(f));
    for (const cookie of [w, a]) {
      for (const q of [`?status=closed&${RANGE}`, "?status=open", `?${RANGE}`, `?status=closed&${RANGE}&deviceIds=3`, `?status=closed&${RANGE}&deviceIds=1,3`]) {
        const res = await list(h, q, cookie);
        assert.equal(res.status, 200, q);
        assert.ok(res.json.trips.every((t: any) => t.deviceId !== 3), `${cookie} ${q}: device 3 is not visible`);
      }
    }
    assert.ok(seen.every((d) => Array.isArray(d)), "deviceIds is never absent");
    assert.deepEqual(seen.slice(0, 3), [[1, 2], [1, 2], [1, 2]]);
    assert.deepEqual(seen[3], [], "asking for an invisible device only yields nothing");
    assert.deepEqual(seen[4], [1]);
    // A user who sees nothing gets an empty 200.
    const none = await list(h, "?status=open", x);
    assert.deepEqual(none.json, { trips: [], truncated: false });
    assert.deepEqual(seen.at(-1), []);
  });
});

test("multi-unit list: range rules (closed needs at most 31 days), invalid parameters are 400", async () => {
  await withApp(async (h) => {
    insertClosed(h, 1, "2026-10-10T08:00:00.000Z");
    const bad = [
      "?status=closed", "", "?status=closed&from=2026-10-01T00:00:00Z", `?status=closed&from=2026-09-01T00:00:00Z&to=2026-10-31T00:00:00Z`,
      "?status=closed&from=2026-10-31T00:00:00Z&to=2026-10-01T00:00:00Z", "?status=weird", `?status=closed&${RANGE}&deviceIds=a`, "?status=closed&from=x&to=y",
    ];
    for (const q of bad) {
      const res = await list(h, q);
      assert.equal(res.status, 400, q);
      assert.ok(Array.isArray(res.json.errors), q);
    }
    assert.equal((await list(h, "?status=open")).status, 200);
    assert.equal((await list(h, `?status=closed&from=2026-10-01T00:00:00Z&to=2026-11-01T00:00:00Z`)).status, 200);
  });
});

test("multi-unit list returns at most 500 rows and flags truncated", async () => {
  await withApp(async (h) => {
    const db = (h.store as unknown as { db: import("node:sqlite").DatabaseSync }).db;
    db.exec("BEGIN");
    const ins = db.prepare("INSERT INTO trips(device_id, started_at, closed_at, created_at) VALUES (?, ?, ?, ?)");
    for (let i = 0; i < 501; i++) {
      const at = new Date(Date.parse("2026-10-01T00:00:00Z") + i * 60_000).toISOString();
      ins.run(1, at, at, at);
    }
    db.exec("COMMIT");
    const res = await list(h, `?status=closed&${RANGE}`);
    assert.equal(res.json.trips.length, 500);
    assert.equal(res.json.truncated, true);
    const exact = await list(h, `?status=closed&from=2026-10-01T00:00:00Z&to=2026-10-01T08:20:00Z`);
    assert.equal(exact.json.trips.length, 500, "exactly 500 matching rows");
    assert.equal(exact.json.truncated, false);
  });
});

test("a close that starts while the geofence is being read still refuses the stop write (checked again right before the store)", async () => {
  await withApp(async (h) => {
    seed(h);
    const trip = await openTrip(h);
    h.positions.window = [] as PositionInput[];
    const gate = deferred();
    h.positions.gate = gate.promise;
    const realGeofence = h.user.geofence.bind(h.user);
    let pending: Promise<unknown> | undefined;
    h.user.geofence = async (cookie, id, opts) => {
      const found = await realGeofence(cookie, id, opts);
      pending = h.call("POST", `${P}/trips/${trip.id}/close`, { cookie: w, body: {} });
      await h.positions.reached(1); // the close is now reading positions, while this stop request is mid-flight
      return found;
    };
    try {
      const res = await addStop(h, trip.id, 1);
      assert.deepEqual([res.status, res.json], [409, { error: "close_in_progress" }]);
      assert.equal(h.store.trips.listStops(trip.id).length, 0);
    } finally {
      gate.resolve();
      await pending;
    }
  });
});
