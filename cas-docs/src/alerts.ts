import { renderAlertEmail, packBody, parseRecipients, unpackBody } from "./alert-email";
import { evaluate, onSendSuccess, type MachinePosition } from "./alert-machine";
import { AlertReaderError, createAlertReader, type AlertDevice, type AlertPosition, type AlertReader } from "./alert-reader";
import type { AlertStore, OutboxRow } from "./alert-store";
import type { Config } from "./config";
import type { LogFn } from "./log";
import { createMailer, MailError, type Mailer } from "./mailer";
import type { StopAlertStore } from "./stop-alert-store";
import { runStopPhase } from "./stop-phase";

/** Same shape as the cas-wait detector: a self-rearming loop, an overlap guard and backoff by failure kind. */
const TRANSIENT_BASE_MS = 30_000;
const TRANSIENT_MAX_MS = 5 * 60_000;
/** A rejected token will not fix itself: poll rarely so the log is not flooded. */
const AUTH_BACKOFF_MS = 15 * 60_000;
const PROTOCOL_BACKOFF_MS = 5 * 60_000;
const SEND_BACKOFF_BASE_MS = 60_000;
const SEND_BACKOFF_MAX_MS = 30 * 60_000;
/** An undelivered email is retried this many times, or for this long, before it is dropped with an error log. */
export const MAX_SEND_ATTEMPTS = 10;
export const MAX_SEND_AGE_MS = 24 * 3_600_000;

export type FailureKind = "transient" | "auth" | "protocol" | "unexpected";

/** Delay before the next cycle after `consecutiveFailures` failures in a row (>= 1). */
export function backoffMs(kind: FailureKind, consecutiveFailures: number): number {
  if (kind === "auth") return AUTH_BACKOFF_MS;
  if (kind === "protocol" || kind === "unexpected") return PROTOCOL_BACKOFF_MS;
  return Math.min(TRANSIENT_BASE_MS * 2 ** Math.max(0, consecutiveFailures - 1), TRANSIENT_MAX_MS);
}

const sendBackoffMs = (attempts: number): number => Math.min(SEND_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), SEND_BACKOFF_MAX_MS);

export interface Alerts {
  start(): void;
  /** One cycle (read, evaluate, enqueue) and one drain. Returns the run in flight when there is one. */
  runOnce(): Promise<void>;
  /** Resolves when no run is in flight. */
  idle(): Promise<void>;
  /** No new cycle or send starts afterwards; a send already in flight finishes. */
  stop(): void;
}

export interface AlertsDeps {
  reader: AlertReader;
  store: AlertStore;
  /** Stop progress tracking (second phase of each cycle). Omitted: the worker only handles temperature. */
  stopStore?: StopAlertStore;
  /** Null: track-only mode (token without SMTP). The temperature loop and the drain are skipped, the stop phase still runs. */
  mailer: Mailer | null;
  log: LogFn;
  pollMs: number;
  publicUrl: string;
  tz: string;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  signal?: AbortSignal;
}

export function createDisabledAlerts(): Alerts {
  return { start() {}, runOnce: async () => {}, idle: async () => {}, stop() {} };
}

/** Auth (a rejected token) and aborted (shutdown) end the whole run; anything else only fails its own phase. */
const stopsTheRun = (error: unknown): boolean => error instanceof AlertReaderError && (error.kind === "auth" || error.kind === "aborted");

const iso = (ms: number): string => new Date(ms).toISOString();
const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

export function createAlerts(deps: AlertsDeps): Alerts {
  const { reader, store, mailer, log } = deps;
  const now = deps.now ?? Date.now;
  // unref: a pending poll must never keep the process alive on its own.
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms).unref());
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));

  let stopped = false;
  let current: Promise<void> | null = null;
  let timer: unknown = null;
  let consecutiveFailures = 0;

  const halted = (): boolean => stopped || deps.signal?.aborted === true;

  function disarm(): void {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  function arm(delayMs: number): void {
    if (halted()) return;
    disarm();
    timer = setTimer(() => {
      timer = null;
      void runOnce();
    }, delayMs);
  }

  /** Closed or deleted trips: their state and rows go away silently, no recovery (S11). */
  function discardOrphans(): void {
    for (const tripId of store.orphanStateTripIds()) {
      store.tx(() => {
        store.deleteTripOutbox(tripId);
        store.deleteState(tripId);
      });
      log("info", "docs.alert.discarded", { tripId, reason: "closed_or_deleted" });
    }
  }

  /** One device list per run, shared by the temperature cycle and the stop phase. */
  let devicesOfRun: Promise<AlertDevice[]> | null = null;
  const loadDevices = (): Promise<AlertDevice[]> => (devicesOfRun ??= reader.listDevices());

  async function cycle(): Promise<void> {
    const nowMs = now();
    discardOrphans();
    const trips = store.openTripsForAlerts();
    if (trips.length === 0) return;

    const devices = new Map((await loadDevices()).map((d) => [d.id, d]));
    const wanted = new Set<number>();
    for (const trip of trips) {
      const positionId = devices.get(trip.deviceId)?.positionId;
      if (positionId != null) wanted.add(positionId);
    }
    const positions = new Map<number, AlertPosition>();
    if (wanted.size > 0) for (const p of await reader.positions([...wanted])) positions.set(p.id, p);
    if (halted()) return;

    for (const trip of trips) {
      try {
        if (trip.stateInvalid) {
          log("warn", "docs.alert.state_invalid", { tripId: trip.id });
          continue;
        }
        const device = devices.get(trip.deviceId);
        const raw = device?.positionId != null ? positions.get(device.positionId) : undefined;
        const position: MachinePosition | null = raw ? { fixTime: raw.fixTime, serverTime: raw.serverTime, attributes: raw.attributes } : null;
        const recipients = parseRecipients(device?.alertEmails ?? null);
        const pendingAlertEpisodes = store
          .outboxForTrip(trip.id)
          .filter((row) => !row.kind.endsWith("_recovered"))
          .map((row) => row.episodeSeq);

        const result = evaluate({
          state: trip.state,
          trip: { id: trip.id, startedAt: trip.startedAt, coldLines: trip.coldLines },
          position,
          nowMs,
          hasRecipients: recipients.valid.length > 0,
          pendingAlertEpisodes,
        });

        const unitName = device?.name || `Unidad ${trip.deviceId}`;
        const rendered = result.alerts.map((intent) => ({
          intent,
          mail: renderAlertEmail({
            intent,
            unitName,
            deviceId: trip.deviceId,
            trip: { id: trip.id, startedAt: trip.startedAt, notes: trip.notes, remitos: trip.remitos.map((r) => ({ number: r.number, customer: r.customer })) },
            publicUrl: deps.publicUrl,
            tz: deps.tz,
            nowMs,
          }),
        }));

        // One transaction: drops, new rows and the state change together or not at all.
        const queued = store.tx(() => {
          for (const episodeSeq of result.dropEpisodes) store.deleteEpisodeOutbox(trip.id, episodeSeq);
          const out = rendered.map(({ intent, mail }) =>
            store.enqueue({
              tripId: trip.id,
              episodeSeq: intent.episodeSeq,
              dedupeKey: intent.dedupeKey,
              kind: intent.kind,
              recipients: recipients.valid,
              subject: mail.subject,
              body: packBody(mail),
              createdAt: iso(nowMs),
              nextAttemptAt: iso(nowMs),
            }),
          );
          if (result.state !== null) store.upsertState(trip.id, result.state, iso(nowMs));
          return out;
        });

        rendered.forEach(({ intent }, i) => {
          if (queued[i]) log("info", "docs.alert.queued", { tripId: trip.id, kind: intent.kind, episodeSeq: intent.episodeSeq, recipientCount: recipients.valid.length });
        });
        for (const event of result.events) {
          if (event.name === "capped") log("warn", "docs.alert.capped", { tripId: trip.id });
          else log("warn", "docs.alert.no_recipients", { tripId: trip.id, deviceId: trip.deviceId, invalidCount: recipients.invalidCount });
        }
      } catch (error) {
        // Ids and the error class only: a message may carry data from the row or the mailer.
        log("error", "docs.alert.trip_failed", { tripId: trip.id, errorName: errorName(error) });
      }
    }
  }

  function dropRow(row: OutboxRow, attempts: number): void {
    store.deleteOutbox(row.id);
    log("error", "docs.alert.dropped", { tripId: row.tripId, kind: row.kind, attempts });
  }

  function failed(row: OutboxRow, error: unknown): void {
    const attempts = row.attempts + 1;
    const retryInMs = sendBackoffMs(attempts);
    const fields: Record<string, unknown> = { tripId: row.tripId, kind: row.kind, attempts, retryInMs };
    if (error instanceof MailError) {
      if (error.code !== undefined) fields.code = error.code;
      if (error.responseCode !== undefined) fields.responseCode = error.responseCode;
    }
    log("warn", "docs.alert.send_failed", fields);
    if (attempts >= MAX_SEND_ATTEMPTS) dropRow(row, attempts);
    else store.recordFailure(row.id, attempts, iso(now() + retryInMs));
  }

  /** The success tx: the row goes away and an alert counts toward the cap (the machine decides how). */
  function delivered(row: OutboxRow): void {
    try {
      const nowMs = now();
      store.tx(() => {
        store.deleteOutbox(row.id);
        if (row.kind.endsWith("_recovered")) return;
        let state: unknown = null;
        try {
          state = store.getState(row.tripId);
        } catch {
          // unreadable state: the machine will not count this send
        }
        if (state !== null) store.upsertState(row.tripId, onSendSuccess(state, { kind: row.kind, episodeSeq: row.episodeSeq }, nowMs), iso(nowMs));
      });
      log("info", "docs.alert.sent", { tripId: row.tripId, kind: row.kind, episodeSeq: row.episodeSeq });
    } catch (error) {
      // The mail is out but the row stays: a rare duplicate on the next pass (at-least-once).
      log("error", "docs.alert.complete_failed", { tripId: row.tripId, kind: row.kind, errorName: errorName(error) });
    }
  }

  /** Rows go out in id order per trip: a row waits while an older row of its trip is still in the outbox. */
  async function drain(mail: Mailer): Promise<void> {
    for (const row of store.dueOutbox(iso(now()))) {
      if (halted()) return;
      const oldest = store.outboxForTrip(row.tripId)[0];
      if (!oldest || oldest.id !== row.id) continue;
      if (!store.isTripOpen(row.tripId)) {
        store.deleteOutbox(row.id);
        log("info", "docs.alert.discarded", { tripId: row.tripId, reason: "closed_or_deleted" });
        continue;
      }
      if (now() - Date.parse(row.createdAt) >= MAX_SEND_AGE_MS) {
        dropRow(row, row.attempts);
        continue;
      }
      const body = unpackBody(row.body);
      try {
        await mail.send({ to: row.recipients, subject: row.subject, text: body.text, ...(body.html !== undefined ? { html: body.html } : {}) });
      } catch (error) {
        failed(row, error);
        continue;
      }
      delivered(row);
    }
  }

  function failureFields(error: unknown, kind: FailureKind, retryInMs: number): Record<string, unknown> {
    const fields: Record<string, unknown> = { kind, consecutiveFailures, retryInMs };
    if (error instanceof AlertReaderError) {
      fields.path = error.path;
      if (error.status !== undefined) fields.status = error.status;
    } else {
      fields.errorName = errorName(error);
    }
    return fields;
  }

  function runOnce(): Promise<void> {
    if (current) return current;
    if (halted()) return Promise.resolve();
    current = (async () => {
      let delay = deps.pollMs;
      let aborted = false;
      devicesOfRun = null;
      try {
        // W1: a non-fatal temperature failure must not starve the stop phase; it is raised after the phase ran.
        let cycleFailure: unknown = null;
        if (mailer) {
          try {
            await cycle();
          } catch (error) {
            if (stopsTheRun(error)) throw error;
            cycleFailure = error;
          }
        }
        if (deps.stopStore) await runStopPhase({ reader, store: deps.stopStore, devices: loadDevices, log, now, halted });
        if (cycleFailure !== null) throw cycleFailure;
        if (consecutiveFailures > 0) log("info", "docs.alerts.cycle.recovered", { after: consecutiveFailures });
        consecutiveFailures = 0;
      } catch (error) {
        if (error instanceof AlertReaderError && error.kind === "aborted") {
          aborted = true;
        } else {
          const kind: FailureKind = error instanceof AlertReaderError && error.kind !== "aborted" ? error.kind : "unexpected";
          consecutiveFailures++;
          delay = backoffMs(kind, consecutiveFailures);
          log(kind === "transient" ? "warn" : "error", "docs.alerts.cycle.failed", failureFields(error, kind, delay));
        }
      } finally {
        // Pending mail is retried every run, also while Traccar is failing.
        if (mailer) await drain(mailer).catch((error) => log("error", "docs.alerts.drain.failed", { errorName: errorName(error) }));
        current = null;
        if (!aborted) arm(delay);
      }
    })();
    return current;
  }

  return {
    start() {
      void runOnce();
    },
    runOnce,
    async idle() {
      while (current) await current;
    },
    stop() {
      stopped = true;
      disarm();
    },
  };
}

export interface SetupAlertsDeps {
  config: Pick<Config, "alerts" | "traccarUrl" | "publicUrl" | "tz">;
  store: AlertStore;
  stopStore?: StopAlertStore;
  fetch: typeof fetch;
  log: LogFn;
  signal?: AbortSignal;
}

/** Builds the worker from the config. Missing or unusable settings give an inert worker and one log line, never a startup failure. */
export function setupAlerts(deps: SetupAlertsDeps): Alerts {
  const { config, log } = deps;
  if ("disabled" in config.alerts) {
    log("info", "docs.alerts.disabled", { reason: config.alerts.disabled });
    return createDisabledAlerts();
  }
  const { token, smtp, pollMs, stopEmails, smtpDisabledReason } = config.alerts;
  let reader: AlertReader;
  try {
    reader = createAlertReader({ fetch: deps.fetch, traccarUrl: config.traccarUrl, token, ...(deps.signal ? { signal: deps.signal } : {}) });
  } catch {
    // The reader's message is already free of the token; the reason names the variable only.
    log("info", "docs.alerts.disabled", { reason: "DOCS_TRACCAR_TOKEN has invalid characters" });
    return createDisabledAlerts();
  }
  // Reasons and hosts only, never credentials. Without SMTP nothing is emailed, so the stop switch reads off too.
  log(
    "info",
    "docs.alerts.enabled",
    smtp
      ? { pollMs, temperature: true, stopEmails, smtpHost: smtp.host, smtpPort: smtp.port }
      : { pollMs, temperature: false, stopEmails: false, ...(smtpDisabledReason ? { smtpDisabledReason } : {}) },
  );
  return createAlerts({
    reader,
    store: deps.store,
    ...(deps.stopStore ? { stopStore: deps.stopStore } : {}),
    mailer: smtp ? createMailer(smtp) : null,
    log,
    pollMs,
    publicUrl: config.publicUrl,
    tz: config.tz,
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
}
