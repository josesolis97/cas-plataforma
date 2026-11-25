import { test } from "node:test";
import assert from "node:assert/strict";
import { PositionsError, WINDOW_MS, createPositionsReader } from "../src/positions";
import { finishAccumulator, foldWindow, initAccumulator, type PositionInput } from "../src/tripsnapshot";

const H = 3_600_000;
const T0 = Date.parse("2026-01-10T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Call = { url: URL; init?: RequestInit };

function setup(handler: (c: Call, n: number) => Promise<Response> | Response, extra: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const c = { url: new URL(String(input)), init };
    calls.push(c);
    return handler(c, calls.length - 1);
  }) as typeof fetch;
  const reader = createPositionsReader({ fetch: fetchFn, traccarUrl: "http://traccar.test", ...extra });
  return { calls, reader };
}

const collect = (r: ReturnType<typeof setup>["reader"], to = T0 + 13 * H) =>
  r.readTrip<number[]>("JSESSIONID=abc", 7, iso(T0), iso(to), [], (acc, w) => [...acc, ...w.map((p) => p.id)]);

test("issues GET /api/positions with the user's cookie, one request per 6 h window", async () => {
  const { calls, reader } = setup(() => json([]));
  await collect(reader);
  assert.equal(calls.length, 3);
  for (const [i, c] of calls.entries()) {
    assert.equal(c.url.pathname, "/api/positions");
    assert.equal(c.url.searchParams.get("deviceId"), "7");
    assert.equal(c.url.searchParams.get("from"), iso(T0 + i * WINDOW_MS));
    assert.equal(c.url.searchParams.get("to"), iso(Math.min(T0 + (i + 1) * WINDOW_MS, T0 + 13 * H)));
    assert.equal(c.init?.method, "GET");
    assert.equal((c.init?.headers as Record<string, string>).cookie, "JSESSIONID=abc");
  }
});

test("a trip shorter than one window is a single request", async () => {
  const { calls, reader } = setup(() => json([]));
  await collect(reader, T0 + H);
  assert.equal(calls.length, 1);
});

test("windows resolving out of order are still folded in ascending time order", async () => {
  const resolvers: ((r: Response) => void)[] = [];
  const { calls, reader } = setup(() => new Promise<Response>((res) => resolvers.push(res)));
  const p = collect(reader, T0 + 18 * H);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 3);
  resolvers[2]!(json([{ id: 3, fixTime: iso(T0 + 13 * H) }]));
  resolvers[0]!(json([{ id: 1, fixTime: iso(T0 + H) }]));
  resolvers[1]!(json([{ id: 2, fixTime: iso(T0 + 7 * H) }]));
  assert.deepEqual(await p, [1, 2, 3]);
});

test("fetches at most 3 windows ahead", async () => {
  let inFlight = 0;
  let peak = 0;
  const { reader } = setup(async () => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((r) => setImmediate(r));
    inFlight--;
    return json([]);
  });
  await collect(reader, T0 + 7 * 24 * H);
  assert.equal(peak, 3);
});

test("more than 7 days is trip_too_long and nothing is requested", async () => {
  const { calls, reader } = setup(() => json([]));
  await assert.rejects(collect(reader, T0 + 7 * 24 * H + 1), (e) => e instanceof PositionsError && e.kind === "trip_too_long");
  assert.equal(calls.length, 0);
});

test("exactly 7 days is allowed (28 windows)", async () => {
  const { calls, reader } = setup(() => json([]));
  await collect(reader, T0 + 7 * 24 * H);
  assert.equal(calls.length, 28);
});

for (const [status, kind] of [[401, "unauthorized"], [403, "not_found"], [404, "not_found"], [500, "unavailable"], [502, "unavailable"]] as const) {
  test(`Traccar ${status} becomes ${kind} and nothing partial is returned`, async () => {
    const { reader } = setup((_c, n) => (n === 1 ? json({}, status) : json([{ id: n, fixTime: iso(T0) }])));
    await assert.rejects(collect(reader), (e) => e instanceof PositionsError && e.kind === kind);
  });
}

test("a network failure or an unreadable body is unavailable", async () => {
  await assert.rejects(collect(setup(() => { throw new Error("ECONNREFUSED"); }).reader), (e) => e instanceof PositionsError && e.kind === "unavailable");
  await assert.rejects(collect(setup(() => new Response("<html>")).reader), (e) => e instanceof PositionsError && e.kind === "unavailable");
  await assert.rejects(collect(setup(() => json({ not: "an array" })).reader), (e) => e instanceof PositionsError && e.kind === "unavailable");
});

test("a window that times out (aborted signal) is unavailable and requests the 20 s limit", async () => {
  const asked: number[] = [];
  const { reader } = setup(
    (c) =>
      new Promise<Response>((_res, rej) => {
        const sig = c.init?.signal;
        if (sig?.aborted) rej(new Error("aborted"));
        else sig?.addEventListener("abort", () => rej(new Error("aborted")));
      }),
    { makeSignal: (ms: number) => { asked.push(ms); return AbortSignal.abort(); } },
  );
  await assert.rejects(collect(reader, T0 + H), (e) => e instanceof PositionsError && e.kind === "unavailable");
  assert.deepEqual(asked, [20_000]);
});

test("the 90 s total budget caps later windows and exhaustion fails without partial data", async () => {
  let clock = 0;
  const asked: number[] = [];
  const { calls, reader } = setup(
    () => { clock += 40_000; return json([]); },
    { now: () => clock, makeSignal: (ms: number) => { asked.push(ms); return new AbortController().signal; }, concurrency: 1 },
  );
  await assert.rejects(collect(reader, T0 + 7 * 24 * H), (e) => e instanceof PositionsError && e.kind === "unavailable" && /budget/.test(e.message));
  assert.deepEqual(asked, [20_000, 20_000, 10_000]);
  assert.equal(calls.length, 3);
});

test("positions are folded per window, never accumulated by the reader", async () => {
  const sizes: number[] = [];
  const { reader } = setup((_c, n) => json([{ id: n * 2, fixTime: iso(T0) }, { id: n * 2 + 1, fixTime: iso(T0) }]));
  await reader.readTrip<number>("c", 1, iso(T0), iso(T0 + 13 * H), 0, (acc, w: readonly PositionInput[]) => { sizes.push(w.length); return acc + 1; });
  assert.deepEqual(sizes, [2, 2, 2]);
});

for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
  test(`device id ${bad} is unavailable and nothing is requested`, async () => {
    const { calls, reader } = setup(() => json([]));
    await assert.rejects(
      reader.readTrip<number[]>("JSESSIONID=abc", bad, iso(T0), iso(T0 + H), [], (acc) => acc),
      (e) => e instanceof PositionsError && e.kind === "unavailable",
    );
    assert.equal(calls.length, 0);
  });
}

test("a fix on a window boundary returned by both windows is counted once through the real fold", async () => {
  const boundary = T0 + WINDOW_MS;
  const pos = (id: number, ms: number, dist: number) => ({ id, fixTime: iso(ms), attributes: { temp1: 5, totalDistance: dist } });
  const { reader } = setup((c) => {
    const from = Date.parse(c.url.searchParams.get("from")!);
    return from === T0
      ? json([pos(1, T0 + H, 0), pos(2, boundary, 1000)])
      : json([pos(2, boundary, 1000), pos(3, boundary + H, 2000)]);
  });
  const end = T0 + 8 * H;
  const acc = await reader.readTrip("JSESSIONID=abc", 7, iso(T0), iso(end), initAccumulator(iso(T0), iso(end)), foldWindow);
  assert.equal(acc.positions, 3);
  assert.equal(acc.count, 3);
  const { summary } = finishAccumulator(acc);
  assert.equal(summary.km, 2);
});

test("when a window fails, in-flight later windows are aborted", async () => {
  const signals: AbortSignal[] = [];
  const { reader } = setup((c, n) => {
    signals.push(c.init!.signal!);
    if (n === 0) return json({}, 500);
    return new Promise<Response>(() => undefined);
  });
  await assert.rejects(collect(reader, T0 + 18 * H), (e) => e instanceof PositionsError && e.kind === "unavailable");
  assert.equal(signals.length, 3);
  assert.ok(signals[1]!.aborted && signals[2]!.aborted);
});

test("an earlier window's error wins over a later window's failure", async () => {
  const resolvers: ((r: Response) => void)[] = [];
  const { reader } = setup(() => new Promise<Response>((res) => resolvers.push(res)));
  const p = collect(reader, T0 + 18 * H);
  await new Promise((r) => setImmediate(r));
  resolvers[2]!(json({}, 500));
  await new Promise((r) => setImmediate(r));
  resolvers[0]!(json({}, 401));
  await assert.rejects(p, (e) => e instanceof PositionsError && e.kind === "unauthorized");
});

test("an external abort signal cancels the in-flight windows and rejects as aborted", async () => {
  const signals: AbortSignal[] = [];
  const { reader } = setup((c) => {
    signals.push(c.init!.signal!);
    return new Promise<Response>((_, reject) => c.init!.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  });
  const ctrl = new AbortController();
  const p = reader.readTrip<number[]>("JSESSIONID=abc", 7, iso(T0), iso(T0 + 13 * H), [], (acc) => acc, ctrl.signal);
  await new Promise((r) => setImmediate(r));
  assert.equal(signals.length, 3);
  ctrl.abort();
  await assert.rejects(p, (e) => e instanceof PositionsError && e.kind === "aborted");
  assert.ok(signals.every((s) => s.aborted));
});

test("an already-aborted signal requests nothing", async () => {
  const { calls, reader } = setup(() => json([]));
  await assert.rejects(
    reader.readTrip<number[]>("JSESSIONID=abc", 7, iso(T0), iso(T0 + H), [], (acc) => acc, AbortSignal.abort()),
    (e) => e instanceof PositionsError && e.kind === "aborted",
  );
  assert.equal(calls.length, 0);
});

test("an abort between windows stops before the next fold", async () => {
  const ctrl = new AbortController();
  const folded: number[] = [];
  const { calls, reader } = setup(() => json([]), { concurrency: 1 });
  await assert.rejects(
    reader.readTrip<number>("JSESSIONID=abc", 7, iso(T0), iso(T0 + 13 * H), 0, (acc) => {
      folded.push(acc);
      ctrl.abort();
      return acc + 1;
    }, ctrl.signal),
    (e) => e instanceof PositionsError && e.kind === "aborted",
  );
  assert.equal(folded.length, 1);
  assert.ok(calls.length <= 2);
});
