import { DatabaseSync } from "node:sqlite";
import type { DeviceState, Effect, EndReason, Wait } from "./machine";
import { migrate } from "./migrations";
import type { SensorConfig } from "./sensor";

export interface ControlledGeofenceRow {
  geofenceId: number;
  thresholdMin: number;
  /** Epoch ms of the moment the geofence became controlled; the detector uses it as `controlledSince`. */
  controlledSince: number;
}

export interface GeofenceConfigInput {
  geofenceId: number;
  controlled: boolean;
  /** null only while uncontrolled and never configured */
  thresholdMin: number | null;
  userId: number | null;
}

export interface SensorInput extends SensorConfig {
  deviceId: number;
  userId: number | null;
}

export interface StoredDevice {
  state: DeviceState;
  /** Latest Traccar position id this device's cursor has been advanced to. */
  positionId: number;
}

export interface Batch {
  devices: StoredDevice[];
  /** New waits have `id: null`; the rest are updated by id. */
  waits: Wait[];
  /** Queued in the outbox inside the same transaction, so a crash can never lose them. */
  effects?: Effect[];
}

export interface OutboxRow {
  id: number;
  effect: Effect;
  attempts: number;
  /** Epoch ms. */
  createdAt: number;
}

interface WaitRow {
  id: number;
  device_id: number;
  geofence_id: number;
  status: "open" | "closed";
  mode: "sensor" | "geofence";
  started_at: string;
  sensor_at: string | null;
  ended_at: string | null;
  end_reason: EndReason | null;
  threshold_min: number;
  exceeded_at: string | null;
  exceeded_notified_at: string | null;
  sin_operacion: number;
  merge_count: number;
  low_confidence: number;
  last_inside_at: string | null;
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const ms = (text: string | null): number | null => (text === null ? null : Date.parse(text));

function toWait(r: WaitRow): Wait {
  return {
    id: r.id,
    deviceId: r.device_id,
    geofenceId: r.geofence_id,
    status: r.status,
    mode: r.mode,
    startedAt: Date.parse(r.started_at),
    sensorAt: ms(r.sensor_at),
    endedAt: ms(r.ended_at),
    endReason: r.end_reason,
    thresholdMin: r.threshold_min,
    exceededAt: ms(r.exceeded_at),
    exceededNotifiedAt: ms(r.exceeded_notified_at),
    sinOperacion: r.sin_operacion === 1,
    mergeCount: r.merge_count,
    lowConfidence: r.low_confidence === 1,
    lastInsideAt: ms(r.last_inside_at),
  };
}

export class WaitStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    // synchronous=NORMAL: in WAL mode commits skip the per-transaction fsync (still crash-safe for the app; an OS crash
    // can only drop the last commits, which the detector recomputes). With FULL, each device's commit cost ~8 ms of
    // fsync on the VPS disk and the synchronous driver blocked the event loop ~0.7 s every cycle, stalling /waits/live.
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    migrate(this.db);
  }

  close(): void {
    this.db.close();
  }

  /** Throws when the database cannot be queried (liveness probe). */
  ping(): void {
    this.db.prepare("SELECT 1").get();
  }

  /** Consistent copy of the database into a NEW file (`VACUUM INTO` fails if `target` exists). */
  snapshotTo(target: string): void {
    this.db.prepare("VACUUM INTO ?").run(target);
  }

  /** Runs `fn` in one `BEGIN IMMEDIATE` transaction; any throw rolls everything back. */
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // keep the original error
      }
      throw err;
    }
  }

  // --- geofence config: a geofence without a row is uncontrolled ---

  controlledGeofences(): ControlledGeofenceRow[] {
    const rows = this.db
      .prepare("SELECT geofence_id, threshold_min, controlled_since, updated_at FROM geofence_config WHERE controlled = 1 ORDER BY geofence_id")
      .all() as { geofence_id: number; threshold_min: number; controlled_since: string | null; updated_at: string }[];
    return rows.map((r) => ({ geofenceId: r.geofence_id, thresholdMin: r.threshold_min, controlledSince: Date.parse(r.controlled_since ?? r.updated_at) }));
  }

  /** Every stored config row. A geofence without a row is uncontrolled. */
  geofenceConfigs(): Map<number, { controlled: boolean; thresholdMin: number | null }> {
    const rows = this.db.prepare("SELECT geofence_id, controlled, threshold_min FROM geofence_config ORDER BY geofence_id").all() as {
      geofence_id: number;
      controlled: number;
      threshold_min: number | null;
    }[];
    return new Map(rows.map((r) => [r.geofence_id, { controlled: r.controlled === 1, thresholdMin: r.threshold_min }]));
  }

  setGeofenceConfig(input: GeofenceConfigInput, now: Date): void {
    const at = now.toISOString();
    // controlled_since is set when the flag flips on (or is missing), kept while it stays on, cleared when it goes off.
    this.db
      .prepare(
        `INSERT INTO geofence_config (geofence_id, controlled, threshold_min, updated_by, updated_at, controlled_since) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(geofence_id) DO UPDATE SET
           controlled_since = CASE WHEN excluded.controlled = 0 THEN NULL
                                   WHEN geofence_config.controlled = 1 AND geofence_config.controlled_since IS NOT NULL THEN geofence_config.controlled_since
                                   ELSE excluded.controlled_since END,
           controlled = excluded.controlled, threshold_min = excluded.threshold_min,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(input.geofenceId, input.controlled ? 1 : 0, input.thresholdMin, input.userId, at, input.controlled ? at : null);
  }

  // --- unit sensor ---

  sensorOf(deviceId: number): SensorConfig | null {
    const r = this.db.prepare("SELECT attribute_key, trigger_kind, trigger_value FROM unit_sensor WHERE device_id = ?").get(deviceId) as
      | { attribute_key: string; trigger_kind: "equals" | "rising"; trigger_value: string }
      | undefined;
    return r ? { attributeKey: r.attribute_key, triggerKind: r.trigger_kind, triggerValue: r.trigger_value } : null;
  }

  allSensors(): Map<number, SensorConfig> {
    const rows = this.db.prepare("SELECT device_id, attribute_key, trigger_kind, trigger_value FROM unit_sensor").all() as {
      device_id: number;
      attribute_key: string;
      trigger_kind: "equals" | "rising";
      trigger_value: string;
    }[];
    return new Map(rows.map((r) => [r.device_id, { attributeKey: r.attribute_key, triggerKind: r.trigger_kind, triggerValue: r.trigger_value }]));
  }

  /**
   * Saves the unit's sensor. A different attribute key forgets the device's stored previous value, so a rising edge is
   * never judged against a reading of another attribute (the machine also compares keys; this covers key round trips).
   */
  setSensor(input: SensorInput, now: Date): void {
    this.tx(() => {
      const before = this.sensorOf(input.deviceId);
      this.db
        .prepare(
          `INSERT INTO unit_sensor (device_id, attribute_key, trigger_kind, trigger_value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(device_id) DO UPDATE SET attribute_key = excluded.attribute_key, trigger_kind = excluded.trigger_kind,
             trigger_value = excluded.trigger_value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        )
        .run(input.deviceId, input.attributeKey, input.triggerKind, input.triggerValue, input.userId, now.toISOString());
      if (before && before.attributeKey !== input.attributeKey) this.forgetSensorValue(input.deviceId);
    });
  }

  /** Removes the unit's sensor and its stored previous value. Returns whether there was one. */
  clearSensor(deviceId: number): boolean {
    return this.tx(() => {
      const removed = this.db.prepare("DELETE FROM unit_sensor WHERE device_id = ?").run(deviceId).changes > 0;
      this.forgetSensorValue(deviceId);
      return removed;
    });
  }

  private forgetSensorValue(deviceId: number): void {
    this.db.prepare("UPDATE device_cursor SET sensor_value = NULL WHERE device_id = ?").run(deviceId);
  }

  // --- device cursors ---

  loadDevice(deviceId: number): StoredDevice | null {
    const r = this.db.prepare("SELECT * FROM device_cursor WHERE device_id = ?").get(deviceId) as CursorRow | undefined;
    return r ? toStored(r) : null;
  }

  allDevices(): Map<number, StoredDevice> {
    const rows = this.db.prepare("SELECT * FROM device_cursor").all() as unknown as CursorRow[];
    return new Map(rows.map((r) => [r.device_id, toStored(r)]));
  }

  // --- waits ---

  openWaits(): Wait[] {
    const rows = this.db.prepare("SELECT * FROM waits WHERE status = 'open' ORDER BY id").all() as unknown as WaitRow[];
    return rows.map(toWait);
  }

  /**
   * What the live view shows: every open wait plus the waits closed by an exit at or after `closedSince` (epoch ms).
   * Open ones first (oldest entry first), then the closed ones (most recent exit first).
   */
  liveWaits(closedSince: number): Wait[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM waits WHERE status = 'open' OR (status = 'closed' AND end_reason = 'exit' AND ended_at >= ?)
         ORDER BY (status = 'open') DESC,
                  CASE WHEN status = 'open' THEN started_at END ASC,
                  CASE WHEN status = 'closed' THEN ended_at END DESC, id ASC`,
      )
      .all(iso(closedSince)) as unknown as WaitRow[];
    return rows.map(toWait);
  }

  /**
   * The report query: waits that ENTERED in `[fromIso, toIso)`, newest entry first, restricted to the given devices (and
   * geofences when `geofenceIds` is not null) BEFORE the limit, so rows the caller cannot see never use up the cap.
   * An empty id list matches nothing.
   */
  reportWaits(q: { fromIso: string; toIso: string; deviceIds: number[]; geofenceIds: number[] | null; exceededOnly: boolean; sinOperacionOnly: boolean; limit: number }): Wait[] {
    if (q.deviceIds.length === 0 || q.geofenceIds?.length === 0) return [];
    const marks = (ids: number[]) => ids.map(() => "?").join(",");
    const where = ["started_at >= ?", "started_at < ?", `device_id IN (${marks(q.deviceIds)})`];
    const args: (string | number)[] = [q.fromIso, q.toIso, ...q.deviceIds];
    if (q.geofenceIds) {
      where.push(`geofence_id IN (${marks(q.geofenceIds)})`);
      args.push(...q.geofenceIds);
    }
    if (q.exceededOnly) where.push("exceeded_at IS NOT NULL");
    if (q.sinOperacionOnly) where.push("sin_operacion = 1");
    const rows = this.db.prepare(`SELECT * FROM waits WHERE ${where.join(" AND ")} ORDER BY started_at DESC, id DESC LIMIT ?`).all(...args, q.limit) as unknown as WaitRow[];
    return rows.map(toWait);
  }

  /**
   * Retention, one batch: deletes up to `limit` CLOSED waits that ended before `cutoffMs` (oldest first) together with
   * their pending outbox rows, in one short transaction. Open waits are never touched. Callers loop until `waits` is 0.
   */
  purgeBatch(cutoffMs: number, limit: number): { waits: number; outbox: number } {
    const cutoff = new Date(cutoffMs).toISOString();
    return this.tx(() => {
      // INDEXED BY: without table statistics SQLite prefers waits_status_device and sorts every closed wait
      const ids = (this.db.prepare("SELECT id FROM waits INDEXED BY waits_closed_ended WHERE status = 'closed' AND ended_at < ? ORDER BY ended_at LIMIT ?").all(cutoff, limit) as { id: number }[]).map((r) => r.id);
      if (ids.length === 0) return { waits: 0, outbox: 0 };
      const marks = ids.map(() => "?").join(",");
      const outbox = this.db.prepare(`DELETE FROM outbox WHERE json_extract(payload, '$.wait.id') IN (${marks})`).run(...ids).changes;
      const waits = this.db.prepare(`DELETE FROM waits WHERE id IN (${marks})`).run(...ids).changes;
      return { waits: Number(waits), outbox: Number(outbox) };
    });
  }

  /** The device's open waits plus the latest closed wait of each geofence (the merge candidates). */
  waitsForDevice(deviceId: number): Wait[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM waits WHERE device_id = ? AND (
           status = 'open' OR id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY geofence_id ORDER BY started_at DESC, id DESC) AS rn
               FROM waits WHERE device_id = ? AND status = 'closed'
             ) WHERE rn = 1
           )
         ) ORDER BY id`,
      )
      .all(deviceId, deviceId) as unknown as WaitRow[];
    return rows.map(toWait);
  }

  /**
   * Persists one detector step atomically: the device cursors and every wait that changed. Returns the waits as
   * stored (new ones carry their id), in the order given.
   */
  applyBatch(batch: Batch, now: Date): Wait[] {
    return this.tx(() => {
      const stamp = now.toISOString();
      const insert = this.db.prepare(
        `INSERT INTO waits (device_id, geofence_id, status, mode, started_at, sensor_at, ended_at, end_reason, threshold_min,
           exceeded_at, exceeded_notified_at, sin_operacion, merge_count, low_confidence, last_inside_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const update = this.db.prepare(
        `UPDATE waits SET status = ?, mode = ?, sensor_at = ?, ended_at = ?, end_reason = ?, exceeded_at = ?,
           exceeded_notified_at = ?, sin_operacion = ?, merge_count = ?, low_confidence = ?, last_inside_at = ?, updated_at = ?
         WHERE id = ?`,
      );
      const saved: Wait[] = [];
      for (const w of batch.waits) {
        if (w.id === null) {
          const res = insert.run(
            w.deviceId,
            w.geofenceId,
            w.status,
            w.mode,
            iso(w.startedAt),
            iso(w.sensorAt),
            iso(w.endedAt),
            w.endReason,
            w.thresholdMin,
            iso(w.exceededAt),
            iso(w.exceededNotifiedAt),
            w.sinOperacion ? 1 : 0,
            w.mergeCount,
            w.lowConfidence ? 1 : 0,
            iso(w.lastInsideAt),
            stamp,
          );
          saved.push({ ...w, id: Number(res.lastInsertRowid) });
        } else {
          update.run(
            w.status,
            w.mode,
            iso(w.sensorAt),
            iso(w.endedAt),
            w.endReason,
            iso(w.exceededAt),
            iso(w.exceededNotifiedAt),
            w.sinOperacion ? 1 : 0,
            w.mergeCount,
            w.lowConfidence ? 1 : 0,
            iso(w.lastInsideAt),
            stamp,
            w.id,
          );
          saved.push({ ...w });
        }
      }
      const cursor = this.db.prepare(
        `INSERT INTO device_cursor (device_id, position_id, fix_time, sensor_value, inside) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET position_id = excluded.position_id, fix_time = excluded.fix_time,
           sensor_value = excluded.sensor_value, inside = excluded.inside`,
      );
      for (const d of batch.devices) {
        if (d.state.fixTime === null) continue; // never seen: nothing to remember
        cursor.run(d.state.deviceId, d.positionId, iso(d.state.fixTime), d.state.sensor ? JSON.stringify(d.state.sensor) : null, JSON.stringify(d.state.inside));
      }
      const queue = this.db.prepare("INSERT INTO outbox (payload, attempts, created_at) VALUES (?, 0, ?)");
      for (const e of batch.effects ?? []) {
        // An effect raised in the batch that created its wait has no id yet.
        const owner =
          e.wait.id !== null ? e.wait : saved.find((w) => w.deviceId === e.wait.deviceId && w.geofenceId === e.wait.geofenceId && w.startedAt === e.wait.startedAt);
        const effect: Effect = { ...e, wait: { ...e.wait, id: owner?.id ?? e.wait.id } };
        queue.run(JSON.stringify(effect), stamp);
      }
      return saved;
    });
  }

  // --- effects outbox ---

  outboxPending(limit: number): OutboxRow[] {
    const rows = this.db.prepare("SELECT id, payload, attempts, created_at FROM outbox ORDER BY id LIMIT ?").all(limit) as {
      id: number;
      payload: string;
      attempts: number;
      created_at: string;
    }[];
    return rows.map((r) => ({ id: r.id, effect: JSON.parse(r.payload) as Effect, attempts: r.attempts, createdAt: Date.parse(r.created_at) }));
  }

  /** Counted BEFORE the delivery is tried, so a process that dies mid-delivery still burns an attempt. */
  outboxAttempt(id: number): void {
    this.db.prepare("UPDATE outbox SET attempts = attempts + 1 WHERE id = ?").run(id);
  }

  outboxDone(id: number): void {
    this.db.prepare("DELETE FROM outbox WHERE id = ?").run(id);
  }

  outboxDrop(id: number): void {
    this.outboxDone(id);
  }

  // --- detector bookkeeping ---

  /** End of the last successful detector cycle (epoch ms), null on a cold start. */
  lastCycleAt(): number | null {
    const r = this.db.prepare("SELECT value FROM meta WHERE key = 'last_cycle_at'").get() as { value: string } | undefined;
    return r ? Number(r.value) : null;
  }

  setLastCycleAt(at: number): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('last_cycle_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(at));
  }
}

interface CursorRow {
  device_id: number;
  position_id: number;
  fix_time: string;
  sensor_value: string | null;
  inside: string;
}

function toStored(r: CursorRow): StoredDevice {
  return {
    positionId: r.position_id,
    state: {
      deviceId: r.device_id,
      fixTime: Date.parse(r.fix_time),
      sensor: r.sensor_value === null ? null : (JSON.parse(r.sensor_value) as DeviceState["sensor"]),
      inside: JSON.parse(r.inside) as number[],
    },
  };
}
