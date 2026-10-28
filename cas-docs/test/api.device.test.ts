import { test } from "node:test";
import assert from "node:assert/strict";
import { COOKIES, withApp } from "./helpers";

const { w, r, d } = COOKIES;
const P = "/docs-api";
const url = (id: number) => `${P}/devices/${id}/documents`;

test("GET lists the device documents with the computed view, asOf and the next BA rollover", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "ANMAT", expiresOn: "2026-12-27", issuer: "ANMAT SA", userId: null }, new Date());
    store.create({ deviceId: 1, type: "VTV", expiresOn: "2026-10-27", userId: null }, new Date());
    store.create({ deviceId: 2, type: "SEGURO", expiresOn: "2027-01-01", userId: null }, new Date());
    const res = await call("GET", url(1), { cookie: w });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.json.asOf, "2026-10-28");
    assert.equal(res.json.nextRolloverAt, "2026-10-29T03:00:00.000Z");
    assert.equal(res.json.canEdit, true);
    // Ordered by type, only this device's documents.
    assert.deepEqual(
      res.json.documents.map((x: any) => [x.type, x.deviceId, x.daysLeft, x.status, x.issuer]),
      [
        ["VTV", 1, -1, "vencido", null],
        ["ANMAT", 1, 60, "proximo", "ANMAT SA"],
      ],
    );
    assert.deepEqual(res.json.missingTypes, ["SEGURO"]);
  });
});

test("a device without documents lists every type as missing", async () => {
  await withApp(async ({ call }) => {
    const res = await call("GET", url(2), { cookie: w });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.documents, []);
    assert.deepEqual(res.json.missingTypes, ["VTV", "SEGURO", "ANMAT"]);
  });
});

test("the asOf date and the days follow the Buenos Aires midnight", async () => {
  const doc = { deviceId: 1, type: "VTV" as const, expiresOn: "2026-10-28", userId: null };
  await withApp(
    async ({ call, store }) => {
      store.create(doc, new Date());
      const res = await call("GET", url(1), { cookie: w });
      assert.deepEqual([res.json.asOf, res.json.documents[0].status, res.json.nextRolloverAt], ["2026-10-28", "critico", "2026-10-29T03:00:00.000Z"]);
    },
    { now: new Date("2026-10-29T02:59:00.000Z") },
  );
  await withApp(
    async ({ call, store }) => {
      store.create(doc, new Date());
      const res = await call("GET", url(1), { cookie: w });
      assert.deepEqual([res.json.asOf, res.json.documents[0].status, res.json.documents[0].daysLeft], ["2026-10-29", "vencido", -1]);
    },
    { now: new Date("2026-10-29T03:00:00.000Z") },
  );
});

test("read-only callers read everything but cannot edit", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: "2027-03-01", userId: null }, new Date());
    for (const cookie of [r, d]) {
      const res = await call("GET", url(1), { cookie });
      assert.equal(res.status, 200, cookie);
      assert.equal(res.json.canEdit, false, cookie);
      assert.equal(res.json.documents[0].type, "VTV");
    }
  });
});

test("an invisible or nonexistent device is 404 and discloses nothing", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 3, type: "VTV", expiresOn: "2027-03-01", userId: null }, new Date());
    for (const id of [3, 99]) {
      const res = await call("GET", url(id), { cookie: w });
      assert.deepEqual([res.status, res.json], [404, { error: "not_found" }], String(id));
    }
    assert.equal((await call("GET", url(1), { cookie: COOKIES.x })).status, 404);
  });
});

test("GET without a session is 401, with a bad id 400, with Traccar down 503", async () => {
  await withApp(async ({ call, user }) => {
    assert.equal((await call("GET", url(1))).status, 401);
    const bad = await call("GET", `${P}/devices/abc/documents`, { cookie: w });
    assert.deepEqual([bad.status, bad.json.error], [400, "invalid_id"]);
    user.down = true;
    const res = await call("GET", url(1), { cookie: w });
    assert.deepEqual([res.status, res.json.error], [503, "traccar_unavailable"]);
  });
});

test("GET uses the cached visibility, not a fresh Traccar round trip", async () => {
  await withApp(async ({ call, user }) => {
    await call("GET", url(1), { cookie: w });
    const calls = user.calls.filter((c) => c.fn === "canSeeDevice");
    assert.deepEqual(calls.map((c) => [c.deviceId, c.fresh]), [[1, false]]);
  });
});
