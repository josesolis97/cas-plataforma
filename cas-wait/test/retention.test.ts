import { test } from "node:test";
import assert from "node:assert/strict";
import type { Effect, Wait } from "../src/machine";
import { runRetention, startRetentionJob } from "../src/retention";
import { WaitStore } from "../src/store";

const TZ = "America/Argentina/Buenos_Aires";
const NOW = new Date("2026-10-28T15:00:00Z"); // 2026-10-28 12:00 in Buenos Aires; cutoff = 2025-10-28 00:00 local = 03:00Z
const at = (iso: string): number => Date.parse(iso);

const wait = (over: Partial<Wait> = {}): Wait => ({
  id: null,
  deviceId: 1,
  geofenceId: 10,
  status: "closed",
  mode: "geofence",
  startedAt: at("2025-10-01T10:00:00Z"),
  sensorAt: null,
  endedAt: at("2025-10-01T11:00:00Z"),
  endReason: "exit",
  thresholdMin: 30,
  exceededAt: null,
  exceededNotifiedAt: null,
  sinOperacion: false,
  mergeCount: 0,
  lowConfidence: false,
  lastInsideAt: null,
  ...over,
});

const exceededEffect = (w: Wait): Effect => ({ type: "exceeded", wait: w, push: true });

function setup(fn: (ctx: { store: WaitStore; logs: { level: string; event: string; fields?: Record<string, unknown> }[]; log: any }) => void): void {
  const store = new WaitStore(":memory:");
  const logs: { level: string; event: string; fields?: Record<string, unknown> }[] = [];
  try {
    fn({ store, logs, log: (level: string, event: string, fields?: Record<string, unknown>) => void logs.push({ level, event, fields }) });
  } finally {
    store.close();
  }
}

const remaining = (store: WaitStore) => (store as any).db.prepare("SELECT started_at FROM waits ORDER BY started_at").all().map((r: any) => r.started_at.slice(0, 10));
const outbox = (store: WaitStore) => store.outboxPending(100);

test("closed waits that ended before the 12-calendar-month cutoff are deleted, newer ones kept", () =>
  setup(({ store, log }) => {
    store.applyBatch(
      {
        devices: [],
        waits: [
          wait({ startedAt: at("2025-10-27T10:00:00Z"), endedAt: at("2025-10-27T11:00:00Z") }), // a day older than the cutoff
          wait({ startedAt: at("2025-10-29T10:00:00Z"), endedAt: at("2025-10-29T11:00:00Z") }), // inside
          wait({ startedAt: at("2026-09-28T10:00:00Z"), endedAt: at("2026-09-28T11:00:00Z") }), // one month old
        ],
      },
      NOW,
    );
    const res = runRetention({ store, now: NOW, tz: TZ, log });
    assert.deepEqual(res, { waits: 1, outbox: 0 });
    assert.deepEqual(remaining(store), ["2025-10-29", "2026-09-28"]);
  }));

test("the cutoff is local midnight: 02:59Z on the cutoff day is purged, 03:00Z is kept", () =>
  setup(({ store, log }) => {
    store.applyBatch(
      {
        devices: [],
        waits: [
          wait({ startedAt: at("2025-10-27T20:00:00Z"), endedAt: at("2025-10-28T02:59:59Z") }),
          wait({ startedAt: at("2025-10-27T22:00:00Z"), endedAt: at("2025-10-28T03:00:00Z") }),
        ],
      },
      NOW,
    );
    assert.equal(runRetention({ store, now: NOW, tz: TZ, log })?.waits, 1);
    assert.deepEqual(remaining(store), ["2025-10-27"]);
    assert.equal((store as any).db.prepare("SELECT ended_at FROM waits").get().ended_at, "2025-10-28T03:00:00.000Z");
  }));

test("retention counts from the end of the wait, so a long stay is not purged early", () =>
  setup(({ store, log }) => {
    store.applyBatch({ devices: [], waits: [wait({ startedAt: at("2025-09-01T10:00:00Z"), endedAt: at("2025-11-01T10:00:00Z") })] }, NOW);
    assert.equal(runRetention({ store, now: NOW, tz: TZ, log })?.waits, 0);
  }));

test("an open wait is never purged, however old", () =>
  setup(({ store, log }) => {
    store.applyBatch({ devices: [], waits: [wait({ status: "open", endedAt: null, endReason: null, startedAt: at("2024-01-01T10:00:00Z") })] }, NOW);
    assert.deepEqual(runRetention({ store, now: NOW, tz: TZ, log }), { waits: 0, outbox: 0 });
    assert.deepEqual(remaining(store), ["2024-01-01"]);
  }));

test("outbox rows of purged waits go with them; rows of kept waits stay", () =>
  setup(({ store, log }) => {
    const old = wait({ startedAt: at("2025-09-01T10:00:00Z"), endedAt: at("2025-09-01T11:00:00Z") });
    const fresh = wait({ deviceId: 2, startedAt: at("2026-10-01T10:00:00Z"), endedAt: at("2026-10-01T11:00:00Z") });
    const [savedOld, savedFresh] = store.applyBatch({ devices: [], waits: [old, fresh] }, NOW);
    store.applyBatch({ devices: [], waits: [savedOld!, savedFresh!], effects: [exceededEffect(savedOld!), exceededEffect(savedFresh!)] }, NOW);
    assert.equal(outbox(store).length, 2);
    assert.deepEqual(runRetention({ store, now: NOW, tz: TZ, log }), { waits: 1, outbox: 1 });
    const left = outbox(store);
    assert.equal(left.length, 1);
    assert.equal(left[0]!.effect.wait.id, savedFresh!.id);
  }));

test("it logs the counts and the cutoff, and running twice is harmless", () =>
  setup(({ store, logs, log }) => {
    store.applyBatch({ devices: [], waits: [wait({ startedAt: at("2025-09-01T10:00:00Z"), endedAt: at("2025-09-01T11:00:00Z") })] }, NOW);
    runRetention({ store, now: NOW, tz: TZ, log });
    runRetention({ store, now: NOW, tz: TZ, log });
    const done = logs.filter((l) => l.event === "wait.retention.done");
    assert.equal(done.length, 2);
    assert.deepEqual([done[0]!.fields?.waits, done[0]!.fields?.outbox, done[0]!.fields?.cutoff], [1, 0, "2025-10-28T03:00:00.000Z"]);
    assert.equal(done[1]!.fields?.waits, 0);
  }));

test("a failing store is logged, never thrown (the service keeps running)", () => {
  const logs: string[] = [];
  const broken = { purgeClosedBefore: () => { throw new Error("disk I/O error"); } } as unknown as WaitStore;
  assert.equal(runRetention({ store: broken, now: NOW, tz: TZ, log: (l, e) => void logs.push(`${l}:${e}`) }), null);
  assert.deepEqual(logs, ["error:wait.retention.failed"]);
});

test("the job runs once at startup, then every 24 h, and the returned function stops it", () => {
  let runs = 0;
  let scheduled: { fn: () => void; ms: number } | null = null;
  let cleared: unknown = null;
  const stop = startRetentionJob({
    run: () => void runs++,
    setTimer: (fn, ms) => ((scheduled = { fn, ms }), "handle"),
    clearTimer: (h) => void (cleared = h),
  });
  assert.equal(runs, 1);
  assert.equal(scheduled!.ms, 24 * 60 * 60 * 1000);
  scheduled!.fn();
  assert.equal(runs, 2);
  stop();
  assert.equal(cleared, "handle");
});
