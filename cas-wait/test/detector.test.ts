import { test } from "node:test";
import assert from "node:assert/strict";
import { TraccarError } from "../src/traccar";
import { backoffMs, createDisabledDetector } from "../src/detector";
import { WaitStore } from "../src/store";
import { INSIDE, MIN, OUTSIDE, SEC, T0, at, device, fakeReader, geofenceInfo, pos, publish, rig } from "./detector.helpers";

const FAR = "CIRCLE (10 10, 100)";
const CTRL = (store: WaitStore, geofenceId = 1, thresholdMin = 30, when = new Date(T0 - 3600_000)) =>
  store.setGeofenceConfig({ geofenceId, controlled: true, thresholdMin, userId: 1 }, when);

function seed(r = rig()) {
  r.reader.geofences = [geofenceInfo(1)];
  CTRL(r.store);
  return r;
}

test("a unit entering a controlled geofence opens a wait and the cursor is stored", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  assert.equal(r.store.openWaits().length, 0);
  publish(r.reader, pos(7, 30 * SEC, INSIDE));
  await r.cycle(30 * SEC);
  const [w] = r.store.openWaits();
  assert.equal(w!.deviceId, 7);
  assert.equal(w!.geofenceId, 1);
  assert.equal(w!.startedAt, at(30 * SEC));
  assert.equal(w!.thresholdMin, 30);
  assert.equal(w!.lowConfidence, false);
  assert.equal(r.store.loadDevice(7)!.state.fixTime, at(30 * SEC));
  assert.deepEqual(r.store.loadDevice(7)!.state.inside, [1]);
});

test("a geofence without a config row is never evaluated", async () => {
  const r = rig();
  r.reader.geofences = [geofenceInfo(1)]; // no CTRL
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  publish(r.reader, pos(7, 30 * SEC, INSIDE));
  await r.cycle(30 * SEC);
  assert.equal(r.store.openWaits().length, 0);
});

test("a controlled geofence switched off does not open waits", async () => {
  const r = rig();
  r.reader.geofences = [geofenceInfo(1)];
  r.store.setGeofenceConfig({ geofenceId: 1, controlled: false, thresholdMin: 30, userId: 1 }, new Date(T0));
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  assert.equal(r.store.openWaits().length, 0);
});

test("every cycle reads devices?all and geofences?all; only devices whose position changed are fetched", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  publish(r.reader, pos(8, 0, OUTSIDE));
  await r.cycle(0);
  assert.deepEqual(r.reader.calls.positions, [[r.reader.devices[0]!.positionId, r.reader.devices[1]!.positionId]]);
  await r.cycle(30 * SEC); // nothing new
  assert.equal(r.reader.calls.devices, 2);
  assert.equal(r.reader.calls.geofences, 2);
  assert.equal(r.reader.calls.positions.length, 1);
  const p8 = publish(r.reader, pos(8, 60 * SEC, OUTSIDE));
  await r.cycle(60 * SEC);
  assert.deepEqual(r.reader.calls.positions.at(-1), [p8.id]);
});

test("a device that never reported (no positionId) is skipped", async () => {
  const r = seed();
  r.reader.devices = [device(7, null)];
  await r.cycle(0);
  assert.deepEqual(r.reader.calls.positions, []);
  assert.equal(r.store.loadDevice(7), null);
});

test("first sight inside a controlled geofence opens a low-confidence wait at the first-seen fix (bootstrap)", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  const [w] = r.store.openWaits();
  assert.equal(w!.startedAt, at(0));
  assert.equal(w!.lowConfidence, true);
  assert.deepEqual(r.reader.calls.replay, []); // no cursor: nothing to replay from
});

test("exit closes the wait; a leave-and-return hidden between polls is rebuilt from the replay and merged", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  publish(r.reader, pos(7, 30 * SEC, INSIDE));
  await r.cycle(30 * SEC);
  const id = r.store.openWaits()[0]!.id;
  // Between polls: out at 60 s, back in at 90 s (hidden), out again at 120 s (the latest position).
  r.reader.history.get(7)!.push(pos(7, 60 * SEC, OUTSIDE), pos(7, 90 * SEC, INSIDE));
  publish(r.reader, pos(7, 120 * SEC, OUTSIDE));
  r.reader.calls.replay.length = 0;
  await r.cycle(120 * SEC);
  assert.deepEqual(r.reader.calls.replay, [7]);
  assert.equal(r.store.openWaits().length, 0);
  const [w] = r.store.waitsForDevice(7);
  assert.deepEqual([w!.id, w!.mergeCount, w!.status, w!.endReason, w!.endedAt], [id, 1, "closed", "exit", at(120 * SEC)]);
});

test("re-entry within 10 minutes of an exit reopens the same wait; after 10 minutes it is a new one", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  const id = r.store.openWaits()[0]!.id;
  publish(r.reader, pos(7, 30 * SEC, OUTSIDE));
  await r.cycle(30 * SEC);
  assert.equal(r.store.openWaits().length, 0);
  publish(r.reader, pos(7, 5 * MIN, INSIDE));
  await r.cycle(5 * MIN);
  assert.deepEqual([r.store.openWaits()[0]!.id, r.store.openWaits()[0]!.mergeCount], [id, 1]);
  publish(r.reader, pos(7, 6 * MIN, OUTSIDE));
  await r.cycle(6 * MIN);
  publish(r.reader, pos(7, 17 * MIN, INSIDE));
  await r.cycle(17 * MIN);
  assert.notEqual(r.store.openWaits()[0]!.id, id);
});

test("replay goes first to containment-change devices, then to open sensor-mode waits, capped at 40 per cycle", async () => {
  const r = seed();
  // Device 99 has an open sensor-mode wait and no containment change; 45 others change containment.
  r.store.setSensor({ deviceId: 99, attributeKey: "door", triggerKind: "equals", triggerValue: "true", userId: 1 }, new Date(T0));
  publish(r.reader, pos(99, 0, INSIDE));
  for (let d = 1; d <= 45; d++) publish(r.reader, pos(d, 0, OUTSIDE));
  await r.cycle(0);
  assert.equal(r.store.openWaits().filter((w) => w.deviceId === 99 && w.mode === "sensor").length, 1);
  r.reader.calls.replay.length = 0;
  for (let d = 1; d <= 45; d++) publish(r.reader, pos(d, 30 * SEC, INSIDE)); // all enter
  publish(r.reader, pos(99, 30 * SEC, INSIDE));
  await r.cycle(30 * SEC);
  assert.equal(r.reader.calls.replay.length, 40);
  assert.ok(!r.reader.calls.replay.includes(99), "the sensor wait comes after the 45 containment changes and is cut by the cap");
  assert.ok(r.sleeps.filter((s) => s === 250).length >= 39);
  // Devices cut by the cap are still processed from their latest fix: their waits open.
  assert.equal(r.store.openWaits().filter((w) => w.deviceId <= 45).length, 45);
});

test("with room under the cap, a device with an open sensor-mode wait is replayed even without a containment change", async () => {
  const r = seed();
  r.store.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "equals", triggerValue: "true", userId: 1 }, new Date(T0));
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  r.reader.calls.replay.length = 0;
  // A door pulse between two polls shows only in the history.
  const pulse = pos(7, 45 * SEC, INSIDE, { attributes: { door: true } });
  r.reader.history.get(7)!.push(pulse);
  publish(r.reader, pos(7, 60 * SEC, INSIDE, { attributes: { door: false } }));
  await r.cycle(60 * SEC);
  assert.deepEqual(r.reader.calls.replay, [7]);
  assert.equal(r.store.openWaits()[0]!.sensorAt, at(45 * SEC));
});

test("a replay failure skips that device this cycle without advancing its cursor; the next cycle retries", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  publish(r.reader, pos(7, 30 * SEC, INSIDE));
  r.reader.fail.replay.set(7, new TraccarError("transient", "x", "/api/positions"));
  await r.cycle(30 * SEC);
  assert.equal(r.store.openWaits().length, 0);
  assert.equal(r.store.loadDevice(7)!.state.fixTime, at(0));
  assert.equal(r.detector.status().consecutiveFailures, 0, "one device failing is not a cycle failure");
  r.reader.fail.replay.clear();
  await r.cycle(60 * SEC);
  assert.equal(r.store.openWaits().length, 1);
});

test("an auth failure during replay fails the whole cycle", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  publish(r.reader, pos(7, 30 * SEC, INSIDE));
  r.reader.fail.replay.set(7, new TraccarError("auth", "x", "/api/positions", 401));
  await r.cycle(30 * SEC);
  assert.equal(r.detector.status().lastErrorKind, "auth");
});

test("the fix time is clamped to the server time", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE, { fixTime: at(10 * MIN), serverTime: at(0) }));
  await r.cycle(0);
  assert.equal(r.store.loadDevice(7)!.state.fixTime, at(0));
});

test("every received fix updates the cursor, invalid ones included, and an invalid fix never opens a wait", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  publish(r.reader, pos(7, 30 * SEC, INSIDE, { valid: false }));
  await r.cycle(30 * SEC);
  assert.equal(r.store.loadDevice(7)!.state.fixTime, at(30 * SEC));
  assert.equal(r.store.openWaits().length, 0);
});

test("a duplicate or out-of-order position is ignored but its position id is remembered", async () => {
  const r = seed();
  publish(r.reader, pos(7, 60 * SEC, OUTSIDE));
  await r.cycle(60 * SEC);
  const stale = publish(r.reader, pos(7, 30 * SEC, INSIDE)); // older fix time than the cursor
  await r.cycle(90 * SEC);
  assert.equal(r.store.openWaits().length, 0);
  assert.equal(r.store.loadDevice(7)!.state.fixTime, at(60 * SEC));
  assert.equal(r.store.loadDevice(7)!.positionId, stale.id);
  const before = r.reader.calls.positions.length;
  await r.cycle(120 * SEC);
  assert.equal(r.reader.calls.positions.length, before, "not fetched again");
});

test("a sensor configured for the unit is applied to its fixes", async () => {
  const r = seed();
  r.store.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "equals", triggerValue: "true", userId: 1 }, new Date(T0 - 1000));
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  publish(r.reader, pos(7, 30 * SEC, INSIDE));
  await r.cycle(30 * SEC);
  assert.equal(r.store.openWaits()[0]!.mode, "sensor");
  publish(r.reader, pos(7, 60 * SEC, INSIDE, { attributes: { door: true } }));
  await r.cycle(60 * SEC);
  assert.equal(r.store.openWaits()[0]!.sensorAt, at(60 * SEC));
});

test("a geofence that became controlled while the unit was inside gives a low-confidence entry", async () => {
  const r = rig();
  r.reader.geofences = [geofenceInfo(1)];
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0); // not controlled yet: cursor only
  assert.equal(r.store.openWaits().length, 0);
  r.store.setGeofenceConfig({ geofenceId: 1, controlled: true, thresholdMin: 30, userId: 1 }, new Date(T0 + 40 * SEC));
  publish(r.reader, pos(7, 60 * SEC, INSIDE));
  await r.cycle(60 * SEC);
  assert.equal(r.store.openWaits()[0]!.lowConfidence, true);
});

test("cycle order is processFixes, tick, reconcile", async () => {
  // processFixes before tick: the unit left before the limit, the wait is closed and never flagged exceeded.
  const a = seed();
  publish(a.reader, pos(7, 0, INSIDE));
  await a.cycle(0);
  publish(a.reader, pos(7, 20 * MIN, OUTSIDE));
  await a.cycle(40 * MIN);
  assert.equal(a.store.openWaits().length, 0);
  assert.equal(a.effects.length, 0);
  // tick before reconcile: past the limit and the device vanished in the same cycle => exceeded is pushed, then closed.
  const b = seed();
  publish(b.reader, pos(7, 0, INSIDE));
  publish(b.reader, pos(8, 0, OUTSIDE));
  await b.cycle(0);
  b.reader.devices = b.reader.devices.filter((d) => d.id !== 7);
  await b.cycle(40 * MIN);
  assert.equal(b.effects.length, 1);
  assert.equal(b.effects[0]!.push, true);
  assert.equal(b.store.openWaits().length, 0);
});

test("a wait past its threshold is flagged exceeded once, the effect carries the stored wait id, and it survives a restart", async () => {
  const store = new WaitStore(":memory:");
  const reader = fakeReader();
  const r = rig({}, store, reader);
  seed(r);
  publish(reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  await r.cycle(29 * MIN);
  assert.equal(r.effects.length, 0);
  await r.cycle(31 * MIN);
  assert.equal(r.effects.length, 1);
  const e = r.effects[0]!;
  assert.equal(e.push, true);
  assert.equal(e.wait.id, store.openWaits()[0]!.id);
  assert.equal(e.wait.exceededAt, at(30 * MIN));
  assert.equal(store.openWaits()[0]!.exceededNotifiedAt, at(31 * MIN));
  await r.cycle(32 * MIN);
  const again = rig({}, store, reader); // a restart: same database
  await again.cycle(33 * MIN);
  assert.equal(r.effects.length, 1);
  assert.equal(again.effects.length, 0);
});

test("effects created in the same batch as their wait carry the new wait id", async () => {
  const r = seed();
  r.store.setSensor({ deviceId: 7, attributeKey: "door", triggerKind: "equals", triggerValue: "true", userId: 1 }, new Date(T0 - 1000));
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  // Entered, then the door opened 35 min later: seen all at once through replay. Exceeded is recorded, no push.
  r.reader.history.get(7)!.push(pos(7, 10 * SEC, INSIDE));
  publish(r.reader, pos(7, 35 * MIN, INSIDE, { attributes: { door: true } }));
  await r.cycle(35 * MIN);
  assert.equal(r.effects.length, 1);
  assert.equal(r.effects[0]!.push, false);
  assert.equal(r.effects[0]!.wait.id, r.store.openWaits()[0]!.id);
});

test("lastCycleAt is persisted after a successful cycle and not after a failed one", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  assert.equal(r.store.lastCycleAt(), at(0));
  r.reader.fail.devices = new TraccarError("transient", "x", "/api/devices");
  await r.cycle(30 * SEC);
  assert.equal(r.store.lastCycleAt(), at(0));
});

test("a failed devices or geofences fetch changes nothing: no waits closed, no tick, cycle counted as failed", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  for (const which of ["devices", "geofences"] as const) {
    r.reader.fail[which] = new TraccarError("transient", "x", "/api/x");
    await r.cycle(45 * MIN);
    assert.equal(r.store.openWaits().length, 1, which);
    assert.equal(r.effects.length, 0, which);
    r.reader.fail[which] = null;
  }
  assert.equal(r.detector.status().consecutiveFailures, 2);
});

test("an EMPTY devices or geofences list never closes waits", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  r.reader.geofences = [];
  await r.cycle(MIN);
  assert.equal(r.store.openWaits().length, 1);
  r.reader.geofences = [geofenceInfo(1)];
  r.reader.devices = [];
  await r.cycle(2 * MIN);
  assert.equal(r.store.openWaits().length, 1);
});

test("absent from a successful non-empty list: geofence => closed_by_config, device => device_removed", async () => {
  const r = seed();
  CTRL(r.store, 2);
  r.reader.geofences = [geofenceInfo(1), geofenceInfo(2, FAR)];
  publish(r.reader, pos(7, 0, INSIDE));
  publish(r.reader, pos(8, 0, OUTSIDE));
  await r.cycle(0);
  assert.equal(r.store.openWaits().length, 1);
  r.reader.geofences = [geofenceInfo(2, FAR)];
  await r.cycle(MIN);
  assert.equal(r.store.openWaits().length, 0);
  const closed = r.store.waitsForDevice(7)[0]!;
  assert.deepEqual([closed.status, closed.endReason, closed.endedAt], ["closed", "closed_by_config", at(MIN)]);

  r.reader.geofences = [geofenceInfo(1), geofenceInfo(2, FAR)];
  publish(r.reader, pos(9, 2 * MIN, INSIDE));
  await r.cycle(2 * MIN);
  assert.equal(r.store.openWaits().length, 1);
  r.reader.devices = r.reader.devices.filter((d) => d.id !== 9);
  await r.cycle(3 * MIN);
  assert.equal(r.store.waitsForDevice(9)[0]!.endReason, "device_removed");
});

test("setting a geofence controlled=false closes its open waits as closed_by_config, even without a Traccar change", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  r.store.setGeofenceConfig({ geofenceId: 1, controlled: false, thresholdMin: 30, userId: 1 }, new Date(T0 + 10 * SEC));
  await r.cycle(MIN);
  assert.equal(r.store.openWaits().length, 0);
  assert.equal(r.store.waitsForDevice(7)[0]!.endReason, "closed_by_config");
});

test("a controlled geofence whose area becomes unsupported keeps its waits open and frozen, and warns once", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  r.reader.geofences = [geofenceInfo(1, "LINESTRING (1 1, 2 2)")];
  publish(r.reader, pos(7, MIN, OUTSIDE)); // would be an exit if the geofence were evaluated
  await r.cycle(MIN);
  await r.cycle(2 * MIN);
  const [w] = r.store.openWaits();
  assert.equal(w!.status, "open");
  assert.equal(w!.endedAt, null);
  assert.equal(r.logs.filter((l) => l.event === "wait.geofence.unsupported").length, 1);
  // Frozen also against the clock: no exceeded for a unit we can no longer place.
  await r.cycle(45 * MIN);
  assert.equal(r.effects.length, 0);
  assert.equal(r.store.openWaits()[0]!.exceededAt, null);
  // Only an explicit un-control closes it.
  r.store.setGeofenceConfig({ geofenceId: 1, controlled: false, thresholdMin: 30, userId: 1 }, new Date(T0 + 46 * MIN));
  await r.cycle(46 * MIN);
  assert.equal(r.store.openWaits().length, 0);
});

test("the unsupported-shape warning is per area text and forgotten once the geofence leaves the list", async () => {
  const r = seed();
  CTRL(r.store, 2);
  r.reader.geofences = [geofenceInfo(1, "LINESTRING (1 1, 2 2)"), geofenceInfo(2, FAR)];
  await r.cycle(0);
  r.reader.geofences = [geofenceInfo(1, "POINT (1 1)"), geofenceInfo(2, FAR)];
  await r.cycle(MIN); // new text: warns again
  r.reader.geofences = [geofenceInfo(2, FAR)];
  await r.cycle(2 * MIN);
  r.reader.geofences = [geofenceInfo(1, "POINT (1 1)"), geofenceInfo(2, FAR)];
  await r.cycle(3 * MIN); // pruned meanwhile: warns again
  assert.equal(r.logs.filter((l) => l.event === "wait.geofence.unsupported").length, 3);
  assert.ok(r.logs.every((l) => !JSON.stringify(l.fields ?? {}).includes("LINESTRING")), "never the raw WKT");
});

test("a device whose position was not delivered is not refreshed: its waits get no exceeded and no push", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  const p = publish(r.reader, pos(7, 20 * MIN, INSIDE));
  r.reader.byId.delete(p.id); // listed in devices but missing from the positions chunk
  await r.cycle(40 * MIN);
  await r.cycle(41 * MIN);
  assert.equal(r.effects.length, 0);
  assert.equal(r.store.openWaits()[0]!.exceededAt, null);
  r.reader.byId.set(p.id, p); // delivered at last: now it is refreshed and the clock check applies
  await r.cycle(42 * MIN);
  assert.equal(r.effects.length, 1);
});

test("a device whose replay keeps failing never produces exceeded", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  await r.cycle(0);
  r.reader.fail.replay.set(7, new TraccarError("transient", "x", "/api/positions"));
  publish(r.reader, pos(7, 10 * SEC, INSIDE)); // containment change => replay wanted, and failing
  await r.cycle(10 * SEC);
  publish(r.reader, pos(8, 0, INSIDE)); // another device, healthy, keeps cycles going
  await r.cycle(45 * MIN);
  assert.equal(r.effects.filter((e) => e.wait.deviceId === 7).length, 0);
  assert.equal(r.store.openWaits().filter((w) => w.deviceId === 7).length, 0);
});

test("healthy devices still tick while another device is stale", async () => {
  const r = seed();
  publish(r.reader, pos(8, 0, INSIDE));
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  const p = publish(r.reader, pos(7, 20 * MIN, INSIDE));
  r.reader.byId.delete(p.id);
  await r.cycle(40 * MIN);
  assert.deepEqual(r.effects.map((e) => e.wait.deviceId), [8]);
});

test("backoff: transient 30s, 60s, 120s ... capped at 5 min; auth 15 min; protocol 5 min", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map((n) => backoffMs("transient", n)), [30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
  assert.equal(backoffMs("auth", 1), 15 * 60_000);
  assert.equal(backoffMs("auth", 7), 15 * 60_000);
  assert.equal(backoffMs("protocol", 1), 5 * 60_000);
});

test("the next run is armed after the poll interval on success and after the backoff on failure; success resets", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  r.detector.start();
  await r.detector.idle();
  assert.deepEqual(r.delays, [30_000]);
  r.reader.fail.devices = new TraccarError("transient", "x", "/api/devices");
  await r.detector.runOnce();
  await r.detector.runOnce();
  await r.detector.runOnce();
  assert.deepEqual(r.delays.slice(1), [30_000, 60_000, 120_000]);
  assert.equal(r.detector.status().lastErrorKind, "transient");
  r.reader.fail.devices = new TraccarError("auth", "x", "/api/devices", 401);
  await r.detector.runOnce();
  assert.equal(r.delays.at(-1), 15 * 60_000);
  assert.ok(r.logs.some((l) => l.level === "error" && l.event === "wait.cycle.failed"));
  r.reader.fail.devices = null;
  await r.detector.runOnce();
  assert.equal(r.delays.at(-1), 30_000);
  assert.equal(r.detector.status().consecutiveFailures, 0);
  assert.equal(r.detector.status().lastErrorKind, null);
});

test("an unexpected error is a protocol-class failure and never escapes runOnce", async () => {
  const r = seed();
  r.reader.fail.devices = new Error("boom");
  await r.detector.runOnce();
  assert.equal(r.detector.status().lastErrorKind, "unexpected");
  assert.equal(r.delays.at(-1), 5 * 60_000);
});

test("only one cycle runs at a time: a second runOnce joins the one in flight", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  await Promise.all([r.detector.runOnce(), r.detector.runOnce(), r.detector.runOnce()]);
  assert.equal(r.reader.calls.devices, 1);
});

test("stop() cancels the timer and no further cycle starts; an aborted Traccar call is not an error", async () => {
  const r = seed();
  r.detector.start();
  await r.detector.idle();
  r.detector.stop();
  await r.detector.runOnce();
  assert.equal(r.reader.calls.devices, 1);

  const ctl = new AbortController();
  const q = seed(rig({ signal: ctl.signal }));
  q.reader.fail.devices = new TraccarError("aborted", "x", "/api/devices");
  ctl.abort();
  await q.detector.runOnce();
  assert.equal(q.detector.status().consecutiveFailures, 0);
  assert.ok(!q.logs.some((l) => l.level === "error"));
});

test("the disabled detector reports why, never touches Traccar and never fails", async () => {
  const d = createDisabledDetector("WAIT_TRACCAR_TOKEN is not set");
  d.start();
  await d.runOnce();
  await d.idle();
  d.stop();
  const s = d.status();
  assert.equal(s.enabled, false);
  assert.equal(s.reason, "WAIT_TRACCAR_TOKEN is not set");
  assert.equal(s.running, false);
});

// --- effects outbox ---

import { MAX_OUTBOX_ATTEMPTS, MAX_OUTBOX_AGE_MS } from "../src/detector";

test("outbox: a delivered effect leaves the outbox and is handed over exactly once", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  await r.cycle(31 * MIN);
  await r.cycle(32 * MIN);
  assert.equal(r.effects.length, 1);
  assert.equal(r.store.outboxPending(10).length, 0);
});

test("outbox: a failing handler keeps the row, which is retried on later cycles until it succeeds", async () => {
  let fail = true;
  const delivered: number[] = [];
  const r = seed(rig({ onEffects: async (e) => { if (fail) throw new Error("push down"); delivered.push(...e.map((x) => x.wait.id as number)); } }));
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  await r.cycle(31 * MIN);
  assert.equal(r.store.outboxPending(10).length, 1);
  assert.ok(r.logs.some((l) => l.level === "warn" && l.event === "wait.outbox.failed"));
  await r.cycle(32 * MIN);
  assert.equal(r.store.outboxPending(10).length, 1);
  fail = false;
  await r.cycle(33 * MIN);
  assert.equal(delivered.length, 1);
  assert.equal(r.store.outboxPending(10).length, 0);
  await r.cycle(34 * MIN);
  assert.equal(delivered.length, 1);
});

test("outbox: a crash between persist and dispatch is redelivered by the next process", async () => {
  const store = new WaitStore(":memory:");
  const reader = fakeReader();
  // First process: the handler never gets to finish (simulated by a throw), the exceeded state is already persisted.
  const first = rig({ onEffects: () => { throw new Error("killed"); } }, store, reader);
  seed(first);
  publish(reader, pos(7, 0, INSIDE));
  await first.cycle(0);
  await first.cycle(31 * MIN);
  assert.equal(store.openWaits()[0]!.exceededNotifiedAt, at(31 * MIN));
  assert.equal(store.outboxPending(10).length, 1);
  // Second process on the same database: the tick has nothing new to say, yet the effect is delivered.
  const second = rig({}, store, reader);
  await second.cycle(32 * MIN);
  assert.equal(second.effects.length, 1);
  assert.equal(second.effects[0]!.wait.exceededAt, at(30 * MIN));
  assert.equal(store.outboxPending(10).length, 0);
});

test("outbox: rows are dropped with an error log after too many attempts or too much age", async () => {
  const r = seed(rig({ onEffects: () => { throw new Error("down"); } }));
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  for (let i = 0; i < MAX_OUTBOX_ATTEMPTS + 2; i++) await r.cycle((31 + i) * MIN);
  assert.equal(r.store.outboxPending(10).length, 0);
  assert.ok(r.logs.some((l) => l.level === "error" && l.event === "wait.outbox.dropped"));

  const old = seed(rig({ onEffects: () => { throw new Error("down"); } }));
  publish(old.reader, pos(7, 0, INSIDE));
  await old.cycle(0);
  await old.cycle(31 * MIN);
  assert.equal(old.store.outboxPending(10).length, 1);
  await old.cycle(31 * MIN + MAX_OUTBOX_AGE_MS + MIN);
  assert.equal(old.store.outboxPending(10).length, 0);
  assert.ok(old.logs.some((l) => l.event === "wait.outbox.dropped"));
});

test("outbox: without a handler nothing is queued", async () => {
  const r = seed(rig({ onEffects: undefined }));
  publish(r.reader, pos(7, 0, INSIDE));
  await r.cycle(0);
  await r.cycle(31 * MIN);
  assert.equal(r.store.outboxPending(10).length, 0);
});

// --- degraded status ---

test("status.degraded: null while healthy, 'stalled' after 5 poll intervals without a success, 'auth' in auth backoff", async () => {
  const r = seed();
  publish(r.reader, pos(7, 0, OUTSIDE));
  assert.equal(r.detector.status().degraded, null);
  r.clock.t = at(5 * 30 * SEC);
  assert.equal(r.detector.status().degraded, null, "exactly 5 x poll is not yet stalled");
  r.clock.t = at(5 * 30 * SEC + 1);
  assert.equal(r.detector.status().degraded, "stalled", "never succeeded since creation");
  await r.cycle(5 * 30 * SEC + 2);
  assert.equal(r.detector.status().degraded, null);
  r.clock.t = at(400 * SEC);
  assert.equal(r.detector.status().degraded, "stalled");
  await r.cycle(400 * SEC);
  r.reader.fail.devices = new TraccarError("transient", "x", "/api/devices");
  await r.cycle(430 * SEC);
  assert.equal(r.detector.status().degraded, null, "a short outage is not degraded");
  r.reader.fail.devices = new TraccarError("auth", "x", "/api/devices", 401);
  await r.cycle(460 * SEC);
  assert.equal(r.detector.status().degraded, "auth");
  r.reader.fail.devices = null;
  await r.cycle(490 * SEC);
  assert.equal(r.detector.status().degraded, null);
});

test("the disabled detector is never degraded", () => {
  assert.equal(createDisabledDetector("x").status().degraded, null);
});
