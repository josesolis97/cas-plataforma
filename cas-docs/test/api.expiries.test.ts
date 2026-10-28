import { test } from "node:test";
import assert from "node:assert/strict";
import { COOKIES, withApp } from "./helpers";

const { w, r, x } = COOKIES;
const URL = "/docs-api/expiries";
// Today is 2026-10-28 (Buenos Aires).
const at = (days: number): string => new Date(Date.UTC(2026, 9, 28 + days)).toISOString().slice(0, 10);

const brief = (items: any[]) => items.map((i) => [i.deviceName, i.type, i.status, i.daysLeft]);

test("a visible device with no documents yields three missing rows", async () => {
  await withApp(async ({ call }) => {
    const res = await call("GET", URL, { cookie: COOKIES.d });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.json.asOf, "2026-10-28");
    assert.equal(res.json.nextRolloverAt, "2026-10-29T03:00:00.000Z");
    assert.equal(res.json.alertCount, 0);
    // Two visible devices x three types, all missing, ordered by device name then type.
    assert.deepEqual(brief(res.json.items), [
      ["Alfa", "VTV", "missing", null],
      ["Alfa", "SEGURO", "missing", null],
      ["Alfa", "ANMAT", "missing", null],
      ["Beta", "VTV", "missing", null],
      ["Beta", "SEGURO", "missing", null],
      ["Beta", "ANMAT", "missing", null],
    ]);
    assert.deepEqual(res.json.items[0], { kind: "missing", deviceId: 1, deviceName: "Alfa", type: "VTV", status: "missing", daysLeft: null });
  });
});

test("only a VTV on device 1: that row plus missing rows for its other types", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: at(100), userId: null }, new Date());
    const res = await call("GET", URL, { cookie: w });
    const alfa = res.json.items.filter((i: any) => i.deviceName === "Alfa");
    assert.deepEqual(brief(alfa), [
      ["Alfa", "VTV", "vigente", 100],
      ["Alfa", "SEGURO", "missing", null],
      ["Alfa", "ANMAT", "missing", null],
    ]);
    assert.equal(alfa[0].kind, "document");
    assert.equal(alfa[0].expiresOn, at(100));
    assert.equal(alfa[0].file, null);
  });
});

test("ordering: dated by days (vencido first), then no_expiry, then missing; ties by device then type", async () => {
  await withApp(async ({ call, store }) => {
    const mk = (deviceId: number, type: "VTV" | "SEGURO" | "ANMAT", days: number | null) =>
      store.create({ deviceId, type, expiresOn: days === null ? null : at(days), userId: null }, new Date());
    mk(1, "VTV", 20);
    mk(1, "SEGURO", -3);
    mk(2, "VTV", 5);
    mk(2, "ANMAT", 20); // ties with Alfa VTV at 20: Alfa first
    mk(2, "SEGURO", null);
    const res = await call("GET", URL, { cookie: w });
    assert.deepEqual(brief(res.json.items), [
      ["Alfa", "SEGURO", "vencido", -3],
      ["Beta", "VTV", "critico", 5],
      ["Alfa", "VTV", "proximo", 20],
      ["Beta", "ANMAT", "proximo", 20],
      ["Beta", "SEGURO", "no_expiry", null],
      ["Alfa", "ANMAT", "missing", null],
    ]);
  });
});

test("alertCount counts proximo, critico and vencido only", async () => {
  await withApp(async ({ call, store }) => {
    const mk = (deviceId: number, type: "VTV" | "SEGURO" | "ANMAT", days: number | null) =>
      store.create({ deviceId, type, expiresOn: days === null ? null : at(days), userId: null }, new Date());
    mk(1, "VTV", 400); // vigente
    mk(1, "SEGURO", 20); // proximo
    mk(1, "ANMAT", 60); // proximo (ANMAT window)
    mk(2, "VTV", 3); // critico
    mk(2, "SEGURO", -1); // vencido
    mk(2, "ANMAT", null); // no_expiry
    const res = await call("GET", URL, { cookie: w });
    assert.equal(res.json.alertCount, 4);
    assert.equal(res.json.items.length, 6);
    // Missing and no_expiry do not count: drop the dated alerting rows and the count falls to zero.
    for (const id of [2, 3, 4, 5]) store.remove(id);
    const calm = await call("GET", URL, { cookie: w });
    assert.deepEqual([calm.json.alertCount, calm.json.items.length], [0, 6]);
  });
});

test("ANMAT at 61 days and VTV at 31 days are not alerts, ANMAT at 60 days is", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "ANMAT", expiresOn: at(61), userId: null }, new Date());
    store.create({ deviceId: 1, type: "VTV", expiresOn: at(31), userId: null }, new Date());
    assert.equal((await call("GET", URL, { cookie: w })).json.alertCount, 0);
    store.create({ deviceId: 2, type: "ANMAT", expiresOn: at(60), userId: null }, new Date());
    assert.equal((await call("GET", URL, { cookie: w })).json.alertCount, 1);
  });
});

test("documents and missing rows of invisible devices never appear", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 3, type: "VTV", expiresOn: at(-5), userId: null }, new Date());
    store.create({ deviceId: 1, type: "VTV", expiresOn: at(10), userId: null }, new Date());
    const res = await call("GET", URL, { cookie: w });
    assert.ok(res.json.items.length > 0);
    assert.deepEqual([...new Set(res.json.items.map((i: any) => i.deviceId))].sort(), [1, 2]);
    assert.equal(res.json.alertCount, 1);
  });
});

test("no visible devices: empty list, even if documents exist", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: at(1), userId: null }, new Date());
    const res = await call("GET", URL, { cookie: x });
    assert.equal(res.status, 200);
    assert.deepEqual([res.json.items, res.json.alertCount], [[], 0]);
  });
});

test("read-only callers get the list with canEdit false", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: at(1), userId: null }, new Date());
    const ro = await call("GET", URL, { cookie: r });
    assert.deepEqual([ro.status, ro.json.canEdit, ro.json.items[0].status], [200, false, "critico"]);
    assert.equal((await call("GET", URL, { cookie: w })).json.canEdit, true);
  });
});

test("401 without a session; 503 (never an unfiltered list) when /api/devices is down", async () => {
  await withApp(async ({ call, user, store }) => {
    store.create({ deviceId: 3, type: "VTV", expiresOn: at(1), userId: null }, new Date());
    assert.equal((await call("GET", URL)).status, 401);
    user.down = true;
    const res = await call("GET", URL, { cookie: w });
    assert.deepEqual([res.status, res.json], [503, { error: "traccar_unavailable" }]);
  });
});
