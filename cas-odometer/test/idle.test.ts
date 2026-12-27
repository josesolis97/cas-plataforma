import { test } from "node:test";
import assert from "node:assert/strict";
import { detectIdle, idleDevices, parseIdleMinutes, type RoutePoint } from "../src/idle";

const T0 = Date.parse("2026-12-26T23:00:00.000Z");
const S = 1000;
const MIN = 60 * S;
/** Posición a `sec` segundos de T0 */
const p = (sec: number, kmh: number, ignition: boolean | null = true): RoutePoint => ({ t: T0 + sec * S, kmh, ignition, lat: -34.5 - sec / 1e6, lng: -58.7 });

test("an idle stretch runs from its first idle fix to the first fix that is not idle", () => {
  const pts = [p(0, 40), p(30, 0), ...Array.from({ length: 40 }, (_, i) => p(60 + i * 30, 1)), p(1290, 25)];
  const eps = detectIdle(pts);
  assert.equal(eps.length, 1);
  assert.equal(eps[0]!.startMs, T0 + 30 * S);
  assert.equal(eps[0]!.endMs, T0 + 1290 * S);
  assert.equal(eps[0]!.lat, pts[1]!.lat);
});

test("ignition off ends the episode; ignition unknown never counts as idle", () => {
  const eps = detectIdle([p(0, 0), p(300, 0), p(600, 0, false), p(900, 0, null), p(1200, 0, null)]);
  assert.deepEqual(eps.map((e) => [e.startMs - T0, e.endMs - T0]), [[0, 600 * S]]);
});

test("a gap longer than 5 min cuts the episode at its last idle fix", () => {
  const eps = detectIdle([p(0, 0), p(120, 0), p(120 + 6 * 60, 0), p(120 + 6 * 60 + 120, 0), p(120 + 6 * 60 + 180, 50)]);
  assert.deepEqual(eps.map((e) => (e.endMs - e.startMs) / MIN), [2, 3]);
});

test("episodes shorter than the minimum are dropped and fixes may arrive unordered", () => {
  assert.deepEqual(detectIdle([p(30, 20), p(0, 0)]), []);
  const eps = detectIdle([p(200, 30), p(0, 0), p(100, 2)]);
  assert.equal(eps.length, 1);
  assert.equal(eps[0]!.endMs - eps[0]!.startMs, 200 * S);
});

test("an episode still open at the end of the day closes at its last fix", () => {
  const eps = detectIdle([p(0, 0), p(60, 0), p(120, 0)]);
  assert.equal(eps[0]!.endMs, T0 + 120 * S);
});

test("idle devices: own group or any ancestor with the control on, cycles stop", () => {
  const groups = [
    { id: 96, parentId: null, idleMinutes: 10 },
    { id: 97, parentId: 96, idleMinutes: null },
    { id: 50, parentId: null, idleMinutes: null },
    { id: 1, parentId: 2, idleMinutes: null },
    { id: 2, parentId: 1, idleMinutes: null },
  ];
  const devices = [
    { id: 476, groupId: 96 },
    { id: 9, groupId: 97 },
    { id: 3, groupId: 50 },
    { id: 4, groupId: null },
    { id: 5, groupId: 1 },
    { id: 6, groupId: 404 },
  ];
  assert.deepEqual(idleDevices(devices, groups), [9, 476]);
});

test("group minutes: integers 1..120, as number or text", () => {
  assert.equal(parseIdleMinutes(10), 10);
  assert.equal(parseIdleMinutes("15"), 15);
  assert.equal(parseIdleMinutes(0), null);
  assert.equal(parseIdleMinutes(121), null);
  assert.equal(parseIdleMinutes(1.5), null);
  assert.equal(parseIdleMinutes(undefined), null);
});
