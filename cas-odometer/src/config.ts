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
  /** Per-request timeout against Traccar. */
  traccarTimeoutMs: number;
}

type Env = Record<string, string | undefined>;

const DEFAULT_PORT = 3000;
const DEFAULT_TRACCAR_URL = "http://traccar-app:8082";
const DEFAULT_DB_PATH = "/data/odometer.db";
const DEFAULT_PUBLIC_URL = "https://gps.castecnologia.com.ar";
const DEFAULT_BACKFILL_DAYS = 90;
const DEFAULT_TRACCAR_TIMEOUT_MS = 15_000;
const DEFAULT_TZ = "America/Argentina/Buenos_Aires";

/**
 * Parses a strictly positive integer. Stricter than the equivalent helper in cas-share on purpose: values such as
 * "8080abc", "1e3" or "12.5" fall back to the default instead of being truncated into something unintended.
 */
function positiveInt(raw: string, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function httpUrl(key: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${key} is not a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`${key} must use http or https`);
  return raw.replace(/\/+$/, "");
}

function timeZone(key: string, raw: string): string {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: raw });
  } catch {
    throw new Error(`${key} is not a valid IANA time zone: ${raw}`);
  }
  return raw;
}

/**
 * The day boundary comes from the dedicated ODOMETER_TZ. The generic TZ variable is deliberately NOT read: it also
 * shifts the process clock for unrelated code and must never silently redefine what a "day" means for stored data.
 */
export function loadConfig(env: Env): Config {
  const get = (key: string, fallback = ""): string => (env[key] ?? "").trim() || fallback;
  return {
    port: positiveInt(get("PORT"), DEFAULT_PORT),
    traccarUrl: httpUrl("TRACCAR_URL", get("TRACCAR_URL", DEFAULT_TRACCAR_URL)),
    dbPath: get("ODOMETER_DB_PATH", DEFAULT_DB_PATH),
    publicUrl: (get("ODOMETER_PUBLIC_URL") || get("PUBLIC_URL", DEFAULT_PUBLIC_URL)).replace(/\/+$/, ""),
    token: get("ODOMETER_TRACCAR_TOKEN"),
    backfillDays: positiveInt(get("ODOMETER_BACKFILL_DAYS"), DEFAULT_BACKFILL_DAYS),
    traccarTimeoutMs: positiveInt(get("ODOMETER_TRACCAR_TIMEOUT_MS"), DEFAULT_TRACCAR_TIMEOUT_MS),
    tz: timeZone("ODOMETER_TZ", get("ODOMETER_TZ", DEFAULT_TZ)),
  };
}
