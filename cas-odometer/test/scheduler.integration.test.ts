import { test } from "node:test";
import assert from "node:assert/strict";
import { createScheduler } from "../src/scheduler";
import { OdometerStore } from "../src/store";
import { createTraccarReader } from "../src/traccar";

const TZ = "America/Argentina/Buenos_Aires";
const NOW = new Date("2026-03-10T15:00:00Z");
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function setup(deviceCount: number) {
  const store = new OdometerStore(":memory:");
  const state = { deviceCount, failSummaryChunk: -1 as number, methods: new Set<string>(), summaryCalls: [] as URL[] };
  const fake = (async (u: string | URL, init?: RequestInit) => {
    const url = new URL(String(u));
    state.methods.add(init?.method ?? "GET");
    if (url.pathname === "/api/devices") return json(Array.from({ length: state.deviceCount }, (_, i) => ({ id: i + 1 })));
    if (url.pathname === "/api/positions") return json([{ id: 5, attributes: { odometer: 2_000_000 } }]);
    if (url.pathname === "/api/reports/summary") {
      state.summaryCalls.push(url);
      const ids = url.searchParams.getAll("deviceId").map(Number);
      // Fail the chunk that starts with the given device id (chunks are 50 ids)
      if (ids[0] === state.failSummaryChunk) return json({}, 503);
      return json(ids.map((deviceId) => ({ deviceId, distance: 1000 })));
    }
    return json([], 404);
  }) as typeof fetch;
  const reader = createTraccarReader({ fetch: fake, traccarUrl: "http://traccar.test", token: "tok" });
  const timers: { ms: number; fn: () => void }[] = [];
  const scheduler = createScheduler({
    reader,
    store,
    tz: TZ,
    backfillDays: 1,
    log: () => {},
    now: () => NOW,
    setTimer: (fn, ms) => {
      const t = { ms, fn };
      timers.push(t);
      return t;
    },
    clearTimer: () => {},
    sleep: async () => {},
  });
  return { store, state, scheduler, timers };
}

test("a date is complete only after every chunk succeeds; the retry then fills it and later top-ups add new devices", async () => {
  const { store, state, scheduler, timers } = setup(60); // 2 chunks: ids 1..50 and 51..60
  state.failSummaryChunk = 51;
  await scheduler.runOnce();
  assert.deepEqual(store.completedDates("2026-03-01", "2026-03-31"), []);
  assert.equal(store.dailyRows("2026-03-09", "2026-03-09").length, 0, "no partial day is stored");
  assert.equal(scheduler.status().lastErrorKind, "transient");

  state.failSummaryChunk = -1;
  timers.at(-1)!.fn();
  await scheduler.idle();
  assert.deepEqual(store.completedDates("2026-03-01", "2026-03-31"), ["2026-03-09"]);
  assert.equal(store.dailyRows("2026-03-09", "2026-03-09").length, 60);

  // Two new devices appear: the completed day is topped up for them only
  state.deviceCount = 62;
  state.summaryCalls.length = 0;
  await scheduler.runOnce();
  assert.equal(state.summaryCalls.length, 1);
  assert.deepEqual(state.summaryCalls[0]!.searchParams.getAll("deviceId"), ["61", "62"]);
  assert.equal(store.dailyRows("2026-03-09", "2026-03-09").length, 62);
  assert.deepEqual([...state.methods], ["GET"]);
});
