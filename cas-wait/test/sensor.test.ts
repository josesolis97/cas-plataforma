import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateSensor, readAttribute, type SensorConfig } from "../src/sensor";

const equalsTrue: SensorConfig = { attributeKey: "puertaCarga", triggerKind: "equals", triggerValue: "true" };
const risingTrue: SensorConfig = { ...equalsTrue, triggerKind: "rising" };

test("readAttribute stringifies booleans and numbers, null for missing", () => {
  assert.equal(readAttribute({ puertaCarga: true }, "puertaCarga"), "true");
  assert.equal(readAttribute({ puertaCarga: false }, "puertaCarga"), "false");
  assert.equal(readAttribute({ io: 1 }, "io"), "1");
  assert.equal(readAttribute({ io: "ON" }, "io"), "ON");
  assert.equal(readAttribute({}, "io"), null);
  assert.equal(readAttribute(undefined, "io"), null);
  assert.equal(readAttribute({ io: null }, "io"), null);
});

test("equals fires whenever the current value matches (level)", () => {
  assert.deepEqual(evaluateSensor(equalsTrue, null, "true"), { fired: true, value: "true" });
  assert.deepEqual(evaluateSensor(equalsTrue, "true", "true"), { fired: true, value: "true" });
  assert.deepEqual(evaluateSensor(equalsTrue, "false", "true"), { fired: true, value: "true" });
});

test("equals does not fire on a different or missing value", () => {
  assert.equal(evaluateSensor(equalsTrue, "true", "false").fired, false);
  assert.equal(evaluateSensor(equalsTrue, "true", null).fired, false);
});

test("equals compares numerically-equivalent text loosely (1 vs 1.0), booleans case-insensitively", () => {
  const one: SensorConfig = { attributeKey: "io", triggerKind: "equals", triggerValue: "1" };
  assert.equal(evaluateSensor(one, null, "1.0").fired, true);
  assert.equal(evaluateSensor(equalsTrue, null, "TRUE").fired, true);
});

test("rising fires when a known previous differs from the target and current equals it (S-WD-20)", () => {
  assert.deepEqual(evaluateSensor(risingTrue, "false", "true"), { fired: true, value: "true" });
});

test("rising never fires on first sight, even when the value is the target", () => {
  assert.deepEqual(evaluateSensor(risingTrue, null, "true"), { fired: false, value: "true" });
});

test("rising does not fire when the target was already held (true since before)", () => {
  assert.equal(evaluateSensor(risingTrue, "true", "true").fired, false);
});

test("rising does not fire when the current value is not the target", () => {
  assert.equal(evaluateSensor(risingTrue, "false", "false").fired, false);
  assert.equal(evaluateSensor(risingTrue, "true", "false").fired, false);
});

test("rising with a missing current value stores nothing new and does not fire", () => {
  assert.deepEqual(evaluateSensor(risingTrue, "false", null), { fired: false, value: null });
});

test("rising treats numeric-equivalent text as the same value", () => {
  const one: SensorConfig = { attributeKey: "io", triggerKind: "rising", triggerValue: "1" };
  assert.equal(evaluateSensor(one, "0", "1").fired, true);
  assert.equal(evaluateSensor(one, "1", "1.0").fired, false);
});

test("the value round trip is lossy on purpose: \"true\", true and \"True\" trigger identically, as target and as reading", () => {
  const targets = [String(true), "true", "True"]; // what a stored true, "true" and "True" look like
  const readings = [true, "true", "True"];
  for (const triggerValue of targets) {
    for (const reading of readings) {
      const cfg: SensorConfig = { attributeKey: "k", triggerKind: "equals", triggerValue };
      assert.equal(evaluateSensor(cfg, null, readAttribute({ k: reading }, "k")).fired, true, `${triggerValue} vs ${String(reading)}`);
      const rising: SensorConfig = { ...cfg, triggerKind: "rising" };
      assert.equal(evaluateSensor(rising, "false", readAttribute({ k: reading }, "k")).fired, true);
    }
  }
});
