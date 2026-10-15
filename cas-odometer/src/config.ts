export interface Config {
  port: number;
  traccarUrl: string;
  dbPath: string;
  publicUrl: string;
  /** Bearer token of the read-only technical Traccar user. Empty = scheduled jobs are disabled. */
  token: string;
  /** How many days back the first launch fills. */
  backfillDays: number;
  /** IANA zone that defines a "day". */
  tz: string;
}

type Env = Record<string, string | undefined>;

function positiveInt(raw: string, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function loadConfig(env: Env): Config {
  const get = (key: string, fallback = ""): string => (env[key] ?? "").trim() || fallback;
  return {
    port: positiveInt(get("PORT"), 3000),
    traccarUrl: get("TRACCAR_URL", "http://traccar-app:8082").replace(/\/+$/, ""),
    dbPath: get("ODOMETER_DB_PATH", "/data/odometer.db"),
    publicUrl: (get("ODOMETER_PUBLIC_URL") || get("PUBLIC_URL", "https://gps.castecnologia.com.ar")).replace(/\/+$/, ""),
    token: get("ODOMETER_TRACCAR_TOKEN"),
    backfillDays: positiveInt(get("ODOMETER_BACKFILL_DAYS"), 90),
    tz: get("TZ", "America/Argentina/Buenos_Aires"),
  };
}
