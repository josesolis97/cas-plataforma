import { test } from "node:test";
import assert from "node:assert/strict";
import { createScheduler, disabledScheduler, RETRY_DELAYS_MS, type SchedulerDeps } from "../src/scheduler";
import { OdometerStore } from "../src/store";
import { TraccarError, type DaySummary, type LatestPosition, type TraccarReader } from "../src/traccar";
import { fakeTimers, type FakeTimer } from "./helpers";

const TZ = "America/Argentina/Buenos_Aires";
// 2026-03-10 12:00 in Buenos Aires (UTC-3)
const NOW = new Date("2026-03-10T15:00:00Z");
const MIN = 60_000;
const NIGHTLY_FROM_NOON = 12 * 3600_000 + 5 * MIN;

type Summary = (date: string, ids: number[], from: Date, to: Date) => Map<number, DaySummary>;

function harness(opts: { backfillDays?: number; ids?: number[]; now?: Date; tz?: string } = {}) {
  const store = new OdometerStore(":memory:");
  const logs: { level: string; event: string; fields?: Record<string, unknown> }[] = [];
  const timers = fakeTimers();
  const sleeps: number[] = [];
  const calls: string[] = [];
  const ranges: { from: string; to: string }[] = [];
  const clock = { t: opts.now ?? NOW };
  const devices = { ids: opts.ids ?? [1, 2] };
  const position: { value: LatestPosition | null; error: ((id: number) => unknown) | null } = {
    value: { km: 1000, source: "device", positionId: 9 },
    error: null,
  };
  const failNext: { error: unknown | null; times: number } = { error: null, times: 0 };
  const behavior: { summary: Summary } = {
    summary: (_d, ids) => new Map(ids.map((id) => [id, { km: id * 10, source: "summary" } as DaySummary])),
  };
  const abort = new AbortController();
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
    async summaryFor(ids, from, to) {
      const date = new Intl.DateTimeFormat("en-CA", { timeZone: opts.tz ?? TZ }).format(from);
      calls.push(`summaryFor:${date}:${ids.join(",")}`);
      ranges.push({ from: from.toISOString(), to: to.toISOString() });
      return behavior.summary(date, ids, from, to);
    },
    async latestPosition(id) {
      calls.push(`latestPosition:${id}`);
      const e = position.error?.(id);
      if (e) throw e;
      return position.value;
    },
    // Sin grupos con ralentí: la fase de ralentí no hace nada en estos tests (tiene los suyos en idle.scheduler.test.ts)
    async devicesWithGroup() {
      return devices.ids.map((id) => ({ id, groupId: null }));
    },
    async groups() {
      return [];
    },
    async route() {
      throw new Error("no idle groups in these tests");
    },
  };
  const deps: SchedulerDeps = {
    reader,
    store,
    tz: opts.tz ?? TZ,
    backfillDays: opts.backfillDays ?? 3,
    log: (level, event, fields) => logs.push({ level, event, fields }),
    now: () => clock.t,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    signal: abort.signal,
  };
  const fire = async (t: FakeTimer, s: { idle(): Promise<void> }) => {
    t.cleared = true;
    t.fn();
    await s.idle();
  };
  return { deps, store, logs, timers, sleeps, calls, ranges, clock, devices, position, failNext, behavior, abort, fire };
}

const doneDates = (h: ReturnType<typeof harness>) => h.store.completedDates("2025-01-01", "2030-01-01");
const events = (h: ReturnType<typeof harness>, event: string) => h.logs.filter((l) => l.event === event);

test("first launch backfills [today-N, yesterday] oldest first, one date at a time, throttled", async () => {
  const h = harness();
  await createScheduler(h.deps).runOnce();
  assert.deepEqual(doneDates(h), ["2026-03-07", "2026-03-08", "2026-03-09"]);
  const dayCalls = h.calls.filter((c) => c.startsWith("summaryFor"));
  assert.deepEqual(dayCalls.map((c) => c.split(":")[1]), ["2026-03-07", "2026-03-08", "2026-03-09"]);
  // 2 gaps between 3 dates + 1 gap between the 2 meter seeds
  assert.deepEqual(h.sleeps, [250, 250, 250]);
  assert.equal(h.store.dailyRows("2026-03-07", "2026-03-09").length, 6);
});

test("daily km is caught up BEFORE meters are seeded", async () => {
  const h = harness();
  await createScheduler(h.deps).runOnce();
  const lastDay = h.calls.map((c) => c.startsWith("summaryFor")).lastIndexOf(true);
  const firstSeed = h.calls.findIndex((c) => c.startsWith("latestPosition"));
  assert.ok(lastDay >= 0 && firstSeed > lastDay);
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

test("a top-up with only 'missing' rows is still recorded (a new device may have no data)", async () => {
  const h = harness({ ids: [1] });
  await createScheduler(h.deps).runOnce();
  h.devices.ids = [1, 2];
  h.behavior.summary = (_d, ids) => new Map(ids.map((id) => [id, { km: 0, source: "missing" } as DaySummary]));
  await createScheduler(h.deps).runOnce();
  assert.equal(h.store.dailyRows("2026-03-09", "2026-03-09").length, 2);
});

test("an empty device list records nothing and is retried", async () => {
  const h = harness({ ids: [] });
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.deepEqual(doneDates(h), []);
  assert.equal(events(h, "odometer.run.retry").length, 1);
  assert.equal(h.timers.active().length, 1);
  assert.equal(h.timers.active()[0]!.ms, RETRY_DELAYS_MS[0]);
  assert.equal(s.status().lastErrorKind, "transient");
});

const allMissing = (ids: number[]) => new Map(ids.map((id) => [id, { km: 0, source: "missing" } as DaySummary]));
const withData = (ids: number[]) => new Map(ids.map((id) => [id, { km: 1, source: "summary" } as DaySummary]));

test("an OLD all-missing date (before devices existed) is recorded as missing and does not block newer dates or seeding", async () => {
  const h = harness({ ids: [1, 2] });
  h.behavior.summary = (date, ids) => (date === "2026-03-07" ? allMissing(ids) : withData(ids));
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.deepEqual(doneDates(h), ["2026-03-07", "2026-03-08", "2026-03-09"]);
  assert.deepEqual(h.store.dailyRows("2026-03-07", "2026-03-07").map((r) => [r.km, r.source]), [[0, "missing"], [0, "missing"]]);
  assert.equal(h.store.meter(1)?.baselineKm, 1000);
  assert.equal(events(h, "odometer.run.empty_day").length, 1);
  assert.equal(events(h, "odometer.run.empty_day")[0]!.level, "info");
  assert.equal(events(h, "odometer.run.done")[0]!.fields?.missingCount, 2);
  assert.equal(s.status().lastErrorKind, null);
});

test("a RECENT all-missing date is retried and gets recorded once it ages past the window", async () => {
  const h = harness({ ids: [1, 2], backfillDays: 3 });
  h.behavior.summary = (date, ids) => (date === "2026-03-09" ? allMissing(ids) : withData(ids));
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.equal(doneDates(h).includes("2026-03-09"), false);
  assert.equal(h.timers.active()[0]!.ms, RETRY_DELAYS_MS[0]);
  // Two days later 2026-03-09 is older than the 2-day window
  h.clock.t = new Date("2026-03-12T15:00:00Z");
  await s.runOnce();
  assert.equal(doneDates(h).includes("2026-03-09"), true);
  assert.deepEqual(h.store.dailyRows("2026-03-09", "2026-03-09").map((r) => r.source), ["missing", "missing"]);
});

test("100% 'missing' devices for a date is not recorded and is retried as transient", async () => {
  const h = harness();
  h.behavior.summary = (_d, ids) => new Map(ids.map((id) => [id, { km: 0, source: "missing" } as DaySummary]));
  const s = createScheduler(h.deps);
  await s.runOnce();
  // 03-07 is outside the recent window and is recorded as missing; 03-08 (recent) stops the run unrecorded
  assert.deepEqual(doneDates(h), ["2026-03-07"]);
  assert.equal(events(h, "odometer.run.retry").length, 1);
  assert.equal(h.timers.active()[0]!.ms, RETRY_DELAYS_MS[0]);
  assert.equal(s.status().lastErrorKind, "transient");
});

test("transient failures retry at 1, 5, 15 min, log once at error, then retry hourly without overlapping the nightly run", async () => {
  const h = harness();
  h.failNext.error = new TraccarError("transient", "down", "/api/devices");
  h.failNext.times = 999;
  const s = createScheduler(h.deps);
  const start = h.clock.t.getTime();
  await s.runOnce();
  const nightlyAt = start + NIGHTLY_FROM_NOON;
  const delays: number[] = [];
  for (let i = 0; i < 40; i++) {
    const t = h.timers.active().at(-1)!;
    delays.push(t.ms);
    if (h.clock.t.getTime() + t.ms >= nightlyAt) break;
    h.clock.t = new Date(h.clock.t.getTime() + t.ms);
    await h.fire(t, s);
  }
  assert.deepEqual(delays.slice(0, 3), [1 * MIN, 5 * MIN, 15 * MIN]);
  const hourly = delays.slice(3, -1);
  assert.ok(hourly.length >= 10 && hourly.every((d) => d === 60 * MIN), JSON.stringify(delays));
  // The last timer is the nightly one: it fires exactly at midnight + 5 min, never later than an hourly retry would
  const last = h.timers.active().at(-1)!;
  assert.equal(h.clock.t.getTime() + last.ms, nightlyAt);
  assert.equal(events(h, "odometer.run.retries_exhausted").length, 1);
  assert.equal(events(h, "odometer.run.retries_exhausted")[0]!.level, "error");
  assert.equal(h.timers.active().length, 1);
  assert.equal(doneDates(h).length, 0);
});

test("a retry that succeeds resets the backoff and arms the nightly timer", async () => {
  const h = harness();
  h.failNext.error = new TraccarError("transient", "down", "/api/devices");
  h.failNext.times = 1;
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.equal(s.status().consecutiveFailures, 1);
  await h.fire(h.timers.active().at(-1)!, s);
  assert.equal(doneDates(h).length, 3);
  assert.equal(h.timers.active().length, 1);
  assert.equal(h.timers.active()[0]!.ms, NIGHTLY_FROM_NOON);
  const st = s.status();
  assert.equal(st.lastErrorKind, null);
  assert.equal(st.consecutiveFailures, 0);
  assert.equal(st.lastSuccessAt, NOW.toISOString());
  assert.equal(st.nextRunAt, new Date(NOW.getTime() + NIGHTLY_FROM_NOON).toISOString());
});

for (const kind of ["auth", "protocol"] as const) {
  test(`${kind} errors are logged as error, marked in health and do not hot-loop`, async () => {
    const h = harness();
    h.failNext.error = new TraccarError(kind, "nope", "/api/devices", 401);
    h.failNext.times = 99;
    const s = createScheduler(h.deps);
    await s.runOnce();
    assert.equal(events(h, "odometer.run.failed").some((l) => l.level === "error"), true);
    assert.equal(s.status().lastErrorKind, kind);
    assert.equal(s.status().lastErrorAt, NOW.toISOString());
    assert.equal(h.timers.active().length, 1);
    assert.equal(h.timers.active()[0]!.ms, NIGHTLY_FROM_NOON);
  });
}

test("an aborted run (shutdown) neither logs an error nor retries", async () => {
  const h = harness();
  h.failNext.error = new TraccarError("aborted", "stop", "/api/devices");
  h.failNext.times = 99;
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.equal(h.logs.filter((l) => l.level === "error" || l.level === "warn").length, 0);
  assert.equal(h.timers.active().length, 0);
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
  assert.equal(doneDates(h).length, 3);
  assert.equal(h.timers.active().length, 1);
  assert.equal(h.timers.active()[0]!.ms, NIGHTLY_FROM_NOON);
  s.stop();
  assert.equal(h.timers.active().length, 0);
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

for (const kind of ["protocol", "transient"] as const) {
  test(`a ${kind} failure seeding one device is logged, does not stop the run and does not lose recorded days`, async () => {
    const h = harness({ ids: [1, 2, 3] });
    h.position.error = (id) => (id === 2 ? new TraccarError(kind, "bad", "/api/positions") : null);
    const s = createScheduler(h.deps);
    await s.runOnce();
    assert.equal(doneDates(h).length, 3);
    assert.equal(h.store.meter(1)?.baselineKm, 1000);
    assert.equal(h.store.meter(2), null);
    assert.equal(h.store.meter(3)?.baselineKm, 1000);
    assert.equal(events(h, "odometer.seed.failed").length, 1);
    assert.equal(events(h, "odometer.run.done").length, 1);
    assert.equal(s.status().lastSuccessAt, NOW.toISOString());
  });
}

test("an auth error while seeding surfaces as a failed run but keeps the recorded days", async () => {
  const h = harness({ ids: [1, 2] });
  h.position.error = () => new TraccarError("auth", "denied", "/api/positions", 401);
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.equal(doneDates(h).length, 3);
  const st = s.status();
  assert.equal(st.lastErrorKind, "auth");
  assert.equal(st.lastErrorAt, NOW.toISOString());
  assert.equal(st.lastSuccessAt, null);
  assert.equal(st.consecutiveFailures, 1);
  assert.equal(events(h, "odometer.seed.failed")[0]!.level, "error");
  assert.equal(h.calls.filter((c) => c.startsWith("latestPosition")).length, 1, "stops seeding after auth");
  assert.equal(h.timers.active()[0]!.ms, NIGHTLY_FROM_NOON);
});

test("failedDates is reset at the start of every run", async () => {
  const h = harness();
  h.behavior.summary = (date, ids) => {
    if (date === "2026-03-08") throw new TraccarError("protocol", "bad", "/api/reports/summary");
    return withData(ids);
  };
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.deepEqual(s.status().failedDates, ["2026-03-08"]);
  h.failNext.error = new TraccarError("transient", "down", "/api/devices");
  h.failNext.times = 1;
  await s.runOnce();
  assert.deepEqual(s.status().failedDates, []);
  assert.equal(s.status().lastErrorKind, "transient");
});

test("an abort while seeding stops the run silently", async () => {
  const h = harness({ ids: [1, 2] });
  h.position.error = () => new TraccarError("aborted", "stop", "/api/positions");
  await createScheduler(h.deps).runOnce();
  assert.equal(doneDates(h).length, 3);
  assert.equal(events(h, "odometer.seed.failed").length, 0);
  assert.equal(h.timers.active().length, 0);
});

for (const [label, err] of [
  ["protocol", new TraccarError("protocol", "bad payload", "/api/reports/summary")],
  ["unexpected", new Error("boom")],
] as const) {
  test(`a ${label} error on one date is isolated: newer dates are still recorded and the failure is reported`, async () => {
    const h = harness();
    h.behavior.summary = (date, ids) => {
      if (date === "2026-03-08") throw err;
      return new Map(ids.map((id) => [id, { km: 1, source: "summary" } as DaySummary]));
    };
    const s = createScheduler(h.deps);
    await s.runOnce();
    assert.deepEqual(doneDates(h), ["2026-03-07", "2026-03-09"]);
    assert.deepEqual(s.status().failedDates, ["2026-03-08"]);
    assert.equal(s.status().lastErrorKind, label);
    assert.equal(s.status().lastSuccessAt, null);
    assert.equal(events(h, "odometer.run.date_failed").length, 1);
    assert.equal(events(h, "odometer.run.date_failed")[0]!.level, "error");
    assert.deepEqual(events(h, "odometer.run.done")[0]!.fields?.failedDates, ["2026-03-08"]);
    assert.equal(h.timers.active()[0]!.ms, NIGHTLY_FROM_NOON);
  });
}

test("a transient error on a date still stops the run (newer dates untouched)", async () => {
  const h = harness();
  h.behavior.summary = (date, ids) => {
    if (date === "2026-03-08") throw new TraccarError("transient", "down", "/api/reports/summary");
    return new Map(ids.map((id) => [id, { km: 1, source: "summary" } as DaySummary]));
  };
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.deepEqual(doneDates(h), ["2026-03-07"]);
  assert.equal(h.timers.active()[0]!.ms, RETRY_DELAYS_MS[0]);
});

test("run.start and run.done carry duration, missing count and clamped count", async () => {
  const h = harness({ ids: [1, 2] });
  h.behavior.summary = (_d, ids) =>
    new Map<number, DaySummary>([
      [ids[0]!, { km: -5, source: "summary" }],
      [ids[1]!, { km: 0, source: "missing" }],
    ]);
  await createScheduler(h.deps).runOnce();
  assert.equal(events(h, "odometer.run.start").length, 1);
  const done = events(h, "odometer.run.done")[0]!.fields!;
  assert.equal(done.missingCount, 3);
  assert.equal(done.clamped, 3);
  assert.equal(done.durationMs, 0);
  assert.equal(done.daysRecorded, 3);
});

test("abort in the middle of a run: nothing is recorded after the abort", async () => {
  const h = harness();
  h.behavior.summary = (_d, ids) => {
    h.abort.abort();
    return new Map(ids.map((id) => [id, { km: 1, source: "summary" } as DaySummary]));
  };
  const s = createScheduler(h.deps);
  await s.runOnce();
  assert.deepEqual(doneDates(h), []);
  assert.equal(h.store.dailyRows("2026-03-01", "2026-03-31").length, 0);
  assert.equal(h.timers.active().length, 0);
  assert.equal(h.logs.filter((l) => l.level === "error").length, 0);
});

test("stop() during a run does not re-arm any timer", async () => {
  const h = harness();
  const s = createScheduler(h.deps);
  h.behavior.summary = (_d, ids) => {
    s.stop();
    return new Map(ids.map((id) => [id, { km: 1, source: "summary" } as DaySummary]));
  };
  await s.runOnce();
  assert.equal(h.timers.active().length, 0);
});

test("stop() then runOnce() is a no-op", async () => {
  const h = harness();
  const s = createScheduler(h.deps);
  s.stop();
  await s.runOnce();
  s.start();
  await s.idle();
  assert.equal(h.calls.length, 0);
  assert.equal(h.timers.active().length, 0);
});

test("runOnce() during a retry wait clears the retry timer and re-arms the nightly one", async () => {
  const h = harness();
  h.failNext.error = new TraccarError("transient", "down", "/api/devices");
  h.failNext.times = 1;
  const s = createScheduler(h.deps);
  await s.runOnce();
  const retry = h.timers.active()[0]!;
  assert.equal(retry.ms, RETRY_DELAYS_MS[0]);
  await s.runOnce();
  assert.equal(retry.cleared, true);
  assert.equal(h.timers.active().length, 1);
  assert.equal(h.timers.active()[0]!.ms, NIGHTLY_FROM_NOON);
});

test("catch-up across a year boundary", async () => {
  const h = harness({ now: new Date("2027-01-01T15:00:00Z"), backfillDays: 3 });
  await createScheduler(h.deps).runOnce();
  assert.deepEqual(doneDates(h), ["2026-12-29", "2026-12-30", "2026-12-31"]);
});

test("catch-up across a DST change uses real local midnights (23 hour day)", async () => {
  // US DST began on 2026-03-08; now = 2026-03-09 12:00 in New York (EDT, UTC-4)
  const h = harness({ now: new Date("2026-03-09T16:00:00Z"), backfillDays: 3, tz: "America/New_York" });
  await createScheduler(h.deps).runOnce();
  assert.deepEqual(doneDates(h), ["2026-03-06", "2026-03-07", "2026-03-08"]);
  assert.deepEqual(h.ranges[2], { from: "2026-03-08T05:00:00.000Z", to: "2026-03-09T04:00:00.000Z" });
  assert.deepEqual(h.ranges[1], { from: "2026-03-07T05:00:00.000Z", to: "2026-03-08T05:00:00.000Z" });
});

test("disabled scheduler warns once, never touches Traccar and reports the reason", () => {
  const logs: { level: string; event: string; fields?: Record<string, unknown> }[] = [];
  const s = disabledScheduler("no_token", (level, event, fields) => logs.push({ level, event, fields }));
  s.start();
  assert.deepEqual(logs.map((l) => [l.level, l.event, l.fields?.reason]), [["warn", "odometer.disabled", "no_token"]]);
  assert.deepEqual(s.status(), {
    enabled: false,
    reason: "no_token",
    running: false,
    lastSuccessAt: null,
    lastErrorKind: null,
    lastErrorAt: null,
    nextRunAt: null,
    consecutiveFailures: 0,
    failedDates: [],
  });
});
