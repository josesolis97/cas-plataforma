import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, addMonths, dateRange, retentionCutoff, dayRange, localDate, localMidnight, nextLocalMidnight } from "../src/localdate";

const BA = "America/Argentina/Buenos_Aires";

test("localDate gives the calendar date in the zone", () => {
  assert.equal(localDate(new Date("2026-03-10T02:59:59Z"), BA), "2026-03-09");
  assert.equal(localDate(new Date("2026-03-10T03:00:00Z"), BA), "2026-03-10");
});

test("localMidnight is local 00:00 expressed as an instant (UTC-3)", () => {
  assert.equal(localMidnight("2026-03-10", BA).toISOString(), "2026-03-10T03:00:00.000Z");
});

test("dayRange spans exactly the local day", () => {
  const r = dayRange("2026-03-10", BA);
  assert.equal(r.from.toISOString(), "2026-03-10T03:00:00.000Z");
  assert.equal(r.to.toISOString(), "2026-03-11T03:00:00.000Z");
});

test("nextLocalMidnight is strictly after now", () => {
  assert.equal(nextLocalMidnight(new Date("2026-03-10T15:00:00Z"), BA).toISOString(), "2026-03-11T03:00:00.000Z");
  assert.equal(nextLocalMidnight(new Date("2026-03-11T03:00:00Z"), BA).toISOString(), "2026-03-12T03:00:00.000Z");
});

test("DST zones: day length follows the transition", () => {
  const ny = "America/New_York";
  const spring = dayRange("2026-03-08", ny); // 23h day
  assert.equal(spring.to.getTime() - spring.from.getTime(), 23 * 3600_000);
  const fall = dayRange("2026-11-01", ny); // 25h day
  assert.equal(fall.to.getTime() - fall.from.getTime(), 25 * 3600_000);
  assert.equal(spring.from.toISOString(), "2026-03-08T05:00:00.000Z");
});

test("addDays crosses month and year boundaries", () => {
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
});

test("dateRange is inclusive and ordered", () => {
  assert.deepEqual(dateRange("2026-02-27", "2026-03-01"), ["2026-02-27", "2026-02-28", "2026-03-01"]);
  assert.deepEqual(dateRange("2026-03-02", "2026-03-01"), []);
});

test("malformed or impossible dates throw", () => {
  for (const bad of ["2026-3-10", "20260310", "2026-02-30", "2026-13-01", "", "2026-03-10T00:00", "abcd-ef-gh"]) {
    assert.throws(() => addDays(bad, 1), /Invalid date/, bad);
    assert.throws(() => localMidnight(bad, BA), /Invalid date/, bad);
    assert.throws(() => dayRange(bad, BA), /Invalid date/, bad);
  }
});

test("zones whose midnight does not exist still start the day on that date", () => {
  for (const [tz, d] of [["America/Havana", "2026-03-08"], ["America/Sao_Paulo", "2018-11-04"]] as const) {
    const start = localMidnight(d, tz);
    assert.equal(localDate(start, tz), d, `${tz} ${d}`);
    assert.equal(localDate(new Date(start.getTime() - 1), tz), addDays(d, -1), `${tz} ${d} previous`);
    const r = dayRange(d, tz);
    const len = r.to.getTime() - r.from.getTime();
    assert.ok(len > 20 * 3600_000 && len <= 24 * 3600_000, `${tz} ${d} length ${len}`);
    assert.equal(localDate(r.to, tz), addDays(d, 1));
  }
});

test("addMonths keeps the day when it exists", () => {
  assert.equal(addMonths("2026-10-28", -12), "2025-10-28");
  assert.equal(addMonths("2026-01-15", 1), "2026-02-15");
  assert.equal(addMonths("2026-01-15", -2), "2025-11-15");
  assert.equal(addMonths("2026-12-31", 1), "2027-01-31");
});

test("addMonths clamps to the last day of a shorter month", () => {
  assert.equal(addMonths("2026-03-31", -1), "2026-02-28");
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(addMonths("2028-02-29", -12), "2027-02-28");
  assert.equal(addMonths("2028-02-29", 12), "2029-02-28");
  assert.equal(addMonths("2028-02-29", -48), "2024-02-29");
});

test("addMonths rejects malformed dates", () => {
  assert.throws(() => addMonths("2026-02-30", 1), /Invalid date/);
});

test("retentionCutoff is local midnight 12 calendar months before today", () => {
  const now = new Date("2026-10-28T15:00:00Z"); // 12:00 in Buenos Aires
  assert.equal(retentionCutoff(now, BA).toISOString(), "2025-10-28T03:00:00.000Z");
});

test("retentionCutoff follows the zone's today, not UTC's (S-WD-16)", () => {
  // 01:00Z on Oct 29 is still Oct 28 in Buenos Aires.
  assert.equal(retentionCutoff(new Date("2026-10-29T01:00:00Z"), BA).toISOString(), "2025-10-28T03:00:00.000Z");
  assert.equal(retentionCutoff(new Date("2026-10-29T03:00:00Z"), BA).toISOString(), "2025-10-29T03:00:00.000Z");
});

test("retentionCutoff: closed 12 months + 1 day ago is purged, 11 months ago is kept", () => {
  const now = new Date("2026-10-28T15:00:00Z");
  const cutoff = retentionCutoff(now, BA).getTime();
  const purged = new Date("2025-10-27T12:00:00Z").getTime(); // 12 months + 1 day
  const kept = new Date("2025-11-28T12:00:00Z").getTime(); // 11 months
  assert.ok(purged < cutoff);
  assert.ok(!(kept < cutoff));
});

test("retentionCutoff on Feb 29 clamps to Feb 28 of the previous year", () => {
  assert.equal(retentionCutoff(new Date("2028-02-29T15:00:00Z"), BA).toISOString(), "2027-02-28T03:00:00.000Z");
});

test("retentionCutoff on Mar 31 and Feb 28 stays well defined", () => {
  assert.equal(retentionCutoff(new Date("2027-02-28T15:00:00Z"), BA).toISOString(), "2026-02-28T03:00:00.000Z");
  assert.equal(retentionCutoff(new Date("2026-03-31T15:00:00Z"), BA).toISOString(), "2025-03-31T03:00:00.000Z");
});
