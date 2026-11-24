import { test } from "node:test";
import assert from "node:assert/strict";
import { COOKIES, NOW, withApp, type Harness } from "./helpers";

const { w, r, x } = COOKIES;
const P = "/docs-api";
const cold = { product: "Vacuna", quantity: 10, tempMin: 2, tempMax: 8 };

const openTrip = async (h: Harness, device = 1, body: unknown = {}) => (await h.call("POST", `${P}/devices/${device}/trips`, { cookie: w, body })).json;

test("every trip route needs a session", async () => {
  await withApp(async ({ call }) => {
    for (const [m, p] of [
      ["GET", "/devices/1/trips"], ["POST", "/devices/1/trips"], ["GET", "/trips/1"], ["PATCH", "/trips/1"], ["DELETE", "/trips/1"],
      ["POST", "/trips/1/remitos"], ["PATCH", "/remitos/1"], ["DELETE", "/remitos/1"],
    ] as const) {
      const res = await call(m, `${P}${p}`, { body: m === "GET" || m === "DELETE" ? undefined : {} });
      assert.equal(res.status, 401, `${m} ${p}`);
    }
  });
});

test("readonly users can read but get 403 on every mutation, before anything is revealed", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const remito = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "1", customer: "C" } })).json;
    assert.equal((await h.call("GET", `${P}/devices/1/trips`, { cookie: r })).status, 200);
    assert.equal((await h.call("GET", `${P}/trips/${trip.id}`, { cookie: r })).status, 200);
    for (const [m, p] of [
      ["POST", "/devices/1/trips"], ["PATCH", `/trips/${trip.id}`], ["DELETE", `/trips/${trip.id}`],
      ["POST", `/trips/${trip.id}/remitos`], ["PATCH", `/remitos/${remito.id}`], ["DELETE", `/remitos/${remito.id}`],
      ["PATCH", "/trips/9999"],
    ] as const) {
      const res = await h.call(m, `${P}${p}`, { cookie: r, body: m === "DELETE" ? undefined : {} });
      assert.equal(res.status, 403, `${m} ${p}`);
      assert.deepEqual(res.json, { error: "readonly" });
    }
    assert.equal(h.positions.calls.length, 0);
  });
});

test("mutations need a same-origin JSON request (CSRF)", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    for (const [m, p] of [["POST", "/devices/1/trips"], ["PATCH", `/trips/${trip.id}`], ["DELETE", `/trips/${trip.id}`]] as const) {
      const bad = await h.call(m, `${P}${p}`, { cookie: w, body: m === "DELETE" ? undefined : {}, headers: { origin: "https://evil.test" } });
      assert.equal(bad.status, 403, `${m} ${p}`);
      assert.deepEqual(bad.json, { error: "forbidden_origin" });
    }
    const form = await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: "a=b", headers: { "content-type": "text/plain" } });
    assert.equal(form.status, 415);
    assert.equal(h.store.trips.list(1).length, 1);
  });
});

test("an invisible device or trip is a 404 everywhere, and ids are parsed strictly", async () => {
  await withApp(async (h) => {
    const hidden = h.store.trips.open({ deviceId: 3, startedAt: NOW.toISOString(), userId: 1 }, NOW);
    const remito = h.store.trips.addRemito(hidden.id, { number: "1", customer: "C" }, 1, NOW)!;
    for (const [m, p] of [
      ["GET", "/devices/3/trips"], ["POST", "/devices/3/trips"], ["GET", `/trips/${hidden.id}`], ["PATCH", `/trips/${hidden.id}`],
      ["DELETE", `/trips/${hidden.id}`], ["POST", `/trips/${hidden.id}/remitos`],
      ["PATCH", `/remitos/${remito.id}`], ["DELETE", `/remitos/${remito.id}`],
    ] as const) {
      const res = await h.call(m, `${P}${p}`, { cookie: w, body: m === "GET" || m === "DELETE" ? undefined : { number: "2", customer: "D", notes: "n" } });
      assert.equal(res.status, 404, `${m} ${p}`);
    }
    assert.equal((await h.call("GET", `${P}/devices/1/trips`, { cookie: x })).status, 404);
    assert.equal((await h.call("GET", `${P}/trips/9999`, { cookie: w })).status, 404);
    for (const bad of ["abc", "01", "1e3", "-1", "0"]) {
      assert.equal((await h.call("GET", `${P}/trips/${bad}`, { cookie: w })).status, 400, bad);
      assert.equal((await h.call("GET", `${P}/devices/${bad}/trips`, { cookie: w })).status, 400, bad);
    }
    assert.equal(h.store.trips.get(hidden.id)!.remitos.length, 1);
  });
});

test("GET /trips/:id re-verifies visibility with Traccar (the trip carries position-derived data), the list does not", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    h.user.calls.length = 0;
    await h.call("GET", `${P}/trips/${trip.id}`, { cookie: w });
    assert.ok(h.user.calls.some((c) => c.fn === "canSeeDevice" && c.deviceId === 1 && c.fresh));
    h.user.calls.length = 0;
    await h.call("GET", `${P}/devices/1/trips`, { cookie: w });
    assert.ok(h.user.calls.every((c) => c.fn !== "canSeeDevice" || !c.fresh));
  });
});

test("an unexpected method on /trips/:id or /remitos/:id never reaches a handler", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const rem = h.store.trips.addRemito(trip.id, { number: "1", customer: "C" }, 1, NOW)!;
    for (const m of ["PUT", "POST", "HEAD", "OPTIONS"]) {
      const body = m === "HEAD" || m === "OPTIONS" ? undefined : { notes: "hijack" };
      assert.equal((await h.call(m, `${P}/trips/${trip.id}`, { cookie: w, body })).status, 404, m);
      assert.equal((await h.call(m, `${P}/remitos/${rem.id}`, { cookie: w, body })).status, 404, m);
    }
    assert.equal(h.store.trips.get(trip.id)!.notes, null);
    assert.equal(h.store.trips.getRemito(rem.id)!.notes, null);
  });
});

test("mutations ask for fresh device visibility", async () => {
  await withApp(async (h) => {
    await openTrip(h);
    assert.ok(h.user.calls.some((c) => c.fn === "canSeeDevice" && c.deviceId === 1 && c.fresh));
    h.user.calls.length = 0;
    await h.call("GET", `${P}/devices/1/trips`, { cookie: w });
    assert.ok(h.user.calls.some((c) => c.fn === "canSeeDevice" && !c.fresh));
  });
});

test("open creates the trip (now by default), lists it newest first, and a second open is 409", async () => {
  await withApp(async (h) => {
    const res = await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { notes: " ruta " } });
    assert.equal(res.status, 201);
    assert.equal(res.json.startedAt, NOW.toISOString());
    assert.equal(res.json.notes, "ruta");
    assert.equal(res.json.closedAt, null);
    assert.equal(res.json.createdBy, 10);
    const dup = await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: {} });
    assert.equal(dup.status, 409);
    assert.deepEqual(dup.json, { error: "trip_open_exists" });
    const list = await h.call("GET", `${P}/devices/1/trips`, { cookie: w });
    assert.equal(list.status, 200);
    assert.equal(list.json.canEdit, true);
    assert.deepEqual(list.json.trips.map((t: { id: number }) => t.id), [res.json.id]);
    assert.equal(list.json.trips[0].remitoCount, 0);
    assert.equal((await h.call("GET", `${P}/devices/1/trips`, { cookie: r })).json.canEdit, false);
  });
});

test("open validation errors are 400 with field codes; a retroactive start is accepted", async () => {
  await withApp(async (h) => {
    const future = await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { startedAt: "2026-10-29T15:00:00Z" } });
    assert.equal(future.status, 400);
    assert.deepEqual(future.json, { errors: [{ code: "in_future", field: "startedAt" }] });
    const old = await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { startedAt: "2026-10-20T15:00:00Z" } });
    assert.equal(old.status, 400);
    assert.deepEqual(old.json.errors, [{ code: "too_old", field: "startedAt" }]);
    const ok = await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { startedAt: "2026-10-28T12:00:00Z" } });
    assert.equal(ok.status, 201);
    assert.equal(ok.json.startedAt, "2026-10-28T12:00:00.000Z");
    const arr = await h.call("POST", `${P}/devices/2/trips`, { cookie: w, body: [] });
    assert.equal(arr.status, 400);
  });
});

test("GET /trips/:id returns the trip with remitos, lines and canEdit", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R-1", customer: "ACME", lines: [cold] } });
    const res = await h.call("GET", `${P}/trips/${trip.id}`, { cookie: w });
    assert.equal(res.status, 200);
    assert.equal(res.json.canEdit, true);
    assert.equal(res.json.trip.id, trip.id);
    assert.equal(res.json.trip.snapshot, null);
    assert.equal(res.json.trip.remitos[0].lines[0].coldChain, true);
    assert.equal(res.json.trip.remitos[0].lines[0].product, "Vacuna");
  });
});

test("PATCH /trips/:id edits notes of an open trip only", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const res = await h.call("PATCH", `${P}/trips/${trip.id}`, { cookie: w, body: { notes: "nuevo" } });
    assert.equal(res.status, 200);
    assert.equal(res.json.notes, "nuevo");
    assert.equal(res.json.updatedBy, 10);
    assert.equal((await h.call("PATCH", `${P}/trips/${trip.id}`, { cookie: w, body: { notes: null } })).json.notes, null);
    const bad = await h.call("PATCH", `${P}/trips/${trip.id}`, { cookie: w, body: {} });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.json, { errors: [{ code: "required", field: "notes" }] });
    h.store.trips.close(trip.id, 1, () => ({ closedAt: NOW.toISOString(), verdict: "not_applicable", distanceM: null, coverage: null, snapshot: {}, snapshotVersion: 1 }));
    const closed = await h.call("PATCH", `${P}/trips/${trip.id}`, { cookie: w, body: { notes: "late" } });
    assert.equal(closed.status, 409);
    assert.deepEqual(closed.json, { error: "trip_closed" });
  });
});

test("DELETE /trips/:id discards an open trip, drops its files after commit and tolerates drop failures", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const remito = h.store.trips.getRemito((await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "1", customer: "C" } })).json.id)!;
    h.store.trips.addFile(remito.id, { id: "11111111-1111-4111-8111-111111111111", name: "a.pdf", mime: "application/pdf", size: 5 }, 1, NOW);
    const removed: string[] = [];
    h.files.remove = async (id: string) => {
      removed.push(id);
      throw new Error("disk gone");
    };
    const res = await h.call("DELETE", `${P}/trips/${trip.id}`, { cookie: w });
    assert.equal(res.status, 204);
    assert.deepEqual(removed, ["11111111-1111-4111-8111-111111111111"]);
    assert.equal(h.store.trips.get(trip.id), null);
    assert.ok(h.logs.some((l) => l.level === "warn" && l.event === "docs.remito_file.remove_failed"));
    assert.equal((await h.call("DELETE", `${P}/trips/${trip.id}`, { cookie: w })).status, 404);
  });
});

test("a closed trip cannot be deleted", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const rem = h.store.trips.addRemito(trip.id, { number: "1", customer: "C" }, 1, NOW)!;
    h.store.trips.close(trip.id, 1, () => ({ closedAt: NOW.toISOString(), verdict: "not_applicable", distanceM: null, coverage: null, snapshot: { frozen: true }, snapshotVersion: 1 }));
    const dropped: string[] = [];
    h.files.remove = async (id: string) => void dropped.push(id);
    const res = await h.call("DELETE", `${P}/trips/${trip.id}`, { cookie: w });
    assert.equal(res.status, 409);
    assert.deepEqual(res.json, { error: "trip_closed" });
    // The closed trip is audit evidence: row, snapshot and remitos stay, and no file is dropped.
    const kept = h.store.trips.get(trip.id)!;
    assert.deepEqual(kept.snapshot, { frozen: true });
    assert.equal(kept.remitos.length, 1);
    assert.equal(h.store.trips.getRemito(rem.id)!.number, "1");
    assert.deepEqual(dropped, []);
  });
});

test("remito CRUD on an open trip", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const created = await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: " R-1 ", customer: "ACME", lines: [cold, { product: "Caja", quantity: 2 }] } });
    assert.equal(created.status, 201);
    assert.equal(created.json.number, "R-1");
    assert.equal(created.json.tripId, trip.id);
    assert.equal(created.json.lines.length, 2);
    const id = created.json.id;
    const patched = await h.call("PATCH", `${P}/remitos/${id}`, { cookie: w, body: { customer: "Beta", lines: [{ product: "Nueva", quantity: 1 }] } });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.customer, "Beta");
    assert.deepEqual(patched.json.lines.map((l: { product: string }) => l.product), ["Nueva"]);
    assert.equal(patched.json.updatedBy, 10);
    const kept = await h.call("PATCH", `${P}/remitos/${id}`, { cookie: w, body: { notes: "x" } });
    assert.equal(kept.json.lines.length, 1);
    assert.equal((await h.call("DELETE", `${P}/remitos/${id}`, { cookie: w })).status, 204);
    assert.equal(h.store.trips.getRemito(id), null);
    assert.equal((await h.call("DELETE", `${P}/remitos/${id}`, { cookie: w })).status, 404);
    assert.equal((await h.call("PATCH", `${P}/remitos/${id}`, { cookie: w, body: { notes: "x" } })).status, 404);
    assert.equal((await h.call("POST", `${P}/trips/9999/remitos`, { cookie: w, body: { number: "1", customer: "C" } })).status, 404);
  });
});

test("remito validation: field errors are 400 and a bad line lists its path", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const res = await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "", customer: "C", lines: [{ product: "A", quantity: 0 }] } });
    assert.equal(res.status, 400);
    assert.deepEqual(res.json.errors, [{ code: "required", field: "number" }, { code: "invalid_quantity", field: "lines[0].quantity" }]);
    const rem = h.store.trips.addRemito(trip.id, { number: "1", customer: "C" }, 1, NOW)!;
    const none = await h.call("PATCH", `${P}/remitos/${rem.id}`, { cookie: w, body: {} });
    assert.equal(none.status, 400);
    assert.deepEqual(none.json, { errors: [{ code: "empty_patch", field: "" }] });
    assert.equal(h.store.trips.get(trip.id)!.remitos.length, 1);
  });
});

test("a closed trip rejects remito creation, edit and delete with 409", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const rem = h.store.trips.addRemito(trip.id, { number: "1", customer: "C" }, 1, NOW)!;
    h.store.trips.close(trip.id, 1, () => ({ closedAt: NOW.toISOString(), verdict: "not_applicable", distanceM: null, coverage: null, snapshot: {}, snapshotVersion: 1 }));
    for (const [m, p, body] of [
      ["POST", `/trips/${trip.id}/remitos`, { number: "2", customer: "C" }],
      ["PATCH", `/remitos/${rem.id}`, { notes: "x" }],
      ["DELETE", `/remitos/${rem.id}`, undefined],
    ] as const) {
      const res = await h.call(m, `${P}${p}`, { cookie: w, body });
      assert.equal(res.status, 409, `${m} ${p}`);
      assert.deepEqual(res.json, { error: "trip_closed" });
    }
    assert.equal(h.store.trips.getRemito(rem.id)!.number, "1");
  });
});

test("DELETE /remitos/:id drops its files after commit and tolerates failures", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const rem = h.store.trips.addRemito(trip.id, { number: "1", customer: "C" }, 1, NOW)!;
    h.store.trips.addFile(rem.id, { id: "22222222-2222-4222-8222-222222222222", name: "a.pdf", mime: "application/pdf", size: 5 }, 1, NOW);
    const removed: string[] = [];
    h.files.remove = async (id: string) => {
      removed.push(id);
      throw new Error("nope");
    };
    assert.equal((await h.call("DELETE", `${P}/remitos/${rem.id}`, { cookie: w })).status, 204);
    assert.deepEqual(removed, ["22222222-2222-4222-8222-222222222222"]);
    assert.equal(h.store.trips.getRemito(rem.id), null);
  });
});

test("body limits: 8 KB on trip routes, 32 KB on remito routes", async () => {
  await withApp(async (h) => {
    const trip = await openTrip(h);
    const big = (n: number) => JSON.stringify({ notes: "n".repeat(n) });
    const tripPatch = await h.call("PATCH", `${P}/trips/${trip.id}`, { cookie: w, body: big(9 * 1024) });
    assert.equal(tripPatch.status, 413);
    // 9 KB is rejected by the 8 KB default but fits the 32 KB remito limit (it then fails field validation, not size).
    const mid = await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: JSON.stringify({ number: "1", customer: "C", notes: "n".repeat(9 * 1024) }) });
    assert.equal(mid.status, 400);
    const lines = Array.from({ length: 100 }, (_, i) => ({ product: `Producto ${i}`, quantity: 1, lot: "L".repeat(60), unit: "kg" }));
    const wide = await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "1", customer: "C", lines } });
    assert.equal(wide.status, 201);
    const huge = await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: JSON.stringify({ number: "1", customer: "C", notes: "n".repeat(33 * 1024) }) });
    assert.equal(huge.status, 413);
    const patchHuge = await h.call("PATCH", `${P}/remitos/${wide.json.id}`, { cookie: w, body: JSON.stringify({ notes: "n".repeat(33 * 1024) }) });
    assert.equal(patchHuge.status, 413);
  });
});

test("unknown trip routes and methods are 404", async () => {
  await withApp(async ({ call }) => {
    assert.equal((await call("PUT", `${P}/trips/1`, { cookie: w, body: {} })).status, 404);
    assert.equal((await call("GET", `${P}/remitos/1`, { cookie: w })).status, 404);
    assert.equal((await call("GET", `${P}/trips/1/close`, { cookie: w })).status, 404);
  });
});
