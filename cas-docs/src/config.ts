export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
}

/** Enabled only with the technical Traccar token AND a complete SMTP set; otherwise `disabled` carries a log-safe reason. */
export type AlertsConfig = { token: string; smtp: SmtpConfig; pollMs: number } | { disabled: string };

export interface Config {
  port: number;
  traccarUrl: string;
  /** Root of the persistent volume: database, files, tmp and backups live below it. */
  dataDir: string;
  dbPath: string;
  publicUrl: string;
  /** IANA zone that defines a "day" (expiry math). */
  tz: string;
  /** Per-request timeout against Traccar. */
  traccarTimeoutMs: number;
  /** Minimum time inside a stop for it to count as visited. */
  stopMinDwellMs: number;
  /** Temperature alert emails; never a startup failure, a missing or invalid setting just turns them off. */
  alerts: AlertsConfig;
}

type Env = Record<string, string | undefined>;

const DEFAULT_PORT = 3000;
const DEFAULT_TRACCAR_URL = "http://traccar-app:8082";
const DEFAULT_DATA_DIR = "/data";
const DEFAULT_PUBLIC_URL = "https://gps.castecnologia.com.ar";
const DEFAULT_TRACCAR_TIMEOUT_MS = 15_000;
const DEFAULT_STOP_MIN_DWELL_MS = 2 * 60_000;
const DEFAULT_TZ = "America/Argentina/Buenos_Aires";
const DEFAULT_SMTP_PORT = 587;
const DEFAULT_ALERT_POLL_MS = 60_000;
const MIN_ALERT_POLL_MS = 15_000;

/** Strictly positive integer; "8080abc", "1e3" or "12.5" fall back to the default instead of being truncated. */
function positiveInt(raw: string, fallback: number): number {
  if (!/^\d+$/.test(raw)) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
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
 * Reasons name the variable only, never its value: they are logged.
 */
function loadAlerts(get: (key: string, fallback?: string) => string): AlertsConfig {
  const token = get("DOCS_TRACCAR_TOKEN");
  if (!token) return { disabled: "DOCS_TRACCAR_TOKEN is not set" };
  const smtp: Record<"host" | "user" | "password" | "from", string> = {
    host: get("DOCS_SMTP_HOST"),
    user: get("DOCS_SMTP_USER"),
    password: get("DOCS_SMTP_PASSWORD"),
    from: get("DOCS_SMTP_FROM"),
  };
  for (const [field, key] of [["host", "DOCS_SMTP_HOST"], ["user", "DOCS_SMTP_USER"], ["password", "DOCS_SMTP_PASSWORD"], ["from", "DOCS_SMTP_FROM"]] as const) {
    if (!smtp[field]) return { disabled: `${key} is not set` };
  }
  const rawPort = get("DOCS_SMTP_PORT");
  const port = rawPort ? positiveInt(rawPort, 0) : DEFAULT_SMTP_PORT;
  if (port < 1 || port > 65_535) return { disabled: "DOCS_SMTP_PORT is not a valid port" };
  const pollMs = Math.max(MIN_ALERT_POLL_MS, positiveInt(get("DOCS_ALERT_POLL_MS"), DEFAULT_ALERT_POLL_MS));
  return { token, smtp: { ...smtp, port }, pollMs };
}

/** The day boundary comes from the dedicated DOCS_TZ; the generic TZ variable is deliberately NOT read. */
export function loadConfig(env: Env): Config {
  const get = (key: string, fallback = ""): string => (env[key] ?? "").trim() || fallback;
  const dataDir = get("DOCS_DATA_DIR", DEFAULT_DATA_DIR).replace(/\/+$/, "") || "/";
  return {
    port: positiveInt(get("PORT"), DEFAULT_PORT),
    traccarUrl: httpUrl("TRACCAR_URL", get("TRACCAR_URL", DEFAULT_TRACCAR_URL)),
    dataDir,
    dbPath: `${dataDir === "/" ? "" : dataDir}/docs.db`,
    publicUrl: (get("DOCS_PUBLIC_URL") || get("PUBLIC_URL", DEFAULT_PUBLIC_URL)).replace(/\/+$/, ""),
    traccarTimeoutMs: positiveInt(get("DOCS_TRACCAR_TIMEOUT_MS"), DEFAULT_TRACCAR_TIMEOUT_MS),
    stopMinDwellMs: positiveInt(get("DOCS_STOP_MIN_DWELL_MS"), DEFAULT_STOP_MIN_DWELL_MS),
    tz: timeZone("DOCS_TZ", get("DOCS_TZ", DEFAULT_TZ)),
    alerts: loadAlerts(get),
  };
}
