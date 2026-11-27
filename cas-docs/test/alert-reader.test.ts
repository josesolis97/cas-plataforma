import { test } from "node:test";
import assert from "node:assert/strict";
import { createAlertReader, AlertReaderError } from "../src/alert-reader";

interface Call {
  url: URL;
  init: RequestInit | undefined;
}

function fake(routes: (url: URL) => { status?: number; body?: unknown; raw?: string }) {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, init });
    const r = routes(url);
    return new Response(r.raw ?? JSON.stringify(r.body ?? []), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { f, calls };
}

const make = (f: typeof fetch, extra: object = {}) => createAlertReader({ fetch: f, traccarUrl: "http://t:8082", token: "tok-secret", ...extra });

test("listDevices sends GET /api/devices?all=true with the bearer header only", async () => {
  const { f, calls } = fake(() => ({ body: [] }));
  await make(f).listDevices();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url.pathname, "/api/devices");
  assert.equal(calls[0]!.url.searchParams.get("all"), "true");
  assert.equal(calls[0]!.init?.method, "GET");
  const h = calls[0]!.init?.headers as Record<string, string>;
  assert.equal(h.authorization, "Bearer tok-secret");
  assert.equal(h.cookie, undefined);
  assert.equal(calls[0]!.init?.redirect, "error");
  assert.ok(!calls[0]!.url.href.includes("tok-secret"));
});

test("listDevices maps id, name, positionId and the alertEmails attribute", async () => {
  const { f } = fake(() => ({
    body: [
      { id: 1, name: "Truck", positionId: 10, attributes: { alertEmails: "a@x.com, b@y.com" } },
      { id: 2, name: "NoPos", positionId: 0, attributes: {} },
      { id: 3, name: "Odd", positionId: null, attributes: { alertEmails: 42 } },
      { id: 4, name: "NoAttrs" },
      { name: "no id" },
      "junk",
    ],
  }));
  assert.deepEqual(await make(f).listDevices(), [
    { id: 1, name: "Truck", positionId: 10, alertEmails: "a@x.com, b@y.com" },
    { id: 2, name: "NoPos", positionId: null, alertEmails: null },
    { id: 3, name: "Odd", positionId: null, alertEmails: null },
    { id: 4, name: "NoAttrs", positionId: null, alertEmails: null },
  ]);
});

test("positions reads GET /api/positions?id= in chunks of 50 and keeps order", async () => {
  const ids = Array.from({ length: 120 }, (_, i) => i + 1);
  const { f, calls } = fake((url) => ({
    body: url.searchParams.getAll("id").map((id) => ({ id: Number(id), deviceId: Number(id) + 1000, fixTime: "2026-01-01T00:00:00.000Z", serverTime: "2026-01-01T00:00:05.000Z", attributes: { temp1: 5 } })),
  }));
  const out = await make(f).positions(ids);
  assert.deepEqual(calls.map((c) => c.url.searchParams.getAll("id").length), [50, 50, 20]);
  for (const c of calls) {
    assert.equal(c.url.pathname, "/api/positions");
    assert.equal(c.init?.method, "GET");
  }
  assert.equal(out.length, 120);
  assert.deepEqual(out[0], { id: 1, deviceId: 1001, fixTime: Date.parse("2026-01-01T00:00:00.000Z"), serverTime: Date.parse("2026-01-01T00:00:05.000Z"), attributes: { temp1: 5 } });
});

test("positions with no ids makes no request; malformed rows are skipped", async () => {
  const { f, calls } = fake(() => ({ body: [{ id: 1, deviceId: 2, fixTime: "nope" }, { id: 3, deviceId: 4, fixTime: "2026-01-01T00:00:00Z" }, null] }));
  const r = make(f);
  assert.deepEqual(await r.positions([]), []);
  assert.equal(calls.length, 0);
  const out = await r.positions([1, 3]);
  assert.deepEqual(out.map((p) => p.id), [3]);
  assert.deepEqual(out[0]!.attributes, {});
  assert.equal(out[0]!.serverTime, null);
});

test("every request is a GET: a non-GET method never reaches fetch", async () => {
  const methods: string[] = [];
  const { f } = fake(() => ({ body: [] }));
  const spy = ((u: string | URL | Request, i?: RequestInit) => {
    methods.push(i?.method ?? "GET");
    return f(u, i);
  }) as typeof fetch;
  const r = make(spy);
  await r.listDevices();
  await r.positions([1]);
  assert.deepEqual(methods, ["GET", "GET"]);
});

test("errors are classified and never carry the token, query or body", async () => {
  const cases: [number, string][] = [[401, "auth"], [403, "auth"], [500, "transient"], [429, "transient"], [400, "protocol"]];
  for (const [status, kind] of cases) {
    const { f } = fake(() => ({ status, raw: "body tok-secret" }));
    await assert.rejects(make(f).listDevices(), (e: unknown) => {
      assert.ok(e instanceof AlertReaderError);
      assert.equal(e.kind, kind);
      assert.equal(e.status, status);
      assert.doesNotMatch(e.message, /tok-secret|all=true/);
      return true;
    });
  }
  const net = (async () => {
    throw new TypeError("fetch failed tok-secret");
  }) as typeof fetch;
  await assert.rejects(make(net).positions([1]), (e: unknown) => e instanceof AlertReaderError && e.kind === "transient" && !/tok-secret/.test(e.message));
  const { f: bad } = fake(() => ({ raw: "not json" }));
  await assert.rejects(make(bad).listDevices(), (e: unknown) => e instanceof AlertReaderError && e.kind === "protocol");
  const { f: obj } = fake(() => ({ body: { a: 1 } }));
  await assert.rejects(make(obj).listDevices(), (e: unknown) => e instanceof AlertReaderError && e.kind === "protocol");
});

test("an invalid token is rejected at construction without echoing it", () => {
  const { f } = fake(() => ({}));
  for (const token of ["", "has space", "bad\nline"]) {
    assert.throws(() => createAlertReader({ fetch: f, traccarUrl: "http://t", token }), (e: unknown) => e instanceof Error && !e.message.includes("space") && !e.message.includes("line"));
  }
});

test("an aborted caller signal surfaces as kind aborted", async () => {
  const ac = new AbortController();
  const f = (async (_u: unknown, init?: RequestInit) => {
    ac.abort();
    throw init?.signal?.reason ?? new Error("x");
  }) as typeof fetch;
  await assert.rejects(make(f, { signal: ac.signal }).listDevices(), (e: unknown) => e instanceof AlertReaderError && e.kind === "aborted");
});

test("a pre-aborted caller signal gives kind aborted, not transient", async () => {
  const ac = new AbortController();
  ac.abort();
  const f = (async (_u: unknown, init?: RequestInit) => {
    if (init?.signal?.aborted) throw init.signal.reason;
    return new Response("[]");
  }) as typeof fetch;
  await assert.rejects(make(f, { signal: ac.signal }).listDevices(), (e: unknown) => e instanceof AlertReaderError && e.kind === "aborted");
  await assert.rejects(make(f, { signal: ac.signal }).positions([1]), (e: unknown) => e instanceof AlertReaderError && e.kind === "aborted");
});

test("a request timeout gives kind transient, not aborted", async () => {
  const f = (async (_u: unknown, init?: RequestInit) =>
    new Promise<Response>((_res, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal!.reason)))) as typeof fetch;
  const ac = new AbortController(); // a live caller signal that never fires
  for (const extra of [{}, { signal: ac.signal }]) {
    await assert.rejects(make(f, { timeoutMs: 20, ...extra }).listDevices(), (e: unknown) => e instanceof AlertReaderError && e.kind === "transient");
  }
});

test("chunk boundary: 50 ids make one request, 51 make two", async () => {
  const count = async (n: number) => {
    const { f, calls } = fake(() => ({ body: [] }));
    await make(f).positions(Array.from({ length: n }, (_, i) => i + 1));
    return calls.map((c) => c.url.searchParams.getAll("id").length);
  };
  assert.deepEqual(await count(50), [50]);
  assert.deepEqual(await count(51), [50, 1]);
  assert.deepEqual(await count(100), [50, 50]);
});

test("positionsRange sends GET /api/positions?deviceId&from&to with the bearer header and returns fold-ready positions", async () => {
  const from = "2026-10-28T10:00:00.000Z";
  const to = "2026-10-28T16:00:00.000Z";
  const { f, calls } = fake(() => ({
    body: [
      { id: 1, deviceId: 7, fixTime: "2026-10-28T10:01:00.000Z", latitude: -34.6, longitude: -58.4, attributes: { temp1: 5 } },
      { id: 2, deviceId: 7, fixTime: "2026-10-28T10:02:00.000Z" },
      { id: "x", fixTime: "2026-10-28T10:03:00.000Z" },
      { id: 4 },
      null,
    ],
  }));

  const out = await make(f).positionsRange(7, from, to);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url.pathname, "/api/positions");
  assert.equal(calls[0]!.url.searchParams.get("deviceId"), "7");
  assert.equal(calls[0]!.url.searchParams.get("from"), from);
  assert.equal(calls[0]!.url.searchParams.get("to"), to);
  assert.equal(calls[0]!.init?.method, "GET");
  assert.equal((calls[0]!.init?.headers as Record<string, string>).authorization, "Bearer tok-secret");
  assert.ok(!calls[0]!.url.href.includes("tok-secret"));
  assert.deepEqual(out.map((p) => p.id), [1, 2]);
  assert.equal(out[0]!.latitude, -34.6);
  assert.equal(out[0]!.longitude, -58.4);
  assert.deepEqual(out[0]!.attributes, { temp1: 5 });
});

test("positionsRange classifies errors like the other reads and never leaks the token or query", async () => {
  const cases: [number, string][] = [[401, "auth"], [403, "auth"], [500, "transient"], [400, "protocol"]];
  for (const [status, kind] of cases) {
    const { f } = fake(() => ({ status, raw: "body tok-secret" }));
    await assert.rejects(make(f).positionsRange(7, "2026-10-28T10:00:00.000Z", "2026-10-28T11:00:00.000Z"), (e: unknown) => {
      assert.ok(e instanceof AlertReaderError);
      assert.equal(e.kind, kind);
      assert.equal(e.path, "/api/positions");
      assert.doesNotMatch(e.message, /tok-secret|deviceId|from=/);
      return true;
    });
  }
  const { f: obj } = fake(() => ({ body: { a: 1 } }));
  await assert.rejects(make(obj).positionsRange(7, "a", "b"), (e: unknown) => e instanceof AlertReaderError && e.kind === "protocol");
});

test("positionsRange honours the request timeout as kind transient", async () => {
  const f = (async (_u: unknown, init?: RequestInit) =>
    new Promise<Response>((_res, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal!.reason)))) as typeof fetch;
  await assert.rejects(make(f, { timeoutMs: 20 }).positionsRange(7, "a", "b"), (e: unknown) => e instanceof AlertReaderError && e.kind === "transient");
});
