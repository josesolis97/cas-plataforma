import { test } from "node:test";
import assert from "node:assert/strict";
import { createDetector } from "../src/detector";
import { HttpError, type Route } from "../src/server";
import { COOKIES, P, withApp } from "./server.helpers";
import { fakeReader } from "./detector.helpers";

/** Test routes: the skeleton ships none, so every access rule is exercised through these. */
const handled: string[] = [];
const ok: Route["handler"] = async (c) => c.send(200, { ok: true });
const routes: Route[] = [
  { method: "GET", pattern: /^\/echo$/, handler: async (c) => c.send(200, { user: c.session.id, canEdit: !c.session.readonly }) },
  { method: "PUT", pattern: /^\/echo$/, handler: async (c) => (handled.push("PUT /echo"), c.send(200, { ok: true })) },
  { method: "PUT", pattern: /^\/optin$/, optIn: true, handler: ok },
  { method: "GET", pattern: /^\/admin$/, adminOnly: true, handler: ok },
  { method: "PUT", pattern: /^\/admin$/, adminOnly: true, handler: ok },
  { method: "GET", pattern: /^\/devices\/([^/]+)\/thing$/, target: { kind: "device", group: 1 }, handler: ok },
  { method: "PUT", pattern: /^\/devices\/([^/]+)\/thing$/, target: { kind: "device", group: 1 }, handler: async (c) => c.send(200, { body: await c.readJson() }) },
  { method: "PUT", pattern: /^\/devices\/([^/]+)\/admin-thing$/, adminOnly: true, target: { kind: "device", group: 1 }, handler: ok },
  { method: "PUT", pattern: /^\/geofences\/([^/]+)$/, target: { kind: "geofence", group: 1 }, handler: async (c) => c.send(200, { geofence: c.targetId }) },
  { method: "GET", pattern: /^\/boom$/, handler: async () => { throw new Error("secret detail"); } },
  { method: "GET", pattern: /^\/teapot$/, handler: async () => { throw new HttpError(418, "teapot"); } },
];

test("health needs no session and reports the database and why the detector is off", async () => {
  await withApp(async ({ call }) => {
    const res = await call("GET", `${P}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.json.status, "ok");
    assert.equal(res.json.db, "ok");
    assert.deepEqual(res.json.detector, { enabled: false, reason: "WAIT_TRACCAR_TOKEN is not set" });
  });
});

test("health reports a running detector without leaking anything but its state", async () => {
  const detector = createDetector({ reader: fakeReader(), store: new (await import("../src/store")).WaitStore(":memory:"), pollMs: 30_000, gapFactor: 3, log: () => {}, setTimer: () => 1, clearTimer: () => {} });
  await withApp(async ({ call }) => {
    const res = await call("GET", `${P}/health`);
    assert.deepEqual(Object.keys(res.json.detector).sort(), ["consecutiveFailures", "enabled", "lastErrorKind", "lastSuccessAt"]);
    assert.equal(res.json.detector.enabled, true);
  }, { detector });
});

test("health answers 503 once the database is gone", async () => {
  await withApp(async ({ call, store }) => {
    store.close();
    const res = await call("GET", `${P}/health`);
    assert.deepEqual([res.status, res.json.status, res.json.db], [503, "degraded", "error"]);
  });
});

test("health is the exact path only: other methods, a trailing slash and look-alikes are plain 404s", async () => {
  await withApp(async ({ call }) => {
    assert.equal((await call("POST", `${P}/health`, { body: {} })).status, 404);
    assert.deepEqual((await call("GET", `${P}/health/`)).json, { error: "not_found" });
    assert.equal((await call("GET", `${P}/healthz`)).status, 404);
  });
});

test("the skeleton alone serves nothing but health", async () => {
  await withApp(async ({ call }) => {
    for (const path of [`${P}/waits/live`, `${P}/geofences`, `${P}/`, "/", "/other"]) {
      assert.deepEqual([(await call("GET", path, { cookie: COOKIES.w })).status], [404], path);
    }
  });
});

test("check 1 - unknown route: 404 before CSRF, session or anything else", async () => {
  await withApp(async ({ call, user }) => {
    assert.equal((await call("GET", `${P}/nope`)).status, 404);
    assert.equal((await call("DELETE", `${P}/nope`, { headers: { origin: "https://evil.test" } })).status, 404);
    assert.equal((await call("POST", `${P}/echo`, { body: {} })).status, 404, "right path, wrong method");
    assert.equal(user.calls.length, 0);
  }, { routes });
});

test("check 2 - CSRF on writes comes before the session: no Origin, a foreign Origin or a form body are refused", async () => {
  await withApp(async ({ call, user }) => {
    for (const headers of [{ origin: "" }, { origin: "https://evil.test" }]) {
      const res = await call("PUT", `${P}/echo`, { body: {}, headers });
      assert.deepEqual([res.status, res.json], [403, { error: "forbidden_origin" }]);
    }
    // Referer stands in for Origin only when Origin is absent.
    assert.equal((await call("PUT", `${P}/echo`, { body: {}, headers: { origin: "", referer: "https://gps.test/page" }, cookie: COOKIES.w })).status, 200);
    assert.equal((await call("PUT", `${P}/echo`, { body: {}, headers: { origin: "", referer: "https://evil.test/x" } })).status, 403);
    assert.equal((await call("PUT", `${P}/echo`, { body: {}, headers: { origin: "", referer: "not a url" } })).status, 403);
    const form = await call("PUT", `${P}/echo`, { body: "a=1", json: false, headers: { "content-type": "application/x-www-form-urlencoded" }, cookie: COOKIES.w });
    assert.deepEqual([form.status, form.json], [415, { error: "content_type" }]);
    // None of those touched Traccar except the one allowed request.
    assert.equal(user.calls.filter((c) => c.fn === "session").length, 1);
  }, { routes });
});

test("reads are not CSRF-checked", async () => {
  await withApp(async ({ call }) => {
    assert.equal((await call("GET", `${P}/echo`, { cookie: COOKIES.w, headers: { origin: "https://evil.test" } })).status, 200);
  }, { routes });
});

test("check 3 - session: no cookie and an unknown cookie are 401 on every route", async () => {
  await withApp(async ({ call }) => {
    for (const [method, path, body] of [
      ["GET", "/echo"],
      ["PUT", "/echo", {}],
      ["GET", "/admin"],
      ["GET", "/devices/1/thing"],
      ["PUT", "/geofences/10", {}],
    ] as [string, string, unknown?][]) {
      assert.deepEqual([(await call(method, `${P}${path}`, { body })).status], [401], `${method} ${path}`);
      assert.deepEqual([(await call(method, `${P}${path}`, { body, cookie: "JSESSIONID=stale" })).status], [401], `stale ${method} ${path}`);
    }
  }, { routes });
});

test("writes ask Traccar for a FRESH session and fresh visibility; reads may use the cache", async () => {
  await withApp(async ({ call, user }) => {
    await call("GET", `${P}/devices/1/thing`, { cookie: COOKIES.w });
    assert.deepEqual(user.calls.map((c) => [c.fn, c.fresh]), [["session", false], ["canSeeDevice", false]]);
    user.calls.length = 0;
    await call("PUT", `${P}/devices/1/thing`, { cookie: COOKIES.w, body: {} });
    assert.deepEqual(user.calls.map((c) => [c.fn, c.fresh]), [["session", true], ["canSeeDevice", true]]);
  }, { routes });
});

test("check 4 - readonly: a readonly session cannot write, whatever the target; reads are fine", async () => {
  handled.length = 0;
  await withApp(async ({ call }) => {
    for (const [path, expected] of [
      ["/echo", 403],
      ["/devices/1/thing", 403],
      ["/devices/abc/thing", 403], // before id validation
      ["/devices/3/thing", 403], // before visibility: no existence leak
      ["/geofences/99", 403],
    ] as [string, number][]) {
      const res = await call("PUT", `${P}${path}`, { cookie: COOKIES.r, body: {} });
      assert.deepEqual([path, res.status, res.json], [path, expected, { error: "readonly" }]);
    }
    assert.equal((await call("GET", `${P}/echo`, { cookie: COOKIES.r })).json.canEdit, false);
    assert.deepEqual(handled, []);
  }, { routes });
});

test("only the session's readonly flag blocks writes: deviceReadonly users are unaffected", async () => {
  await withApp(async ({ call }) => {
    assert.equal((await call("PUT", `${P}/devices/1/thing`, { cookie: COOKIES.d, body: {} })).status, 200);
  }, { routes });
});

test("opt-in routes are exempt from the readonly 403, but CSRF and the session still apply", async () => {
  await withApp(async ({ call }) => {
    assert.equal((await call("PUT", `${P}/optin`, { cookie: COOKIES.r, body: {} })).status, 200);
    assert.equal((await call("PUT", `${P}/optin`, { body: {} })).status, 401);
    assert.equal((await call("PUT", `${P}/optin`, { cookie: COOKIES.r, body: {}, headers: { origin: "https://evil.test" } })).status, 403);
  }, { routes });
});

test("check 5 - admin_only: non-admins get 403 before visibility; readonly still wins on writes", async () => {
  await withApp(async ({ call }) => {
    assert.deepEqual([(await call("GET", `${P}/admin`, { cookie: COOKIES.w })).status], [403]);
    assert.deepEqual((await call("GET", `${P}/admin`, { cookie: COOKIES.w })).json, { error: "admin_only" });
    assert.equal((await call("GET", `${P}/admin`, { cookie: COOKIES.a })).status, 200);
    // Device 3 is invisible and device 99 does not exist: a non-admin learns nothing either way.
    for (const id of [3, 99]) {
      assert.equal((await call("PUT", `${P}/devices/${id}/admin-thing`, { cookie: COOKIES.w, body: {} })).json.error, "admin_only");
    }
    assert.equal((await call("PUT", `${P}/admin`, { cookie: COOKIES.ar, body: {} })).json.error, "readonly");
    assert.equal((await call("PUT", `${P}/devices/1/admin-thing`, { cookie: COOKIES.a, body: {} })).status, 200);
  }, { routes });
});

test("check 6 - ids: anything but a positive integer is 400 invalid_id, after readonly and before visibility", async () => {
  await withApp(async ({ call, user }) => {
    for (const bad of ["abc", "0", "-1", "01", "1.5", "1e3", "99999999999999999999"]) {
      const res = await call("GET", `${P}/devices/${bad}/thing`, { cookie: COOKIES.w });
      assert.deepEqual([bad, res.status, res.json], [bad, 400, { error: "invalid_id" }]);
    }
    assert.equal(user.calls.filter((c) => c.fn === "canSeeDevice").length, 0);
  }, { routes });
});

test("check 7 - visibility: an invisible and a nonexistent target are the same 404, for devices and geofences", async () => {
  await withApp(async ({ call }) => {
    const a = await call("GET", `${P}/devices/3/thing`, { cookie: COOKIES.w }); // exists, not visible
    const b = await call("GET", `${P}/devices/999/thing`, { cookie: COOKIES.w }); // does not exist
    assert.deepEqual([a.status, a.json], [404, { error: "not_found" }]);
    assert.deepEqual([b.status, b.json], [404, { error: "not_found" }]);
    assert.equal((await call("GET", `${P}/devices/1/thing`, { cookie: COOKIES.x })).status, 404);
    assert.equal((await call("PUT", `${P}/geofences/11`, { cookie: COOKIES.w, body: {} })).status, 404);
    assert.equal((await call("PUT", `${P}/geofences/10`, { cookie: COOKIES.w, body: {} })).json.geofence, 10);
  }, { routes });
});

test("check 8 - body: read only after visibility; bad JSON is 400, an oversized body 413", async () => {
  await withApp(async ({ call, base }) => {
    const bad = await call("PUT", `${P}/devices/1/thing`, { cookie: COOKIES.w, body: "{nope", headers: { "content-type": "application/json" } });
    assert.deepEqual([bad.status, bad.json], [400, { error: "invalid_body" }]);
    const hidden = await call("PUT", `${P}/devices/3/thing`, { cookie: COOKIES.w, body: "{nope" });
    assert.equal(hidden.status, 404, "an invisible target never gets as far as the body");
    const big = await call("PUT", `${P}/devices/1/thing`, { cookie: COOKIES.w, body: { pad: "x".repeat(9000) } });
    assert.deepEqual([big.status, big.json], [413, { error: "body_too_large" }]);
    const good = await call("PUT", `${P}/devices/1/thing`, { cookie: COOKIES.w, body: { a: 1 } });
    assert.deepEqual(good.json, { body: { a: 1 } });
    void base;
  }, { routes });
});

test("an unreachable Traccar is 503 traccar_unavailable; unexpected errors are 500 internal and never leak", async () => {
  await withApp(async ({ call, user, logs }) => {
    user.down = true;
    assert.deepEqual((await call("GET", `${P}/echo`, { cookie: COOKIES.w })).json, { error: "traccar_unavailable" });
    user.down = false;
    const boom = await call("GET", `${P}/boom`, { cookie: COOKIES.w });
    assert.deepEqual([boom.status, boom.json], [500, { error: "internal" }]);
    assert.ok(!JSON.stringify(boom.json).includes("secret"));
    assert.ok(logs.some((l) => l.level === "error" && l.event === "wait.request.failed"));
    const tea = await call("GET", `${P}/teapot`, { cookie: COOKIES.w });
    assert.deepEqual([tea.status, tea.json], [418, { error: "teapot" }]);
  }, { routes });
});

test("responses are JSON with no-store; query strings do not change routing", async () => {
  await withApp(async ({ call }) => {
    const res = await call("GET", `${P}/echo?x=1`, { cookie: COOKIES.w });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  }, { routes });
});

// --- late throws and degraded health ---

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DetectorStatus } from "../src/detector";

test("a throw after the response was sent destroys the socket and never crashes the service", async () => {
  const late: Route[] = [
    {
      method: "GET",
      pattern: /^\/late$/,
      handler: async (c) => {
        c.send(200, { ok: true });
        throw new Error("late failure");
      },
    },
    { method: "GET", pattern: /^\/ok$/, handler: async (c) => c.send(200, { ok: true }) },
  ];
  const rejections: unknown[] = [];
  const onRejection = (e: unknown) => void rejections.push(e);
  process.on("unhandledRejection", onRejection);
  try {
    await withApp(async ({ call, logs }) => {
      await call("GET", `${P}/late`, { cookie: COOKIES.w }).catch(() => {}); // the socket may be cut; either outcome is fine
      assert.equal((await call("GET", `${P}/ok`, { cookie: COOKIES.w })).status, 200, "still serving");
      assert.ok(logs.some((l) => l.level === "error" && l.event === "wait.request.failed"));
      await new Promise((r) => setImmediate(r));
    }, { routes: late });
  } finally {
    process.off("unhandledRejection", onRejection);
  }
  assert.deepEqual(rejections, []);
});

const status = (over: Partial<DetectorStatus> = {}): DetectorStatus => ({
  enabled: true,
  running: false,
  lastSuccessAt: "2026-10-28T14:59:00.000Z",
  lastErrorKind: null,
  lastErrorAt: null,
  nextRunAt: null,
  consecutiveFailures: 0,
  degraded: null,
  ...over,
});

test("health is 503 degraded when the enabled detector is stalled or in auth backoff, 200 again on recovery", async () => {
  let current = status();
  await withApp(async ({ call, logs }) => {
    assert.equal((await call("GET", `${P}/health`)).status, 200);
    current = status({ degraded: "stalled", consecutiveFailures: 7, lastErrorKind: "transient" });
    const res = await call("GET", `${P}/health`);
    assert.deepEqual([res.status, res.json.status, res.json.db, res.json.detector.degraded], [503, "degraded", "ok", "stalled"]);
    await call("GET", `${P}/health`);
    current = status({ degraded: "auth", lastErrorKind: "auth", consecutiveFailures: 1 });
    assert.equal((await call("GET", `${P}/health`)).json.detector.degraded, "auth");
    // Logged once per transition into degraded, not once per probe.
    assert.equal(logs.filter((l) => l.event === "wait.detector.stalled").length, 1);
    assert.equal(logs.find((l) => l.event === "wait.detector.stalled")!.level, "error");
    current = status();
    assert.equal((await call("GET", `${P}/health`)).status, 200);
    current = status({ degraded: "stalled" });
    await call("GET", `${P}/health`);
    assert.equal(logs.filter((l) => l.event === "wait.detector.stalled").length, 2);
  }, { detector: { status: () => current } });
});

test("a detector disabled for lack of a token is healthy by design", async () => {
  await withApp(async ({ call }) => {
    const res = await call("GET", `${P}/health`);
    assert.deepEqual([res.status, res.json.detector.enabled], [200, false]);
  }, { detector: { status: () => ({ ...status(), enabled: false, reason: "WAIT_TRACCAR_TOKEN is not set", degraded: null }) } });
});

test("the container HEALTHCHECK fails on a 503 (wget exits non-zero) and probes the exact health path", () => {
  let dir = __dirname;
  while (!existsSync(join(dir, "Dockerfile"))) dir = join(dir, "..");
  const docker = readFileSync(join(dir, "Dockerfile"), "utf8");
  assert.match(docker, /HEALTHCHECK[^\n]*\\\n\s*CMD wget -q -O \/dev\/null http:\/\/127\.0\.0\.1:3000\/wait-api\/health \|\| exit 1/);
});
