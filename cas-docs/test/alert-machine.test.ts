import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate, onSendSuccess, CAP, type AlertIntent, type MachineState, type MachineEvent } from "../src/alert-machine";
import type { AlertLine } from "../src/alert-store";

const MIN = 60_000;
const T0 = Date.parse("2026-10-28T15:00:00Z");
const STARTED = "2026-10-28T15:00:00.000Z";

const line = (tempMin = 2, tempMax = 8, product = "Leche", remitoId = 1): AlertLine => ({ remitoId, remitoNumber: `R-${remitoId}`, product, lot: null, tempMin, tempMax });

/** Drives the pure machine like the worker would: an outbox in memory, a clock and a delivery switch. */
class Sim {
  state: unknown = null;
  now = T0;
  outbox: AlertIntent[] = [];
  sent: AlertIntent[] = [];
  events: MachineEvent[] = [];
  constructor(
    public lines: AlertLine[] = [line()],
    public hasRecipients = true,
    public startedAt = STARTED,
  ) {}

  /** Advance the clock then evaluate. `temp` undefined = no position at all. `ageMs` = age of the fix at poll time. */
  poll(advanceMin: number, temp?: unknown, opts: { ageMs?: number; serverAgeMs?: number } = {}) {
    this.now += advanceMin * MIN;
    const position =
      temp === undefined && opts.ageMs === undefined
        ? null
        : { fixTime: this.now - (opts.ageMs ?? 0), serverTime: opts.serverAgeMs === undefined ? null : this.now - opts.serverAgeMs, attributes: { temp1: temp } };
    const pendingAlertEpisodes = this.outbox.filter((o) => !o.kind.endsWith("_recovered")).map((o) => o.episodeSeq);
    const res = evaluate({
      state: this.state,
      trip: { id: 7, startedAt: this.startedAt, coldLines: this.lines },
      position,
      nowMs: this.now,
      hasRecipients: this.hasRecipients,
      pendingAlertEpisodes,
    });
    this.state = res.state;
    this.outbox = this.outbox.filter((o) => !res.dropEpisodes.includes(o.episodeSeq));
    this.outbox.push(...res.alerts);
    this.events.push(...res.events);
    return res;
  }

  /** Every queued row is delivered successfully, in id order. */
  flush() {
    for (const row of this.outbox) {
      this.state = onSendSuccess(this.state, row, this.now);
      this.sent.push(row);
    }
    this.outbox = [];
  }

  get st(): MachineState {
    return this.state as MachineState;
  }
  kinds(list: AlertIntent[] = this.sent) {
    return list.map((r) => r.kind);
  }
}

/** Takes a sim to an excursion whose start alert was SENT; clock at T0+5min. */
function sentExcursion(lines = [line()]) {
  const s = new Sim(lines);
  s.poll(0, 10);
  s.poll(5, 10);
  s.flush();
  return s;
}

// ---- 3.1 sustain, stale, invalid readings, violated lines (S1, S2, S5, S6, S8, S22)

test("S1 excursion alert fires once readings span 5 min of fixTime, not before", () => {
  const s = new Sim();
  assert.deepEqual(s.poll(0, 10).alerts, []);
  assert.equal(s.st.phase, "pending");
  assert.deepEqual(s.poll(4, 10).alerts, []);
  const r = s.poll(1, 10);
  assert.equal(r.alerts.length, 1);
  assert.equal(r.alerts[0]!.kind, "excursion");
  assert.equal(s.st.phase, "excursion");
  s.flush();
  assert.deepEqual(s.poll(1, 10).alerts, []);
  assert.deepEqual(s.kinds(), ["excursion"]);
});

test("S1 the same reading polled again does not advance the sustain timer", () => {
  const s = new Sim();
  s.poll(0, 10);
  s.now += 6 * MIN;
  const res = evaluate({
    state: s.state,
    trip: { id: 7, startedAt: STARTED, coldLines: s.lines },
    position: { fixTime: T0, serverTime: null, attributes: { temp1: 10 } },
    nowMs: T0 + 6 * MIN,
    hasRecipients: true,
    pendingAlertEpisodes: [],
  });
  assert.deepEqual(res.alerts, []);
  assert.equal((res.state as MachineState).phase, "pending");
});

test("S2 four minutes out of range then in range: no email and no recovery", () => {
  const s = new Sim();
  s.poll(0, 10);
  s.poll(4, 10);
  s.poll(1, 5);
  s.flush();
  assert.equal(s.st.phase, "normal");
  assert.deepEqual(s.kinds(), []);
  assert.equal(s.st.counted, 0);
});

test("S8 below tempMin (-1 against 2-8) is an excursion too", () => {
  const s = new Sim();
  s.poll(0, -1);
  const r = s.poll(5, -1);
  assert.equal(r.alerts[0]!.kind, "excursion");
});

test("S5 invalid values never start an excursion and do not count as in range", () => {
  for (const bad of [327.67, "0000", 0, "abc", null, -327.67, 99]) {
    const s = new Sim();
    for (let i = 0; i < 8; i++) s.poll(1, bad);
    assert.equal(s.st.phase, "normal", `value ${String(bad)}`);
    assert.deepEqual(s.outbox, []);
  }
});

test("S5 invalid values neither advance nor reset pending, nor recover an excursion", () => {
  const p = new Sim();
  p.poll(0, 10);
  p.poll(2, 0); // invalid, must not reset
  assert.equal(p.st.phase, "pending");
  assert.equal(p.poll(3, 10).alerts[0]!.kind, "excursion"); // span measured from the first violating fix

  const e = sentExcursion();
  for (const bad of [327.67, "0000", 0, "abc"]) {
    e.poll(1, bad);
    assert.equal(e.st.phase, "excursion");
  }
  assert.deepEqual(e.outbox, []);
});

test("S6 a fix older than 10 min is no valid reading; 10 min exactly is valid", () => {
  const stale = new Sim();
  stale.poll(0, 10);
  stale.poll(5, 10);
  assert.equal(stale.st.phase, "excursion");
  stale.flush();
  stale.poll(1, 5, { ageMs: 11 * MIN }); // in range but stale: does not end the excursion
  assert.equal(stale.st.phase, "excursion");
  assert.deepEqual(stale.outbox, []);

  const edge = new Sim();
  edge.poll(0, 10, { ageMs: 10 * MIN });
  assert.equal(edge.st.phase, "pending");
  const over = new Sim();
  over.poll(0, 10, { ageMs: 10 * MIN + 1 });
  assert.equal(over.st.phase, "normal");
});

test("S6 fixTime = min(fixTime, serverTime): an old serverTime makes the fix stale, a future fix is clamped", () => {
  const a = new Sim();
  a.poll(0, 10, { serverAgeMs: 11 * MIN });
  assert.equal(a.st.phase, "normal");
  const b = new Sim();
  b.poll(0, 10);
  // device clock ahead: fixTime in the future, serverTime = now -> effective fix = now
  b.now += 5 * MIN;
  const res = evaluate({
    state: b.state,
    trip: { id: 7, startedAt: STARTED, coldLines: b.lines },
    position: { fixTime: b.now + 3 * MIN, serverTime: b.now, attributes: { temp1: 10 } },
    nowMs: b.now,
    hasRecipients: true,
    pendingAlertEpisodes: [],
  });
  assert.equal(res.alerts[0]!.kind, "excursion");
  assert.equal((res.state as MachineState).lastValidFixTime, b.now);
});

test("S8 two lines: the reading 10 violates only 2-8 and there is ONE episode listing only it", () => {
  const s = new Sim([line(2, 8, "Leche", 1), line(0, 12, "Yogur", 2)]);
  s.poll(0, 10);
  const r = s.poll(5, 10);
  assert.equal(r.alerts.length, 1);
  assert.deepEqual(
    r.alerts[0]!.violated.map((l) => l.product),
    ["Leche"],
  );
  s.flush();
  assert.equal(s.st.episodeSeq, 1);
});

test("S8 both lines violated: the alert lists both in one episode", () => {
  const s = new Sim([line(2, 8, "Leche", 1), line(11, 12, "Yogur", 2)]);
  s.poll(0, 10);
  const r = s.poll(5, 10);
  assert.deepEqual(
    r.alerts[0]!.violated.map((l) => l.product),
    ["Leche", "Yogur"],
  );
  assert.equal(r.alerts.length, 1);
});

test("S8 in range for every line is not an excursion; exact bounds are in range", () => {
  const s = new Sim([line(2, 8), line(0, 12, "Yogur", 2)]);
  for (const t of [2, 8, 5]) s.poll(1, t);
  assert.equal(s.st.phase, "normal");
});

test("S22 lines without both bounds are ignored", () => {
  const s = new Sim([line(2, 8, "Leche", 1), { ...line(), product: "Seco", tempMin: null, tempMax: null } as unknown as AlertLine]);
  s.poll(0, 10);
  const r = s.poll(5, 10);
  assert.deepEqual(
    r.alerts[0]!.violated.map((l) => l.product),
    ["Leche"],
  );
});

test("S23 a trip without cold-chain lines never alerts, not even no data", () => {
  const s = new Sim([]);
  s.poll(30);
  s.poll(30);
  s.poll(30, 10);
  assert.deepEqual(s.outbox, []);
  assert.equal(s.state, null);
});

// ---- 3.2 repeat, cap, recovery eligibility (S3, S4, S10, S24, S25)

test("S3 repeat after 30 min of wall clock since the last successful send, not before", () => {
  const s = sentExcursion();
  assert.deepEqual(s.poll(29, 10).alerts, []);
  const r = s.poll(1, 10);
  assert.equal(r.alerts.length, 1);
  assert.equal(r.alerts[0]!.kind, "excursion_repeat");
});

test("S3 repeat is measured from the last send, not from the excursion start", () => {
  const s = new Sim();
  s.poll(0, 10);
  s.poll(5, 10); // queued, SMTP down
  s.poll(40, 10); // 35 min later, still pending: no repeat while a row waits
  assert.equal(s.outbox.length, 1);
  s.flush(); // sent at +45 (clock T0+45)
  assert.deepEqual(s.poll(29, 10).alerts, []);
  assert.equal(s.poll(1, 10).alerts[0]!.kind, "excursion_repeat");
});

test("S4 cap: 10 sent alerts stop the alerts; recovery still goes out and is not counted", () => {
  const s = sentExcursion(); // 1 sent
  for (let i = 0; i < 9; i++) {
    const r = s.poll(30, 10);
    assert.equal(r.alerts.length, 1, `repeat ${i}`);
    s.flush();
  }
  assert.equal(s.st.counted, CAP);
  assert.deepEqual(s.poll(30, 10).alerts, []);
  assert.deepEqual(s.poll(30, 10).alerts, []);
  assert.equal(s.events.filter((e) => e.name === "capped").length, 1, "logged once per trip");
  const rec = s.poll(1, 5);
  assert.deepEqual(s.kinds(rec.alerts), ["excursion_recovered"]);
  s.flush();
  assert.equal(s.st.counted, CAP);
  assert.equal(s.st.phase, "normal");
});

test("S4 cap counts SENT emails only: failed attempts (rows still pending) burn nothing", () => {
  const s = sentExcursion();
  s.poll(30, 10);
  assert.equal(s.st.counted, 1); // queued row not counted until sent
  s.poll(30, 10);
  assert.equal(s.st.counted, 1);
  assert.equal(s.outbox.length, 1); // still the same single pending row
});

test("cap check at enqueue is counted + pending rows < 10", () => {
  const base = sentExcursion().state as MachineState;
  const pendingState = { ...base, phase: "pending", since: T0, alertSent: false, lastNotifiedAt: null, counted: 9 } as MachineState;
  const call = (pendingRows: number) =>
    evaluate({
      state: pendingState,
      trip: { id: 7, startedAt: STARTED, coldLines: [line()] },
      position: { fixTime: T0 + 6 * MIN, serverTime: null, attributes: { temp1: 10 } },
      nowMs: T0 + 6 * MIN,
      hasRecipients: true,
      pendingAlertEpisodes: Array<number>(pendingRows).fill(9),
    });
  assert.equal(call(0).alerts.length, 1); // 9 + 0 < 10
  const blocked = call(1); // 9 + 1 = 10
  assert.deepEqual(blocked.alerts, []);
  assert.equal(blocked.events.some((e) => e.name === "capped"), true);
});

test("S10 an excursion whose alert was never sent recovers silently", () => {
  const s = new Sim();
  s.poll(0, 10);
  s.poll(5, 10); // alert queued, SMTP failing
  assert.equal(s.st.phase, "excursion");
  const r = s.poll(1, 5);
  assert.deepEqual(r.alerts, []);
  assert.equal(s.st.phase, "normal");
  assert.equal(s.st.alertSent, false);
});

test("S25 a pending alert is dropped when the episode recovers and never sent later", () => {
  const s = new Sim();
  s.poll(0, 10);
  s.poll(5, 10);
  assert.equal(s.outbox.length, 1);
  const r = s.poll(1, 5);
  assert.deepEqual(r.dropEpisodes, [1]);
  assert.deepEqual(s.outbox, []);
  s.flush();
  assert.deepEqual(s.sent, []);
  assert.equal(s.st.counted, 0);
});

test("recovery after a sent alert is queued once, and a late success of an old row cannot make a new episode eligible", () => {
  const s = sentExcursion();
  const r = s.poll(1, 5);
  assert.deepEqual(s.kinds(r.alerts), ["excursion_recovered"]);
  assert.deepEqual(r.dropEpisodes, [1]);
  s.flush();
  assert.equal(s.st.counted, 1);
  assert.deepEqual(s.poll(1, 5).alerts, []);
  // new episode 2 with its alert still pending; a stale row of episode 1 succeeds late
  s.poll(1, 10);
  s.poll(5, 10);
  assert.equal(s.st.episodeSeq, 2);
  const late = onSendSuccess(s.state, { kind: "excursion", episodeSeq: 1 }, s.now) as MachineState;
  assert.equal(late.counted, 2);
  assert.equal(late.alertSent, false);
  assert.equal(s.poll(1, 5).alerts.length, 0, "episode 2 still has no sent alert: no recovery");
});

test("S24 six excursion and four no-data emails share the cap of 10", () => {
  const s = sentExcursion(); // 1 excursion
  for (let i = 0; i < 5; i++) {
    s.poll(30, 10);
    s.flush(); // excursion repeats -> 6 excursion in total
  }
  assert.equal(s.st.counted, 6);
  // sensor goes silent: no valid reading for 15 min -> no_data
  s.poll(15);
  assert.equal(s.st.phase, "no_data");
  s.flush();
  for (let i = 0; i < 3; i++) {
    s.poll(30);
    s.flush();
  }
  assert.equal(s.st.counted, 10);
  assert.deepEqual(s.kinds(), ["excursion", "excursion_repeat", "excursion_repeat", "excursion_repeat", "excursion_repeat", "excursion_repeat", "no_data", "no_data_repeat", "no_data_repeat", "no_data_repeat"]);
  assert.deepEqual(s.poll(30).alerts, []);
  assert.deepEqual(s.poll(30).alerts, []);
});

// ---- 3.3 no data (S7)

test("S7 no valid reading for 15 min of fixTime sends one no-data alert", () => {
  const s = new Sim();
  s.poll(0, 5); // valid in range at T0
  assert.deepEqual(s.poll(14).alerts, []);
  const r = s.poll(1);
  assert.deepEqual(s.kinds(r.alerts), ["no_data"]);
  s.flush();
  assert.deepEqual(s.poll(1).alerts, []);
});

test("S7 with no reading ever, the trip start is the reference", () => {
  const s = new Sim();
  assert.deepEqual(s.poll(14).alerts, []);
  assert.deepEqual(s.kinds(s.poll(1).alerts), ["no_data"]);
});

test("S7 a stale fix and invalid values do not refresh the no-data reference", () => {
  const s = new Sim();
  s.poll(0, 5);
  s.poll(5, 0);
  s.poll(5, 5, { ageMs: 11 * MIN });
  assert.deepEqual(s.kinds(s.poll(5, "abc").alerts), ["no_data"]);
});

test("S7 no-data repeats every 30 min after the last send", () => {
  const s = new Sim();
  s.poll(15);
  s.flush();
  assert.deepEqual(s.poll(29).alerts, []);
  assert.deepEqual(s.kinds(s.poll(1).alerts), ["no_data_repeat"]);
});

test("excursion goes to no_data without a recovery and the old episode's pending rows are dropped", () => {
  const s = sentExcursion();
  const r = s.poll(15); // 15 min after the last valid fix (T0+5)... clock T0+20
  assert.equal(s.st.phase, "no_data");
  assert.deepEqual(s.kinds(r.alerts), ["no_data"]);
  assert.deepEqual(r.dropEpisodes, [1]);
  assert.equal(r.alerts[0]!.episodeSeq, 2);
  assert.equal(s.st.alertSent, false, "the new episode starts with no alert sent");
  assert.equal(s.st.counted, 1);
});

test("no_data -> normal on a valid in-range reading: recovery only if a no-data alert was sent", () => {
  const sentCase = new Sim();
  sentCase.poll(15);
  sentCase.flush();
  const r = sentCase.poll(1, 5);
  assert.deepEqual(sentCase.kinds(r.alerts), ["no_data_recovered"]);
  assert.equal(sentCase.st.phase, "normal");

  const unsent = new Sim();
  unsent.poll(15); // alert queued but never delivered
  const r2 = unsent.poll(1, 5);
  assert.deepEqual(r2.alerts, []);
  assert.deepEqual(r2.dropEpisodes, [1]);
  assert.equal(unsent.st.phase, "normal");
});

test("no_data -> normal with a violating reading: the episode ends, then the reading starts pending (sustain applies again)", () => {
  const s = new Sim();
  s.poll(15);
  s.flush();
  const r = s.poll(1, 10);
  assert.deepEqual(s.kinds(r.alerts), ["no_data_recovered"]);
  assert.equal(s.st.phase, "pending");
  s.flush();
  assert.deepEqual(s.poll(4, 10).alerts, []);
  assert.deepEqual(s.kinds(s.poll(1, 10).alerts), ["excursion"]);
  assert.equal(s.st.episodeSeq, 2);
});

test("pending -> no_data when readings stop, with no recovery involved", () => {
  const s = new Sim();
  s.poll(0, 10);
  s.poll(2, 10);
  const r = s.poll(15);
  assert.deepEqual(s.kinds(r.alerts), ["no_data"]);
  assert.equal(s.st.phase, "no_data");
});

// ---- 3.4 edits, recipients (S9, S12)

test("S9 an edit that puts the reading in range recovers the episode, once an alert was sent", () => {
  const s = sentExcursion();
  s.lines = [line(0, 12)];
  const r = s.poll(1, 10);
  assert.deepEqual(s.kinds(r.alerts), ["excursion_recovered"]);
  assert.equal(s.st.phase, "normal");
});

test("S9 an edit while still pending returns to normal quietly", () => {
  const s = new Sim();
  s.poll(0, 10);
  s.lines = [line(0, 12)];
  const r = s.poll(1, 10);
  assert.deepEqual(r.alerts, []);
  assert.equal(s.st.phase, "normal");
});

test("an edit that tightens the range uses the current ranges on the next evaluation", () => {
  const s = new Sim();
  s.poll(0, 7);
  s.lines = [line(2, 6)];
  s.poll(1, 7);
  assert.equal(s.st.phase, "pending");
});

test("edit to no cold-chain lines ends the episode per R6 and resets the state, keeping the cap count", () => {
  const s = sentExcursion();
  s.lines = [];
  const r = s.poll(1, 10);
  assert.deepEqual(s.kinds(r.alerts), ["excursion_recovered"]);
  assert.deepEqual(r.dropEpisodes, [1]);
  assert.equal(s.st.phase, "normal");
  assert.equal(s.st.counted, 1);
  assert.equal(s.st.alertSent, false);
  s.flush();
  assert.deepEqual(s.poll(60).alerts, []); // no cold lines: not even no data
});

test("edit to no cold-chain lines: no recovery when no alert was sent; no_data episode too", () => {
  const a = new Sim();
  a.poll(0, 10);
  a.poll(5, 10);
  a.lines = [];
  assert.deepEqual(a.poll(1, 10).alerts, []);
  assert.equal(a.st.phase, "normal");

  const b = new Sim();
  b.poll(15);
  b.flush();
  b.lines = [];
  assert.deepEqual(b.kinds(b.poll(1).alerts), ["no_data_recovered"]);
  assert.equal(b.st.phase, "normal");
});

test("S12 no valid recipients: nothing enqueued or counted, cadence kept, no retry storm", () => {
  const s = new Sim([line()], false);
  s.poll(0, 10);
  const r = s.poll(5, 10);
  assert.deepEqual(r.alerts, []);
  assert.equal(r.events.filter((e) => e.name === "no_recipients").length, 1);
  assert.equal(s.st.phase, "excursion");
  assert.equal(s.st.counted, 0);
  assert.equal(s.st.alertSent, false);
  assert.equal(s.st.lastNotifiedAt, s.now);
  for (let i = 0; i < 5; i++) assert.deepEqual(s.poll(1, 10).alerts, []);
  assert.equal(s.events.filter((e) => e.name === "no_recipients").length, 1, "not logged on every poll");
  // 30 min after the skipped attempt, recipients now exist
  s.hasRecipients = true;
  s.poll(24, 10);
  const due = s.poll(1, 10);
  assert.deepEqual(s.kinds(due.alerts), ["excursion"]);
  assert.equal(s.st.counted, 0);
});

test("S12 no recipients and the recovery is due: skipped, logged, not counted", () => {
  const s = sentExcursion();
  s.hasRecipients = false;
  const r = s.poll(1, 5);
  assert.deepEqual(r.alerts, []);
  assert.equal(r.events.some((e) => e.name === "no_recipients"), true);
  assert.equal(s.st.phase, "normal");
  assert.equal(s.st.counted, 1);
});

test("an alert whose row was dropped (never sent) is retried as a fresh alert after the cadence, kind stays the initial one", () => {
  const s = new Sim();
  s.poll(0, 10);
  s.poll(5, 10);
  s.outbox = []; // drainer dropped it after max attempts
  assert.equal(s.st.alertSent, false);
  const r = s.poll(1, 10);
  assert.deepEqual(s.kinds(r.alerts), ["excursion"]);
});

test("dedupe keys are unique per trip, episode, kind and sequence", () => {
  const s = sentExcursion();
  const a = s.poll(30, 10).alerts[0]!;
  s.flush();
  const b = s.poll(30, 10).alerts[0]!;
  assert.notEqual(a.dedupeKey, b.dedupeKey);
  assert.match(a.dedupeKey, /^7:1:excursion_repeat:\d+$/);
});

test("malformed saved state is treated as a fresh one and never throws", () => {
  for (const bad of [{}, "x", 5, { v: 2 }, { v: 1, phase: "weird" }, []]) {
    const res = evaluate({ state: bad, trip: { id: 1, startedAt: STARTED, coldLines: [line()] }, position: null, nowMs: T0, hasRecipients: true, pendingAlertEpisodes: [] });
    assert.equal((res.state as MachineState).v, 1);
  }
});

test("evaluate does not mutate its input state", () => {
  const s = sentExcursion();
  const frozen = JSON.stringify(s.state);
  evaluate({ state: s.state, trip: { id: 7, startedAt: STARTED, coldLines: [line()] }, position: null, nowMs: s.now + 90 * MIN, hasRecipients: true, pendingAlertEpisodes: [] });
  assert.equal(JSON.stringify(s.state), frozen);
});

test("onSendSuccess: recovery sends change nothing; alert sends count and stamp the cadence", () => {
  const s = sentExcursion();
  const before = JSON.stringify(s.state);
  assert.equal(JSON.stringify(onSendSuccess(s.state, { kind: "excursion_recovered", episodeSeq: 1 }, s.now + 1)), before);
  const after = onSendSuccess(s.state, { kind: "excursion_repeat", episodeSeq: 1 }, s.now + 99) as MachineState;
  assert.equal(after.counted, 2);
  assert.equal(after.lastNotifiedAt, s.now + 99);
});

test("an ended episode's pending rows do not eat the cap of the next episode's alert", () => {
  const base = sentExcursion().state as MachineState;
  const st = { ...base, counted: 9 } as MachineState; // excursion episode 1, 9 sent
  const res = evaluate({
    state: st,
    trip: { id: 7, startedAt: STARTED, coldLines: [line()] },
    position: null,
    nowMs: T0 + 5 * MIN + 15 * MIN,
    hasRecipients: true,
    pendingAlertEpisodes: [1], // an unsent excursion row, dropped as the excursion turns into no data
  });
  assert.deepEqual(res.dropEpisodes, [1]);
  assert.equal(res.alerts.length, 1); // 9 + 0 < 10
  assert.equal(res.alerts[0]!.kind, "no_data");
});

test("the machine is pure: only imports types and sanitizeTemp, never reads the clock or touches I/O", () => {
  const src = readFileSync(join(__dirname, "..", "..", "src", "alert-machine.ts"), "utf8");
  const imports = [...src.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["./alert-store", "./tripsnapshot"]);
  assert.doesNotMatch(src, /Date\.now|new Date\(\)|setTimeout|setInterval|process\.|fetch\(|console\./);
});

// ---- gate #884 follow-up

test("bounds are inclusive: exactly 2 and exactly 8 on 2-8 are in range after each poll; just outside is not", () => {
  for (const t of [2, 8]) {
    const s = new Sim();
    s.poll(0, t);
    assert.equal(s.st.phase, "normal", `at ${t}`);
  }
  for (const t of [1.99, 8.01]) {
    const s = new Sim();
    s.poll(0, t);
    assert.equal(s.st.phase, "pending", `at ${t}`);
  }
  const e = sentExcursion();
  e.poll(1, 8);
  assert.equal(e.st.phase, "normal", "exactly tempMax recovers");
  const f = sentExcursion();
  f.poll(1, 2);
  assert.equal(f.st.phase, "normal", "exactly tempMin recovers");
});

test("a late alert success with the SAME episodeSeq while pending or normal counts but never marks sent", () => {
  const s = sentExcursion();
  s.poll(1, 5); // recovery: normal, episodeSeq 1
  s.flush();
  const normal = onSendSuccess(s.state, { kind: "excursion", episodeSeq: 1 }, s.now + 5) as MachineState;
  assert.equal(normal.phase, "normal");
  assert.equal(normal.counted, 2);
  assert.equal(normal.alertSent, false);
  assert.equal(normal.lastNotifiedAt, null);

  s.poll(1, 10); // pending, episodeSeq still 1
  assert.equal(s.st.phase, "pending");
  const pending = onSendSuccess(s.state, { kind: "excursion_repeat", episodeSeq: 1 }, s.now + 5) as MachineState;
  assert.equal(pending.counted, 2);
  assert.equal(pending.alertSent, false);
  assert.equal(pending.lastNotifiedAt, null);
});

test("the notice is counted + pending rows + 1 while rows are pending", () => {
  const base = sentExcursion().state as MachineState;
  const st = { ...base, phase: "pending", since: T0, alertSent: false, lastNotifiedAt: null, counted: 2 } as MachineState;
  const res = evaluate({
    state: st,
    trip: { id: 7, startedAt: STARTED, coldLines: [line()] },
    position: { fixTime: T0 + 6 * MIN, serverTime: null, attributes: { temp1: 10 } },
    nowMs: T0 + 6 * MIN,
    hasRecipients: true,
    pendingAlertEpisodes: [9, 9],
  });
  assert.equal(res.alerts[0]!.notice, 5);
  const plain = new Sim();
  plain.poll(0, 10);
  assert.equal(plain.poll(5, 10).alerts[0]!.notice, 1);
});

test("the no-data intent since is the reference baseline, not now", () => {
  const never = new Sim();
  const a = never.poll(15).alerts[0]!;
  assert.equal(a.since, T0); // trip start
  const seen = new Sim();
  seen.poll(0, 5); // valid fix at T0
  seen.poll(5, "abc");
  const b = seen.poll(11).alerts[0]!;
  assert.equal(b.since, T0);
  assert.notEqual(b.since, seen.now);
  assert.equal(seen.st.since, T0);
});

test("the intent's violated lines are copies: mutating them never touches the state", () => {
  const s = new Sim();
  s.poll(0, 10);
  const r = s.poll(5, 10);
  const intent = r.alerts[0]!;
  assert.notEqual(intent.violated[0], (r.state as MachineState).violated[0]);
  intent.violated[0]!.product = "MUTATED";
  intent.violated.push(line());
  assert.equal((r.state as MachineState).violated[0]!.product, "Leche");
  assert.equal((r.state as MachineState).violated.length, 1);
});

test("a reading whose fix is older than lastValidFixTime is ignored: it cannot recover an excursion or change tempC", () => {
  const s = sentExcursion(); // last valid fix = T0+5
  const before = JSON.stringify(s.state);
  const r = s.poll(1, 5, { ageMs: 2 * MIN }); // fix = T0+4, in range but older
  assert.deepEqual(r.alerts, []);
  assert.deepEqual(r.dropEpisodes, []);
  assert.equal(s.st.phase, "excursion");
  assert.equal(s.st.lastValue, 10);
  assert.equal(s.st.lastValidFixTime, T0 + 5 * MIN);
  assert.equal(JSON.stringify(s.state), before);
});

test("an older violating fix does not move the pending baseline either", () => {
  const s = new Sim();
  s.poll(0, 10); // since = T0
  s.poll(3, 10);
  s.poll(1, 10, { ageMs: 3 * MIN }); // fix = T0+1, older than T0+3: ignored
  assert.equal(s.st.lastValidFixTime, T0 + 3 * MIN);
  assert.equal(s.st.since, T0);
});
