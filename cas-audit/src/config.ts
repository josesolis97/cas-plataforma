export interface Config {
  port: number;
  traccarUrl: string;
  dbPath: string;
  /** Public origin of the app; browser requests carrying an Origin header must match it. */
  publicUrl: string;
  retentionDays: number;
  /** An "open" from the same user and user-agent inside this window is ignored. */
  dedupeMinutes: number;
  /** Hard cap on rows returned by GET /audit/visits. */
  maxRows: number;
  /** Per-user cap on visits (any kind) inside `throttleWindowMs`. */
  throttleMax: number;
  throttleWindowMs: number;
}

type Env = Record<string, string | undefined>;

function positive(raw: string, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadConfig(env: Env): Config {
  const get = (key: string, fallback = ""): string => (env[key] ?? "").trim() || fallback;
  return {
    port: positive(get("PORT"), 3000),
    traccarUrl: get("TRACCAR_URL", "http://traccar-app:8082").replace(/\/+$/, ""),
    dbPath: get("AUDIT_DB_PATH", "/data/audit.db"),
    publicUrl: get("PUBLIC_URL", "https://gps.castecnologia.com.ar").replace(/\/+$/, ""),
    retentionDays: positive(get("AUDIT_RETENTION_DAYS"), 90),
    dedupeMinutes: 10,
    maxRows: 5000,
    throttleMax: 20,
    throttleWindowMs: 10 * 60_000,
  };
}
