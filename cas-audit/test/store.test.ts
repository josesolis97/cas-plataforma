import { test } from "node:test";
import assert from "node:assert/strict";
import { retentionCutoff, VisitStore, type VisitInput } from "../src/store";

const base: VisitInput = {
  ts: "2026-01-01T10:00:00.000Z", kind: "open", userId: 1, email: "a@b.c", name: "Ann", ip: "1.2.3.4", country: "AR",
  userAgent: "UA-1", deviceType: "desktop", os: "Windows", osVersion: "11", browser: "Chrome", browserVersion: "126",
  model: null, standalone: false, screen: "1920x1080", language: "es-AR", timezone: "America/Argentina/Buenos_Aires",
};
const at = (iso: string, over: Partial<VisitInput> = {}): VisitInput => ({ ...base, ts: iso, ...over });
const MIN = 60_000;

test("round-trips a visit, newest first, with filters", () => {
  const s = new VisitStore(":memory:");
  s.record(at("2026-01-01T10:00:00.000Z"), 10 * MIN);
  s.record(at("2026-01-02T10:00:00.000Z", { userId: 2, standalone: true }), 10 * MIN);
  const all = s.list({ limit: 100 });
  assert.deepEqual(all.map((v) => v.userId), [2, 1]);
  assert.equal(all[0]?.standalone, true);
  assert.equal(all[1]?.timezone, "America/Argentina/Buenos_Aires");
  assert.equal(s.list({ userId: 1, limit: 100 }).length, 1);
  assert.equal(s.list({ from: "2026-01-02T00:00:00.000Z", limit: 100 }).length, 1);
  assert.equal(s.list({ to: "2026-01-01T23:59:59.000Z", limit: 100 }).length, 1);
  assert.equal(s.list({ limit: 1 }).length, 1);
});

test("dedupes an open from the same user + UA within the window", () => {
  const s = new VisitStore(":memory:");
  assert.equal(s.record(at("2026-01-01T10:00:00.000Z"), 10 * MIN), true);
  assert.equal(s.record(at("2026-01-01T10:09:00.000Z"), 10 * MIN), false);
  assert.equal(s.record(at("2026-01-01T10:09:00.000Z", { userAgent: "UA-2" }), 10 * MIN), true);
  assert.equal(s.record(at("2026-01-01T10:09:00.000Z", { userId: 2 }), 10 * MIN), true);
  assert.equal(s.record(at("2026-01-01T10:11:00.000Z"), 10 * MIN), true);
  assert.equal(s.list({ limit: 100 }).length, 4);
});

test("a login is never dropped, and it suppresses a following open", () => {
  const s = new VisitStore(":memory:");
  assert.equal(s.record(at("2026-01-01T10:00:00.000Z", { kind: "login" }), 10 * MIN), true);
  assert.equal(s.record(at("2026-01-01T10:01:00.000Z", { kind: "login" }), 10 * MIN), true);
  assert.equal(s.record(at("2026-01-01T10:02:00.000Z"), 10 * MIN), false);
});

test("retention purges only rows older than the cutoff", () => {
  const s = new VisitStore(":memory:");
  s.record(at("2025-09-01T10:00:00.000Z"), 0);
  s.record(at("2025-12-31T10:00:00.000Z", { userAgent: "x" }), 0);
  const cutoff = retentionCutoff(new Date("2026-01-01T00:00:00.000Z"), 90);
  assert.equal(cutoff, "2025-10-03T00:00:00.000Z");
  assert.equal(s.purgeBefore(cutoff), 1);
  assert.equal(s.list({ limit: 100 }).length, 1);
});
