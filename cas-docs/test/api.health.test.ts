import { test } from "node:test";
import assert from "node:assert/strict";
import { withApp } from "./helpers";

const P = "/docs-api";

test("GET /docs-api/health needs no session and reports the database", async () => {
  await withApp(async ({ call }) => {
    const res = await call("GET", `${P}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(res.json, { status: "ok", db: "ok" });
  });
});

test("health answers 503 once the database is gone", async () => {
  await withApp(async ({ call, store }) => {
    store.close();
    const res = await call("GET", `${P}/health`);
    assert.deepEqual([res.status, res.json], [503, { status: "degraded", db: "error" }]);
  });
});

test("health is the exact path only: other methods and a trailing slash are plain 404s", async () => {
  await withApp(async ({ call }) => {
    assert.equal((await call("POST", `${P}/health`, { body: {} })).status, 404);
    // A trailing slash must not count as health, so a proxy rule on the exact path cannot be bypassed.
    assert.deepEqual((await call("GET", `${P}/health/`)).json, { error: "not_found" });
    assert.equal((await call("GET", `${P}/healthz`)).status, 404);
  });
});

test("every API route answers 401 without a session cookie", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: null, userId: null }, new Date());
    const routes: [string, string, unknown?][] = [
      ["GET", `${P}/devices/1/documents`],
      ["POST", `${P}/devices/1/documents`, { type: "SEGURO" }],
      ["PATCH", `${P}/documents/1`, { notes: "x" }],
      ["DELETE", `${P}/documents/1`],
      ["GET", `${P}/expiries`],
    ];
    for (const [method, path, body] of routes) {
      const res = await call(method, path, { body });
      assert.deepEqual([res.status, res.json], [401, { error: "unauthorized" }], `${method} ${path}`);
    }
    // A cookie Traccar does not recognise is no better than none.
    for (const [method, path, body] of routes) {
      const res = await call(method, path, { body, cookie: "JSESSIONID=stale" });
      assert.equal(res.status, 401, `${method} ${path}`);
    }
    // Nothing changed behind the 401s.
    assert.deepEqual(store.listByDevice(1).map((d) => [d.type, d.notes]), [["VTV", null]]);
  });
});
