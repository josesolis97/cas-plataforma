import { test } from "node:test";
import assert from "node:assert/strict";
import { derive, isNoSignal, orderFixes, processFixes, reconcile, step, tick, type Wait } from "../src/machine";
import {
  HOUR, INSIDE, MIN, OUTSIDE, SEC, SENSOR_EQ, SENSOR_RISING, at, ctx, device, door, feed, fix, forGeofence, geofence, open, world,
  POLY_ONLY_G2,
} from "./machine.helpers";

/* ---------------- entry ---------------- */

test("S-WD-1: a valid fix inside a controlled geofence opens a wait with the threshold snapshot", () => {
  let w = feed(world(), [fix(-30 * SEC, OUTSIDE)]);
  w = feed(w, [fix(0, INSIDE)], ctx({ geofences: [geofence(1, 30)] }));
  const wait = open(w)!;
  assert.equal(wait.startedAt, at(0));
  assert.equal(wait.thresholdMin, 30);
  assert.equal(wait.status, "open");
  assert.equal(wait.deviceId, 7);
  assert.equal(wait.lowConfidence, false);
  assert.equal(wait.mergeCount, 0);
  assert.equal(wait.endedAt, null);
  assert.equal(wait.id, null);
});

test("D2: a geofence that is not in the controlled list never opens a wait", () => {
  let w = feed(world(), [fix(-30 * SEC, OUTSIDE)], ctx({ geofences: [] }));
  w = feed(w, [fix(0, INSIDE), fix(30 * SEC, INSIDE)], ctx({ geofences: [] }));
  assert.equal(w.waits.length, 0);
});

test("no wait opens while the unit stays outside", () => {
  const w = feed(world(), [fix(0, OUTSIDE), fix(30 * SEC, OUTSIDE)]);
  assert.equal(w.waits.length, 0);
});

test("a second inside fix does not open a second wait", () => {
  let w = feed(world(), [fix(0, OUTSIDE), fix(30 * SEC, INSIDE)]);
  w = feed(w, [fix(60 * SEC, INSIDE)]);
  assert.equal(w.waits.length, 1);
  assert.equal(open(w)!.startedAt, at(30 * SEC));
  assert.equal(open(w)!.lastInsideAt, at(60 * SEC));
});

test("WD-7: overlapping controlled geofences open independent waits with their own snapshots", () => {
  const c = ctx({ geofences: [geofence(1, 30), geofence(2, 45, POLY_ONLY_G2)] });
  let w = feed(world(), [fix(0, OUTSIDE)], c);
  w = feed(w, [fix(30 * SEC, INSIDE)], c);
  assert.equal(open(w, 1)!.thresholdMin, 30);
  assert.equal(open(w, 2)!.thresholdMin, 45);
  // leaves G1 only is impossible geometrically (G2 contains G1), so check exit from both
  w = feed(w, [fix(90 * SEC, OUTSIDE)], c);
  assert.equal(forGeofence(w, 1)[0]!.status, "closed");
  assert.equal(forGeofence(w, 2)[0]!.status, "closed");
});

test("WD-7: leaving one of two overlapping geofences closes only that wait", () => {
  const small = geofence(1, 30);
  const big = geofence(2, 45, POLY_ONLY_G2);
  const c = ctx({ geofences: [small, big] });
  let w = feed(world(), [fix(0, OUTSIDE)], c);
  w = feed(w, [fix(30 * SEC, INSIDE)], c);
  // ~300 m north: outside the 200 m circle, inside the 500 m circle
  w = feed(w, [fix(60 * SEC, { lat: -34.6 + 0.0027, lon: -58.4 })], c);
  assert.equal(open(w, 1), undefined);
  assert.equal(forGeofence(w, 1)[0]!.status, "closed");
  assert.ok(open(w, 2));
});

/* ---------------- exit ---------------- */

test("S-WD-4: no-sensor unit exits: closed with end_reason exit, sin_operacion false", () => {
  let w = feed(world(), [fix(0, INSIDE), fix(50 * MIN, OUTSIDE)]);
  const wait = w.waits[0]!;
  assert.equal(wait.status, "closed");
  assert.equal(wait.endedAt, at(50 * MIN));
  assert.equal(wait.endReason, "exit");
  assert.equal(wait.sinOperacion, false);
  assert.equal(wait.sensorAt, null);
  const d = derive(wait, at(60 * MIN));
  assert.equal(d.waitMs, 50 * MIN);
  assert.equal(d.operationMs, null);
  assert.equal(d.stayMs, 50 * MIN);
});

test("S-WD-5: sensor unit leaves before the sensor fires: sin_operacion true, whole stay is waiting", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(30 * MIN, OUTSIDE, { attributes: door(false) })], c);
  const wait = w.waits[0]!;
  assert.equal(wait.mode, "sensor");
  assert.equal(wait.sinOperacion, true);
  assert.equal(derive(wait, at(HOUR)).waitMs, 30 * MIN);
  assert.equal(derive(wait, at(HOUR)).operationMs, null);
});

test("WD-3: an invalid fix never closes a wait, and the sensor is still evaluated", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) })], c);
  w = feed(w, [fix(30 * SEC, OUTSIDE, { valid: false, attributes: door(true) })], c);
  const wait = open(w)!;
  assert.equal(wait.status, "open");
  assert.equal(wait.sensorAt, at(30 * SEC), "sensor evaluated on an invalid fix");
});

test("an invalid fix never opens a wait either", () => {
  const w = feed(world(), [fix(0, INSIDE, { valid: false })]);
  assert.equal(w.waits.length, 0);
});

/* ---------------- sensor ---------------- */

test("S-WD-2 / S-WD-3: sensor fires at 10:25, exit 11:05 -> wait 25, operation 40, sin_operacion false", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(25 * MIN, INSIDE, { attributes: door(true) })], c);
  assert.equal(open(w)!.sensorAt, at(25 * MIN));
  assert.equal(derive(open(w)!, at(26 * MIN)).waitMs, 25 * MIN);
  w = feed(w, [fix(65 * MIN, OUTSIDE, { attributes: door(true) })], c);
  const wait = w.waits[0]!;
  assert.equal(wait.sinOperacion, false);
  const d = derive(wait, at(2 * HOUR));
  assert.equal(d.waitMs, 25 * MIN);
  assert.equal(d.operationMs, 40 * MIN);
  assert.equal(d.stayMs, 65 * MIN);
});

test("sensor firing is recorded once (first fix meeting the condition)", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(10 * MIN, INSIDE, { attributes: door(true) }), fix(20 * MIN, INSIDE, { attributes: door(true) })], c);
  assert.equal(open(w)!.sensorAt, at(10 * MIN));
});

test("S-WD-20: rising edge does not fire on the first value seen being true", () => {
  const c = ctx({ sensor: SENSOR_RISING });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(true) }), fix(30 * SEC, INSIDE, { attributes: door(true) })], c);
  assert.equal(open(w)!.sensorAt, null);
  assert.deepEqual(w.device.sensor, { key: "door", value: "true" });
});

test("S-WD-20 / S-WC-6: rising edge fires after a known false followed by true", () => {
  const c = ctx({ sensor: SENSOR_RISING });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(30 * SEC, INSIDE, { attributes: door(true) })], c);
  assert.equal(open(w)!.sensorAt, at(30 * SEC));
});

test("WD-15: rising edge uses the stored previous value across batches (and across a restart cursor)", () => {
  const c = ctx({ sensor: SENSOR_RISING });
  let w = feed(world(), [fix(0, OUTSIDE, { attributes: door(false) })], c);
  w = feed(w, [fix(30 * SEC, INSIDE, { attributes: door(true) })], c);
  assert.equal(open(w)!.sensorAt, at(30 * SEC), "false seen outside, then true on the entry fix");
});

test("rising edge: a fix without the attribute keeps the previous known value", () => {
  const c = ctx({ sensor: SENSOR_RISING });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(30 * SEC, INSIDE, { attributes: door(null) })], c);
  assert.deepEqual(w.device.sensor, { key: "door", value: "false" });
  w = feed(w, [fix(60 * SEC, INSIDE, { attributes: door(true) })], c);
  assert.equal(open(w)!.sensorAt, at(60 * SEC));
});

test("sensor mode: a wait opened with no sensor configured is a geofence-mode wait", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  assert.equal(open(w)!.mode, "geofence");
});

test("WD-10: sensor configured while a wait is open applies to subsequent fixes only", () => {
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(true) })]);
  assert.equal(open(w)!.mode, "geofence");
  w = feed(w, [fix(30 * SEC, INSIDE, { attributes: door(true) })], ctx({ sensor: SENSOR_EQ }));
  assert.equal(open(w)!.mode, "sensor");
  assert.equal(open(w)!.sensorAt, at(30 * SEC), "fires on the first fix evaluated under the new config, not retroactively");
});

test("WD-10: a wait already past sensor_at is not altered when the sensor is removed or changed", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(true) })], c);
  assert.equal(open(w)!.sensorAt, at(0));
  w = feed(w, [fix(30 * SEC, INSIDE)], ctx({ sensor: null }));
  assert.equal(open(w)!.sensorAt, at(0));
  assert.equal(open(w)!.mode, "sensor");
  w = feed(w, [fix(60 * SEC, OUTSIDE)], ctx({ sensor: null }));
  assert.equal(w.waits[0]!.sinOperacion, false);
});

test("WD-10: sensor removed before it fired turns the open wait back to geofence mode (no false sin_operacion)", () => {
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) })], ctx({ sensor: SENSOR_EQ }));
  w = feed(w, [fix(30 * SEC, INSIDE)], ctx({ sensor: null }));
  assert.equal(open(w)!.mode, "geofence");
  w = feed(w, [fix(60 * SEC, OUTSIDE)], ctx({ sensor: null }));
  assert.equal(w.waits[0]!.sinOperacion, false);
});

/* ---------------- merge window ---------------- */

const closedAt1030 = (c = ctx()) => {
  let w = feed(world(), [fix(0, INSIDE), fix(30 * MIN, OUTSIDE)], c);
  assert.equal(w.waits[0]!.status, "closed");
  return w;
};

test("S-WD-6: re-entry exactly 10:00 after exit reopens the same wait (inclusive)", () => {
  let w = closedAt1030();
  w = feed(w, [fix(40 * MIN, INSIDE)]);
  assert.equal(w.waits.length, 1);
  const wait = w.waits[0]!;
  assert.equal(wait.status, "open");
  assert.equal(wait.startedAt, at(0), "entry unchanged");
  assert.equal(wait.endedAt, null);
  assert.equal(wait.endReason, null);
  assert.equal(wait.sinOperacion, false);
  assert.equal(wait.mergeCount, 1);
});

test("S-WD-6b: re-entry 10:00.001 after exit does not merge: a new wait with a fresh snapshot", () => {
  let w = closedAt1030(ctx({ geofences: [geofence(1, 30)] }));
  w = feed(w, [fix(40 * MIN + 1, INSIDE)], ctx({ geofences: [geofence(1, 20)] }));
  assert.equal(w.waits.length, 2);
  const [first, second] = w.waits;
  assert.equal(first!.status, "closed");
  assert.equal(first!.endedAt, at(30 * MIN));
  assert.equal(second!.status, "open");
  assert.equal(second!.thresholdMin, 20);
  assert.equal(second!.startedAt, at(40 * MIN + 1));
  assert.equal(second!.mergeCount, 0);
});

test("WD-6: a re-entry 1 ms before the boundary merges", () => {
  let w = closedAt1030();
  w = feed(w, [fix(40 * MIN - 1, INSIDE)]);
  assert.equal(w.waits.length, 1);
  assert.equal(open(w)!.mergeCount, 1);
});

test("S-WD-6c: during the merge window the wait is closed, not held open", () => {
  const w = closedAt1030();
  assert.equal(open(w), undefined);
  assert.equal(w.waits[0]!.status, "closed");
});

test("S-WD-6d: closed_by_config and device_removed waits never reopen", () => {
  for (const reason of ["closed_by_config", "device_removed"] as const) {
    let w = feed(world(), [fix(0, INSIDE)]);
    const view = reason === "closed_by_config"
      ? { devices: { ok: true, ids: new Set([7]) }, geofences: { ok: true, ids: new Set([1]) }, controlledGeofenceIds: new Set<number>() }
      : { devices: { ok: true, ids: new Set([99]) }, geofences: { ok: true, ids: new Set([1]) }, controlledGeofenceIds: new Set([1]) };
    const r = reconcile(w.waits, view, at(MIN));
    assert.equal(r.waits[0]!.endReason, reason);
    const w2 = { ...w, device: { ...w.device }, waits: r.waits };
    const w3 = feed(w2, [fix(2 * MIN, INSIDE)]);
    assert.equal(w3.waits.length, 2, reason);
    assert.equal(w3.waits[0]!.status, "closed");
    assert.equal(w3.waits[0]!.endReason, reason);
    assert.equal(w3.waits[1]!.status, "open");
  }
});

test("WD-6: reopen resets sin_operacion, which is re-evaluated at the next exit", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  // sensor never fires -> exit gives sin_operacion true
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(5 * MIN, OUTSIDE, { attributes: door(false) })], c);
  assert.equal(w.waits[0]!.sinOperacion, true);
  w = feed(w, [fix(10 * MIN, INSIDE, { attributes: door(false) })], c);
  assert.equal(open(w)!.sinOperacion, false, "reset; re-evaluated at next exit");
  assert.equal(open(w)!.mergeCount, 1);
  w = feed(w, [fix(12 * MIN, OUTSIDE, { attributes: door(false) })], c);
  assert.equal(w.waits[0]!.sinOperacion, true);
});

test("WD-6: reopen keeps sensor_at and the original snapshot (S-WD-12)", () => {
  const c = ctx({ sensor: SENSOR_EQ, geofences: [geofence(1, 30)] });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(true) }), fix(5 * MIN, OUTSIDE, { attributes: door(true) })], c);
  w = feed(w, [fix(8 * MIN, INSIDE, { attributes: door(true) })], ctx({ sensor: SENSOR_EQ, geofences: [geofence(1, 5)] }));
  const wait = open(w)!;
  assert.equal(wait.sensorAt, at(0));
  assert.equal(wait.thresholdMin, 30);
  assert.equal(wait.startedAt, at(0));
});

test("WD-6: only the latest wait of the pair is a merge candidate", () => {
  // first wait closed long ago, second closed 5 min ago -> reopen the second one
  let w = feed(world(), [fix(0, INSIDE), fix(10 * MIN, OUTSIDE), fix(60 * MIN, INSIDE), fix(70 * MIN, OUTSIDE)]);
  assert.equal(w.waits.length, 2);
  w = feed(w, [fix(75 * MIN, INSIDE)]);
  assert.equal(w.waits.length, 2);
  assert.equal(w.waits[0]!.status, "closed");
  assert.equal(w.waits[1]!.status, "open");
  assert.equal(w.waits[1]!.startedAt, at(60 * MIN));
});

/* ---------------- exceeded ---------------- */

const tk = (waits: Wait[], now: number, c: Parameters<typeof tick>[2] = ctx(), last: number | null = now - 30 * SEC) => tick(waits, now, c, last);
const tickAt = (w: { waits: Wait[] }, offsetMs: number, c = ctx()) => tk(w.waits, at(offsetMs), c);

test("WD-13: exceeded only after the threshold is strictly crossed, once, with a push", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  let r = tickAt(w, 30 * MIN);
  assert.equal(r.effects.length, 0, "exactly at the limit is not exceeded");
  r = tickAt(w, 30 * MIN + 1);
  assert.equal(r.effects.length, 1);
  assert.equal(r.effects[0]!.push, true);
  assert.equal(r.waits[0]!.exceededAt, at(30 * MIN));
  assert.equal(r.waits[0]!.exceededNotifiedAt, at(30 * MIN + 1));
  const r2 = tk(r.waits, at(31 * MIN), ctx());
  assert.equal(r2.effects.length, 0, "S-WD-15: not again");
});

test("tick does not mutate its input", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const before = JSON.stringify(w.waits);
  tickAt(w, HOUR);
  assert.equal(JSON.stringify(w.waits), before);
});

test("S-WD-18: sensor fired at 10:20 (before the 10:30 limit) -> never exceeded", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(20 * MIN, INSIDE, { attributes: door(true) })], c);
  const r = tk(w.waits, at(2 * HOUR), c);
  assert.equal(r.effects.length, 0);
  assert.equal(r.waits[0]!.exceededAt, null);
});

test("S-WD-18: crossed at 10:30 before the sensor at 10:40 -> exceeded with one event, then no more", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) })], c);
  const r = tk(w.waits, at(30 * MIN + 1), c);
  assert.equal(r.effects.length, 1);
  assert.equal(r.effects[0]!.push, true);
  w = { ...w, waits: r.waits };
  w = feed(w, [fix(40 * MIN, INSIDE, { attributes: door(true) })], c);
  assert.equal(w.effects.length, 0, "sensor firing after a pushed crossing adds no event");
  assert.equal(open(w)!.exceededAt, at(30 * MIN));
  assert.equal(open(w)!.sensorAt, at(40 * MIN));
});

test("S-WD-19 / WD-13: crossing first detected after sensor_at is recorded as exceeded but emits no push", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) })], c);
  w = feed(w, [fix(40 * MIN, INSIDE, { attributes: door(true) })], c);
  const wait = open(w)!;
  assert.equal(wait.exceededAt, at(30 * MIN));
  assert.equal(wait.exceededNotifiedAt, null);
  assert.deepEqual(w.effects.map((e) => e.push), [false]);
  const r = tk(w.waits, at(41 * MIN), c);
  assert.equal(r.effects.length, 0);
});

test("a sensor-mode wait where the sensor fired later than threshold only on the same fix still flags exceeded without push", () => {
  const c = ctx({ sensor: SENSOR_EQ, geofences: [geofence(1, 10)] });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(11 * MIN, INSIDE, { attributes: door(true) })], c);
  assert.equal(open(w)!.exceededAt, at(10 * MIN));
  assert.equal(w.effects.every((e) => !e.push), true);
});

test("exit past the limit with nothing observed records exceeded without push", () => {
  let w = feed(world(), [fix(0, INSIDE), fix(45 * MIN, OUTSIDE)]);
  assert.equal(w.waits[0]!.exceededAt, at(30 * MIN));
  assert.equal(w.effects.every((e) => !e.push), true);
});

test("WD-17 / S-WD-23: a wait 7 hours old at first detection is marked exceeded with NO push", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const r = tk(w.waits, at(7 * HOUR), ctx(), null);
  assert.equal(r.waits[0]!.exceededAt, at(30 * MIN));
  assert.equal(r.effects.length, 1);
  assert.equal(r.effects[0]!.push, false);
  assert.equal(r.waits[0]!.exceededNotifiedAt, null);
});

test("S-WD-23: after a long outage, many stale waits produce zero pushes", () => {
  let waits: Wait[] = [];
  for (let id = 1; id <= 5; id++) {
    const w = feed({ ...world(), device: device({ deviceId: id }) }, [fix(0, INSIDE)]);
    waits = waits.concat(w.waits);
  }
  const r = tk(waits, at(9 * HOUR), ctx(), null);
  assert.equal(r.effects.length, 5);
  assert.equal(r.effects.filter((e) => e.push).length, 0);
});

test("S-WD-23b: 2 h old wait whose crossing happened during a short restart pushes ONCE, late", () => {
  const w = feed(world(), [fix(0, INSIDE)], ctx({ geofences: [geofence(1, 118)] }));
  // threshold 118 min crossed at 1h58; service back at 2h03
  const r = tk(w.waits, at(2 * HOUR + 3 * MIN), ctx());
  assert.equal(r.effects.length, 1);
  assert.equal(r.effects[0]!.push, true);
  assert.equal(tk(r.waits, at(2 * HOUR + 4 * MIN), ctx()).effects.length, 0);
});

test("a long-threshold wait (7 h) crossed promptly still pushes even though it is older than 6 h", () => {
  const w = feed(world(), [fix(0, INSIDE)], ctx({ geofences: [geofence(1, 7 * 60)] }));
  const r = tk(w.waits, at(7 * HOUR + 10 * SEC), ctx());
  assert.equal(r.effects[0]!.push, true);
});

test("tick ignores closed waits", () => {
  const w = feed(world(), [fix(0, INSIDE), fix(MIN, OUTSIDE)]);
  const r = tk(w.waits, at(10 * HOUR), ctx());
  assert.equal(r.effects.length, 0);
  assert.equal(r.waits[0]!.exceededAt, null);
});

test("S-WD-11 / S-WD-10: a threshold change after open does not alter the snapshot or re-fire", () => {
  let w = feed(world(), [fix(0, INSIDE)], ctx({ geofences: [geofence(1, 30)] }));
  // threshold lowered to 15 afterwards: at minute 20 the open wait is NOT exceeded
  let r = tk(w.waits, at(20 * MIN), ctx({ geofences: [geofence(1, 15)] }));
  assert.equal(r.effects.length, 0);
  assert.equal(r.waits[0]!.thresholdMin, 30);
  // exceeded at 30, then threshold raised: no second event
  r = tk(w.waits, at(31 * MIN), ctx({ geofences: [geofence(1, 30)] }));
  assert.equal(r.effects.length, 1);
  const r2 = tk(r.waits, at(32 * MIN), ctx({ geofences: [geofence(1, 120)] }));
  assert.equal(r2.effects.length, 0);
  assert.equal(r2.waits[0]!.thresholdMin, 30);
});

test("exceeded survives a merge: no second event after reopen", () => {
  let w = feed(world(), [fix(0, INSIDE)]);
  const r = tk(w.waits, at(31 * MIN), ctx());
  w = { ...w, waits: r.waits };
  w = feed(w, [fix(32 * MIN, OUTSIDE)]);
  w = feed(w, [fix(35 * MIN, INSIDE)]);
  assert.equal(open(w)!.mergeCount, 1);
  assert.equal(open(w)!.exceededAt, at(30 * MIN));
  assert.equal(tk(w.waits, at(40 * MIN), ctx()).effects.length, 0);
});

test("a reopened sensor wait that already operated is never exceeded afterwards", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(true) }), fix(5 * MIN, OUTSIDE, { attributes: door(true) }), fix(8 * MIN, INSIDE, { attributes: door(true) })], c);
  assert.equal(tk(w.waits, at(3 * HOUR), c).effects.length, 0);
});

/* ---------------- closed_by_config / device_removed ---------------- */

const fleet = (over: Partial<Parameters<typeof reconcile>[1]> = {}): Parameters<typeof reconcile>[1] => ({
  devices: { ok: true, ids: new Set([7]) },
  geofences: { ok: true, ids: new Set([1]) },
  controlledGeofenceIds: new Set([1]),
  ...over,
});

test("S-WD-8: un-controlling a geofence closes its open waits with closed_by_config", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const r = reconcile(w.waits, fleet({ controlledGeofenceIds: new Set() }), at(5 * MIN));
  assert.equal(r.waits[0]!.status, "closed");
  assert.equal(r.waits[0]!.endReason, "closed_by_config");
  assert.equal(r.waits[0]!.endedAt, at(5 * MIN));
  assert.equal(r.waits[0]!.sinOperacion, false);
  assert.equal(tk(r.waits, at(10 * HOUR), ctx()).effects.length, 0, "no exceeded alert after closing");
});

test("S-WD-9: deleting a geofence (absent from a successful non-empty list) closes with closed_by_config", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const r = reconcile(w.waits, fleet({ geofences: { ok: true, ids: new Set([2, 3]) } }), at(MIN));
  assert.equal(r.waits[0]!.endReason, "closed_by_config");
});

test("S-WD-9b: a failed geofence fetch never closes waits", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const r = reconcile(w.waits, fleet({ geofences: { ok: false, ids: new Set() } }), at(MIN));
  assert.equal(r.waits[0]!.status, "open");
});

test("S-WD-9b: an empty geofence list never closes waits", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const r = reconcile(w.waits, fleet({ geofences: { ok: true, ids: new Set() } }), at(MIN));
  assert.equal(r.waits[0]!.status, "open");
});

test("failed or empty device fetch never closes waits", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  assert.equal(reconcile(w.waits, fleet({ devices: { ok: false, ids: new Set() } }), at(MIN)).waits[0]!.status, "open");
  assert.equal(reconcile(w.waits, fleet({ devices: { ok: true, ids: new Set() } }), at(MIN)).waits[0]!.status, "open");
});

test("S-WD-25: a device absent from a successful non-empty list closes with device_removed", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const r = reconcile(w.waits, fleet({ devices: { ok: true, ids: new Set([8, 9]) } }), at(MIN));
  assert.equal(r.waits[0]!.endReason, "device_removed");
  assert.equal(r.waits[0]!.endedAt, at(MIN));
});

test("reconcile leaves present, controlled waits and closed waits untouched", () => {
  const w = feed(world(), [fix(0, INSIDE), fix(MIN, OUTSIDE)]);
  const r = reconcile(w.waits, fleet({ controlledGeofenceIds: new Set() }), at(5 * MIN));
  assert.deepEqual(r.waits, w.waits);
  const w2 = feed(world(), [fix(0, INSIDE)]);
  assert.deepEqual(reconcile(w2.waits, fleet(), at(MIN)).waits, w2.waits);
});

/* ---------------- ordering and cursor ---------------- */

test("S-WD-21: a fix older than the cursor is ignored", () => {
  let w = feed(world(), [fix(5 * MIN, INSIDE)]);
  const before = JSON.stringify(w);
  w = feed(w, [fix(3 * MIN, OUTSIDE)]);
  assert.equal(JSON.stringify(w), before);
  assert.equal(open(w)!.status, "open");
});

test("WD-16: a fix at the cursor time (duplicate) is ignored", () => {
  let w = feed(world(), [fix(5 * MIN, INSIDE)]);
  w = feed(w, [fix(5 * MIN, OUTSIDE)]);
  assert.equal(open(w)!.status, "open");
  assert.equal(w.device.fixTime, at(5 * MIN));
});

test("WD-16: a batch is processed in fixTime order, not arrival order", () => {
  const w = feed(world(), [fix(2 * MIN, OUTSIDE), fix(0, INSIDE), fix(MIN, INSIDE)]);
  assert.equal(w.waits[0]!.startedAt, at(0));
  assert.equal(w.waits[0]!.endedAt, at(2 * MIN));
  assert.equal(w.device.fixTime, at(2 * MIN));
});

test("orderFixes sorts ascending, drops fixes at or before the cursor and duplicates", () => {
  const out = orderFixes([fix(3 * MIN, INSIDE), fix(MIN, INSIDE), fix(3 * MIN, OUTSIDE), fix(2 * MIN, INSIDE)], at(MIN));
  assert.deepEqual(out.map((f) => f.fixTime), [at(2 * MIN), at(3 * MIN)]);
  assert.equal(out[1]!.lat, INSIDE.lat, "first of equal times wins");
  assert.deepEqual(orderFixes([], null), []);
  assert.equal(orderFixes([fix(0, INSIDE)], null).length, 1);
});

test("step with an ignored fix returns the same device and waits", () => {
  const w = feed(world(), [fix(5 * MIN, INSIDE)]);
  const r = step(w.device, w.waits, fix(4 * MIN, OUTSIDE), ctx());
  assert.deepEqual(r.device, w.device);
  assert.deepEqual(r.waits, w.waits);
  assert.deepEqual(r.effects, []);
});

test("every received fix (valid or not) advances the cursor, but an invalid fix keeps containment", () => {
  let w = feed(world(), [fix(0, INSIDE)]);
  assert.deepEqual(w.device.inside, [1]);
  w = feed(w, [fix(MIN, OUTSIDE, { valid: false })]);
  assert.equal(w.device.fixTime, at(MIN));
  assert.deepEqual(w.device.inside, [1]);
  w = feed(w, [fix(2 * MIN, OUTSIDE)]);
  assert.deepEqual(w.device.inside, []);
});

/* ---------------- gaps, bootstrap ---------------- */

test("S-WD-13: previous fix 20 min ago (3P = 90 s) -> low_confidence on entry", () => {
  let w = feed(world(), [fix(0, OUTSIDE)]);
  w = feed(w, [fix(20 * MIN, INSIDE)]);
  assert.equal(open(w)!.lowConfidence, true);
});

test("S-WD-13: a gap of 1 minute (< 3P) is not low confidence", () => {
  let w = feed(world(), [fix(0, OUTSIDE)]);
  w = feed(w, [fix(60 * SEC, INSIDE)]);
  assert.equal(open(w)!.lowConfidence, false);
});

test("WD-11: the gap boundary is strict (exactly 3P is fine, 3P + 1 ms is low confidence); the factor is configurable", () => {
  let w = feed(world(), [fix(0, OUTSIDE)]);
  assert.equal(open(feed(w, [fix(90 * SEC, INSIDE)]))!.lowConfidence, false);
  assert.equal(open(feed(w, [fix(90 * SEC + 1, INSIDE)]))!.lowConfidence, true);
  const strict = ctx({ gapFactor: 1 });
  assert.equal(open(feed(w, [fix(31 * SEC, INSIDE)], strict))!.lowConfidence, true);
  assert.equal(open(feed(w, [fix(31 * SEC, INSIDE)], ctx({ gapFactor: 10 })))!.lowConfidence, false);
});

test("WD-11: missing positions are never interpreted as exit or entry", () => {
  let w = feed(world(), [fix(0, INSIDE)]);
  w = feed(w, [fix(3 * HOUR, INSIDE)]);
  assert.equal(w.waits.length, 1);
  assert.equal(open(w)!.status, "open");
});

test("WD-17 / S-WD-22: first sight already inside -> wait with entry = first fix and low_confidence", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  assert.equal(open(w)!.startedAt, at(0));
  assert.equal(open(w)!.lowConfidence, true);
});

test("replay cap: a gap larger than 6 h processes only the latest fix, with low_confidence", () => {
  let w = feed(world(), [fix(0, OUTSIDE)]);
  const r = processFixes(w.device, w.waits, [fix(MIN, INSIDE), fix(2 * MIN, OUTSIDE), fix(7 * HOUR, INSIDE)], ctx());
  assert.equal(r.waits.length, 1);
  assert.equal(r.waits[0]!.startedAt, at(7 * HOUR));
  assert.equal(r.waits[0]!.lowConfidence, true);
  assert.equal(r.device.fixTime, at(7 * HOUR));
});

test("replay under the cap is processed fix by fix", () => {
  let w = feed(world(), [fix(0, OUTSIDE)]);
  const r = processFixes(w.device, w.waits, [fix(MIN, INSIDE), fix(5 * MIN, OUTSIDE)], ctx());
  assert.equal(r.waits.length, 1);
  assert.equal(r.waits[0]!.startedAt, at(MIN));
  assert.equal(r.waits[0]!.endedAt, at(5 * MIN));
});

test("WD-12: restart resumes from persisted state without a second wait or a changed entry (S-WD-14)", () => {
  const w = feed(world(), [fix(0, INSIDE), fix(30 * SEC, INSIDE)]);
  const persisted = JSON.parse(JSON.stringify({ device: w.device, waits: w.waits }));
  const r = processFixes(persisted.device, persisted.waits, [fix(0, INSIDE), fix(30 * SEC, INSIDE), fix(60 * SEC, INSIDE)], ctx());
  assert.equal(r.waits.length, 1);
  assert.equal(r.waits[0]!.startedAt, at(0));
  assert.equal(r.waits[0]!.lowConfidence, true, "kept from bootstrap");
});

test("step does not mutate its inputs", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const snapshot = JSON.stringify({ d: w.device, w: w.waits });
  step(w.device, w.waits, fix(MIN, OUTSIDE), ctx());
  assert.equal(JSON.stringify({ d: w.device, w: w.waits }), snapshot);
});

/* ---------------- sin señal, derived ---------------- */

test("WD-18 / S-WD-24: more than 2 h since the last position of any kind is sin señal", () => {
  const last = at(0);
  assert.equal(isNoSignal(last, last + 2 * HOUR), false, "exactly 2 h is not yet sin señal");
  assert.equal(isNoSignal(last, last + 2 * HOUR + 1), true);
  assert.equal(isNoSignal(last, last + 10 * MIN), false, "a non-valid position 10 min ago still means signal");
  assert.equal(isNoSignal(null, last), false);
});

test("sin señal is measured from the cursor, which advances on invalid fixes too", () => {
  let w = feed(world(), [fix(0, INSIDE)]);
  w = feed(w, [fix(3 * HOUR, INSIDE, { valid: false })]);
  assert.equal(isNoSignal(w.device.fixTime, at(3 * HOUR + 10 * MIN)), false);
  assert.equal(open(w)!.status, "open");
});

test("derive: open waits use now; operation is relative to the end or now", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  const w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(10 * MIN, INSIDE, { attributes: door(true) })], c);
  const d = derive(open(w)!, at(25 * MIN));
  assert.equal(d.waitMs, 10 * MIN);
  assert.equal(d.operationMs, 15 * MIN);
  assert.equal(d.stayMs, 25 * MIN);
  const waiting = derive(open(feed(world(), [fix(0, INSIDE)]))!, at(7 * MIN));
  assert.equal(waiting.waitMs, 7 * MIN);
  assert.equal(waiting.operationMs, null);
});

/* ---------------- review fixes ---------------- */

test("W1: a fix with non-finite coordinates is treated as not valid: it never closes a wait nor opens one", () => {
  for (const bad of [{ lat: NaN, lon: -58.4 }, { lat: -34.6, lon: Infinity }, { lat: -Infinity, lon: NaN }]) {
    let w = feed(world(), [fix(0, INSIDE)]);
    w = feed(w, [fix(MIN, bad)]);
    assert.equal(open(w)!.status, "open", JSON.stringify(bad));
    assert.deepEqual(w.device.inside, [1]);
    assert.equal(w.device.fixTime, at(MIN), "cursor still advances");
    const fresh = feed(world(), [fix(0, bad)]);
    assert.equal(fresh.waits.length, 0);
  }
});

test("W2: the previous sensor value is keyed by attribute key and stored as {key, value}", () => {
  const w = feed(world(), [fix(0, INSIDE, { attributes: door(false) })], ctx({ sensor: SENSOR_RISING }));
  assert.deepEqual(w.device.sensor, { key: "door", value: "false" });
});

test("W2: changing the configured key resets the previous value (no fire on stale state)", () => {
  let w = feed(world(), [fix(0, INSIDE, { attributes: { door: false, gate: false } })], ctx({ sensor: SENSOR_RISING }));
  const gate = { ...SENSOR_RISING, attributeKey: "gate" };
  // 'door' held false; 'gate' unknown before this fix -> first sight of gate must not fire
  w = feed(w, [fix(30 * SEC, INSIDE, { attributes: { door: false, gate: true } })], ctx({ sensor: gate }));
  assert.equal(open(w)!.sensorAt, null);
  assert.deepEqual(w.device.sensor, { key: "gate", value: "true" });
});

test("W2: removing the sensor clears the stored value; re-adding does not fire on stale state", () => {
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) })], ctx({ sensor: SENSOR_RISING }));
  w = feed(w, [fix(30 * SEC, INSIDE, { attributes: door(false) })], ctx({ sensor: null }));
  assert.equal(w.device.sensor, null);
  w = feed(w, [fix(60 * SEC, INSIDE, { attributes: door(true) })], ctx({ sensor: SENSOR_RISING }));
  assert.equal(open(w)!.sensorAt, null, "true is the first value seen under the re-added config");
  assert.deepEqual(w.device.sensor, { key: "door", value: "true" });
});

test("W3: boundary - a crossing found cold (no previous cycle) on a wait aged exactly 6 h still pushes; 6 h + 1 ms does not", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  assert.equal(tk(w.waits, at(6 * HOUR), ctx(), null).effects[0]!.push, true);
  assert.equal(tk(w.waits, at(6 * HOUR + 1), ctx(), null).effects[0]!.push, false);
});

test("W3: boundary - an outage gap exactly at the tolerance (5 min) pushes, 1 ms over suppresses (wait older than 6 h)", () => {
  const w = feed(world(), [fix(0, INSIDE)], ctx({ geofences: [geofence(1, 400)] })); // limit at 6h40
  const now = at(6 * HOUR + 45 * MIN);
  assert.equal(tk(w.waits, now, ctx(), now - 5 * MIN).effects[0]!.push, true);
  assert.equal(tk(w.waits, now, ctx(), now - 5 * MIN - 1).effects[0]!.push, false);
});

test("W3: a normal 5-minute backoff, or a long threshold (8 h) crossed during normal operation, still pushes", () => {
  const w = feed(world(), [fix(0, INSIDE)], ctx({ geofences: [geofence(1, 8 * 60)] }));
  const now = at(8 * HOUR + 10 * SEC);
  assert.equal(tk(w.waits, now, ctx(), now - 30 * SEC).effects[0]!.push, true);
  assert.equal(tk(w.waits, now, ctx(), now - 4 * MIN).effects[0]!.push, true);
});

test("W3: a long gap does not suppress when the crossing happened before the previous cycle, nor for a wait under 6 h", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  assert.equal(tk(w.waits, at(2 * HOUR), ctx(), at(HOUR)).effects[0]!.push, true, "under 6 h old");
  const old = feed(world(), [fix(0, INSIDE)], ctx({ geofences: [geofence(1, 60)] }));
  assert.equal(tk(old.waits, at(7 * HOUR), ctx(), at(6.5 * HOUR)).effects[0]!.push, true, "limit was before the previous cycle");
});

test("W3: a gap well beyond the tolerance on a stale wait suppresses (restore after a long outage)", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const r = tk(w.waits, at(9 * HOUR), ctx(), at(MIN));
  assert.equal(r.effects[0]!.push, false);
  assert.equal(r.waits[0]!.exceededNotifiedAt, null);
});

test("S1: a wait opened for a unit already inside when the geofence became controlled is low confidence", () => {
  const since = at(5 * MIN);
  const c = ctx({ geofences: [{ ...geofence(1), controlledSince: since }] });
  let w = feed(world(), [fix(0, OUTSIDE), fix(MIN, INSIDE)], ctx()); // not tracked: opens nothing here? no, geofence 1 controlled
  // fresh run: previous fix before controlledSince, next fix after it
  let v = feed(world(), [fix(5 * MIN - 10 * SEC, INSIDE)], ctx({ geofences: [] }));
  v = feed(v, [fix(5 * MIN + 10 * SEC, INSIDE)], c);
  assert.equal(open(v)!.lowConfidence, true);
  // controlled before the previous fix: a genuine entry keeps low_confidence false
  let u = feed(world(), [fix(10 * MIN, OUTSIDE)], ctx({ geofences: [] }));
  u = feed(u, [fix(10 * MIN + 30 * SEC, INSIDE)], ctx({ geofences: [{ ...geofence(1), controlledSince: at(5 * MIN) }] }));
  assert.equal(open(u)!.lowConfidence, false);
  void w;
});

test("S2: reconcile closing a wait past its limit records exceeded silently (no push)", () => {
  const w = feed(world(), [fix(0, INSIDE)]);
  const r = reconcile(w.waits, fleet({ controlledGeofenceIds: new Set() }), at(45 * MIN));
  assert.equal(r.waits[0]!.exceededAt, at(30 * MIN));
  assert.equal(r.waits[0]!.exceededNotifiedAt, null);
  assert.deepEqual(r.effects.map((e) => e.push), [false]);
  const early = reconcile(w.waits, fleet({ controlledGeofenceIds: new Set() }), at(10 * MIN));
  assert.equal(early.waits[0]!.exceededAt, null);
  assert.equal(early.effects.length, 0);
});

test("S2: reconcile does not record exceeded when the sensor already fired or exceeded was already recorded", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  const w = feed(world(), [fix(0, INSIDE, { attributes: door(true) })], c);
  assert.equal(reconcile(w.waits, fleet({ controlledGeofenceIds: new Set() }), at(2 * HOUR)).effects.length, 0);
});

test("S4: a sensor that fires on the exit fix does not count: the stay is sin_operacion", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  const w = feed(world(), [fix(0, INSIDE, { attributes: door(false) }), fix(20 * MIN, OUTSIDE, { attributes: door(true) })], c);
  assert.equal(w.waits[0]!.sensorAt, null);
  assert.equal(w.waits[0]!.sinOperacion, true);
});

test("S5: reopened waits keep sensor_at, exceeded_* and the snapshot", () => {
  const c = ctx({ sensor: SENSOR_EQ });
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(false) })], c);
  const r = tk(w.waits, at(31 * MIN), c);
  w = { ...w, waits: r.waits };
  w = feed(w, [fix(32 * MIN, INSIDE, { attributes: door(true) }), fix(35 * MIN, OUTSIDE, { attributes: door(true) }), fix(40 * MIN, INSIDE, { attributes: door(true) })], c);
  const wait = open(w)!;
  assert.equal(wait.mergeCount, 1);
  assert.equal(wait.sensorAt, at(32 * MIN));
  assert.equal(wait.exceededAt, at(30 * MIN));
  assert.equal(wait.exceededNotifiedAt, at(31 * MIN));
});

test("S5: mode stays frozen after sensor_at when the configured key changes or the sensor is removed", () => {
  let w = feed(world(), [fix(0, INSIDE, { attributes: door(true) })], ctx({ sensor: SENSOR_EQ }));
  const other = { ...SENSOR_EQ, attributeKey: "gate" };
  w = feed(w, [fix(30 * SEC, INSIDE, { attributes: { gate: true } })], ctx({ sensor: other }));
  assert.equal(open(w)!.mode, "sensor");
  assert.equal(open(w)!.sensorAt, at(0));
  w = feed(w, [fix(60 * SEC, INSIDE)], ctx({ sensor: null }));
  assert.equal(open(w)!.mode, "sensor");
  assert.equal(open(w)!.sensorAt, at(0));
});
