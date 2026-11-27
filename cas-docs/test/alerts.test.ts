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
        return ids.flatMap((id) => (this.positions.has(id) ? [this.positions.get(id)!] : []));
      },
      // The temperature worker never reads ranges; the stop phase (later slice) will drive its own fake.
      positionsRange: async () => [],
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
      mailer,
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

test("setupAlerts: an enabled config logs host, port and poll interval but never the token or the SMTP credentials", () => {
  const h = new Harness();
  try {
    const logs: LogEntry[] = [];
    const alerts = setupAlerts({
      config: baseConfig({ token: "tok-123", smtp: { host: "smtp.test", port: 587, user: "mailer-user", password: "pw-456", from: "alerts@test" }, pollMs: 60_000 }),
      store: h.store.alerts,
      fetch: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
      log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    });
    assert.deepEqual(logs, [{ level: "info", event: "docs.alerts.enabled", fields: { pollMs: 60_000, smtpHost: "smtp.test", smtpPort: 587 } }]);
    const dump = JSON.stringify(logs);
    for (const leak of ["tok-123", "mailer-user", "pw-456", "alerts@test"]) assert.ok(!dump.includes(leak), leak);
    assert.equal(typeof alerts.stop, "function");
  } finally {
    h.cleanup();
  }
});

test("setupAlerts: a token with invalid characters disables the worker without echoing it", () => {
  const h = new Harness();
  try {
    const logs: LogEntry[] = [];
    setupAlerts({
      config: baseConfig({ token: "bad token\n", smtp: { host: "smtp.test", port: 587, user: "u", password: "p", from: "f@test" }, pollMs: 60_000 }),
      store: h.store.alerts,
      fetch: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
      log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    });
    assert.deepEqual(logs, [{ level: "info", event: "docs.alerts.disabled", fields: { reason: "DOCS_TRACCAR_TOKEN has invalid characters" } }]);
  } finally {
    h.cleanup();
  }
});
