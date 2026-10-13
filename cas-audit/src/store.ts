import { DatabaseSync } from "node:sqlite";

export type VisitKind = "login" | "open";

export interface VisitInput {
  ts: string;
  kind: VisitKind;
  userId: number;
  email: string;
  name: string;
  ip: string | null;
  country: string | null;
  userAgent: string;
  deviceType: string;
  os: string | null;
  osVersion: string | null;
  browser: string | null;
  browserVersion: string | null;
  model: string | null;
  standalone: boolean;
  screen: string | null;
  language: string | null;
  timezone: string | null;
}

export interface Visit extends VisitInput {
  id: number;
}

export interface VisitQuery {
  from?: string;
  to?: string;
  userId?: number;
  limit: number;
}

interface Row {
  id: number;
  ts: string;
  kind: string;
  user_id: number;
  email: string;
  name: string;
  ip: string | null;
  country: string | null;
  user_agent: string;
  device_type: string;
  os: string | null;
  os_version: string | null;
  browser: string | null;
  browser_version: string | null;
  model: string | null;
  standalone: number;
  screen: string | null;
  language: string | null;
  timezone: string | null;
}

const toVisit = (r: Row): Visit => ({
  id: r.id,
  ts: r.ts,
  kind: r.kind as VisitKind,
  userId: r.user_id,
  email: r.email,
  name: r.name,
  ip: r.ip,
  country: r.country,
  userAgent: r.user_agent,
  deviceType: r.device_type,
  os: r.os,
  osVersion: r.os_version,
  browser: r.browser,
  browserVersion: r.browser_version,
  model: r.model,
  standalone: r.standalone === 1,
  screen: r.screen,
  language: r.language,
  timezone: r.timezone,
});

export class VisitStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS visits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        kind TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        email TEXT NOT NULL,
        name TEXT NOT NULL,
        ip TEXT,
        country TEXT,
        user_agent TEXT NOT NULL,
        device_type TEXT NOT NULL,
        os TEXT,
        os_version TEXT,
        browser TEXT,
        browser_version TEXT,
        model TEXT,
        standalone INTEGER NOT NULL,
        screen TEXT,
        language TEXT,
        timezone TEXT
      );
      CREATE INDEX IF NOT EXISTS visits_ts ON visits (ts);
      CREATE INDEX IF NOT EXISTS visits_user_ua ON visits (user_id, user_agent, ts);
    `);
  }

  /**
   * Stores the visit unless it is an "open" repeating the same user + user-agent within `dedupeMs`
   * (a reload or a tab restore). Logins are always stored. Returns whether a row was written.
   */
  record(v: VisitInput, dedupeMs: number): boolean {
    if (v.kind === "open") {
      const since = new Date(Date.parse(v.ts) - dedupeMs).toISOString();
      const dup = this.db
        .prepare("SELECT 1 FROM visits WHERE user_id = ? AND user_agent = ? AND ts > ? LIMIT 1")
        .get(v.userId, v.userAgent, since);
      if (dup) return false;
    }
    this.db
      .prepare(
        `INSERT INTO visits (ts, kind, user_id, email, name, ip, country, user_agent, device_type, os, os_version,
           browser, browser_version, model, standalone, screen, language, timezone)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        v.ts, v.kind, v.userId, v.email, v.name, v.ip, v.country, v.userAgent, v.deviceType, v.os, v.osVersion,
        v.browser, v.browserVersion, v.model, v.standalone ? 1 : 0, v.screen, v.language, v.timezone,
      );
    return true;
  }

  /** Newest first. */
  list(q: VisitQuery): Visit[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.from) (where.push("ts >= ?"), args.push(q.from));
    if (q.to) (where.push("ts <= ?"), args.push(q.to));
    if (q.userId !== undefined) (where.push("user_id = ?"), args.push(q.userId));
    const sql = `SELECT * FROM visits ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ts DESC, id DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...args, q.limit) as unknown as Row[]).map(toVisit);
  }

  /** Deletes visits older than `cutoff` (ISO). Returns the number of rows removed. */
  purgeBefore(cutoff: string): number {
    return Number(this.db.prepare("DELETE FROM visits WHERE ts < ?").run(cutoff).changes);
  }

  close(): void {
    this.db.close();
  }
}

export function retentionCutoff(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}
