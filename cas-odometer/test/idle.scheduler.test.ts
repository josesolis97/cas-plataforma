import { test } from "node:test";
import assert from "node:assert/strict";
import { createScheduler } from "../src/scheduler";
import { OdometerStore } from "../src/store";
import { TraccarError, type TraccarReader } from "../src/traccar";
import type { RoutePoint } from "../src/idle";
import { fakeTimers } from "./helpers";

const TZ = "America/Argentina/Buenos_Aires";
// 27/12 01:00 local: el último día cerrado es el 26
const NOW = new Date("2026-12-27T04:00:00.000Z");

function harness(opts: { routeError?: (id: number, date: string) => unknown; groupsError?: unknown } = {}) {
  const store = new OdometerStore(":memory:");
  const routes: string[] = [];
  const logs: string[] = [];
  const reader: TraccarReader = {
    listDevices: async () => [1, 2, 3],
    summary: async () => new Map(),
    summaryFor: async (ids) => new Map(ids.map((id) => [id, { km: 1, source: "summary" as const }])),
    latestPosition: async () => null,
    devicesWithGroup: async () => [
      { id: 1, groupId: 96 },
      { id: 2, groupId: 97 },
      { id: 3, groupId: 50 },
    ],
    groups: async () => {
      if (opts.groupsError) throw opts.groupsError;
      return [
        { id: 96, parentId: null, idleMinutes: 10 },
        { id: 97, parentId: 96, idleMinutes: null },
        { id: 50, parentId: null, idleMinutes: null },
      ];
    },
    async route(id, from) {
      const date = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(from);
      routes.push(`${id}:${date}`);
      const e = opts.routeError?.(id, date);
      if (e) throw e;
      // 20 minutos de ralentí a las 10:00 locales de cada día
      const t0 = from.getTime() + 10 * 3_600_000;
      const pts: RoutePoint[] = Array.from({ length: 41 }, (_, i) => ({ t: t0 + i * 30_000, kmh: 0, ignition: true, lat: -34.5, lng: -58.7 }));
      pts.push({ t: t0 + 41 * 30_000, kmh: 30, ignition: true, lat: -34.5, lng: -58.7 });
      return pts;
    },
  };
  const timers = fakeTimers();
  const scheduler = createScheduler({
    reader,
    store,
    tz: TZ,
    backfillDays: 1,
    idleBackfillDays: 3,
    log: (_l, event) => logs.push(event),
    now: () => NOW,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    sleep: async () => {},
  });
  return { store, routes, logs, scheduler };
}

test("idle phase: only devices of groups with the control on, each missing closed day once", async () => {
  const h = harness();
  await h.scheduler.runOnce();
  assert.deepEqual(h.routes.sort(), ["1:2026-12-24", "1:2026-12-25", "1:2026-12-26", "2:2026-12-24", "2:2026-12-25", "2:2026-12-26"]);
  const rows = h.store.idleRows([1, 2, 3], "2026-12-24", "2026-12-26");
  assert.equal(rows.length, 6);
  assert.equal(rows[0]!.durationMs, 41 * 30_000);
  assert.equal(rows[0]!.date, "2026-12-24");
  assert.equal(h.scheduler.status().idle?.daysRecorded, 6);
  // Una segunda pasada no vuelve a pedir días ya calculados
  h.routes.length = 0;
  await h.scheduler.runOnce();
  assert.deepEqual(h.routes, []);
});

test("idle phase: a device Traccar denies is skipped, the others are recorded", async () => {
  const h = harness({ routeError: (id) => (id === 1 ? new TraccarError("access_denied", "denied", "/api/reports/route", 400) : null) });
  await h.scheduler.runOnce();
  assert.equal(h.store.idleDoneCounts([1, 2], "2026-12-24", "2026-12-26").get(1), undefined);
  assert.equal(h.store.idleDoneCounts([1, 2], "2026-12-24", "2026-12-26").get(2), 3);
  assert.ok(h.logs.includes("odometer.idle.device_skipped"));
});

test("idle phase: a failure is logged and never fails the km run", async () => {
  const h = harness({ groupsError: new TraccarError("transient", "down", "/api/groups") });
  await h.scheduler.runOnce();
  const s = h.scheduler.status();
  assert.equal(s.lastErrorKind, null);
  assert.ok(s.lastSuccessAt);
  assert.equal(s.idle?.errorKind, "transient");
  assert.ok(h.logs.includes("odometer.idle.failed"));
});
