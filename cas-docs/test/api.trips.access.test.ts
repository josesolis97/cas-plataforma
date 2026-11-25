import { test } from "node:test";
import assert from "node:assert/strict";
import { COOKIES, NOW, withApp, type Harness } from "./helpers";

const { w, r, n, na, nr, x } = COOKIES;
const P = "/docs-api";

type Route = readonly [method: string, path: (ids: { trip: number; remito: number; file: string }) => string, mutation: boolean];

// Every trip / remito / file route the app exposes. Document and expiry routes are not trips and stay out.
const ROUTES: readonly Route[] = [
  ["GET", () => "/devices/1/trips", false],
  ["POST", () => "/devices/1/trips", true],
  ["GET", (i) => `/trips/${i.trip}`, false],
  ["PATCH", (i) => `/trips/${i.trip}`, true],
  ["DELETE", (i) => `/trips/${i.trip}`, true],
  ["POST", (i) => `/trips/${i.trip}/remitos`, true],
  ["POST", (i) => `/trips/${i.trip}/close`, true],
  ["PATCH", (i) => `/remitos/${i.remito}`, true],
  ["DELETE", (i) => `/remitos/${i.remito}`, true],
  ["POST", (i) => `/remitos/${i.remito}/files`, true],
  ["GET", (i) => `/remitos/${i.remito}/files/${i.file}`, false],
  ["DELETE", (i) => `/remitos/${i.remito}/files/${i.file}`, true],
  ["GET", () => "/trips?status=open", false],
  ["GET", () => "/geofences", false],
  ["POST", (i) => `/trips/${i.trip}/stops`, true],
  ["DELETE", (i) => `/trips/${i.trip}/stops/1`, true],
  ["PUT", (i) => `/trips/${i.trip}/stops/order`, true],
];

async function seed(h: Harness) {
  const trip = h.store.trips.open({ deviceId: 1, startedAt: NOW.toISOString(), userId: 10 }, NOW);
  const remito = h.store.trips.addRemito(trip.id, { number: "1", customer: "C" }, 10, NOW)!;
  return { trip: trip.id, remito: remito.id, file: "00000000-0000-0000-0000-000000000000" };
}

const body = (method: string) => (method === "GET" || method === "DELETE" ? undefined : {});
/** Uploads must look like a file to pass the same-origin step that precedes the session check. */
const opts = (method: string, path: string, cookie?: string) => ({
  cookie,
  body: path.endsWith("/files") ? Buffer.from("%PDF-1.4") : body(method),
  headers: path.endsWith("/files") ? { "content-type": "application/pdf" } : undefined,
});

test("a user without casTrips gets 403 trips_forbidden on every trip, remito and file route", async () => {
  await withApp(async (h) => {
    const ids = await seed(h);
    for (const cookie of [n, na]) {
      for (const [method, path] of ROUTES) {
        const res = await h.call(method, `${P}${path(ids)}`, opts(method, path(ids), cookie));
        assert.equal(res.status, 403, `${cookie} ${method} ${path(ids)}`);
        assert.deepEqual(res.json, { error: "trips_forbidden" });
      }
    }
    assert.equal(h.positions.calls.length, 0);
    assert.equal(h.store.trips.get(ids.trip)!.remitos.length, 1);
  });
});

test("the gate runs before any lookup: existing, missing and malformed ids answer identically", async () => {
  await withApp(async (h) => {
    const ids = await seed(h);
    const hidden = h.store.trips.open({ deviceId: 3, startedAt: NOW.toISOString(), userId: 1 }, NOW);
    for (const id of [String(ids.trip), String(hidden.id), "9999", "abc", "0"]) {
      for (const [method, path] of [
        ["GET", `/trips/${id}`], ["PATCH", `/trips/${id}`], ["POST", `/trips/${id}/close`], ["DELETE", `/remitos/${id}`], ["GET", `/remitos/${id}/files/zz`],
        ["GET", `/devices/${id}/trips`],
        ["POST", `/trips/${id}/stops`], ["DELETE", `/trips/${id}/stops/${id}`], ["PUT", `/trips/${id}/stops/order`],
      ] as const) {
        const res = await h.call(method, `${P}${path}`, { cookie: n, body: body(method) });
        assert.equal(res.status, 403, `${method} ${path}`);
        assert.deepEqual(res.json, { error: "trips_forbidden" });
      }
    }
    assert.ok(h.user.calls.every((c) => c.fn === "session"), "no device visibility lookup for a refused user");
  });
});

test("denial precedence: unauthenticated 401 > trips_forbidden > readonly > visibility", async () => {
  await withApp(async (h) => {
    const ids = await seed(h);
    for (const [method, path] of ROUTES) {
      const p = `${P}${path(ids)}`;
      assert.equal((await h.call(method, p, opts(method, p))).status, 401, `anon ${method} ${p}`);
      // Readonly without the flag: trips_forbidden, never readonly.
      const forbidden = await h.call(method, p, opts(method, p, nr));
      assert.deepEqual(forbidden.json, { error: "trips_forbidden" }, `${method} ${p}`);
    }
    // Enabled readonly: views pass the gate, mutations get readonly.
    assert.equal((await h.call("GET", `${P}/devices/1/trips`, { cookie: r })).status, 200);
    assert.equal((await h.call("GET", `${P}/trips/${ids.trip}`, { cookie: r })).status, 200);
    for (const [method, path, mutation] of ROUTES) {
      if (!mutation) continue;
      const res = await h.call(method, `${P}${path(ids)}`, opts(method, path(ids), r));
      assert.deepEqual(res.json, { error: "readonly" }, `${method} ${path(ids)}`);
      assert.equal(res.status, 403);
    }
    // Enabled writer on an invisible device: the base rejection (404), not trips_forbidden.
    assert.equal((await h.call("GET", `${P}/devices/3/trips`, { cookie: w })).status, 404);
    assert.equal((await h.call("GET", `${P}/devices/1/trips`, { cookie: x })).status, 404);
  });
});

test("same-origin is checked before the gate, and unknown routes stay 404", async () => {
  await withApp(async (h) => {
    const ids = await seed(h);
    const bad = await h.call("PATCH", `${P}/trips/${ids.trip}`, { cookie: n, body: {}, headers: { origin: "https://evil.test" } });
    assert.equal(bad.status, 403);
    assert.deepEqual(bad.json, { error: "forbidden_origin" });
    const unknown = await h.call("PUT", `${P}/trips/${ids.trip}`, { cookie: n, body: {} });
    assert.equal(unknown.status, 404);
  });
});

test("the gate follows the cached session user per request and writes use a fresh one", async () => {
  await withApp(async (h) => {
    await seed(h);
    h.user.calls.length = 0;
    await h.call("GET", `${P}/devices/1/trips`, { cookie: n });
    await h.call("POST", `${P}/devices/1/trips`, { cookie: n, body: {} });
    const sessions = h.user.calls.filter((c) => c.fn === "session");
    assert.deepEqual(sessions.map((c) => c.fresh), [false, true]);
  });
});

test("document and expiry routes are unaffected by casTrips", async () => {
  await withApp(async (h) => {
    for (const cookie of [n, na, nr]) {
      assert.equal((await h.call("GET", `${P}/expiries`, { cookie })).status, 200, cookie);
      assert.equal((await h.call("GET", `${P}/devices/1/documents`, { cookie })).status, 200, cookie);
    }
  });
});
