export interface Config {
  port: number;
  traccarUrl: string;
  dbPath: string;
  publicUrl: string;
  /** Shares expired for longer than this are purged. */
  purgeAfterDays: number;
  /** Hard cap on active shares per user. */
  maxActivePerUser: number;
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
    dbPath: get("SHARE_DB_PATH", "/data/share.db"),
    publicUrl: get("PUBLIC_URL", "https://gps.castecnologia.com.ar").replace(/\/+$/, ""),
    purgeAfterDays: 30,
    maxActivePerUser: 200,
  };
}
