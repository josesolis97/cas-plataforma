import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, migrate } from "../src/migrations";
import { WaitStore } from "../src/store";
import type { Wait } from "../src/machine";

const NOW = new Date("2026-10-28T15:00:00Z");
const T = Date.parse("2026-10-28T10:00:00Z");
const mk = () => new WaitStore(":memory:");

const wait = (over: Partial<Wait> = {}): Wait => ({
  id: null,
  deviceId: 7,
  geofenceId: 1,
  status: "open",
  mode: "geofence",
  startedAt: T,
  sensorAt: null,
  endedAt: null,
  endReason: null,
  thresholdMin: 30,
  exceededAt: null,
  exceededNotifiedAt: null,
  sinOperacion: false,
  mergeCount: 0,
  lowConfidence: false,
  lastInsideAt: T,
  ...over,
});

const names = (db: DatabaseSync, type: string) => (db.prepare("SELECT name FROM sqlite_master WHERE type = ?").all(type) as { name: string }[]).map((r) => r.name);

test("migration v1 creates the schema, the indexes and sets user_version", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, MIGRATIONS.length);
  for (const t of ["geofence_config", "unit_sensor", "waits", "device_cursor", "push_optin", "meta"]) assert.ok(names(db, "table").includes(t), t);
  for (const i of ["waits_one_open", "waits_status_device", "waits_started", "waits_pair_end"]) assert.ok(names(db, "index").includes(i), i);
  migrate(db); // idempotent
});

test("migrate refuses a database newer than the build", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA user_version = 99");
  assert.throws(() => migrate(db), /newer/);
});

test("a geofence without a row is uncontrolled; threshold is bounded 1..1440 by the database itself", () => {
  const s = mk();
  assert.deepEqual(s.controlledGeofences(), []);
  s.setGeofenceConfig({ geofenceId: 1, controlled: true, thresholdMin: 1, userId: 9 }, NOW);
  s.setGeofenceConfig({ geofenceId: 2, controlled: true, thresholdMin: 1440, userId: 9 }, NOW);
  s.setGeofenceConfig({ geofenceId: 3, controlled: false, thresholdMin: 30, userId: 9 }, NOW);
  assert.deepEqual(s.controlledGeofences().map((g) => g.geofenceId), [1, 2]);
  for (const bad of [0, 1441, -1]) {
    assert.throws(() => s.setGeofenceConfig({ geofenceId: 9, controlled: true, thresholdMin: bad, userId: 9 }, NOW), /CHECK|constraint/i, String(bad));
  }
  // The CHECK is in the schema, not only in application code.
  const db = new DatabaseSync(":memory:");
  migrate(db);
  assert.throws(() => db.exec("INSERT INTO geofence_config (geofence_id, controlled, threshold_min, updated_by, updated_at) VALUES (1, 1, 0, 1, '2026-01-01')"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO geofence_config (geofence_id, controlled, threshold_min, updated_by, updated_at) VALUES (1, 1, 1441, 1, '2026-01-01')"), /CHECK/);
});

test("controlledSince only moves when a geofence becomes controlled, never on a threshold-only edit", () => {
  const s = mk();
  const later = (sec: number) => new Date(NOW.getTime() + sec * 1000);
  s.setGeofenceConfig({ geofenceId: 1, controlled: true, thresholdMin: 20, userId: 9 }, NOW);
  assert.deepEqual(s.controlledGeofences(), [{ geofenceId: 1, thresholdMin: 20, controlledSince: NOW.getTime() }]);
  s.setGeofenceConfig({ geofenceId: 1, controlled: true, thresholdMin: 45, userId: 9 }, later(1));
  assert.equal(s.controlledGeofences()[0]!.thresholdMin, 45);
  assert.equal(s.controlledGeofences()[0]!.controlledSince, NOW.getTime());
  s.setGeofenceConfig({ geofenceId: 1, controlled: false, thresholdMin: 45, userId: 9 }, later(2));
  assert.deepEqual(s.controlledGeofences(), []);
  s.setGeofenceConfig({ geofenceId: 1, controlled: true, thresholdMin: 45, userId: 9 }, later(3));
  assert.equal(s.controlledGeofences()[0]!.controlledSince, later(3).getTime());
});

test("geofenceConfigs returns every stored row keyed by geofence id", () => {
  const s = mk();
  s.setGeofenceConfig({ geofenceId: 1, controlled: true, thresholdMin: 20, userId: 9 }, NOW);
  s.setGeofenceConfig({ geofenceId: 2, controlled: false, thresholdMin: 30, userId: 9 }, NOW);
  assert.deepEqual([...s.geofenceConfigs()], [
    [1, { controlled: true, thresholdMin: 20 }],
    [2, { controlled: false, thresholdMin: 30 }],
  ]);
});

test("a geofence can be stored uncontrolled without a threshold, but not controlled", () => {
  const s = mk();
  s.setGeofenceConfig({ geofenceId: 1, controlled: false, thresholdMin: null, userId: 9 }, NOW);
  assert.deepEqual([...s.geofenceConfigs()], [[1, { controlled: false, thresholdMin: null }]]);
  assert.throws(() => s.setGeofenceConfig({ geofenceId: 2, controlled: true, thresholdMin: null, userId: 9 }, NOW), /CHECK|constraint/i);
});

test("migration 4 keeps existing rows and makes the threshold optional", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, MIGRATIONS.slice(0, 3));
  db.prepare("INSERT INTO geofence_config (geofence_id, controlled, threshold_min, updated_by, updated_at, controlled_since) VALUES (1, 1, 20, 7, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')").run();
  migrate(db);
  const row = db.prepare("SELECT geofence_id, controlled, threshold_min, updated_by, controlled_since FROM geofence_config").get();
  assert.deepEqual({ ...row }, { geofence_id: 1, controlled: 1, threshold_min: 20, updated_by: 7, controlled_since: "2026-10-01T00:00:00.000Z" });
  db.exec("INSERT INTO geofence_config (geofence_id, controlled, threshold_min, updated_at) VALUES (2, 0, NULL, 'x')");
  assert.throws(() => db.exec("INSERT INTO geofence_config (geofence_id, controlled, threshold_min, updated_at) VALUES (3, 1, NULL, 'x')"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO geofence_config (geofence_id, controlled, threshold_min, updated_at) VALUES (4, 1, 1441, 'x')"), /CHECK/);
});

test("migration 3 backfills controlled_since from updated_at for rows already controlled", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, MIGRATIONS.slice(0, 2));
  db.prepare("INSERT INTO geofence_config (geofence_id, controlled, threshold_min, updated_at) VALUES (1, 1, 20, '2026-10-01T00:00:00.000Z'), (2, 0, 20, '2026-10-02T00:00:00.000Z')").run();
  migrate(db);
  const rows = db.prepare("SELECT geofence_id, controlled_since FROM geofence_config ORDER BY geofence_id").all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { geofence_id: 1, controlled_since: "2026-10-01T00:00:00.000Z" },
    { geofence_id: 2, controlled_since: null },
  ]);
});

test("unit sensor round trip, one per device, kind constrained", () => {
  const s = mk();
  assert.equal(s.sensorOf(7), null);
  s.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "rising", triggerValue: "true", userId: 1 }, NOW);
  s.setSensor({ deviceId: 7, attributeKey: "lock", triggerKind: "equals", triggerValue: "1", userId: 1 }, NOW);
  assert.deepEqual(s.sensorOf(7), { attributeKey: "lock", triggerKind: "equals", triggerValue: "1" });
  assert.deepEqual([...s.allSensors().keys()], [7]);
  assert.throws(() => s.setSensor({ deviceId: 8, attributeKey: "k", triggerKind: "falling" as "equals", triggerValue: "1", userId: 1 }, NOW), /CHECK/);
});

const cursor = (sensor: { key: string; value: string | null } | null) => ({
  devices: [{ positionId: 5, state: { deviceId: 7, fixTime: T, sensor, inside: [] } }],
  waits: [],
});

test("changing the sensor key drops the stored previous value; same key or a new sensor keeps it", () => {
  const s = mk();
  s.applyBatch(cursor({ key: "door", value: "false" }), NOW);
  const prev = () => s.loadDevice(7)?.state.sensor;
  s.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "rising", triggerValue: "true", userId: 1 }, NOW);
  assert.deepEqual(prev(), { key: "door", value: "false" }); // first config for the key: nothing to reset
  s.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "equals", triggerValue: "true", userId: 1 }, NOW);
  assert.deepEqual(prev(), { key: "door", value: "false" }); // only the mode changed
  s.setSensor({ deviceId: 7, attributeKey: "lock", triggerKind: "equals", triggerValue: "1", userId: 1 }, NOW);
  assert.equal(prev(), null); // key changed
  assert.equal(s.loadDevice(7)?.state.fixTime, T); // the cursor itself is untouched
});

test("a stale previous value cannot survive a key round trip (door -> lock -> door)", () => {
  const s = mk();
  s.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "rising", triggerValue: "true", userId: 1 }, NOW);
  s.applyBatch(cursor({ key: "door", value: "false" }), NOW);
  s.setSensor({ deviceId: 7, attributeKey: "lock", triggerKind: "rising", triggerValue: "true", userId: 1 }, NOW);
  s.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "rising", triggerValue: "true", userId: 1 }, NOW);
  assert.equal(s.loadDevice(7)?.state.sensor, null);
});

test("clearSensor removes the config and the stored previous value; clearing nothing is a no-op", () => {
  const s = mk();
  s.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "rising", triggerValue: "true", userId: 1 }, NOW);
  s.applyBatch(cursor({ key: "door", value: "false" }), NOW);
  assert.equal(s.clearSensor(7), true);
  assert.equal(s.sensorOf(7), null);
  assert.equal(s.loadDevice(7)?.state.sensor, null);
  assert.equal(s.clearSensor(7), false);
});

test("saving a wait assigns an id and round-trips every field", () => {
  const s = mk();
  const full = wait({
    mode: "sensor",
    sensorAt: T + 60_000,
    exceededAt: T + 30 * 60_000,
    exceededNotifiedAt: T + 31 * 60_000,
    sinOperacion: true,
    mergeCount: 2,
    lowConfidence: true,
  });
  const [saved] = s.applyBatch({ devices: [], waits: [full] }, NOW);
  assert.equal(typeof saved!.id, "number");
  assert.deepEqual(s.openWaits(), [saved]);
  assert.deepEqual({ ...saved, id: null }, full);
});

test("updating a wait by id; closed waits leave the open set", () => {
  const s = mk();
  const [w] = s.applyBatch({ devices: [], waits: [wait()] }, NOW);
  const [closed] = s.applyBatch({ devices: [], waits: [{ ...w!, status: "closed", endedAt: T + 1000, endReason: "exit" }] }, NOW);
  assert.equal(closed!.id, w!.id);
  assert.deepEqual(s.openWaits(), []);
});

test("only one open wait per (device, geofence); a closed one next to it is fine", () => {
  const s = mk();
  s.applyBatch({ devices: [], waits: [wait()] }, NOW);
  assert.throws(() => s.applyBatch({ devices: [], waits: [wait()] }, NOW), /UNIQUE/);
  s.applyBatch({ devices: [], waits: [wait({ geofenceId: 2 }), wait({ status: "closed", endedAt: T + 1, endReason: "exit", startedAt: T - 10_000 })] }, NOW);
  assert.equal(s.openWaits().length, 2);
});

test("check constraints on waits: status, mode, end_reason, threshold", () => {
  const s = mk();
  for (const bad of [{ thresholdMin: 0 }, { thresholdMin: 2000 }, { status: "weird" }, { mode: "x" }, { endReason: "nope" }]) {
    assert.throws(() => s.applyBatch({ devices: [], waits: [wait(bad as Partial<Wait>)] }, NOW), /CHECK/, JSON.stringify(bad));
  }
});

test("a batch is atomic: a failure rolls back the cursor and every wait of the batch", () => {
  const s = mk();
  s.applyBatch({ devices: [], waits: [wait()] }, NOW);
  assert.throws(() =>
    s.applyBatch(
      {
        devices: [{ state: { deviceId: 7, fixTime: T, sensor: null, inside: [1] }, positionId: 5 }],
        waits: [wait({ geofenceId: 2 }), wait()], // the second violates waits_one_open
      },
      NOW,
    ),
  );
  assert.equal(s.openWaits().length, 1);
  assert.equal(s.loadDevice(7), null);
  // The store is still usable afterwards (the transaction was closed).
  s.applyBatch({ devices: [], waits: [wait({ geofenceId: 3 })] }, NOW);
  assert.equal(s.openWaits().length, 2);
});

test("device cursor round trip: fix time, sensor memory, inside set, position id", () => {
  const s = mk();
  assert.equal(s.loadDevice(7), null);
  const state = { deviceId: 7, fixTime: T, sensor: { key: "door", value: "true" }, inside: [1, 4] };
  s.applyBatch({ devices: [{ state, positionId: 99 }], waits: [] }, NOW);
  assert.deepEqual(s.loadDevice(7), { state, positionId: 99 });
  const none = { deviceId: 7, fixTime: T + 1000, sensor: null, inside: [] };
  s.applyBatch({ devices: [{ state: none, positionId: 100 }], waits: [] }, NOW);
  assert.deepEqual(s.loadDevice(7), { state: none, positionId: 100 });
  assert.deepEqual([...s.allDevices().keys()], [7]);
});

test("a cursor without a fix time is never stored", () => {
  const s = mk();
  s.applyBatch({ devices: [{ state: { deviceId: 7, fixTime: null, sensor: null, inside: [] }, positionId: 1 }], waits: [] }, NOW);
  assert.equal(s.loadDevice(7), null);
});

test("waitsForDevice: every open wait plus the latest closed wait of each geofence (merge candidates)", () => {
  const s = mk();
  s.applyBatch(
    {
      devices: [],
      waits: [
        wait({ status: "closed", endedAt: T + 1, endReason: "exit", startedAt: T - 5 * 3600_000 }),
        wait({ status: "closed", endedAt: T + 2, endReason: "exit", startedAt: T - 3600_000 }),
        wait({ geofenceId: 2 }),
        wait({ deviceId: 8, geofenceId: 1 }),
      ],
    },
    NOW,
  );
  const mine = s.waitsForDevice(7);
  assert.deepEqual(mine.map((w) => [w.geofenceId, w.status, w.startedAt]).sort(), [
    [1, "closed", T - 3600_000],
    [2, "open", T],
  ]);
  assert.ok(mine.every((w) => w.deviceId === 7));
});

test("lastCycleAt persists in the database", () => {
  const dir = mkdtempSync(join(tmpdir(), "cas-wait-store-"));
  try {
    const path = join(dir, "wait.db");
    const a = new WaitStore(path);
    assert.equal(a.lastCycleAt(), null);
    a.setLastCycleAt(T);
    a.close();
    const b = new WaitStore(path);
    assert.equal(b.lastCycleAt(), T);
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ping works while open and throws once closed; snapshotTo writes a copy that opens and keeps the data", () => {
  const dir = mkdtempSync(join(tmpdir(), "cas-wait-store-"));
  try {
    const s = mk();
    s.applyBatch({ devices: [], waits: [wait()] }, NOW);
    s.ping();
    s.snapshotTo(join(dir, "copy.db"));
    const copy = new WaitStore(join(dir, "copy.db"));
    assert.equal(copy.openWaits().length, 1);
    copy.close();
    s.close();
    assert.throws(() => s.ping());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const exceeded = (w: Wait, push = true) => ({ type: "exceeded" as const, wait: w, push });

test("migration 2 adds the outbox on top of migration 1", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  assert.ok(names(db, "table").includes("outbox"));
  assert.ok(MIGRATIONS.length >= 2);
});

test("effects are queued in the same transaction as the wait; the id of a new wait is patched in", () => {
  const s = mk();
  const w = wait();
  s.applyBatch({ devices: [], waits: [w], effects: [exceeded(w)] }, NOW);
  const [row] = s.outboxPending(10);
  assert.equal(row!.effect.wait.id, s.openWaits()[0]!.id);
  assert.equal(row!.effect.push, true);
  assert.equal(row!.attempts, 0);
  assert.equal(row!.createdAt, NOW.getTime());
});

test("a failed batch queues nothing", () => {
  const s = mk();
  s.applyBatch({ devices: [], waits: [wait()] }, NOW);
  const dup = wait();
  assert.throws(() => s.applyBatch({ devices: [], waits: [dup], effects: [exceeded(dup)] }, NOW));
  assert.deepEqual(s.outboxPending(10), []);
});

test("outbox: attempts are counted, done removes the row, rows survive a reopen and come back in order", () => {
  const dir = mkdtempSync(join(tmpdir(), "cas-wait-outbox-"));
  try {
    const path = join(dir, "wait.db");
    const a = new WaitStore(path);
    const w1 = wait();
    const w2 = wait({ geofenceId: 2 });
    a.applyBatch({ devices: [], waits: [w1, w2], effects: [exceeded(w1), exceeded(w2, false)] }, NOW);
    const [first] = a.outboxPending(10);
    a.outboxAttempt(first!.id);
    a.close();
    const b = new WaitStore(path);
    const rows = b.outboxPending(10);
    assert.deepEqual(rows.map((r) => [r.attempts, r.effect.push]), [[1, true], [0, false]]);
    b.outboxDone(rows[0]!.id);
    assert.equal(b.outboxPending(10).length, 1);
    b.outboxDrop(b.outboxPending(10)[0]!.id);
    assert.equal(b.outboxPending(10).length, 0);
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
