import { DatabaseSync } from "node:sqlite";

export type ShareKind = "device" | "group";

export interface ShareInput {
  id: string;
  userId: number;
  kind: ShareKind;
  objectId: number;
  objectName: string;
  /** Traccar uniqueId of the device (empty for groups); needed to find the temporary user later. */
  uniqueId: string;
  ownerEmail: string;
  ownerName: string;
  token: string;
  expiresAt: string;
  createdAt: string;
}

export interface Share extends ShareInput {
  revokedAt: string | null;
}

interface Row {
  id: string;
  user_id: number;
  kind: string;
  object_id: number;
  object_name: string;
  unique_id: string;
  owner_email: string;
  owner_name: string;
  token: string;
  expires_at: string;
  created_at: string;
  revoked_at: string | null;
}

const toShare = (r: Row): Share => ({
  id: r.id,
  userId: r.user_id,
  kind: r.kind as ShareKind,
  objectId: r.object_id,
  objectName: r.object_name,
  uniqueId: r.unique_id,
  ownerEmail: r.owner_email,
  ownerName: r.owner_name,
  token: r.token,
  expiresAt: r.expires_at,
  createdAt: r.created_at,
  revokedAt: r.revoked_at,
});

export class ShareStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS shares (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        object_id INTEGER NOT NULL,
        object_name TEXT NOT NULL,
        unique_id TEXT NOT NULL,
        owner_email TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        token TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE INDEX IF NOT EXISTS shares_user ON shares (user_id, expires_at);
    `);
  }

  insert(s: ShareInput): void {
    this.db
      .prepare(
        `INSERT INTO shares (id, user_id, kind, object_id, object_name, unique_id, owner_email, owner_name, token, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(s.id, s.userId, s.kind, s.objectId, s.objectName, s.uniqueId, s.ownerEmail, s.ownerName, s.token, s.expiresAt, s.createdAt);
  }

  get(id: string): Share | undefined {
    const r = this.db.prepare("SELECT * FROM shares WHERE id = ?").get(id) as unknown as Row | undefined;
    return r && toShare(r);
  }

  /** Non-revoked shares of the user that have not expired at `nowIso`, newest first. */
  listActive(userId: number, nowIso: string): Share[] {
    return (
      this.db
        .prepare("SELECT * FROM shares WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC")
        .all(userId, nowIso) as unknown as Row[]
    ).map(toShare);
  }

  /** Every user's active shares, newest first (admin view). */
  listAllActive(nowIso: string): Share[] {
    return (
      this.db
        .prepare("SELECT * FROM shares WHERE revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC")
        .all(nowIso) as unknown as Row[]
    ).map(toShare);
  }

  /** Latest expiry among the user's still-active shares of this object, or null when there is none. */
  maxActiveExpiry(userId: number, kind: ShareKind, objectId: number, nowIso: string): string | null {
    const r = this.db
      .prepare(
        "SELECT MAX(expires_at) AS m FROM shares WHERE user_id = ? AND kind = ? AND object_id = ? AND revoked_at IS NULL AND expires_at > ?",
      )
      .get(userId, kind, objectId, nowIso) as { m: string | null } | undefined;
    return r?.m ?? null;
  }

  /** Latest expiry among the user's non-revoked shares of this object that expired inside (since, now], or null. */
  maxRecentlyExpired(userId: number, kind: ShareKind, objectId: number, sinceIso: string, nowIso: string): string | null {
    const r = this.db
      .prepare(
        "SELECT MAX(expires_at) AS m FROM shares WHERE user_id = ? AND kind = ? AND object_id = ? AND revoked_at IS NULL AND expires_at > ? AND expires_at <= ?",
      )
      .get(userId, kind, objectId, sinceIso, nowIso) as { m: string | null } | undefined;
    return r?.m ?? null;
  }

  /** Non-revoked, unexpired shares of (owner, object): the tokens that can still log somebody in. */
  listOpenForObject(userId: number, kind: ShareKind, objectId: number, nowIso: string): Share[] {
    return (
      this.db
        .prepare("SELECT * FROM shares WHERE user_id = ? AND kind = ? AND object_id = ? AND revoked_at IS NULL AND expires_at > ?")
        .all(userId, kind, objectId, nowIso) as unknown as Row[]
    ).map(toShare);
  }

  /** Marks the given shares as revoked. */
  markRevoked(ids: string[], nowIso: string): void {
    const stmt = this.db.prepare("UPDATE shares SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL");
    for (const id of ids) stmt.run(nowIso, id);
  }

  /** Marks every open share of (owner, object) as revoked: deleting Traccar's temporary user kills them all. */
  markRevokedForObject(userId: number, kind: ShareKind, objectId: number, nowIso: string): void {
    this.db
      .prepare("UPDATE shares SET revoked_at = ? WHERE user_id = ? AND kind = ? AND object_id = ? AND revoked_at IS NULL")
      .run(nowIso, userId, kind, objectId);
  }

  purgeExpiredBefore(cutoff: string): number {
    return Number(this.db.prepare("DELETE FROM shares WHERE expires_at < ?").run(cutoff).changes);
  }

  close(): void {
    this.db.close();
  }
}
