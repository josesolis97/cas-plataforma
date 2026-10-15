import { test } from "node:test";
import assert from "node:assert/strict";
import { createScheduler, disabledScheduler, RETRY_DELAYS_MS, type SchedulerDeps } from "../src/scheduler";
import { OdometerStore } from "../src/store";
import { TraccarError, type DaySummary, type LatestPosition, type TraccarReader } from "../src/traccar";

const TZ = "America/Argentina/Buenos_Aires";
// 2026-03-10 12:00 in Buenos Aires (UTC-3)
const NOW = new Date("2026-03-10T15:00:00Z");
const MIN = 60_000;

interface Harness {
  deps: SchedulerDeps;
  store: OdometerStore;
  logs: { level: string; event: string; fields?: Record<string, unknown> }[];
  timers: { ms: number; fn: () => void; cleared: boolean }[];
  sleeps: number[];
  calls: string[];
  devices: { ids: number[] };
  position: { value: LatestPosition | null };
  failNext: { error: unknown | null; times: number };
}

function harness(opts: { backfillDays?: number; ids?: number[]; signal?: AbortSignal } = {}): Harness {
  const store = new OdometerStore(":memory:");
  const logs: Harness["logs"] = [];
  const timers: Harness["timers"] = [];
  const sleeps: number[] = [];
  const calls: string[] = [];
  const devices = { ids: opts.ids ?? [1, 2] };
  const position: Harness["position"] = { value: { km: 1000, source: "device", positionId: 9 } };
  const failNext: Harness["failNext"] = { error: null, times: 0 };
  const reader: TraccarReader = {
    async listDevices() {
      calls.push("listDevices");
      if (failNext.times > 0 && failNext.error) {
        failNext.times--;
        throw failNext.error;
      }
      return devices.ids;
    },
    async summary() {
      throw new Error("scheduler must use summaryFor");
    },
    async summaryFor(ids, from) {
      calls.push(`summaryFor:${from.toISOString().slice(0, 10)}:${ids.join(",")}`);
      return new Map<number, DaySummary>(ids.map((id) => [id, { km: id * 10, source: "summary" }]));
    },
    async latestPosition(id) {
      calls.push(`latestPosition:${id}`);
      return position.value;
    },
  };
  const deps: SchedulerDeps = {
    reader,
    store,
    tz: TZ,
    backfillDays: opts.backfillDays ?? 3,
    log: (level, event, fields) => logs.push({ level, event, fields }),
    now: () => NOW,
    setTimer: (fn, ms) => {
      const t = { ms, fn, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    signal: opts.signal,
  };
  return { deps, store, logs, timers, sleeps, calls, devices, position, failNext };
}

const activeTimers = (h: Harness) => h.timers.filter((t) => !t.cleared);

test("first launch backfills [today-N, yesterday] oldest first, one date at a time, throttled", async () => {
  const h = harness();
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.deepEqual(h.store.completedDates("2026-03-01", "2026-03-31"), ["2026-03-07", "2026-03-08", "2026-03-09"]);
  const dayCalls = h.calls.filter((c) => c.startsWith("summaryFor"));
  assert.equal(dayCalls.length, 3);
  // The range starts at the local midnight (03:00Z) of each date
  assert.deepEqual(dayCalls.map((c) => c.split(":")[1]), ["2026-03-07", "2026-03-08", "2026-03-09"]);
  assert.equal(h.sleeps.length, 2);
  assert.equal(h.store.dailyRows("2026-03-07", "2026-03-09").length, 6);
});

test("restarting twice leaves no duplicates and does not refetch completed days", async () => {
  const h = harness();
  await createScheduler(h.deps).runOnce();
  const before = h.calls.filter((c) => c.startsWith("summaryFor")).length;
  await createScheduler(h.deps).runOnce();
  await createScheduler(h.deps).runOnce();
  assert.equal(h.calls.filter((c) => c.startsWith("summaryFor")).length, before);
  assert.equal(h.store.dailyRows("2026-03-07", "2026-03-09").length, 6);
});

test("a completed day is topped up with devices that have no row yet", async () => {
  const h = harness({ ids: [1, 2] });
  await createScheduler(h.deps).runOnce();
  h.devices.ids = [1, 2, 3];
  h.calls.length = 0;
  await createScheduler(h.deps).runOnce();
  const dayCalls = h.calls.filter((c) => c.startsWith("summaryFor"));
  assert.equal(dayCalls.length, 3);
  for (const c of dayCalls) assert.ok(c.endsWith(":3"), c);
  assert.equal(h.store.dailyRows("2026-03-07", "2026-03-09").filter((r) => r.deviceId === 3).length, 3);
});

test("an empty device list records nothing and is retried", async () => {
  const h = harness({ ids: [] });
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.deepEqual(h.store.completedDates("2026-03-01", "2026-03-31"), []);
  assert.equal(h.logs.some((l) => l.level === "warn" && l.event === "odometer.run.retry"), true);
  assert.equal(activeTimers(h).length, 1);
  assert.equal(activeTimers(h)[0]!.ms, RETRY_DELAYS_MS[0]);
  assert.equal(s.status().lastErrorKind, "transient");
});

test("transient failures retry with 1, 5, 15 minute backoff and then wait for the nightly run", async () => {
  const h = harness();
  h.failNext.error = new TraccarError("transient", "down", "/api/devices");
  h.failNext.times = 99;
  const s = createScheduler(h.deps);
  await s.runOnce();
  const delays: number[] = [];
  for (let i = 0; i < 4; i++) {
    const t = activeTimers(h).at(-1)!;
    delays.push(t.ms);
    t.cleared = true;
    t.fn();
    await s.idle();
  }
  assert.deepEqual(delays.slice(0, 3), [1 * MIN, 5 * MIN, 15 * MIN]);
  // 4th wait is the nightly timer: next local midnight (03-11 00:00 BA = 03:00Z) + 5 min, from 15:00Z
  assert.equal(delays[3], 12 * 3600_000 + 5 * MIN);
  assert.equal(h.store.completedDates("2026-03-01", "2026-03-31").length, 0);
});

test("a retry that succeeds resets the backoff and arms the nightly timer", async () => {
  const h = harness();
  h.failNext.error = new TraccarError("transient", "down", "/api/devices");
  h.failNext.times = 1;
  const s = createScheduler(h.deps);
  await s.runOnce();
  const retry = activeTimers(h).at(-1)!;
  retry.cleared = true;
  retry.fn();
  await s.idle();
  assert.equal(h.store.completedDates("2026-03-01", "2026-03-31").length, 3);
  assert.equal(activeTimers(h).length, 1);
  assert.equal(activeTimers(h)[0]!.ms, 12 * 3600_000 + 5 * MIN);
  assert.equal(s.status().lastErrorKind, null);
  assert.equal(s.status().lastSuccessAt, NOW.toISOString());
});

for (const kind of ["auth", "protocol"] as const) {
  test(`${kind} errors are logged as error, marked in health and do not hot-loop`, async () => {
    const h = harness();
    h.failNext.error = new TraccarError(kind, "nope", "/api/devices", 401);
    h.failNext.times = 99;
    const s = createScheduler(h.deps);
    await s.runOnce();
    assert.equal(h.logs.some((l) => l.level === "error" && l.event === "odometer.run.failed"), true);
    assert.equal(s.status().lastErrorKind, kind);
    assert.equal(activeTimers(h).length, 1);
    assert.equal(activeTimers(h)[0]!.ms, 12 * 3600_000 + 5 * MIN);
  });
}

test("an aborted run (shutdown) neither logs an error nor retries", async () => {
  const h = harness();
  h.failNext.error = new TraccarError("aborted", "stop", "/api/devices");
  h.failNext.times = 99;
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.equal(h.logs.filter((l) => l.level === "error" || l.level === "warn").length, 0);
  assert.equal(activeTimers(h).length, 0);
});

test("runs never overlap (single flight)", async () => {
  const h = harness();
  const s = createScheduler(h.deps);
  await Promise.all([s.runOnce(), s.runOnce(), s.runOnce()]);
  assert.equal(h.calls.filter((c) => c === "listDevices").length, 1);
});

test("start() runs the catch-up and arms exactly one nightly timer at next local midnight + 5 minutes", async () => {
  const h = harness();
  const s = createScheduler(h.deps);
  s.start();
  await s.idle();
  assert.equal(h.store.completedDates("2026-03-01", "2026-03-31").length, 3);
  assert.equal(activeTimers(h).length, 1);
  assert.equal(activeTimers(h)[0]!.ms, 12 * 3600_000 + 5 * MIN);
  s.stop();
  assert.equal(activeTimers(h).length, 0);
});

test("seeds meter baselines for devices without one, creates no trip, skips devices without position", async () => {
  const h = harness({ ids: [1, 2] });
  h.store.seedMeter(1, { km: 5, source: "gps", positionId: 1 }, "2026-03-01T00:00:00.000Z");
  await createScheduler(h.deps).runOnce();
  assert.equal(h.calls.includes("latestPosition:1"), false);
  assert.equal(h.store.meter(2)?.baselineKm, 1000);
  assert.equal(h.store.meter(2)?.baselineSource, "device");
  assert.equal(h.store.meter(1)?.baselineKm, 5);

  const h2 = harness({ ids: [7] });
  h2.position.value = null;
  await createScheduler(h2.deps).runOnce();
  assert.equal(h2.store.meter(7), null);
});

test("disabled scheduler warns once, never touches Traccar and reports the reason", () => {
  const logs: { level: string; event: string; fields?: Record<string, unknown> }[] = [];
  const s = disabledScheduler("no_token", (level, event, fields) => logs.push({ level, event, fields }));
  s.start();
  assert.deepEqual(logs.map((l) => [l.level, l.event, l.fields?.reason]), [["warn", "odometer.disabled", "no_token"]]);
  assert.deepEqual(s.status(), { enabled: false, reason: "no_token", running: false, lastSuccessAt: null, lastErrorKind: null });
});
