import { test } from "node:test";
import assert from "node:assert/strict";
import { COOKIES, withApp, type Harness } from "./helpers";

const { w } = COOKIES;
const P = "/docs-api";

/** Inserts a row whose type the config does not know (e.g. a type removed from DOC_TYPES later). */
function insertOrphan(h: Harness, deviceId: number, type = "LICENCIA"): number {
  const db = (h.store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): { lastInsertRowid: number | bigint } } } }).db;
  const res = db.prepare("INSERT INTO documents(device_id, type, expires_on, created_at) VALUES (?, ?, '2026-11-01', '2026-01-01T00:00:00.000Z')").run(deviceId, type);
  return Number(res.lastInsertRowid);
}

test("orphan types are excluded from the device list and /expiries, which stay 200", async () => {
  await withApp(async (h) => {
    h.store.create({ deviceId: 1, type: "VTV", expiresOn: "2027-03-01", userId: null }, new Date());
    insertOrphan(h, 1);
    const list = await h.call("GET", `${P}/devices/1/documents`, { cookie: w });
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.documents.map((d: any) => d.type), ["VTV"]);
    assert.deepEqual(list.json.missingTypes, ["SEGURO", "ANMAT"]);
    const exp = await h.call("GET", `${P}/expiries`, { cookie: w });
    assert.equal(exp.status, 200);
    assert.equal(exp.json.items.length, 6);
    assert.equal(exp.json.items.filter((i: any) => i.kind === "document").length, 1);
    assert.ok(h.logs.some((l) => l.level === "warn" && l.event === "docs.document.unknown_type"));
  });
});

test("orphan rows: PATCH is 404 (not 500), DELETE still removes them", async () => {
  await withApp(async (h) => {
    const id = insertOrphan(h, 1);
    const patch = await h.call("PATCH", `${P}/documents/${id}`, { cookie: w, body: { notes: "x" } });
    assert.deepEqual([patch.status, patch.json.error], [404, "not_found"]);
    const del = await h.call("DELETE", `${P}/documents/${id}`, { cookie: w });
    assert.equal(del.status, 204);
    assert.equal((await h.call("DELETE", `${P}/documents/${id}`, { cookie: w })).status, 404);
    // Cleanup still honors visibility: an orphan on an invisible device is 404 and survives.
    const hidden = insertOrphan(h, 3);
    assert.equal((await h.call("DELETE", `${P}/documents/${hidden}`, { cookie: w })).status, 404);
    assert.equal((await h.call("GET", `${P}/devices/1/documents`, { cookie: w })).status, 200);
  });
});

test("writes without Origin and Referer are 403 forbidden_origin", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: null, userId: null }, new Date());
    const cases: [string, string, unknown?][] = [
      ["POST", `${P}/devices/1/documents`, { type: "SEGURO" }],
      ["PATCH", `${P}/documents/1`, { notes: "x" }],
      ["DELETE", `${P}/documents/1`],
    ];
    for (const [m, path, body] of cases) {
      const res = await call(m, path, { cookie: w, body, headers: { origin: "" } });
      assert.deepEqual([res.status, res.json.error], [403, "forbidden_origin"], m);
    }
    assert.equal(store.listByDevice(1).length, 1);
    assert.equal(store.get(1)!.notes, null);
    // GET stays open without them.
    assert.equal((await call("GET", `${P}/expiries`, { cookie: w, headers: { origin: "" } })).status, 200);
  });
});

test("ids with leading zeros are rejected as invalid_id", async () => {
  await withApp(async ({ call }) => {
    for (const [m, path, body] of [
      ["GET", `${P}/devices/01/documents`, undefined],
      ["POST", `${P}/devices/007/documents`, { type: "VTV" }],
      ["PATCH", `${P}/documents/01`, { notes: "x" }],
      ["DELETE", `${P}/documents/00`, undefined],
    ] as [string, string, unknown][]) {
      const res = await call(m, path, { cookie: w, body });
      assert.deepEqual([res.status, res.json.error], [400, "invalid_id"], path);
    }
    assert.equal((await call("GET", `${P}/devices/1/documents`, { cookie: w })).status, 200);
  });
});
