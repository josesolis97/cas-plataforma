import { test } from "node:test";
import assert from "node:assert/strict";
import { TraccarError, createTraccarReader, getOnly } from "../src/traccar";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const reader = (handler: (url: URL) => Response) => {
  const urls: URL[] = [];
  const fake = (async (u: string | URL) => {
    const url = new URL(String(u));
    urls.push(url);
    return handler(url);
  }) as typeof fetch;
  return { urls, t: createTraccarReader({ fetch: fake, traccarUrl: "http://traccar.test", token: "tok" }) };
};

const withDevice = (positions: unknown) => (url: URL): Response =>
  url.pathname === "/api/devices" ? json([{ id: Number(url.searchParams.get("id")), attributes: {} }]) : json(positions);

const FROM = new Date("2026-03-10T03:00:00Z");
const TO = new Date("2026-03-11T03:00:00Z");

test("listDevices returns ids", async () => {
  const { t } = reader(() => json([{ id: 1, name: "A" }, { id: 2, name: "B" }, { name: "bad" }]));
  assert.deepEqual(await t.listDevices(), [1, 2]);
});

test("summary sends one explicit range with daily=false and converts meters to km", async () => {
  const { t, urls } = reader(() => json([{ deviceId: 1, distance: 12_345.6 }, { deviceId: 2, distance: -50 }]));
  const out = await t.summary([1, 2], FROM, TO);
  assert.equal(urls.length, 1);
  assert.equal(urls[0]!.pathname, "/api/reports/summary");
  assert.deepEqual(urls[0]!.searchParams.getAll("deviceId"), ["1", "2"]);
  assert.equal(urls[0]!.searchParams.get("daily"), "false");
  assert.equal(urls[0]!.searchParams.get("from"), FROM.toISOString());
  assert.equal(urls[0]!.searchParams.get("to"), TO.toISOString());
  assert.ok(Math.abs(out.get(1)! - 12.3456) < 1e-9);
  assert.ok(Math.abs(out.get(2)! + 0.05) < 1e-9); // clamping is the store's job
});

test("summary chunks device ids by 50", async () => {
  const ids = Array.from({ length: 120 }, (_, i) => i + 1);
  const { t, urls } = reader(() => json([]));
  await t.summary(ids, FROM, TO);
  assert.deepEqual(urls.map((u) => u.searchParams.getAll("deviceId").length), [50, 50, 20]);
});

test("summary with no devices makes no request", async () => {
  const { t, urls } = reader(() => json([]));
  assert.equal((await t.summary([], FROM, TO)).size, 0);
  assert.equal(urls.length, 0);
});

test("latestPosition maps odometer first (device) then totalDistance (gps), meters to km", async () => {
  let r = reader(withDevice([{ id: 9, attributes: { odometer: 150_000, totalDistance: 1 } }]));
  assert.deepEqual(await r.t.latestPosition(1), { km: 150, source: "device", positionId: 9, positionAt: null });
  assert.equal(r.urls[0]!.searchParams.get("deviceId"), "1");
  r = reader(() => json([{ id: 10, attributes: { totalDistance: 2_500 } }]));
  assert.deepEqual(await r.t.latestPosition(1), { km: 2.5, source: "gps", positionId: 10, positionAt: null });
});

test("latestPosition is null when the device has no position or no distance", async () => {
  assert.equal(await reader(() => json([])).t.latestPosition(1), null);
  assert.equal(await reader(() => json([{ id: 1, attributes: {} }])).t.latestPosition(1), null);
});

test("non-2xx or malformed payloads throw", async () => {
  await assert.rejects(reader(() => json({}, 500)).t.listDevices());
  await assert.rejects(reader(() => json({ not: "array" })).t.listDevices());
  await assert.rejects(reader(() => json({ not: "array" })).t.summary([1], FROM, TO));
});

test("summaryFor returns an entry for EVERY requested id; absent ones are missing with 0 km", async () => {
  const { t } = reader(() => json([{ deviceId: 1, distance: 2000 }]));
  const out = await t.summaryFor([1, 2, 3], FROM, TO);
  assert.deepEqual([...out.entries()], [
    [1, { km: 2, source: "summary" }],
    [2, { km: 0, source: "missing" }],
    [3, { km: 0, source: "missing" }],
  ]);
});

test("summary throws with no partial result when a later chunk fails", async () => {
  const ids = Array.from({ length: 120 }, (_, i) => i + 1);
  let n = 0;
  const { t } = reader(() => (++n === 2 ? json({}, 503) : json([{ deviceId: 1, distance: 1000 }])));
  await assert.rejects(t.summary(ids, FROM, TO), (e: unknown) => e instanceof TraccarError && e.kind === "transient");
  n = 0;
  await assert.rejects(t.summaryFor(ids, FROM, TO), TraccarError);
});

const kindOf = async (p: Promise<unknown>): Promise<TraccarError> => {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof TraccarError, String(e));
    return e;
  }
  throw new Error("expected a rejection");
};

test("HTTP statuses map to error kinds", async () => {
  for (const [status, kind] of [[500, "transient"], [503, "transient"], [408, "transient"], [429, "transient"], [401, "auth"], [403, "auth"], [404, "protocol"], [400, "protocol"]] as const) {
    const e = await kindOf(reader(() => json({}, status)).t.listDevices());
    assert.equal(e.kind, kind, String(status));
    assert.equal(e.status, status);
    assert.equal(e.path, "/api/devices");
  }
});

test("a 400 SecurityException (device not shared with the technical user) is access_denied, other 400s stay protocol", async () => {
  const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain" } });
  const denied = await kindOf(reader(() => text("java.lang.SecurityException: Device access denied", 400)).t.latestPosition(7));
  assert.equal(denied.kind, "access_denied");
  assert.equal(denied.status, 400);
  assert.equal(denied.path, "/api/positions");
  assert.equal((await kindOf(reader(() => text("bad request", 400)).t.listDevices())).kind, "protocol");
  assert.equal((await kindOf(reader(() => text("java.lang.SecurityException: nope", 403)).t.listDevices())).kind, "auth");
});

test("network failures, timeouts and aborts are transient and keep the cause", async () => {
  const mk = (err: unknown) =>
    createTraccarReader({ fetch: (async () => { throw err; }) as unknown as typeof fetch, traccarUrl: "http://t.test", token: "tok" });
  const net = new TypeError("fetch failed");
  const e1 = await kindOf(mk(net).listDevices());
  assert.equal(e1.kind, "transient");
  assert.equal(e1.cause, net);
  assert.equal((await kindOf(mk(new DOMException("t", "TimeoutError")).listDevices())).kind, "transient");
  assert.equal((await kindOf(mk(new DOMException("a", "AbortError")).listDevices())).kind, "transient");
});

test("a redirect is a protocol error, not a retryable network blip", async () => {
  const f = (async () => { throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") }); }) as unknown as typeof fetch;
  const t = createTraccarReader({ fetch: f, traccarUrl: "http://t.test", token: "tok" });
  assert.equal((await kindOf(t.listDevices())).kind, "protocol");
});

test("invalid JSON and wrong shapes are protocol errors", async () => {
  const bad = createTraccarReader({
    fetch: (async () => new Response("<html>", { status: 200 })) as typeof fetch,
    traccarUrl: "http://t.test",
    token: "tok",
  });
  const e = await kindOf(bad.listDevices());
  assert.equal(e.kind, "protocol");
  assert.ok(e.cause instanceof SyntaxError);
  assert.equal((await kindOf(reader(() => json({ x: 1 })).t.listDevices())).kind, "protocol");
});

test("the token must be non-empty and free of whitespace and control characters", () => {
  for (const token of ["", " ", "a b", "ab\n", "a\r\nX-Evil: 1", "\tabc"]) {
    assert.throws(() => createTraccarReader({ fetch, traccarUrl: "http://t.test", token }), /token/i, JSON.stringify(token));
  }
});

test("every request refuses redirects and carries a signal; the timeout is configurable", async () => {
  const seen: RequestInit[] = [];
  const f = (async (_u: string | URL, init?: RequestInit) => {
    seen.push(init!);
    return json([]);
  }) as typeof fetch;
  const t = createTraccarReader({ fetch: f, traccarUrl: "http://t.test", token: "tok", timeoutMs: 1234 });
  await t.listDevices();
  assert.equal(seen[0]!.redirect, "error");
  assert.ok(seen[0]!.signal instanceof AbortSignal);
});

test("a configured timeout aborts a hanging request as a transient error", async () => {
  const hang = ((_u: string | URL, init?: RequestInit) =>
    new Promise((_res, rej) => init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason)))) as unknown as typeof fetch;
  const t = createTraccarReader({ fetch: hang, traccarUrl: "http://t.test", token: "tok", timeoutMs: 20 });
  assert.equal((await kindOf(t.listDevices())).kind, "transient");
});

test("a caller AbortSignal is combined with the timeout", async () => {
  const ctl = new AbortController();
  const hang = ((_u: string | URL, init?: RequestInit) =>
    new Promise((_res, rej) => init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason)))) as unknown as typeof fetch;
  const t = createTraccarReader({ fetch: hang, traccarUrl: "http://t.test", token: "tok", timeoutMs: 60_000, signal: ctl.signal });
  const p = kindOf(t.listDevices());
  ctl.abort();
  assert.equal((await p).kind, "aborted");
});

test("getOnly refuses any method other than GET", async () => {
  const guarded = getOnly((async () => json([])) as typeof fetch);
  await guarded("http://t.test/x", { method: "GET" });
  await guarded("http://t.test/x");
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "get"]) {
    await assert.rejects(async () => guarded("http://t.test/x", { method }), /GET/, method);
  }
});

test("a caller abort (shutdown) is reported as aborted, not transient", async () => {
  const ctl = new AbortController();
  const hang = ((_u: string | URL, init?: RequestInit) =>
    new Promise((_res, rej) => init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason)))) as unknown as typeof fetch;
  const t = createTraccarReader({ fetch: hang, traccarUrl: "http://t.test", token: "tok", timeoutMs: 60_000, signal: ctl.signal });
  const p = kindOf(t.listDevices());
  ctl.abort();
  assert.equal((await p).kind, "aborted");
});

test("summary sleeps between chunks (not before the first) and stops when the caller aborts", async () => {
  const sleeps: number[] = [];
  const ac = new AbortController();
  const fake = (async () => json([])) as typeof fetch;
  const t = createTraccarReader({
    fetch: fake,
    traccarUrl: "http://traccar.test",
    token: "tok",
    chunkGapMs: 123,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    signal: ac.signal,
  });
  await t.summary(Array.from({ length: 120 }, (_, i) => i + 1), FROM, TO);
  assert.deepEqual(sleeps, [123, 123]);

  const aborting = createTraccarReader({
    fetch: fake,
    traccarUrl: "http://traccar.test",
    token: "tok",
    sleep: async () => ac.abort(),
    signal: ac.signal,
  });
  await assert.rejects(
    aborting.summary(Array.from({ length: 120 }, (_, i) => i + 1), FROM, TO),
    (e: unknown) => e instanceof TraccarError && e.kind === "aborted",
  );
});

test("latestPosition exposes the fix time of the position", async () => {
  const r = reader(withDevice([{ id: 9, fixTime: "2026-03-10T12:00:00.000+00:00", attributes: { odometer: 1000 } }]));
  assert.equal((await r.t.latestPosition(1))!.positionAt, "2026-03-10T12:00:00.000Z");
  const bad = reader(withDevice([{ id: 9, fixTime: "nonsense", attributes: { odometer: 1000 } }]));
  assert.equal((await bad.t.latestPosition(1))!.positionAt, null);
});

test("an abort or timeout while reading a 400 body is not mistaken for a protocol error", async () => {
  const failing = (err: Error) =>
    new Response(new ReadableStream({ start: (c) => c.error(err) }), { status: 400, headers: { "content-type": "text/plain" } });
  const timeout = new DOMException("timed out", "TimeoutError");
  assert.equal((await kindOf(reader(() => failing(timeout)).t.listDevices())).kind, "transient");

  const ctl = new AbortController();
  const t = createTraccarReader({
    fetch: (async () => { ctl.abort(); return failing(new DOMException("aborted", "AbortError")); }) as unknown as typeof fetch,
    traccarUrl: "http://t.test",
    token: "tok",
    signal: ctl.signal,
  });
  assert.equal((await kindOf(t.listDevices())).kind, "aborted");
});

// latestPosition + report.ignoreOdometer: routes /api/positions and /api/devices?id= to separate fixtures.
const odoReader = (opts: { attributes?: Record<string, unknown>; devices?: () => Response; now?: () => number; ttl?: number }) => {
  const urls: URL[] = [];
  const fake = (async (u: string | URL) => {
    const url = new URL(String(u));
    urls.push(url);
    if (url.pathname === "/api/devices") return opts.devices ? opts.devices() : json([{ id: Number(url.searchParams.get("id")), attributes: opts.attributes ?? {} }]);
    return json([{ id: 9, attributes: { odometer: 150_000, totalDistance: 2_500 } }]);
  }) as typeof fetch;
  const t = createTraccarReader({ fetch: fake, traccarUrl: "http://traccar.test", token: "tok", now: opts.now, ignoreOdometerTtlMs: opts.ttl });
  return { urls, t, deviceCalls: () => urls.filter((u) => u.pathname === "/api/devices") };
};

test("latestPosition ignores odometer for a device with report.ignoreOdometer true (boolean or \"true\")", async () => {
  for (const flag of [true, "true"]) {
    const r = odoReader({ attributes: { "report.ignoreOdometer": flag } });
    assert.deepEqual(await r.t.latestPosition(1), { km: 2.5, source: "gps", positionId: 9, positionAt: null });
    assert.equal(r.deviceCalls()[0]!.searchParams.get("id"), "1");
  }
});

test("latestPosition keeps preferring the odometer without the attribute or with it false", async () => {
  for (const attributes of [{}, { "report.ignoreOdometer": false }, { "report.ignoreOdometer": "false" }]) {
    const r = odoReader({ attributes });
    assert.deepEqual(await r.t.latestPosition(1), { km: 150, source: "device", positionId: 9, positionAt: null });
  }
});

test("report.ignoreOdometer is cached per device for the TTL, then read again", async () => {
  let now = 1_000;
  const r = odoReader({ attributes: { "report.ignoreOdometer": true }, now: () => now, ttl: 60_000 });
  await r.t.latestPosition(1);
  now += 59_000;
  await r.t.latestPosition(1);
  assert.equal(r.deviceCalls().length, 1);
  now += 2_000;
  await r.t.latestPosition(1);
  assert.equal(r.deviceCalls().length, 2);
  await r.t.latestPosition(2);
  assert.equal(r.deviceCalls().length, 3);
});

test("a failed device read is not cached and propagates its TraccarError kind", async () => {
  let fail = true;
  const r = odoReader({ devices: () => (fail ? new Response("x", { status: 503 }) : json([{ id: 1, attributes: { "report.ignoreOdometer": true } }])) });
  assert.equal((await kindOf(r.t.latestPosition(1))).kind, "transient");
  fail = false;
  assert.equal((await r.t.latestPosition(1))!.source, "gps");
});

test("the device is only read when the position carries an odometer", async () => {
  const urls: string[] = [];
  const fake = (async (u: string | URL) => {
    urls.push(new URL(String(u)).pathname);
    return json([{ id: 9, attributes: { totalDistance: 2_500 } }]);
  }) as typeof fetch;
  const t = createTraccarReader({ fetch: fake, traccarUrl: "http://traccar.test", token: "tok" });
  assert.equal((await t.latestPosition(1))!.source, "gps");
  assert.deepEqual(urls, ["/api/positions"]);
});

test("a device missing from /api/devices is a protocol error and is not cached", async () => {
  for (const body of [[], [{ id: 2, attributes: { "report.ignoreOdometer": true } }]]) {
    let list: unknown[] = body;
    const r = odoReader({ devices: () => json(list) });
    assert.equal((await kindOf(r.t.latestPosition(1))).kind, "protocol");
    list = [{ id: 1, attributes: { "report.ignoreOdometer": true } }];
    assert.equal((await r.t.latestPosition(1))!.source, "gps");
    assert.equal(r.deviceCalls().length, 2);
  }
});

test("an expired flag is served stale when the refresh fails, and retried on the next read", async () => {
  let now = 0;
  let fail = false;
  const r = odoReader({
    devices: () => (fail ? new Response("x", { status: 503 }) : json([{ id: 1, attributes: { "report.ignoreOdometer": true } }])),
    now: () => now,
    ttl: 1_000,
  });
  assert.equal((await r.t.latestPosition(1))!.source, "gps");
  now = 5_000;
  fail = true;
  assert.equal((await r.t.latestPosition(1))!.source, "gps");
  assert.equal((await r.t.latestPosition(1))!.source, "gps");
  assert.equal(r.deviceCalls().length, 3); // the failure was not cached: every read retries
  fail = false;
  assert.equal((await r.t.latestPosition(1))!.source, "gps");
});

test("with no prior flag a failing device read propagates, including access_denied", async () => {
  const denied = odoReader({ devices: () => new Response("java.lang.SecurityException: Device access denied", { status: 400 }) });
  assert.equal((await kindOf(denied.t.latestPosition(1))).kind, "access_denied");
  const down = odoReader({ devices: () => new Response("x", { status: 503 }) });
  assert.equal((await kindOf(down.t.latestPosition(1))).kind, "transient");
});

test("concurrent reads on a cold cache issue a single devices request", async () => {
  const r = odoReader({ attributes: { "report.ignoreOdometer": true } });
  const out = await Promise.all([r.t.latestPosition(1), r.t.latestPosition(1), r.t.latestPosition(1)]);
  assert.deepEqual(out.map((p) => p!.source), ["gps", "gps", "gps"]);
  assert.equal(r.deviceCalls().length, 1);
});
