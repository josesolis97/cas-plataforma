import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { DocsStore } from "../src/store";
import { AlertReaderError, type AlertDevice, type AlertPosition, type AlertReader } from "../src/alert-reader";
import { MailError, type MailMessage, type Mailer } from "../src/mailer";
import { packBody } from "../src/alert-email";
import type { MachineState } from "../src/alert-machine";
import type { Config } from "../src/config";
import type { PositionInput } from "../src/tripsnapshot";
import type { StopTrackState } from "../src/stop-alerts";
import { backoffMs, createAlerts, createDisabledAlerts, setupAlerts, type Alerts } from "../src/alerts";

const MIN = 60_000;
const T0 = Date.parse("2026-10-28T15:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const cold = (product: string, tempMin = 2, tempMax = 8) => ({ product, quantity: 10, tempMin, tempMax });
const dry = { product: "Caja", quantity: 1 };

interface LogEntry {
  level: string;
  event: string;
  fields: Record<string, unknown>;
}
interface FakeTimer {
  fn: () => void;
  ms: number;
  cleared: boolean;
  fired: boolean;
}

class Harness {
  clock = T0;
  dir = mkdtempSync(join(tmpdir(), "alerts-"));
  path = join(this.dir, "docs.db");
  store = new DocsStore(this.path);
  alerts!: Alerts;
  devices: AlertDevice[] = [{ id: 1, name: "Camion 1", positionId: null, alertEmails: "a@x.com" }];
  positions = new Map<number, AlertPosition>();
  nextPositionId = 100;
  readerError: Error | null = null;
  gate: Promise<void> | null = null;
  deviceCalls = 0;
  positionCalls = 0;
  mails: MailMessage[] = [];
  sendError: Error | null = null;
  onSend: ((m: MailMessage) => void) | null = null;
  logs: LogEntry[] = [];
  timers: FakeTimer[] = [];
  /** Stop phase fakes: fixes served by `positionsRange`, a hook per read and a forced error. */
  fixes = new Map<number, PositionInput[]>();
  rangeCalls: { deviceId: number; from: string; to: string }[] = [];
  rangeError: Error | null = null;
  onRange: ((deviceId: number, from: string, to: string) => void) | null = null;
  /** Error thrown by the temperature positions read only (the stop phase reads through `positionsRange`). */
  positionsError: Error | null = null;
  /** Token without SMTP: the worker is built without a mailer. */
  trackOnly = false;
  /** DOCS_STOP_ALERT_EMAILS (on by default in production); off here so the tracking-only tests keep their meaning. */
  stopEmails = false;

  constructor() {
    this.make();
  }

  get db(): DatabaseSync {
    return (this.store as unknown as { db: DatabaseSync }).db;
  }

  make(): void {
    const reader: AlertReader = {
      listDevices: async () => {
        this.deviceCalls++;
        if (this.gate) await this.gate;
        if (this.readerError) throw this.readerError;
        return this.devices.map((d) => ({ ...d }));
      },
      positions: async (ids) => {
        this.positionCalls++;
        if (this.positionsError) throw this.positionsError;
        return ids.flatMap((id) => (this.positions.has(id) ? [this.positions.get(id)!] : []));
      },
      positionsRange: async (deviceId, from, to) => {
        this.rangeCalls.push({ deviceId, from, to });
        this.onRange?.(deviceId, from, to);
        if (this.rangeError) throw this.rangeError;
        const f = Date.parse(from);
        const t = Date.parse(to);
        return (this.fixes.get(deviceId) ?? []).filter((p) => Date.parse(p.fixTime) >= f && Date.parse(p.fixTime) <= t);
      },
    };
    const mailer: Mailer = {
      send: async (m) => {
        this.onSend?.(m);
        if (this.sendError) throw this.sendError;
        this.mails.push(m);
      },
    };
    this.alerts = createAlerts({
      reader,
      store: this.store.alerts,
      stopStore: this.store.stopAlerts,
      mailer: this.trackOnly ? null : mailer,
      stopEmails: this.stopEmails,
      log: (level, event, fields = {}) => this.logs.push({ level, event, fields }),
      pollMs: 60_000,
      publicUrl: "https://gps.test",
      tz: "America/Argentina/Buenos_Aires",
      now: () => this.clock,
      setTimer: (fn, ms) => {
        const t: FakeTimer = { fn, ms, cleared: false, fired: false };
        this.timers.push(t);
        return t;
      },
      clearTimer: (h) => {
        (h as FakeTimer).cleared = true;
      },
    });
  }

  reopen(): void {
    this.store.close();
    this.store = new DocsStore(this.path);
    this.make();
  }

  cleanup(): void {
    try {
      this.store.close();
    } catch {
      // already closed
    }
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** Opens a trip; every remito gets the customer and the trip the notes. */
  trip(deviceId: number, lines: object[], opts: { customer?: string; notes?: string | null; number?: string } = {}) {
    const t = this.store.trips.open({ deviceId, startedAt: iso(this.clock - 60 * MIN), userId: 9, ...(opts.notes ? { notes: opts.notes } : {}) } as never, new Date(this.clock));
    this.store.trips.addRemito(t.id, { number: opts.number ?? "R1", customer: opts.customer ?? "ACME", lines: lines as never }, 9, new Date(this.clock));
    return t;
  }

  /** The device reports `temp` with a fix taken `ageMs` before the current clock. */
  reading(deviceId: number, temp: unknown, ageMs = 0): void {
    const id = this.nextPositionId++;
    this.positions.set(id, { id, deviceId, fixTime: this.clock - ageMs, serverTime: this.clock - ageMs, attributes: { temp1: temp } });
    const d = this.devices.find((x) => x.id === deviceId)!;
    d.positionId = id;
  }

  advance(min: number): void {
    this.clock += min * MIN;
  }

  state(tripId: number): MachineState {
    return this.store.alerts.getState(tripId) as MachineState;
  }

  events(name: string): LogEntry[] {
    return this.logs.filter((l) => l.event === name);
  }

  get activeTimer(): FakeTimer | undefined {
    return [...this.timers].reverse().find((t) => !t.cleared && !t.fired);
  }
}

const subjects = (h: Harness): string[] => h.mails.map((m) => m.subject);

async function withHarness(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = new Harness();
  try {
    await fn(h);
  } finally {
    h.cleanup();
  }
}

/** Runs a trip to its first excursion email (two polls five minutes apart). */
async function firstExcursion(h: Harness, opts: { customer?: string; notes?: string } = {}) {
  const trip = h.trip(1, [cold("Vacuna")], opts);
  h.reading(1, 10);
  await h.alerts.runOnce();
  h.advance(5);
  h.reading(1, 10);
  await h.alerts.runOnce();
  return trip;
}

test("a sustained excursion is queued, mailed with the trip details and counted only when sent (S1)", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")], { customer: "Farmacia Norte", notes: "Llamar antes de descargar" });
    h.reading(1, 10);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 0, "5 minutes have not passed yet");

    h.advance(5);
    h.reading(1, 10);
    await h.alerts.runOnce();

    assert.equal(h.mails.length, 1);
    const m = h.mails[0]!;
    assert.deepEqual(m.to, ["a@x.com"]);
    assert.match(m.subject, /Temperatura fuera de rango/);
    assert.match(m.text, /Farmacia Norte/);
    assert.match(m.text, /Llamar antes de descargar/);
    assert.match(m.text, /Camion 1/);
    assert.ok(m.html && m.html.includes("Farmacia Norte"));
    const st = h.state(trip.id);
    assert.equal(st.counted, 1);
    assert.equal(st.alertSent, true);
    assert.equal(st.lastNotifiedAt, h.clock);
    assert.deepEqual(h.store.alerts.outboxForTrip(trip.id), []);
    assert.equal(h.deviceCalls, 2, "one device call per cycle");
    assert.equal(h.positionCalls, 2);
    const queued = h.events("docs.alert.queued")[0]!;
    assert.deepEqual(queued.fields, { tripId: trip.id, kind: "excursion", episodeSeq: 1, recipientCount: 1 });
    assert.deepEqual(h.events("docs.alert.sent")[0]!.fields, { tripId: trip.id, kind: "excursion", episodeSeq: 1 });
  }));

test("a repeat goes out after 30 minutes and a recovery follows an in-range reading without counting (S3, S4)", () =>
  withHarness(async (h) => {
    const trip = await firstExcursion(h);
    h.advance(29);
    h.reading(1, 10);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 1);

    h.advance(1);
    h.reading(1, 10);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 2);
    assert.match(h.mails[1]!.subject, /continúa/);
    assert.equal(h.state(trip.id).counted, 2);

    h.advance(1);
    h.reading(1, 5);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 3);
    assert.match(h.mails[2]!.subject, /normalizada/);
    assert.equal(h.state(trip.id).counted, 2, "a recovery never counts");
  }));

test("the transaction of a cycle writes the state, the outbox and the drops together or not at all", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    h.store.alerts.tx = () => {
      throw new Error("tx boom");
    };
    await h.alerts.runOnce();
    assert.equal(h.store.alerts.getState(trip.id), null, "nothing persisted when the tx fails");
    assert.equal(h.events("docs.alert.trip_failed").length, 1);
  }));

test("rows of one trip go out in id order and a recovery never precedes its alert (backed-off alert blocks it)", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [dry]);
    const row = (key: string, kind: "excursion" | "excursion_recovered", nextAttemptAt: string) => ({
      tripId: trip.id,
      episodeSeq: 1,
      dedupeKey: key,
      kind,
      recipients: ["a@x.com"],
      subject: key,
      body: key,
      createdAt: iso(h.clock),
      nextAttemptAt,
    });
    h.store.alerts.enqueue(row("alert", "excursion", iso(h.clock + 10 * MIN)));
    h.store.alerts.enqueue(row("recovery", "excursion_recovered", iso(h.clock)));

    await h.alerts.runOnce();
    assert.deepEqual(h.mails, [], "the due recovery waits for the alert that precedes it");

    h.advance(10);
    await h.alerts.runOnce();
    assert.deepEqual(subjects(h), ["alert", "recovery"]);
  }));

test("when the alert send fails the recovery behind it is not sent in the same pass", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [dry]);
    for (const [key, kind] of [["alert", "excursion"], ["recovery", "excursion_recovered"]] as const) {
      h.store.alerts.enqueue({ tripId: trip.id, episodeSeq: 1, dedupeKey: key, kind, recipients: ["a@x.com"], subject: key, body: key, createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    }
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    await h.alerts.runOnce();
    assert.deepEqual(h.mails, []);
    assert.equal(h.store.alerts.outboxForTrip(trip.id).length, 2);

    h.sendError = null;
    h.advance(1);
    await h.alerts.runOnce();
    assert.deepEqual(subjects(h), ["alert", "recovery"]);
  }));

test("a failed send backs off 60s, 120s... without counting, never piles up rows, and drops after 10 attempts without burning the cap (S14)", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);
    h.sendError = new MailError({ code: "ETIMEDOUT", responseCode: 421 });
    await h.alerts.runOnce();

    let rows = h.store.alerts.outboxForTrip(trip.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.attempts, 1);
    assert.equal(rows[0]!.nextAttemptAt, iso(h.clock + 60_000));
    assert.deepEqual(h.events("docs.alert.send_failed")[0]!.fields, { tripId: trip.id, kind: "excursion", attempts: 1, retryInMs: 60_000, code: "ETIMEDOUT", responseCode: 421 });
    assert.equal(h.state(trip.id).counted, 0);

    h.advance(0.5);
    h.reading(1, 10);
    await h.alerts.runOnce();
    assert.equal(h.store.alerts.outboxForTrip(trip.id)[0]!.attempts, 1, "not due before its backoff");

    const delays: number[] = [60_000];
    for (let attempt = 2; attempt <= 9; attempt++) {
      h.advance(31);
      h.reading(1, 10);
      await h.alerts.runOnce();
      rows = h.store.alerts.outboxForTrip(trip.id);
      assert.equal(rows.length, 1, "no second row is queued while one is pending");
      assert.equal(rows[0]!.attempts, attempt);
      delays.push(Date.parse(rows[0]!.nextAttemptAt) - h.clock);
    }
    assert.deepEqual(delays, [60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000, 1_800_000, 1_800_000, 1_800_000]);

    h.advance(31);
    h.reading(1, 10);
    await h.alerts.runOnce();
    assert.deepEqual(h.events("docs.alert.dropped")[0]!.fields, { tripId: trip.id, kind: "excursion", attempts: 10 });
    assert.equal(h.mails.length, 0);
    const st = h.state(trip.id);
    assert.equal(st.counted, 0, "a dropped row burns no cap");
    assert.equal(st.alertSent, false);

    h.sendError = null;
    h.advance(1);
    h.reading(1, 5);
    await h.alerts.runOnce();
    assert.deepEqual(h.mails.filter((m) => /normalizada/.test(m.subject)), [], "no alert was sent, so no recovery");
  }));

test("a row older than 24 hours is dropped without being sent", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [dry]);
    h.store.alerts.enqueue({ tripId: trip.id, episodeSeq: 1, dedupeKey: "old", kind: "excursion", recipients: ["a@x.com"], subject: "old", body: "old", createdAt: iso(h.clock - 25 * 60 * MIN), nextAttemptAt: iso(h.clock - MIN) });
    await h.alerts.runOnce();
    assert.deepEqual(h.mails, []);
    assert.deepEqual(h.store.alerts.outboxForTrip(trip.id), []);
    assert.equal(h.events("docs.alert.dropped").length, 1);
  }));

test("overlapping runs are skipped: the running promise is returned and Traccar is read once", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    let release!: () => void;
    h.gate = new Promise<void>((resolve) => (release = resolve));
    const p1 = h.alerts.runOnce();
    const p2 = h.alerts.runOnce();
    assert.equal(p1, p2);
    release();
    await h.alerts.idle();
    assert.equal(h.deviceCalls, 1);
    await h.alerts.runOnce();
    assert.equal(h.deviceCalls, 2, "a finished run does not block the next one");
  }));

test("restart: state and the cap survive and no start email is repeated (S15)", () =>
  withHarness(async (h) => {
    const trip = await firstExcursion(h);
    assert.equal(h.mails.length, 1);

    h.reopen();
    h.advance(1);
    h.reading(1, 10);
    await h.alerts.runOnce();

    assert.equal(h.mails.length, 1, "no duplicate start email");
    assert.equal(h.state(trip.id).counted, 1);
    assert.equal(h.state(trip.id).alertSent, true);
  }));

test("restart: an unsent row survives and is delivered once afterwards", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);
    h.sendError = new MailError({ code: "ECONNECTION" });
    await h.alerts.runOnce();
    assert.equal(h.store.alerts.outboxForTrip(trip.id).length, 1);

    h.reopen();
    h.sendError = null;
    h.advance(2);
    h.reading(1, 10);
    await h.alerts.runOnce();
    await h.alerts.runOnce();

    assert.equal(h.mails.length, 1);
    assert.equal(h.state(trip.id).counted, 1);
  }));

test("closing a trip with an open episode discards its state and rows silently, no recovery (S11)", () =>
  withHarness(async (h) => {
    const trip = await firstExcursion(h);
    h.store.alerts.enqueue({ tripId: trip.id, episodeSeq: 1, dedupeKey: "x", kind: "excursion_repeat", recipients: ["a@x.com"], subject: "x", body: "x", createdAt: iso(h.clock), nextAttemptAt: iso(h.clock + 5 * MIN) });
    h.db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run(iso(h.clock), trip.id);
    h.advance(1);
    h.reading(1, 5);

    await h.alerts.runOnce();

    assert.equal(h.mails.length, 1, "only the start email");
    assert.equal(h.store.alerts.getState(trip.id), null);
    assert.deepEqual(h.store.alerts.outboxForTrip(trip.id), []);
    assert.deepEqual(h.events("docs.alert.discarded")[0]!.fields, { tripId: trip.id, reason: "closed_or_deleted" });
  }));

test("deleting a trip discards its state and rows silently (S11)", () =>
  withHarness(async (h) => {
    const trip = await firstExcursion(h);
    h.store.trips.remove(trip.id);
    h.advance(1);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 1);
    assert.equal(h.store.alerts.getState(trip.id), null);
  }));

test("a leftover row of a closed trip without state is deleted by the drainer, never sent", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [dry]);
    h.store.alerts.enqueue({ tripId: trip.id, episodeSeq: 1, dedupeKey: "k", kind: "excursion", recipients: ["a@x.com"], subject: "k", body: "k", createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    h.db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run(iso(h.clock), trip.id);
    await h.alerts.runOnce();
    assert.deepEqual(h.mails, []);
    assert.deepEqual(h.store.alerts.outboxForTrip(trip.id), []);
  }));

test("a trip edited to no cold-chain line recovers when an alert was sent, and resets the state (R9, S9)", () =>
  withHarness(async (h) => {
    const trip = await firstExcursion(h);
    h.db.prepare("UPDATE remito_lines SET temp_min = NULL, temp_max = NULL").run();
    h.advance(1);
    h.reading(1, 10);

    await h.alerts.runOnce();

    assert.equal(h.mails.length, 2);
    assert.match(h.mails[1]!.subject, /normalizada/);
    assert.equal(h.state(trip.id).phase, "normal");
  }));

test("a trip edited to no cold-chain line before any alert was sent ends silently and drops the pending row", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    await h.alerts.runOnce();
    assert.equal(h.store.alerts.outboxForTrip(trip.id).length, 1);

    h.sendError = null;
    h.db.prepare("UPDATE remito_lines SET temp_min = NULL, temp_max = NULL").run();
    h.advance(1);
    await h.alerts.runOnce();

    assert.deepEqual(h.mails, []);
    assert.deepEqual(h.store.alerts.outboxForTrip(trip.id), []);
    assert.equal(h.state(trip.id).phase, "normal");
  }));

test("a state row with invalid JSON is logged and skipped while the other trips are still evaluated", () =>
  withHarness(async (h) => {
    h.devices.push({ id: 2, name: "Camion 2", positionId: null, alertEmails: "b@y.com" });
    const bad = h.trip(1, [cold("Vacuna")], { number: "R1" });
    const good = h.trip(2, [cold("Helado")], { number: "R2" });
    h.db.prepare("INSERT INTO trip_alert_state(trip_id, state, updated_at) VALUES (?, ?, ?)").run(bad.id, "{broken", iso(h.clock));
    h.reading(1, 10);
    h.reading(2, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);
    h.reading(2, 10);

    await h.alerts.runOnce();

    assert.deepEqual(h.mails.map((m) => m.to), [["b@y.com"]]);
    assert.ok(h.events("docs.alert.state_invalid").some((e) => e.fields.tripId === bad.id));
    assert.equal((h.db.prepare("SELECT state FROM trip_alert_state WHERE trip_id = ?").get(bad.id) as { state: string }).state, "{broken", "the bad row is left untouched");
    assert.equal(h.state(good.id).counted, 1);
  }));

test("an error evaluating one trip is logged and skipped without aborting the cycle", () =>
  withHarness(async (h) => {
    h.devices.push({ id: 2, name: "Camion 2", positionId: null, alertEmails: "b@y.com" });
    const first = h.trip(1, [cold("Vacuna")], { number: "R1" });
    h.trip(2, [cold("Helado")], { number: "R2" });
    h.reading(1, 10);
    h.reading(2, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);
    h.reading(2, 10);
    const original = h.store.alerts.outboxForTrip.bind(h.store.alerts);
    h.store.alerts.outboxForTrip = (id: number) => {
      if (id === first.id) throw new Error("boom with secret-detail");
      return original(id);
    };

    await h.alerts.runOnce();

    assert.deepEqual(h.mails.map((m) => m.to), [["b@y.com"]]);
    assert.deepEqual(h.events("docs.alert.trip_failed")[0]!.fields, { tripId: first.id, errorName: "Error" });
    assert.equal(h.events("docs.alerts.cycle.failed").length, 0, "a per-trip error is not a cycle failure");
    assert.ok(!JSON.stringify(h.logs).includes("secret-detail"));
  }));

test("recipients with no valid address log the invalid count only, never the addresses (S12)", () =>
  withHarness(async (h) => {
    h.devices[0]!.alertEmails = "not-an-email, also bad";
    const trip = await firstExcursion(h);
    assert.deepEqual(h.mails, []);
    assert.deepEqual(h.events("docs.alert.no_recipients")[0]!.fields, { tripId: trip.id, deviceId: 1, invalidCount: 2 });
    assert.ok(!JSON.stringify(h.logs).includes("not-an-email"));
    assert.equal(h.state(trip.id).counted, 0);
  }));

test("logs never carry addresses, SMTP codes text or the error message of the mailer (R15)", () =>
  withHarness(async (h) => {
    h.sendError = Object.assign(new Error("535 5.7.8 user smtp-user@corp password hunter2"), { code: "EAUTH" });
    await firstExcursion(h);
    const dump = JSON.stringify(h.logs);
    for (const leak of ["a@x.com", "hunter2", "smtp-user", "535"]) assert.ok(!dump.includes(leak), leak);
    assert.equal(h.events("docs.alert.send_failed").length, 1);
    assert.equal(h.events("docs.alert.send_failed")[0]!.fields.code, undefined, "only MailError codes are logged");
  }));

test("a recovery row waiting in the outbox does not count as a pending alert toward the cap", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")]);
    h.store.alerts.upsertState(
      trip.id,
      { v: 1, phase: "normal", since: null, episodeSeq: 1, alertSent: false, counted: 9, lastNotifiedAt: null, lastValidFixTime: null, lastValue: null, violated: [], seq: 3, cappedLogged: false },
      iso(h.clock),
    );
    h.store.alerts.enqueue({ tripId: trip.id, episodeSeq: 1, dedupeKey: "old-rec", kind: "excursion_recovered", recipients: ["a@x.com"], subject: "rec", body: "rec", createdAt: iso(h.clock), nextAttemptAt: iso(h.clock + 60 * MIN) });
    h.reading(1, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);

    await h.alerts.runOnce();

    assert.deepEqual(h.store.alerts.outboxForTrip(trip.id).map((r) => r.kind), ["excursion_recovered", "excursion"], "the 10th alert is still allowed");
    assert.equal(h.events("docs.alert.capped").length, 0);
  }));

test("delivery and the state update share one tx: when the state update throws the row stays and the state is unchanged", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")]);
    h.store.alerts.upsertState(
      trip.id,
      { v: 1, phase: "excursion", since: h.clock, episodeSeq: 1, alertSent: false, counted: 0, lastNotifiedAt: h.clock, lastValidFixTime: h.clock, lastValue: 10, violated: [], seq: 1, cappedLogged: false },
      iso(h.clock),
    );
    h.store.alerts.enqueue({ tripId: trip.id, episodeSeq: 1, dedupeKey: "k", kind: "excursion", recipients: ["a@x.com"], subject: "k", body: "k", createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    h.reading(1, 10);
    let before: unknown = null;
    // Only the drainer sends: break the state write once the mail is out, right before the success tx writes it.
    h.onSend = () => {
      before = h.store.alerts.getState(trip.id);
      h.store.alerts.upsertState = () => {
        throw new Error("state write failed");
      };
    };

    await h.alerts.runOnce();

    assert.equal(h.mails.length, 1, "the mail went out");
    assert.equal(h.store.alerts.outboxForTrip(trip.id).length, 1, "the row is still there: delete rolled back with the state update");
    assert.deepEqual(h.store.alerts.getState(trip.id), before);
    assert.equal(h.events("docs.alert.complete_failed").length, 1);
    assert.equal(h.events("docs.alert.sent").length, 0);
  }));

test("the cap shows up as a log event once the machine reports it", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);
    await h.alerts.runOnce();
    for (let i = 0; i < 11; i++) {
      h.advance(30);
      h.reading(1, 10);
      await h.alerts.runOnce();
    }
    assert.equal(h.state(trip.id).counted, 10);
    assert.equal(h.mails.length, 10);
    assert.deepEqual(h.events("docs.alert.capped").map((e) => e.fields), [{ tripId: trip.id }]);
  }));

test("a cycle failure arms the next run with the backoff of its kind and recovers on success", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    h.readerError = new AlertReaderError("transient", "x", "/api/devices");
    await h.alerts.runOnce();
    assert.equal(h.activeTimer!.ms, 30_000);
    await h.alerts.runOnce();
    assert.equal(h.activeTimer!.ms, 60_000);
    assert.deepEqual(h.events("docs.alerts.cycle.failed")[1]!.fields, { kind: "transient", consecutiveFailures: 2, retryInMs: 60_000, path: "/api/devices" });

    h.readerError = null;
    h.reading(1, 10);
    await h.alerts.runOnce();
    assert.equal(h.activeTimer!.ms, 60_000);
    assert.deepEqual(h.events("docs.alerts.cycle.recovered")[0]!.fields, { after: 2 });
  }));

test("an auth failure backs off for a long fixed time, the same on every repetition", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    h.readerError = new AlertReaderError("auth", "x", "/api/devices", 401);
    await h.alerts.runOnce();
    assert.equal(h.activeTimer!.ms, 15 * MIN);
    await h.alerts.runOnce();
    assert.equal(h.activeTimer!.ms, 15 * MIN);
    assert.equal(h.events("docs.alerts.cycle.failed")[0]!.fields.kind, "auth");
  }));

test("an unexpected error is a cycle failure with the protocol backoff, and its message is not logged", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    h.readerError = new Error("db path /secret/place");
    await h.alerts.runOnce();
    assert.equal(h.activeTimer!.ms, 5 * MIN);
    assert.ok(!JSON.stringify(h.logs).includes("/secret/place"));
  }));

test("an aborted read ends the run quietly: no failure, no log, no new run armed", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    h.readerError = new AlertReaderError("aborted", "x", "/api/devices");
    await h.alerts.runOnce();
    assert.equal(h.events("docs.alerts.cycle.failed").length, 0);
    assert.equal(h.activeTimer, undefined);
  }));

test("backoffMs: transient doubles from 30s up to 5 min, auth is fixed, anything else waits 5 min", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 20].map((n) => backoffMs("transient", n)), [30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
  assert.equal(backoffMs("auth", 1), 15 * MIN);
  assert.equal(backoffMs("auth", 9), 15 * MIN);
  assert.equal(backoffMs("protocol", 1), 5 * MIN);
  assert.equal(backoffMs("unexpected", 3), 5 * MIN);
});

test("after a normal cycle the next one is armed at the poll interval and the timer runs a cycle", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    h.alerts.start();
    await h.alerts.idle();
    assert.equal(h.deviceCalls, 1);
    const t = h.activeTimer!;
    assert.equal(t.ms, 60_000);
    t.fired = true;
    t.fn();
    await h.alerts.idle();
    assert.equal(h.deviceCalls, 2);
  }));

test("stop() disarms the timer and no cycle or send starts afterwards", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    await h.alerts.runOnce();
    const armed = h.activeTimer!;
    h.alerts.stop();
    assert.equal(armed.cleared, true);

    const calls = h.deviceCalls;
    await h.alerts.runOnce();
    assert.equal(h.deviceCalls, calls);
  }));

test("stop() during a drain lets the send in flight finish and starts no further one", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [dry]);
    for (const key of ["one", "two"]) {
      h.store.alerts.enqueue({ tripId: trip.id, episodeSeq: 1, dedupeKey: key, kind: "excursion", recipients: ["a@x.com"], subject: key, body: key, createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    }
    h.onSend = () => h.alerts.stop();
    await h.alerts.runOnce();
    await h.alerts.idle();
    assert.deepEqual(h.mails.map((m) => m.subject), ["one"]);
    assert.equal(h.store.alerts.outboxForTrip(trip.id).length, 1);
  }));

test("idle() resolves immediately when nothing runs and waits for a run in flight", () =>
  withHarness(async (h) => {
    await h.alerts.idle();
    h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    let release!: () => void;
    h.gate = new Promise<void>((resolve) => (release = resolve));
    const run = h.alerts.runOnce();
    let idle = false;
    const waiting = h.alerts.idle().then(() => (idle = true));
    await new Promise((r) => setImmediate(r));
    assert.equal(idle, false);
    release();
    await waiting;
    await run;
    assert.equal(idle, true);
  }));

test("outbox rows are rendered bodies: the packed text and html reach the mailer", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [dry]);
    h.store.alerts.enqueue({ tripId: trip.id, episodeSeq: 1, dedupeKey: "k", kind: "excursion", recipients: ["a@x.com", "b@y.com"], subject: "S", body: packBody({ text: "plain", html: "<p>rich</p>" }), createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    await h.alerts.runOnce();
    assert.deepEqual(h.mails, [{ to: ["a@x.com", "b@y.com"], subject: "S", text: "plain", html: "<p>rich</p>" }]);
  }));

test("createDisabledAlerts is inert", async () => {
  const a = createDisabledAlerts();
  a.start();
  await a.runOnce();
  await a.idle();
  a.stop();
});

const baseConfig = (alerts: Config["alerts"]): Pick<Config, "alerts" | "traccarUrl" | "publicUrl" | "tz"> => ({
  alerts,
  traccarUrl: "http://traccar.test",
  publicUrl: "https://gps.test",
  tz: "America/Argentina/Buenos_Aires",
});

test("setupAlerts: a disabled config logs the reason once and returns an inert worker", async () => {
  const h = new Harness();
  try {
    const logs: LogEntry[] = [];
    const alerts = setupAlerts({
      config: baseConfig({ disabled: "DOCS_TRACCAR_TOKEN is not set" }),
      store: h.store.alerts,
      fetch: (() => {
        throw new Error("must not be called");
      }) as unknown as typeof fetch,
      log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    });
    alerts.start();
    await alerts.idle();
    assert.deepEqual(logs, [{ level: "info", event: "docs.alerts.disabled", fields: { reason: "DOCS_TRACCAR_TOKEN is not set" } }]);
  } finally {
    h.cleanup();
  }
});

const SMTP_CFG = { host: "smtp.test", port: 587, user: "mailer-user", password: "pw-456", from: "alerts@test" };
const enabledCfg = (over: Partial<{ smtp: typeof SMTP_CFG | null; smtpDisabledReason: string | null; stopEmails: boolean }> = {}): Config["alerts"] => ({
  token: "tok-123",
  pollMs: 60_000,
  smtp: SMTP_CFG,
  smtpDisabledReason: null,
  stopEmails: true,
  ...over,
});

test("setupAlerts: an enabled config logs poll, temperature and stop email switches, host and port but never the token or the SMTP credentials", () => {
  const h = new Harness();
  try {
    const logs: LogEntry[] = [];
    const alerts = setupAlerts({
      config: baseConfig(enabledCfg()),
      store: h.store.alerts,
      fetch: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
      log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    });
    assert.deepEqual(logs, [{ level: "info", event: "docs.alerts.enabled", fields: { pollMs: 60_000, temperature: true, stopEmails: true, smtpHost: "smtp.test", smtpPort: 587 } }]);
    const dump = JSON.stringify(logs);
    for (const leak of ["tok-123", "mailer-user", "pw-456", "alerts@test"]) assert.ok(!dump.includes(leak), leak);
    assert.equal(typeof alerts.stop, "function");
  } finally {
    h.cleanup();
  }
});

test("setupAlerts: the kill switch is visible in the enabled log line (R12)", () => {
  const h = new Harness();
  try {
    const logs: LogEntry[] = [];
    setupAlerts({
      config: baseConfig(enabledCfg({ stopEmails: false })),
      store: h.store.alerts,
      fetch: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
      log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    });
    assert.deepEqual(logs, [{ level: "info", event: "docs.alerts.enabled", fields: { pollMs: 60_000, temperature: true, stopEmails: false, smtpHost: "smtp.test", smtpPort: 587 } }]);
  } finally {
    h.cleanup();
  }
});

test("setupAlerts: a token without SMTP starts in track-only mode and the reason names the variable only (R11, S10)", () => {
  const h = new Harness();
  try {
    const logs: LogEntry[] = [];
    const alerts = setupAlerts({
      config: baseConfig(enabledCfg({ smtp: null, smtpDisabledReason: "DOCS_SMTP_HOST is not set" })),
      store: h.store.alerts,
      stopStore: h.store.stopAlerts,
      fetch: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
      log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    });
    assert.deepEqual(logs, [
      { level: "info", event: "docs.alerts.enabled", fields: { pollMs: 60_000, temperature: false, stopEmails: false, smtpDisabledReason: "DOCS_SMTP_HOST is not set" } },
    ]);
    assert.ok(!JSON.stringify(logs).includes("tok-123"));
    assert.equal(typeof alerts.start, "function");
  } finally {
    h.cleanup();
  }
});

test("setupAlerts: a track-only worker reads devices and stop positions through the token, never the temperature positions, and sends nothing", async () => {
  const h = new Harness();
  try {
    const trip = stopTrip(h, 1);
    addDevice(h, 2);
    const coldTrip = h.trip(2, [cold("Vacuna")]);
    const urls: string[] = [];
    const fakeFetch = (async (input: unknown) => {
      const url = String(input);
      urls.push(url);
      const body = url.includes("/api/devices") ? [1, 2].map((id) => ({ id, name: `Camion ${id}`, positionId: 50 + id, attributes: { alertEmails: "a@x.com" } })) : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const alerts = setupAlerts({
      config: baseConfig(enabledCfg({ smtp: null, smtpDisabledReason: "DOCS_SMTP_HOST is not set" })),
      store: h.store.alerts,
      stopStore: h.store.stopAlerts,
      fetch: fakeFetch,
      log: () => {},
    });
    await alerts.runOnce();
    alerts.stop();
    assert.ok(urls.some((u) => u.includes("/api/devices")), "devices read for the stop phase");
    assert.ok(urls.some((u) => u.includes("/api/positions") && u.includes("deviceId=1") && u.includes("from=")), "stop range read");
    assert.ok(!urls.some((u) => /\/api\/positions\?id=/.test(u)), "temperature positions are not read");
    assert.notEqual(h.store.stopAlerts.readState(trip.id).state, null, "stop state saved");
    assert.equal(h.store.alerts.getState(coldTrip.id), null, "no temperature state accrues");
  } finally {
    h.cleanup();
  }
});

test("setupAlerts: a token with invalid characters disables the worker without echoing it", () => {
  const h = new Harness();
  try {
    const logs: LogEntry[] = [];
    setupAlerts({
      config: baseConfig({ ...enabledCfg(), token: "bad token\n" }),
      store: h.store.alerts,
      fetch: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
      log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    });
    assert.deepEqual(logs, [{ level: "info", event: "docs.alerts.disabled", fields: { reason: "DOCS_TRACCAR_TOKEN has invalid characters" } }]);
  } finally {
    h.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Stop phase (PR1d): tracks progress for open trips with planned stops; it never sends or enqueues email yet.
// ---------------------------------------------------------------------------------------------------------------

const HOUR = 60 * MIN;
const S_LAT = -34.6;
const LON = -58.38;
const FAR_LAT = -34.65;
const WKT_S = `CIRCLE (${S_LAT} ${LON}, 100)`;
const WKT_S_BIG = `CIRCLE (${S_LAT} ${LON}, 200)`;
let fixId = 1;
const fixAt = (ms: number, lat: number): PositionInput => ({ id: fixId++, fixTime: iso(ms), latitude: lat, longitude: LON });
const inside = (agoMin: number, h: Harness) => fixAt(h.clock - agoMin * MIN, S_LAT);
const outside = (agoMin: number, h: Harness) => fixAt(h.clock - agoMin * MIN, FAR_LAT);

/** Opens a trip started `startedAgoMin` minutes ago with one planned stop per area (no cold lines needed). */
function stopTrip(h: Harness, deviceId: number, areas: string[] = [WKT_S], startedAgoMin = 60) {
  const stops = areas.map((area, i) => ({ geofenceId: 100 + deviceId * 10 + i, name: `Stop ${i}`, area, shape: null }));
  return h.store.trips.open({ deviceId, startedAt: iso(h.clock - startedAgoMin * MIN), userId: 9, stops } as never, new Date(h.clock));
}
const stopOutboxCount = (h: Harness): number => (h.db.prepare("SELECT COUNT(*) AS n FROM trip_stop_outbox").get() as { n: number }).n;
const trackState = (h: Harness, tripId: number): StopTrackState => h.store.stopAlerts.readState(tripId).state as StopTrackState;
const progressOfTrip = (h: Harness, tripId: number) => h.store.stopAlerts.progressFor([tripId]).get(tripId);
const addDevice = (h: Harness, id: number) => h.devices.push({ id, name: `Camion ${id}`, positionId: null, alertEmails: "a@x.com" });

test("stop phase: evaluates an open trip with stops and no cold lines, reading from startedAt, and saves state and progress", () =>
  withHarness(async (h) => {
    const trip = stopTrip(h, 1);
    h.fixes.set(1, [outside(60, h), inside(20, h), inside(10, h)]);
    await h.alerts.runOnce();

    assert.equal(h.rangeCalls.length, 1);
    assert.equal(h.rangeCalls[0]!.deviceId, 1);
    assert.equal(h.rangeCalls[0]!.from, iso(h.clock - 60 * MIN));
    assert.equal(h.rangeCalls[0]!.to, iso(h.clock));
    const state = trackState(h, trip.id);
    assert.equal(state.readToMs, h.clock);
    const progress = progressOfTrip(h, trip.id)!;
    assert.equal((progress.progress as { stops: { status: string }[] }).stops[0]!.status, "inside");
    assert.equal(progress.updatedAt, iso(h.clock));
    assert.equal(h.mails.length, 0);
    assert.equal(stopOutboxCount(h), 0, "PR1 enqueues nothing");
    assert.equal(h.store.alerts.getState(trip.id), null, "temperature state untouched");
  }));

test("stop phase: marks are persisted so the baseline is created once; an event after first sight is silent for emails_off, never baseline", () =>
  withHarness(async (h) => {
    const trip = stopTrip(h, 1);
    h.fixes.set(1, [outside(60, h)]);
    await h.alerts.runOnce();
    const firstBaseline = trackState(h, trip.id).marks[String(trip.stops[0]!.id)]!.baselineMs;
    assert.equal(firstBaseline, h.clock);

    h.advance(30);
    h.fixes.set(1, [outside(90, h), inside(25, h), inside(20, h), inside(5, h)]);
    await h.alerts.runOnce();

    const mark = trackState(h, trip.id).marks[String(trip.stops[0]!.id)]!;
    assert.equal(mark.baselineMs, firstBaseline, "the baseline is never re-created on a later cycle");
    assert.equal(mark.arrival!.how, "silent");
    assert.equal(mark.arrival!.reason, "emails_off");
    assert.equal(stopOutboxCount(h), 0);
  }));

test("stop phase: later cycles read incrementally with the overlap, not the whole history", () =>
  withHarness(async (h) => {
    stopTrip(h, 1);
    await h.alerts.runOnce();
    h.advance(1);
    await h.alerts.runOnce();
    assert.equal(h.rangeCalls.length, 2);
    assert.equal(h.rangeCalls[1]!.from, iso(h.clock - MIN - 5 * MIN));
    assert.equal(h.rangeCalls[1]!.to, iso(h.clock));
  }));

test("stop phase: nothing is read when the cursor is already at now", () =>
  withHarness(async (h) => {
    stopTrip(h, 1);
    await h.alerts.runOnce();
    await h.alerts.runOnce();
    assert.equal(h.rangeCalls.length, 1);
  }));

test("stop phase: trips without stops, closed trips and deleted trips are skipped and their rows discarded", () =>
  withHarness(async (h) => {
    addDevice(h, 2);
    addDevice(h, 3);
    h.trip(1, [cold("Vacuna")]);
    const closed = stopTrip(h, 2);
    const gone = stopTrip(h, 3);
    await h.alerts.runOnce();
    assert.deepEqual(h.rangeCalls.map((c) => c.deviceId).sort(), [2, 3]);
    h.db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run(iso(h.clock), closed.id);
    h.store.trips.remove(gone.id);
    h.advance(2);
    h.rangeCalls.length = 0;
    await h.alerts.runOnce();
    assert.deepEqual(h.rangeCalls, []);
    assert.equal(h.store.stopAlerts.readState(closed.id).state, null);
    assert.equal(h.store.stopAlerts.readState(gone.id).state, null);
    assert.equal(h.events("docs.stopalert.discarded").length, 2);
    assert.deepEqual(h.events("docs.stopalert.discarded").map((e) => e.fields.tripId).sort(), [closed.id, gone.id].sort());
  }));

test("stop phase: no device call is made when no trip has stops (temperature cycle cost unchanged)", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    await h.alerts.runOnce();
    assert.equal(h.deviceCalls, 1);
    assert.equal(h.rangeCalls.length, 0);
  }));

test("stop phase: shares the device list with the temperature cycle (one listDevices per run)", () =>
  withHarness(async (h) => {
    h.trip(1, [cold("Vacuna")]);
    addDevice(h, 2);
    stopTrip(h, 2);
    await h.alerts.runOnce();
    assert.equal(h.deviceCalls, 1);
    assert.equal(h.rangeCalls.length, 1);
  }));

test("stop phase: at most 4 windows of 6 h per trip per cycle, then it resumes where it stopped", () =>
  withHarness(async (h) => {
    const trip = stopTrip(h, 1, [WKT_S], 30 * 60);
    const start = h.clock - 30 * HOUR;
    await h.alerts.runOnce();
    assert.equal(h.rangeCalls.length, 4);
    assert.equal(trackState(h, trip.id).readToMs, start + 24 * HOUR - 15 * MIN, "each window re-reads 5 minutes of the previous one");
    assert.equal(h.rangeCalls[1]!.from, iso(start + 6 * HOUR - 5 * MIN), "windows overlap by 5 minutes");
    await h.alerts.runOnce();
    assert.equal(h.rangeCalls.length, 6, "two more windows reach now");
    assert.equal(trackState(h, trip.id).readToMs, h.clock);
  }));

test("stop phase: a 30 s budget ends the phase and trips never evaluated go first next cycle", () =>
  withHarness(async (h) => {
    for (const id of [2, 3]) addDevice(h, id);
    stopTrip(h, 1);
    stopTrip(h, 2);
    stopTrip(h, 3);
    h.onRange = () => {
      h.clock += 20_000;
    };
    await h.alerts.runOnce();
    assert.deepEqual(h.rangeCalls.map((c) => c.deviceId), [1, 2], "the third read would start past the 30 s budget");
    assert.equal(h.events("docs.stopalert.budget_exhausted").length, 1);
    h.rangeCalls.length = 0;
    await h.alerts.runOnce();
    assert.equal(h.rangeCalls[0]!.deviceId, 3, "never evaluated first");
    assert.deepEqual(h.rangeCalls.map((c) => c.deviceId), [3, 1], "then the least recently updated");
  }));

test("stop phase: auth and aborted errors rethrow to the cycle backoff, a transient error ends the phase, a protocol error skips the trip", async () => {
  await withHarness(async (h) => {
    stopTrip(h, 1);
    h.rangeError = new AlertReaderError("auth", "x", "/api/positions", 401);
    await h.alerts.runOnce();
    assert.equal(h.events("docs.alerts.cycle.failed")[0]!.fields.kind, "auth");
    assert.equal(h.timers.at(-1)!.ms, backoffMs("auth", 1));
  });
  await withHarness(async (h) => {
    addDevice(h, 2);
    stopTrip(h, 1);
    stopTrip(h, 2);
    h.rangeError = new AlertReaderError("transient", "x", "/api/positions");
    await h.alerts.runOnce();
    assert.equal(h.rangeCalls.length, 1, "the phase ended after the first transient failure");
    assert.equal(h.events("docs.stopalert.read_failed").length, 1);
    assert.equal(h.events("docs.alerts.cycle.failed").length, 0, "no cycle backoff for a transient stop read");
  });
  await withHarness(async (h) => {
    addDevice(h, 2);
    stopTrip(h, 1);
    stopTrip(h, 2);
    h.onRange = (deviceId) => {
      h.rangeError = deviceId === 1 ? new AlertReaderError("protocol", "x", "/api/positions") : null;
    };
    await h.alerts.runOnce();
    assert.deepEqual(h.rangeCalls.map((c) => c.deviceId), [1, 2], "the second trip is still evaluated");
    assert.equal(h.events("docs.stopalert.read_failed")[0]!.fields.kind, "protocol");
  });
});

test("stop phase: a trip with an unreadable saved state is skipped and its state is never reset", () =>
  withHarness(async (h) => {
    const trip = stopTrip(h, 1);
    h.db.prepare("INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (?, ?, ?, ?)").run(trip.id, "{not json", "null", iso(h.clock));
    await h.alerts.runOnce();
    assert.equal(h.rangeCalls.length, 0);
    assert.equal(h.events("docs.stopalert.state_invalid").length, 1);
    assert.equal((h.db.prepare("SELECT state FROM trip_stop_alert_state WHERE trip_id = ?").get(trip.id) as { state: string }).state, "{not json");
  }));

test("stop phase (W2): during catch-up the previous progress is kept; the progress is written once caught up", () =>
  withHarness(async (h) => {
    const trip = stopTrip(h, 1, [WKT_S], 30 * 60);
    // The unit has been inside since 4 h ago (the stay is still open now).
    h.fixes.set(1, [outside(30 * 60, h), inside(4 * 60, h), inside(2 * 60, h), inside(60, h), inside(2, h)]);
    await h.alerts.runOnce();
    assert.equal(progressOfTrip(h, trip.id), undefined, "first catch-up: no previous progress, so none is invented");
    assert.equal(trackState(h, trip.id).readToMs < h.clock, true);

    await h.alerts.runOnce();
    const caught = progressOfTrip(h, trip.id)!;
    assert.equal((caught.progress as { stops: { status: string }[] }).stops[0]!.status, "inside");

    // Edit the area: the tracker rebuilds from startedAt and needs several cycles to catch up again.
    h.db.prepare("UPDATE trip_stops SET area = ? WHERE trip_id = ?").run(WKT_S_BIG, trip.id);
    h.advance(1);
    await h.alerts.runOnce();
    const state = trackState(h, trip.id);
    assert.equal(state.readToMs < h.clock, true, "still catching up after the rebuild");
    assert.equal(h.events("docs.stopalert.rebuilt").length, 1);
    assert.deepEqual(progressOfTrip(h, trip.id), caught, "the previous progress is neither regressed nor re-stamped");

    await h.alerts.runOnce();
    const after = progressOfTrip(h, trip.id)!;
    assert.equal((after.progress as { stops: { status: string }[] }).stops[0]!.status, "inside");
    assert.equal(after.updatedAt, iso(h.clock));
  }));

test("stop phase: marks survive a plan rebuild and an edited startedAt", () =>
  withHarness(async (h) => {
    const trip = stopTrip(h, 1);
    h.fixes.set(1, [outside(60, h), inside(30, h), inside(25, h), inside(20, h)]);
    await h.alerts.runOnce();
    const key = String(trip.stops[0]!.id);
    const before = trackState(h, trip.id).marks[key]!;
    assert.equal(before.arrival!.how, "silent");
    // Edit the start 10 minutes earlier: the fingerprint is the same but the tracker must rebuild.
    h.db.prepare("UPDATE trips SET started_at = ? WHERE id = ?").run(iso(h.clock - 70 * MIN), trip.id);
    h.advance(1);
    await h.alerts.runOnce();
    const state = trackState(h, trip.id);
    assert.equal(state.acc.startMs, h.clock - 71 * MIN);
    assert.deepEqual(state.marks[key], before);
    assert.equal(h.events("docs.stopalert.rebuilt").length, 1);
  }));

test("stop phase (W3): a stop-phase auth failure never suppresses the temperature drain", () =>
  withHarness(async (h) => {
    const trip = h.trip(1, [cold("Vacuna")]);
    h.reading(1, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    await h.alerts.runOnce();
    assert.equal(h.store.alerts.outboxForTrip(trip.id).length, 1, "the excursion mail is waiting in the outbox");
    assert.equal(h.mails.length, 0);

    h.sendError = null;
    addDevice(h, 2);
    stopTrip(h, 2);
    h.rangeError = new AlertReaderError("auth", "x", "/api/positions", 401);
    h.advance(2);
    h.reading(1, 10);
    await h.alerts.runOnce();
    assert.equal(h.events("docs.alerts.cycle.failed").some((e) => e.fields.kind === "auth"), true);
    assert.equal(h.store.alerts.outboxForTrip(trip.id).length, 0, "the drain ran in finally");
    assert.equal(h.mails.length, 1);
  }));

test("stop phase: temperature behavior is unchanged when the same trip also has stops", () =>
  withHarness(async (h) => {
    const t = h.trip(1, [cold("Vacuna")]);
    h.store.trips.addStops(t.id, [{ geofenceId: 500, name: "A", area: WKT_S, shape: null }], 9, new Date(h.clock));
    h.reading(1, 10);
    await h.alerts.runOnce();
    h.advance(5);
    h.reading(1, 10);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 1);
    assert.match(h.mails[0]!.subject, /Temperatura fuera de rango/);
    assert.equal(h.state(t.id).counted, 1);
    assert.equal(stopOutboxCount(h), 0);
  }));

test("stop phase (R18): logs carry ids and counts only, never addresses, tokens or coordinates", () =>
  withHarness(async (h) => {
    const trip = stopTrip(h, 1);
    h.fixes.set(1, [outside(60, h), inside(20, h), inside(10, h)]);
    await h.alerts.runOnce();
    h.db.prepare("UPDATE trip_stops SET area = ? WHERE trip_id = ?").run(WKT_S_BIG, trip.id);
    h.advance(1);
    await h.alerts.runOnce();
    const dump = JSON.stringify(h.logs);
    assert.ok(h.logs.some((l) => l.event.startsWith("docs.stopalert.")));
    for (const leak of ["a@x.com", "-34.6", "-58.38", "CIRCLE"]) assert.ok(!dump.includes(leak), leak);
  }));

// ---------------------------------------------------------------------------------------------------------------
// PR2a: track-only mode (token without SMTP) and W1: the stop phase survives a failing temperature cycle.
// ---------------------------------------------------------------------------------------------------------------

test("track-only: the temperature loop and the drain are skipped, the stop phase still tracks progress (R11, S10)", () =>
  withHarness(async (h) => {
    h.trackOnly = true;
    h.make();
    addDevice(h, 2);
    const coldTrip = h.trip(2, [cold("Vacuna")]);
    h.positions.set(52, { id: 52, fixTime: iso(h.clock), serverTime: iso(h.clock), attributes: { temp1: 40 } } as never);
    h.devices[1]!.positionId = 52;
    const trip = stopTrip(h, 1);
    h.fixes.set(1, [outside(60, h), inside(20, h), inside(10, h)]);
    h.store.alerts.enqueue({ tripId: coldTrip.id, episodeSeq: 1, dedupeKey: "k", kind: "excursion", recipients: ["a@x.com"], subject: "s", body: packBody({ subject: "s", text: "t" } as never), createdAt: iso(h.clock - MIN), nextAttemptAt: iso(h.clock - MIN) } as never);

    await h.alerts.runOnce();

    assert.equal(h.positionCalls, 0, "temperature positions are not read");
    assert.equal(h.store.alerts.getState(coldTrip.id), null, "no temperature state accrues");
    assert.equal(h.mails.length, 0, "nothing is sent, the pending temperature row stays untouched");
    assert.equal(h.store.alerts.dueOutbox(iso(h.clock)).length, 1);
    assert.equal(h.rangeCalls.some((c) => c.deviceId === 1), true);
    assert.equal((progressOfTrip(h, trip.id)!.progress as { stops: { status: string }[] }).stops[0]!.status, "inside");
    assert.equal(h.logs.filter((l) => l.event === "docs.alerts.cycle.failed").length, 0);
  }));

test("W1: a transient failure of the temperature cycle does not starve the stop phase, and the failure still backs off", () =>
  withHarness(async (h) => {
    addDevice(h, 2);
    h.trip(2, [cold("Vacuna")]);
    h.devices[1]!.positionId = 52;
    const trip = stopTrip(h, 1);
    h.fixes.set(1, [outside(60, h), inside(20, h), inside(10, h)]);
    h.positionsError = new AlertReaderError("transient", "x", "/api/positions");

    await h.alerts.runOnce();

    assert.equal(h.positionCalls, 1, "the temperature cycle did run and fail");
    assert.equal((progressOfTrip(h, trip.id)!.progress as { stops: { status: string }[] }).stops[0]!.status, "inside");
    const failed = h.logs.filter((l) => l.event === "docs.alerts.cycle.failed");
    assert.equal(failed.length, 1);
    assert.equal(failed[0]!.fields.kind, "transient");
    assert.equal(h.timers.at(-1)!.ms, 30_000, "same backoff as before");
  }));

test("W1: an unexpected failure of the temperature cycle does not starve the stop phase either", () =>
  withHarness(async (h) => {
    addDevice(h, 2);
    h.trip(2, [cold("Vacuna")]);
    h.devices[1]!.positionId = 52;
    const trip = stopTrip(h, 1);
    h.fixes.set(1, [outside(60, h), inside(20, h), inside(10, h)]);
    h.positionsError = new Error("boom");

    await h.alerts.runOnce();

    assert.notEqual(progressOfTrip(h, trip.id), undefined);
    assert.equal(h.logs.find((l) => l.event === "docs.alerts.cycle.failed")!.fields.kind, "unexpected");
    assert.equal(h.timers.at(-1)!.ms, 5 * 60_000);
  }));

test("W1: auth and aborted failures of the temperature cycle still stop the whole run, the stop phase does not start", () =>
  withHarness(async (h) => {
    addDevice(h, 2);
    h.trip(2, [cold("Vacuna")]);
    h.devices[1]!.positionId = 52;
    stopTrip(h, 1);
    h.fixes.set(1, [inside(10, h)]);

    h.positionsError = new AlertReaderError("auth", "x", "/api/positions", 401);
    await h.alerts.runOnce();
    assert.deepEqual(h.rangeCalls, [], "auth stops the run");
    assert.equal(h.timers.at(-1)!.ms, 15 * 60_000);

    h.positionsError = new AlertReaderError("aborted", "x", "/api/positions");
    const timersBefore = h.timers.length;
    await h.alerts.runOnce();
    assert.deepEqual(h.rangeCalls, [], "aborted stops the run");
    assert.equal(h.timers.length, timersBefore, "no re-arm after an abort");
  }));

// ---------------------------------------------------------------------------------------------------------------
// PR2b: stop emails (enqueue in the same tx as the state, dedupe, silent cases) and the drain over both outboxes.
// ---------------------------------------------------------------------------------------------------------------

const at = (ms: number, lat: number) => fixAt(ms, lat);
const stopSubjects = (h: Harness): string[] => subjects(h).filter((s) => /parada/.test(s));
const stopDedupeKeys = (h: Harness): string[] => (h.db.prepare("SELECT dedupe_key FROM trip_stop_outbox ORDER BY id").all() as { dedupe_key: string }[]).map((r) => r.dedupe_key);

/** First evaluation (baseline) with the unit outside, then it arrives at C0+5 and stays inside until C0+25. Clock ends at C0+30. */
async function arriveAfterBaseline(h: Harness, areas: string[] = [WKT_S]) {
  const trip = stopTrip(h, 1, areas);
  const c0 = h.clock;
  h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT)]);
  await h.alerts.runOnce();
  h.advance(30);
  h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT), at(c0 + 5 * MIN, S_LAT), at(c0 + 10 * MIN, S_LAT), at(c0 + 25 * MIN, S_LAT)]);
  await h.alerts.runOnce();
  return { trip, c0 };
}

test("stop emails: a first arrival is enqueued with the state, sent to the device alertEmails and logged without addresses", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const { trip } = await arriveAfterBaseline(h);

    assert.deepEqual(stopSubjects(h), ["[CAS] Llegada a parada - Camion 1 - Viaje #" + trip.id]);
    assert.deepEqual(h.mails[0]!.to, ["a@x.com"]);
    assert.match(h.mails[0]!.text, /Parada: #1 Stop 0/);
    assert.equal(stopOutboxCount(h), 0, "delivered rows are deleted");
    const mark = trackState(h, trip.id).marks[String(trip.stops[0]!.id)]!;
    assert.equal(mark.arrival!.how, "queued");
    assert.equal(h.events("docs.stopalert.queued").length, 1);
    assert.equal(h.events("docs.stopalert.sent").length, 1);
    assert.deepEqual(h.events("docs.stopalert.queued")[0]!.fields, { tripId: trip.id, stopId: trip.stops[0]!.id, kind: "stop_arrival", recipientCount: 1 });
    assert.ok(!JSON.stringify(h.logs).includes("a@x.com"));
  }));

test("stop emails: departure follows once confirmed, at most two mails per stop, a revisit sends nothing (S3, S7)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const { trip, c0 } = await arriveAfterBaseline(h);
    h.advance(20);
    const first = [at(c0 - 60 * MIN, FAR_LAT), at(c0 + 5 * MIN, S_LAT), at(c0 + 10 * MIN, S_LAT), at(c0 + 25 * MIN, S_LAT)];
    h.fixes.set(1, [...first, at(c0 + 35 * MIN, FAR_LAT), at(c0 + 40 * MIN, FAR_LAT)]);
    await h.alerts.runOnce();
    assert.deepEqual(stopSubjects(h).map((x) => x.split(" - ")[0]), ["[CAS] Llegada a parada", "[CAS] Salida de parada"]);
    assert.match(h.mails[1]!.text, /Permanencia: 20 min/);

    // the unit comes back for 30 minutes and leaves again
    h.advance(120);
    h.fixes.set(1, [...first, at(c0 + 35 * MIN, FAR_LAT), at(c0 + 60 * MIN, S_LAT), at(c0 + 80 * MIN, S_LAT), at(c0 + 90 * MIN, S_LAT), at(c0 + 100 * MIN, FAR_LAT), at(c0 + 105 * MIN, FAR_LAT)]);
    await h.alerts.runOnce();
    await h.alerts.runOnce();
    assert.equal(stopSubjects(h).length, 2);
    assert.deepEqual(stopDedupeKeys(h), []);
    assert.equal((progressOfTrip(h, trip.id)!.progress as { stops: { extraVisits: unknown[] }[] }).stops[0]!.extraVisits.length, 1, "the revisit is shown, never mailed");
  }));

test("stop emails: dedupe across repeated evaluation and a restart; a failed send retries the same row (S16)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    const { trip } = await arriveAfterBaseline(h);
    assert.equal(h.mails.length, 0);
    assert.equal(stopOutboxCount(h), 1);
    const before = h.db.prepare("SELECT id, attempts FROM trip_stop_outbox").get() as { id: number; attempts: number };
    assert.equal(before.attempts, 1);
    assert.equal(h.events("docs.stopalert.send_failed").length, 1);

    h.reopen();
    h.sendError = null;
    h.advance(2);
    await h.alerts.runOnce();
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 1);
    assert.equal(stopOutboxCount(h), 0);
    assert.equal((h.db.prepare("SELECT COUNT(*) AS n FROM trip_stop_outbox").get() as { n: number }).n, 0);
    assert.equal(trackState(h, trip.id).marks[String(trip.stops[0]!.id)]!.arrival!.how, "queued");
  }));

test("stop emails: re-enqueueing the same logical event is ignored by the dedupe key", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    const { trip } = await arriveAfterBaseline(h);
    assert.deepEqual(stopDedupeKeys(h), [`stop:${trip.id}:${trip.stops[0]!.id}:arrival`]);
  }));

test("stop emails: with the kill switch off nothing is queued and re-enabling never backfills (R12)", () =>
  withHarness(async (h) => {
    const { trip, c0 } = await arriveAfterBaseline(h);
    const key = String(trip.stops[0]!.id);
    assert.equal(h.mails.length, 0);
    assert.equal(trackState(h, trip.id).marks[key]!.arrival!.reason, "emails_off");

    h.stopEmails = true;
    h.make();
    h.advance(1);
    h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT), at(c0 + 5 * MIN, S_LAT), at(c0 + 10 * MIN, S_LAT), at(c0 + 25 * MIN, S_LAT)]);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 0, "the silenced arrival is not backfilled");
    // the departure that happens after re-enabling does go out
    h.advance(30);
    h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT), at(c0 + 5 * MIN, S_LAT), at(c0 + 25 * MIN, S_LAT), at(c0 + 60 * MIN, FAR_LAT), at(c0 + 70 * MIN, FAR_LAT)]);
    await h.alerts.runOnce();
    assert.deepEqual(stopSubjects(h).map((x) => x.split(" - ")[0]), ["[CAS] Salida de parada"]);
  }));

test("stop emails: no recipients enqueues nothing, logs no_recipients with ids only and never backfills (S9)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.devices[0]!.alertEmails = null;
    h.make();
    const { trip, c0 } = await arriveAfterBaseline(h);

    assert.equal(h.mails.length, 0);
    assert.equal(stopOutboxCount(h), 0);
    assert.deepEqual(h.events("docs.stopalert.no_recipients").map((e) => e.fields), [{ tripId: trip.id, stopId: trip.stops[0]!.id, kind: "arrival" }]);
    assert.equal((progressOfTrip(h, trip.id)!.progress as { stops: { status: string }[] }).stops[0]!.status, "inside");

    h.devices[0]!.alertEmails = "late@x.com";
    h.advance(1);
    h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT), at(c0 + 5 * MIN, S_LAT), at(c0 + 25 * MIN, S_LAT)]);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 0, "no retroactive arrival mail");
  }));

test("stop emails: a visit already completed at the first evaluation is shown but never mailed (baseline, S8)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const trip = stopTrip(h, 1);
    h.fixes.set(1, [outside(60, h), inside(50, h), inside(40, h), outside(30, h), outside(20, h)]);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 0);
    assert.equal(stopOutboxCount(h), 0);
    assert.equal((progressOfTrip(h, trip.id)!.progress as { stops: { status: string }[] }).stops[0]!.status, "completed");
    assert.equal(trackState(h, trip.id).marks[String(trip.stops[0]!.id)]!.arrival!.reason, "baseline");
  }));

test("stop emails: a clipped arrival sends no arrival mail but its departure is mailed (S6)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const trip = stopTrip(h, 1);
    const c0 = h.clock;
    h.fixes.set(1, [at(c0 - 60 * MIN, S_LAT), at(c0 - 5 * MIN, S_LAT)]);
    await h.alerts.runOnce();
    assert.equal(trackState(h, trip.id).marks[String(trip.stops[0]!.id)]!.arrival!.reason, "clipped");
    h.advance(30);
    h.fixes.set(1, [at(c0 - 60 * MIN, S_LAT), at(c0 - 5 * MIN, S_LAT), at(c0 + 10 * MIN, FAR_LAT), at(c0 + 20 * MIN, FAR_LAT)]);
    await h.alerts.runOnce();
    assert.deepEqual(stopSubjects(h).map((x) => x.split(" - ")[0]), ["[CAS] Salida de parada"]);
  }));

test("stop emails: a mail never counts toward the temperature cap and a capped trip still gets its stop mails (R16, S15)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const trip = h.trip(1, [cold("Vacuna")]);
    h.store.alerts.upsertState(
      trip.id,
      { v: 1, phase: "normal", since: null, episodeSeq: 1, alertSent: false, counted: 10, lastNotifiedAt: null, lastValidFixTime: null, lastValue: null, violated: [], seq: 3, cappedLogged: false },
      iso(h.clock),
    );
    h.store.trips.addStops(trip.id, [{ geofenceId: 500, name: "A", area: WKT_S, shape: null }, { geofenceId: 501, name: "B", area: WKT_S, shape: null }], 9, new Date(h.clock));
    const c0 = h.clock;
    h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT)]);
    await h.alerts.runOnce();
    h.advance(30);
    h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT), at(c0 + 5 * MIN, S_LAT), at(c0 + 10 * MIN, S_LAT), at(c0 + 25 * MIN, S_LAT)]);
    await h.alerts.runOnce();
    h.advance(20);
    h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT), at(c0 + 5 * MIN, S_LAT), at(c0 + 25 * MIN, S_LAT), at(c0 + 35 * MIN, FAR_LAT), at(c0 + 40 * MIN, FAR_LAT)]);
    await h.alerts.runOnce();

    assert.equal(stopSubjects(h).length, 4, "2 stops x (arrival + departure)");
    assert.equal(h.state(trip.id).counted, 10, "the temperature counter is untouched");
    assert.equal(h.events("docs.alert.sent").length, 0, "stop mails go through the stop outbox and its own log codes");
    assert.equal(h.store.alerts.outboxForTrip(trip.id).length, 0);
  }));

test("stop emails: a pending mail of a trip that is closed meanwhile is discarded silently, nothing else is sent (R14, S14)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    const { trip } = await arriveAfterBaseline(h);
    assert.equal(stopOutboxCount(h), 1);
    h.db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run(iso(h.clock), trip.id);
    h.sendError = null;
    h.advance(5);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 0);
    assert.equal(stopOutboxCount(h), 0);
    assert.equal(h.events("docs.stopalert.discarded").length, 1);
    assert.equal(h.db.prepare("SELECT closed_at FROM trips WHERE id = ?").get(trip.id)!.closed_at, iso(h.clock - 5 * MIN), "the worker never closes a trip");
  }));

test("drain: the temperature port goes first, then the stop port, through the same mailer", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const t = h.trip(1, [cold("Vacuna")]);
    h.store.alerts.enqueue({ tripId: t.id, episodeSeq: 1, dedupeKey: "k", kind: "excursion", recipients: ["a@x.com"], subject: "TEMP", body: packBody({ text: "t", html: "<p>t</p>" }), createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    addDevice(h, 2);
    const other = stopTrip(h, 2);
    h.store.stopAlerts.enqueue({ tripId: other.id, stopId: other.stops[0]!.id, dedupeKey: "x", kind: "stop_arrival", recipients: ["a@x.com"], subject: "STOP", body: packBody({ text: "s", html: "<p>s</p>" }), createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    h.fixes.set(2, [outside(60, h)]);
    await h.alerts.runOnce();
    const sent = subjects(h);
    assert.equal(sent[0], "TEMP");
    assert.equal(sent.at(-1), "STOP", "every temperature mail goes before the stop mail");
  }));

test("drain: a stop row waits behind an older row of its trip, retries with the same backoff and is dropped after MAX_SEND_AGE", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const trip = stopTrip(h, 1);
    const sid = trip.stops[0]!.id;
    const body = packBody({ text: "s", html: "<p>s</p>" });
    const row = (key: string, kind: "stop_arrival" | "stop_departure", createdAt: string, nextAttemptAt: string) => ({ tripId: trip.id, stopId: sid, dedupeKey: key, kind, recipients: ["a@x.com"], subject: key, body, createdAt, nextAttemptAt });
    h.fixes.set(1, [outside(60, h)]);

    h.store.stopAlerts.enqueue(row("old", "stop_arrival", iso(h.clock), iso(h.clock + 10 * MIN)));
    h.store.stopAlerts.enqueue(row("new", "stop_departure", iso(h.clock), iso(h.clock)));
    await h.alerts.runOnce();
    assert.deepEqual(subjects(h), [], "the newer row waits while the older one is still queued");

    h.advance(10);
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    await h.alerts.runOnce();
    const failed = h.store.stopAlerts.outboxForTrip(trip.id);
    assert.deepEqual(failed.map((r) => [r.dedupeKey, r.attempts]), [["old", 1], ["new", 0]]);
    assert.equal(failed[0]!.nextAttemptAt, iso(h.clock + 60_000), "SEND_BACKOFF_BASE_MS after the first failure");

    h.sendError = null;
    h.advance(25 * 60);
    await h.alerts.runOnce();
    assert.deepEqual(subjects(h), []);
    assert.equal(stopOutboxCount(h), 0);
    assert.equal(h.events("docs.stopalert.dropped").length, 2);
  }));

test("drain: a stop row is dropped after MAX_SEND_ATTEMPTS failed sends", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const trip = stopTrip(h, 1);
    h.store.stopAlerts.enqueue({ tripId: trip.id, stopId: trip.stops[0]!.id, dedupeKey: "k", kind: "stop_arrival", recipients: ["a@x.com"], subject: "s", body: packBody({ text: "s", html: "<p>s</p>" }), createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    h.fixes.set(1, [outside(60, h)]);
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    for (let i = 0; i < 10; i++) {
      await h.alerts.runOnce();
      h.advance(31);
    }
    assert.equal(stopOutboxCount(h), 0);
    assert.equal(h.events("docs.stopalert.send_failed").length, 10);
    assert.equal(h.events("docs.stopalert.dropped").length, 1);
  }));

test("stop emails are off when there is no mailer even if the switch is on (track-only)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.trackOnly = true;
    h.make();
    await arriveAfterBaseline(h);
    assert.equal(h.mails.length, 0);
    assert.equal(stopOutboxCount(h), 0);
  }));

test("W1: when the stop phase also fails, the temperature cycle failure is still logged (superseded) instead of being lost", () =>
  withHarness(async (h) => {
    addDevice(h, 2);
    h.trip(2, [cold("Vacuna")]);
    h.devices[1]!.positionId = 52;
    stopTrip(h, 1);
    h.positionsError = new AlertReaderError("transient", "x", "/api/positions");
    h.rangeError = new AlertReaderError("protocol", "x", "/api/positions");
    h.store.stopAlerts.openTripsForStops = () => {
      throw new Error("stop phase boom");
    };

    await h.alerts.runOnce();

    const failed = h.events("docs.alerts.cycle.failed");
    assert.equal(failed.length, 2);
    assert.deepEqual(
      failed.map((e) => [e.fields.kind, e.fields.superseded ?? false]),
      [["transient", true], ["unexpected", false]],
    );
    assert.equal(h.timers.at(-1)!.ms, 5 * 60_000, "the backoff still follows the error that ended the run");
  }));

// ---------------------------------------------------------------------------------------------------------------
// PR2b review fixes: kill switch discards queued stop mails (W1), removed stops are never mailed (W2), end-to-end
// coverage of the switch wiring and the stale case (W3).
// ---------------------------------------------------------------------------------------------------------------

/** One arrival mail left in the stop outbox: the send fails once, then the failure is cleared. */
async function queuedArrival(h: Harness) {
  h.stopEmails = true;
  h.make();
  h.sendError = new MailError({ code: "ETIMEDOUT" });
  const { trip } = await arriveAfterBaseline(h);
  h.sendError = null;
  assert.equal(stopOutboxCount(h), 1);
  return trip;
}

test("stop emails: with the switch off, mails already queued are discarded and never sent, also after turning it back on (W1, R12)", () =>
  withHarness(async (h) => {
    const trip = await queuedArrival(h);
    h.stopEmails = false;
    h.make();
    h.advance(5);
    await h.alerts.runOnce();

    assert.equal(h.mails.length, 0);
    assert.equal(stopOutboxCount(h), 0);
    assert.deepEqual(h.events("docs.stopalert.discarded").map((e) => e.fields), [{ count: 1, reason: "emails_off" }]);
    assert.equal(h.events("docs.stopalert.sent").length, 0);

    h.stopEmails = true;
    h.make();
    h.advance(5);
    await h.alerts.runOnce();
    assert.equal(h.mails.length, 0, "turning it back on sends nothing stale");
    assert.equal(trackState(h, trip.id).marks[String(trip.stops[0]!.id)]!.arrival!.how, "queued");
  }));

test("stop emails: the switch off leaves the temperature port untouched (W1, R16)", () =>
  withHarness(async (h) => {
    await queuedArrival(h);
    const cold = h.trip(2, [dry]);
    addDevice(h, 2);
    h.store.alerts.enqueue({ tripId: cold.id, episodeSeq: 1, dedupeKey: "t", kind: "excursion", recipients: ["a@x.com"], subject: "temp", body: "temp", createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    h.stopEmails = false;
    h.make();
    h.advance(5);
    await h.alerts.runOnce();
    assert.deepEqual(h.mails.map((m) => m.subject), ["temp"]);
    assert.equal(stopOutboxCount(h), 0);
  }));

test("stop emails: with the switch off and no mailer the queued stop mails are still discarded (W1)", () =>
  withHarness(async (h) => {
    await queuedArrival(h);
    h.stopEmails = false;
    h.trackOnly = true;
    h.make();
    h.advance(5);
    await h.alerts.runOnce();
    assert.equal(stopOutboxCount(h), 0);
  }));

test("stop emails: a queued mail whose stop was removed from the plan is deleted, not sent, and the other mails still go (W2, R13)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    h.sendError = new MailError({ code: "ETIMEDOUT" });
    const { trip } = await arriveAfterBaseline(h, [WKT_S, WKT_S_BIG]);
    h.sendError = null;
    const removed = trip.stops[0]!.id;
    const kept = trip.stops[1]!.id;
    h.store.stopAlerts.enqueue({ tripId: trip.id, stopId: kept, dedupeKey: `stop:::departure`, kind: "stop_departure", recipients: ["a@x.com"], subject: "kept", body: "kept", createdAt: iso(h.clock), nextAttemptAt: iso(h.clock) });
    h.db.prepare("DELETE FROM trip_stops WHERE id = ?").run(removed);
    h.advance(5);
    await h.alerts.runOnce();

    assert.ok(!h.mails.some((m) => /Stop 0/.test(m.text)), "no mail of the removed stop");
    assert.ok(h.mails.some((m) => m.subject === "kept"));
    assert.equal(h.events("docs.stopalert.discarded").some((e) => e.fields.stopId === removed && e.fields.reason === "stop_removed"), true);
    assert.ok(!JSON.stringify(h.logs).includes("a@x.com"));
  }));

test("setupAlerts: the stop email switch off in the config discards queued stop mails and sends none (W3, R12)", async () => {
  const h = new Harness();
  try {
    const trip = stopTrip(h, 1);
    h.store.stopAlerts.enqueue({ tripId: trip.id, stopId: trip.stops[0]!.id, dedupeKey: "k", kind: "stop_arrival", recipients: ["a@x.com"], subject: "S", body: "B", createdAt: new Date().toISOString(), nextAttemptAt: new Date().toISOString() });
    const logs: LogEntry[] = [];
    const fakeFetch = (async (input: unknown) => {
      const body = String(input).includes("/api/devices") ? [{ id: 1, name: "Camion 1", positionId: null, attributes: { alertEmails: "a@x.com" } }] : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const alerts = setupAlerts({
      config: baseConfig(enabledCfg({ stopEmails: false })),
      store: h.store.alerts,
      stopStore: h.store.stopAlerts,
      fetch: fakeFetch,
      log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    });
    await alerts.runOnce();
    alerts.stop();
    assert.equal(stopOutboxCount(h), 0, "the queued row is discarded, not attempted");
    assert.equal(logs.filter((l) => l.event === "docs.stopalert.discarded").length, 1);
    assert.equal(logs.filter((l) => l.event === "docs.stopalert.send_failed" || l.event === "docs.stopalert.sent").length, 0);
  } finally {
    h.cleanup();
  }
});

test("stop emails: an event confirmed more than 24 hours before it is processed is silent and enqueues nothing (stale)", () =>
  withHarness(async (h) => {
    h.stopEmails = true;
    h.make();
    const trip = stopTrip(h, 1);
    const c0 = h.clock;
    h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT)]);
    await h.alerts.runOnce();
    h.advance(48 * 60);
    h.fixes.set(1, [at(c0 - 60 * MIN, FAR_LAT), at(c0 + 5 * MIN, S_LAT), at(c0 + 10 * MIN, S_LAT), at(c0 + 25 * MIN, S_LAT), at(c0 + 35 * MIN, FAR_LAT), at(c0 + 40 * MIN, FAR_LAT)]);
    for (let i = 0; i < 4; i++) await h.alerts.runOnce();

    assert.equal(h.mails.length, 0);
    assert.equal(stopOutboxCount(h), 0);
    const mark = trackState(h, trip.id).marks[String(trip.stops[0]!.id)]!;
    assert.equal(mark.arrival!.reason, "stale");
    assert.equal(mark.departure!.reason, "stale");
  }));
