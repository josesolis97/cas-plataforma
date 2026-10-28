import { test } from "node:test";
import assert from "node:assert/strict";
import { COOKIES, withApp } from "./helpers";

const { w, r, d } = COOKIES;
const P = "/docs-api";

test("POST creates a document and returns its computed view", async () => {
  await withApp(async ({ call, store }) => {
    const res = await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "VTV", expiresOn: "2027-03-01", number: " A-1 " } });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(res.json, {
      id: 1, deviceId: 1, type: "VTV", expiresOn: "2027-03-01", daysLeft: 124, status: "vigente",
      number: "A-1", issuer: null, notes: null, file: null,
    });
    assert.equal(store.listByDevice(1).length, 1);
  });
});

test("POST without an expiry date gives no_expiry and no days count", async () => {
  await withApp(async ({ call }) => {
    const none = await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "SEGURO" } });
    assert.equal(none.status, 201);
    assert.equal(none.json.status, "no_expiry");
    assert.equal(none.json.daysLeft, null);
    const explicit = await call("POST", `${P}/devices/2/documents`, { cookie: w, body: { type: "SEGURO", expiresOn: null } });
    assert.equal(explicit.status, 201);
    assert.equal(explicit.json.status, "no_expiry");
  });
});

test("ANMAT keeps its issuer, VTV and SEGURO ignore it", async () => {
  await withApp(async ({ call }) => {
    const anmat = await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "ANMAT", issuer: "ANMAT SA", expiresOn: "2026-12-27" } });
    assert.equal(anmat.status, 201);
    assert.equal(anmat.json.issuer, "ANMAT SA");
    assert.equal(anmat.json.daysLeft, 60);
    assert.equal(anmat.json.status, "proximo");
    const vtv = await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "VTV", issuer: "Someone", expiresOn: "2026-11-27" } });
    assert.equal(vtv.status, 201);
    assert.equal(vtv.json.issuer, null);
    assert.equal(vtv.json.status, "proximo");
  });
});

test("POST of a second document of the same type is 409 and changes nothing", async () => {
  await withApp(async ({ call, store }) => {
    await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "SEGURO", expiresOn: "2027-01-01" } });
    const dup = await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "SEGURO", expiresOn: "2028-01-01" } });
    assert.equal(dup.status, 409);
    assert.deepEqual(dup.json, { error: "duplicate_type" });
    assert.deepEqual(store.listByDevice(1).map((x) => x.expiresOn), ["2027-01-01"]);
    // The same type on another device is fine.
    assert.equal((await call("POST", `${P}/devices/2/documents`, { cookie: w, body: { type: "SEGURO" } })).status, 201);
  });
});

test("POST validation: unknown type, impossible date, bad field, bad body", async () => {
  await withApp(async ({ call, store }) => {
    const url = `${P}/devices/1/documents`;
    const cases: [unknown, number, string][] = [
      [{ type: "LICENCIA" }, 400, "invalid_type"],
      [{}, 400, "invalid_type"],
      [{ type: 5 }, 400, "invalid_type"],
      [{ type: "VTV", expiresOn: "2027-02-30" }, 400, "invalid_date"],
      [{ type: "VTV", expiresOn: 20270301 }, 400, "invalid_date"],
      [{ type: "VTV", number: "x".repeat(65) }, 400, "invalid_field"],
      [{ type: "VTV", notes: 7 }, 400, "invalid_field"],
      [{ type: "VTV", surprise: 1 }, 400, "invalid_body"],
      [[1, 2], 400, "invalid_body"],
      ["{not json", 400, "invalid_body"],
    ];
    for (const [body, status, error] of cases) {
      const res = await call("POST", url, { cookie: w, body });
      assert.deepEqual([res.status, res.json.error], [status, error], JSON.stringify(body));
    }
    assert.equal(store.listByDevice(1).length, 0);
  });
});

test("POST with a body past the cap is 413 and a bad device id is 400", async () => {
  await withApp(async ({ call }) => {
    const big = await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "VTV", notes: "n".repeat(20_000) } });
    assert.deepEqual([big.status, big.json.error], [413, "body_too_large"]);
    for (const id of ["abc", "0", "-1", "1e3"]) {
      const res = await call("POST", `${P}/devices/${id}/documents`, { cookie: w, body: { type: "VTV" } });
      assert.deepEqual([res.status, res.json.error], [400, "invalid_id"], id);
    }
  });
});

test("PATCH edits fields and recomputes status; null clears the date", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: "2026-12-30", userId: null }, new Date());
    const clear = await call("PATCH", `${P}/documents/1`, { cookie: w, body: { expiresOn: null } });
    assert.equal(clear.status, 200);
    assert.equal(clear.json.status, "no_expiry");
    assert.equal(clear.json.daysLeft, null);
    const soon = await call("PATCH", `${P}/documents/1`, { cookie: w, body: { expiresOn: "2026-11-02", notes: "renewed" } });
    assert.equal(soon.status, 200);
    assert.deepEqual([soon.json.daysLeft, soon.json.status, soon.json.notes], [5, "critico", "renewed"]);
    assert.equal(store.get(1)!.expiresOn, "2026-11-02");
  });
});

test("PATCH validation: type cannot change, empty and bad bodies, bad date", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: "2026-12-30", userId: null }, new Date());
    const cases: [unknown, string][] = [
      [{ type: "SEGURO" }, "invalid_body"],
      [{}, "invalid_body"],
      [{ expiresOn: "2027-02-30" }, "invalid_date"],
      [{ number: 3 }, "invalid_field"],
    ];
    for (const [body, error] of cases) {
      const res = await call("PATCH", `${P}/documents/1`, { cookie: w, body });
      assert.deepEqual([res.status, res.json.error], [400, error], JSON.stringify(body));
    }
    assert.equal(store.get(1)!.expiresOn, "2026-12-30");
    const bad = await call("PATCH", `${P}/documents/abc`, { cookie: w, body: { notes: "x" } });
    assert.deepEqual([bad.status, bad.json.error], [400, "invalid_id"]);
  });
});

test("DELETE removes the document", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: null, userId: null }, new Date());
    store.create({ deviceId: 1, type: "SEGURO", expiresOn: null, userId: null }, new Date());
    const res = await call("DELETE", `${P}/documents/1`, { cookie: w });
    assert.equal(res.status, 204);
    assert.deepEqual(store.listByDevice(1).map((x) => x.type), ["SEGURO"]);
    assert.equal((await call("DELETE", `${P}/documents/1`, { cookie: w })).status, 404);
  });
});

test("check order: no session is 401 before anything else", async () => {
  await withApp(async ({ call }) => {
    const res = await call("POST", `${P}/devices/1/documents`, { body: { type: "VTV" } });
    assert.deepEqual([res.status, res.json.error], [401, "unauthorized"]);
    const stale = await call("DELETE", `${P}/documents/1`, { cookie: "JSESSIONID=expired" });
    assert.deepEqual([stale.status, stale.json.error], [401, "unauthorized"]);
  });
});

test("check order: a read-only caller gets 403 even for invisible or nonexistent targets", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 3, type: "VTV", expiresOn: "2027-01-01", userId: null }, new Date());
    for (const cookie of [r, d]) {
      const visible = await call("POST", `${P}/devices/1/documents`, { cookie, body: { type: "VTV" } });
      const invisible = await call("POST", `${P}/devices/3/documents`, { cookie, body: { type: "VTV" } });
      const missingDevice = await call("POST", `${P}/devices/99/documents`, { cookie, body: { type: "VTV" } });
      const patchInvisible = await call("PATCH", `${P}/documents/1`, { cookie, body: { notes: "x" } });
      const patchMissing = await call("PATCH", `${P}/documents/99`, { cookie, body: { notes: "x" } });
      const del = await call("DELETE", `${P}/documents/1`, { cookie });
      for (const res of [visible, invisible, missingDevice, patchInvisible, patchMissing, del]) {
        assert.deepEqual([res.status, res.json.error], [403, "readonly"], cookie);
      }
    }
    assert.deepEqual(store.get(1)!.notes, null);
    assert.equal(store.listByDevice(1).length, 0);
  });
});

test("check order: a writer gets 404 for invisible or nonexistent targets, never 403", async () => {
  await withApp(async ({ call, store }) => {
    store.create({ deviceId: 3, type: "VTV", expiresOn: "2027-01-01", userId: null }, new Date());
    const results = [
      await call("POST", `${P}/devices/3/documents`, { cookie: w, body: { type: "SEGURO" } }),
      await call("POST", `${P}/devices/99/documents`, { cookie: w, body: { type: "SEGURO" } }),
      await call("PATCH", `${P}/documents/1`, { cookie: w, body: { notes: "x" } }),
      await call("PATCH", `${P}/documents/99`, { cookie: w, body: { notes: "x" } }),
      await call("DELETE", `${P}/documents/1`, { cookie: w }),
      await call("DELETE", `${P}/documents/99`, { cookie: w }),
    ];
    for (const res of results) assert.deepEqual([res.status, res.json], [404, { error: "not_found" }]);
    assert.equal(store.get(1)!.notes, null);
    assert.equal(store.listByDevice(3).length, 1);
  });
});

test("visibility is checked before the body: an invisible device with a bad body is 404", async () => {
  await withApp(async ({ call }) => {
    const res = await call("POST", `${P}/devices/3/documents`, { cookie: w, body: { type: "NOPE" } });
    assert.equal(res.status, 404);
  });
});

test("writes ask Traccar fresh (session and visibility); reads may use the cache", async () => {
  await withApp(async ({ call, user, store }) => {
    store.create({ deviceId: 1, type: "VTV", expiresOn: null, userId: null }, new Date());
    await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "SEGURO" } });
    await call("PATCH", `${P}/documents/1`, { cookie: w, body: { notes: "n" } });
    await call("DELETE", `${P}/documents/1`, { cookie: w });
    const writeCalls = user.calls.splice(0);
    assert.ok(writeCalls.filter((c) => c.fn === "session").length === 3);
    assert.ok(writeCalls.filter((c) => c.fn === "canSeeDevice").length === 3);
    for (const c of writeCalls) assert.equal(c.fresh, true, JSON.stringify(c));
    await call("GET", `${P}/devices/1/documents`, { cookie: w });
    assert.ok(user.calls.length >= 2);
    for (const c of user.calls) assert.equal(c.fresh, false, JSON.stringify(c));
  });
});

test("CSRF: a foreign Origin or Referer is 403 forbidden_origin even without a session", async () => {
  await withApp(async ({ call, store }) => {
    const url = `${P}/devices/1/documents`;
    const foreign = await call("POST", url, { cookie: w, body: { type: "VTV" }, headers: { origin: "https://evil.test" } });
    assert.deepEqual([foreign.status, foreign.json.error], [403, "forbidden_origin"]);
    const noSession = await call("POST", url, { body: { type: "VTV" }, headers: { origin: "https://evil.test" } });
    assert.equal(noSession.status, 403);
    const referer = await call("POST", url, { cookie: w, body: { type: "VTV" }, headers: { origin: "", referer: "https://evil.test/x" } });
    assert.equal(referer.status, 403);
    const del = await call("DELETE", `${P}/documents/1`, { cookie: w, headers: { origin: "https://evil.test" } });
    assert.equal(del.status, 403);
    assert.equal(store.listByDevice(1).length, 0);
    // The configured origin passes, via Origin or via Referer.
    assert.equal((await call("POST", url, { cookie: w, body: { type: "VTV" } })).status, 201);
    const viaReferer = await call("POST", url, { cookie: w, body: { type: "SEGURO" }, headers: { origin: "", referer: "https://gps.test/units/1" } });
    assert.equal(viaReferer.status, 201);
  });
});

test("CSRF: JSON content type is required on POST and PATCH", async () => {
  await withApp(async ({ call, store }) => {
    const url = `${P}/devices/1/documents`;
    for (const ct of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      const res = await call("POST", url, { cookie: w, body: '{"type":"VTV"}', headers: { "content-type": ct } });
      assert.deepEqual([res.status, res.json.error], [415, "content_type"], ct);
    }
    const none = await call("POST", url, { cookie: w, body: '{"type":"VTV"}', json: false });
    assert.equal(none.status, 415);
    assert.equal(store.listByDevice(1).length, 0);
    const charset = await call("POST", url, { cookie: w, body: { type: "VTV" }, headers: { "content-type": "application/json; charset=utf-8" } });
    assert.equal(charset.status, 201);
  });
});

test("Traccar unreachable fails closed with 503 on writes", async () => {
  await withApp(async ({ call, user, store }) => {
    user.down = true;
    const res = await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "VTV" } });
    assert.deepEqual([res.status, res.json.error], [503, "traccar_unavailable"]);
    assert.equal(store.listByDevice(1).length, 0);
  });
});

test("an unexpected failure is 500 internal and leaks nothing", async () => {
  await withApp(async ({ call, user, logs }) => {
    user.crash = new Error("secret internals /data/docs.db");
    const res = await call("POST", `${P}/devices/1/documents`, { cookie: w, body: { type: "VTV" } });
    assert.deepEqual([res.status, res.json], [500, { error: "internal" }]);
    assert.deepEqual(logs, [{ level: "error", event: "docs.request.failed" }]);
  });
});

test("unknown paths and unsupported methods are 404", async () => {
  await withApp(async ({ call }) => {
    assert.equal((await call("GET", `${P}/nope`, { cookie: w })).status, 404);
    assert.equal((await call("PUT", `${P}/documents/1`, { cookie: w, body: {} })).status, 404);
    assert.equal((await call("GET", "/elsewhere", { cookie: w })).status, 404);
  });
});
