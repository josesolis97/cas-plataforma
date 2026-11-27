import { DatabaseSync } from "node:sqlite";
import { assertLocalDate } from "./localdate";
import { DOC_TYPES, isDocType, type DocType } from "./expiry";
import { log as defaultLog, type LogFn } from "./log";
import { migrate } from "./migrations";
import { AlertStore } from "./alert-store";
import { StopAlertStore } from "./stop-alert-store";
import { TripsStore } from "./trips-store";

export interface DocFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  uploadedAt: string;
}

export interface DocRow {
  id: number;
  deviceId: number;
  type: DocType;
  expiresOn: string | null;
  number: string | null;
  issuer: string | null;
  notes: string | null;
  file: DocFile | null;
  createdAt: string;
  createdBy: number | null;
  updatedAt: string | null;
  updatedBy: number | null;
}

export interface DocFields {
  /** `null` = no expiry date. */
  expiresOn?: string | null;
  number?: string | null;
  issuer?: string | null;
  notes?: string | null;
}

export interface CreateInput extends DocFields {
  deviceId: number;
  type: DocType;
  userId: number | null;
}

export class DuplicateTypeError extends Error {}

export class ValidationError extends Error {
  constructor(readonly code: "invalid_date" | "invalid_field", message: string) {
    super(message);
  }
}

const LIMITS = { number: 64, issuer: 120, notes: 500 } as const;

interface Row {
  id: number;
  device_id: number;
  type: string;
  expires_on: string | null;
  number: string | null;
  issuer: string | null;
  notes: string | null;
  file_id: string | null;
  file_name: string | null;
  file_mime: string | null;
  file_size: number | null;
  file_uploaded_at: string | null;
  created_at: string;
  created_by: number | null;
  updated_at: string | null;
  updated_by: number | null;
}

function toDoc(r: Row): DocRow {
  return {
    id: r.id,
    deviceId: r.device_id,
    type: r.type as DocType,
    expiresOn: r.expires_on,
    number: r.number,
    issuer: r.issuer,
    notes: r.notes,
    file:
      r.file_id === null
        ? null
        : { id: r.file_id, name: r.file_name ?? "", mime: r.file_mime ?? "", size: r.file_size ?? 0, uploadedAt: r.file_uploaded_at ?? "" },
    createdAt: r.created_at,
    createdBy: r.created_by,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
  };
}

/** Trims and bounds a free-text field; blank becomes null. */
function text(field: keyof typeof LIMITS, value: string | null): string | null {
  if (value !== null && typeof value !== "string") throw new ValidationError("invalid_field", `${field} must be a string`);
  const v = (value ?? "").trim();
  if (v === "") return null;
  if ([...v].length > LIMITS[field]) throw new ValidationError("invalid_field", `${field} is longer than ${LIMITS[field]} characters`);
  return v;
}

function date(value: string | null): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new ValidationError("invalid_date", "expiresOn must be a string or null");
  try {
    assertLocalDate(value);
  } catch {
    throw new ValidationError("invalid_date", "expiresOn is not a real YYYY-MM-DD date");
  }
  return value;
}

export class DocsStore {
  private readonly db: DatabaseSync;
  /** Trips and remitos, on the same connection. */
  readonly trips: TripsStore;
  /** Temperature alert state and mail outbox, on the same connection. */
  readonly alerts: AlertStore;
  /** Stop alert tracker state, derived progress and mail outbox, on the same connection. */
  readonly stopAlerts: StopAlertStore;

  constructor(
    path: string,
    private readonly log: LogFn = defaultLog,
  ) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    migrate(this.db);
    this.trips = new TripsStore(this.db);
    this.alerts = new AlertStore(this.db);
    this.stopAlerts = new StopAlertStore(this.db);
  }

  close(): void {
    this.db.close();
  }

  /** Throws when the database cannot be queried (liveness probe). */
  ping(): void {
    this.db.prepare("SELECT 1").get();
  }

  /**
   * Rows whose type the config no longer knows (orphans) are invisible to every read: they cannot be computed on, so
   * the API treats them as absent. They stay in the table (`remove` can still delete them) and each sighting is logged.
   */
  private known(rows: Row[]): DocRow[] {
    const out: DocRow[] = [];
    for (const r of rows) {
      if (isDocType(r.type)) out.push(toDoc(r));
      else this.log("warn", "docs.document.unknown_type", { documentId: r.id, deviceId: r.device_id, type: r.type });
    }
    return out;
  }

  get(id: number): DocRow | null {
    const r = this.db.prepare("SELECT * FROM documents WHERE id = ?").get(id) as Row | undefined;
    return r ? (this.known([r])[0] ?? null) : null;
  }

  /** Device of a document of ANY type (orphans included), so an orphan can still be cleaned up by someone who sees its device. */
  deviceIdOf(id: number): number | null {
    const r = this.db.prepare("SELECT device_id FROM documents WHERE id = ?").get(id) as { device_id: number } | undefined;
    return r ? r.device_id : null;
  }

  listByDevice(deviceId: number): DocRow[] {
    return this.known(this.db.prepare("SELECT * FROM documents WHERE device_id = ? ORDER BY id").all(deviceId) as unknown as Row[]);
  }

  /** Documents of the given devices only (the caller's visible set). */
  listByDevices(deviceIds: number[]): DocRow[] {
    if (deviceIds.length === 0) return [];
    const sql = "SELECT * FROM documents WHERE device_id IN (SELECT value FROM json_each(?)) ORDER BY id";
    return this.known(this.db.prepare(sql).all(JSON.stringify(deviceIds)) as unknown as Row[]);
  }

  create(input: CreateInput, now: Date): DocRow {
    const expiresOn = date(input.expiresOn ?? null);
    const number = text("number", input.number ?? null);
    const issuer = DOC_TYPES[input.type].issuer ? text("issuer", input.issuer ?? null) : null;
    const notes = text("notes", input.notes ?? null);
    try {
      const res = this.db
        .prepare("INSERT INTO documents(device_id, type, expires_on, number, issuer, notes, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(input.deviceId, input.type, expiresOn, number, issuer, notes, now.toISOString(), input.userId);
      return this.get(Number(res.lastInsertRowid))!;
    } catch (err) {
      if (/UNIQUE constraint failed: documents\.device_id, documents\.type/.test(String((err as Error).message))) throw new DuplicateTypeError();
      throw err;
    }
  }

  /** `undefined` keeps a field, `null` clears it. Returns null when the document does not exist. */
  update(id: number, patch: DocFields, userId: number | null, now: Date): DocRow | null {
    const cur = this.get(id);
    if (!cur) return null;
    const expiresOn = patch.expiresOn === undefined ? cur.expiresOn : date(patch.expiresOn);
    const number = patch.number === undefined ? cur.number : text("number", patch.number);
    const issuer = !DOC_TYPES[cur.type].issuer ? null : patch.issuer === undefined ? cur.issuer : text("issuer", patch.issuer);
    const notes = patch.notes === undefined ? cur.notes : text("notes", patch.notes);
    this.db
      .prepare("UPDATE documents SET expires_on = ?, number = ?, issuer = ?, notes = ?, updated_at = ?, updated_by = ? WHERE id = ?")
      .run(expiresOn, number, issuer, notes, now.toISOString(), userId, id);
    return this.get(id);
  }

  /** Attaches `file` to the document in one statement. Returns the id of the file it replaced, or null if the document is gone. */
  setFile(id: number, file: Omit<DocFile, "uploadedAt">, userId: number | null, now: Date): { replaced: string | null } | null {
    const prev = this.db.prepare("SELECT file_id FROM documents WHERE id = ?").get(id) as { file_id: string | null } | undefined;
    if (!prev) return null;
    const at = now.toISOString();
    this.db
      .prepare(
        "UPDATE documents SET file_id = ?, file_name = ?, file_mime = ?, file_size = ?, file_uploaded_at = ?, updated_at = ?, updated_by = ? WHERE id = ?",
      )
      .run(file.id, file.name, file.mime, file.size, at, at, userId, id);
    return { replaced: prev.file_id };
  }

  /** Detaches the file; returns the id that was attached (null if there was none or the document does not exist). */
  clearFile(id: number, userId: number | null, now: Date): string | null {
    const prev = this.db.prepare("SELECT file_id FROM documents WHERE id = ?").get(id) as { file_id: string | null } | undefined;
    if (!prev?.file_id) return null;
    this.db
      .prepare(
        "UPDATE documents SET file_id = NULL, file_name = NULL, file_mime = NULL, file_size = NULL, file_uploaded_at = NULL, updated_at = ?, updated_by = ? WHERE id = ?",
      )
      .run(now.toISOString(), userId, id);
    return prev.file_id;
  }

  /**
   * Every file id some row references (orphan-type rows and remito proofs included): the startup sweep keeps exactly
   * these, so leaving remito_files out would quarantine every proof on the next restart.
   */
  fileIds(): Set<string> {
    const rows = this.db
      .prepare("SELECT file_id FROM documents WHERE file_id IS NOT NULL UNION SELECT file_id FROM remito_files")
      .all() as { file_id: string }[];
    return new Set(rows.map((r) => r.file_id));
  }

  /** Consistent copy of the database into a NEW file (`VACUUM INTO` fails if `target` exists). */
  snapshotTo(target: string): void {
    this.db.prepare("VACUUM INTO ?").run(target);
  }

  /** Deletes the row (orphans included) and returns it so the caller can remove its file. */
  remove(id: number): DocRow | null {
    const r = this.db.prepare("SELECT * FROM documents WHERE id = ?").get(id) as Row | undefined;
    if (!r) return null;
    this.db.prepare("DELETE FROM documents WHERE id = ?").run(id);
    return toDoc(r);
  }
}
