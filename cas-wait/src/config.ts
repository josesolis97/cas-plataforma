export interface FcmConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export interface Config {
  port: number;
  traccarUrl: string;
  /** Root of the persistent volume: database and in-volume snapshots live below it. */
  dataDir: string;
  dbPath: string;
  publicUrl: string;
  /** Bearer token of the technical Traccar user. Empty = the detector is disabled (the API still works). */
  token: string;
  /** IANA zone that defines a "day" (report filters, retention). */
  tz: string;
  /** Detector cycle length. */
  pollMs: number;
  /** A gap between two fixes longer than gapFactor x pollMs lowers the confidence of an entry. */
  gapFactor: number;
  /** Per-request timeout against Traccar. */
  traccarTimeoutMs: number;
  /** Push credentials; null unless all three values are present. */
  fcm: FcmConfig | null;
}

type Env = Record<string, string | undefined>;

const DEFAULT_PORT = 3000;
const DEFAULT_TRACCAR_URL = "http://traccar-app:8082";
const DEFAULT_DATA_DIR = "/data";
const DEFAULT_PUBLIC_URL = "https://gps.castecnologia.com.ar";
const DEFAULT_TRACCAR_TIMEOUT_MS = 15_000;
const DEFAULT_TZ = "America/Argentina/Buenos_Aires";
const DEFAULT_POLL_MS = 30_000;
const DEFAULT_GAP_FACTOR = 3;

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

/** The day boundary comes from the dedicated WAIT_TZ; the generic TZ variable is deliberately NOT read. */
export function loadConfig(env: Env): Config {
  const get = (key: string, fallback = ""): string => (env[key] ?? "").trim() || fallback;
  const dataDir = get("WAIT_DATA_DIR", DEFAULT_DATA_DIR).replace(/\/+$/, "") || "/";
  const fcmProject = get("WAIT_FCM_PROJECT_ID");
  const fcmEmail = get("WAIT_FCM_CLIENT_EMAIL");
  // PEM keys travel in env files with literal "\n" escapes.
  const fcmKey = get("WAIT_FCM_PRIVATE_KEY").replace(/\\n/g, "\n");
  return {
    port: positiveInt(get("PORT"), DEFAULT_PORT),
    traccarUrl: httpUrl("TRACCAR_URL", get("TRACCAR_URL", DEFAULT_TRACCAR_URL)),
    dataDir,
    dbPath: `${dataDir === "/" ? "" : dataDir}/wait.db`,
    publicUrl: (get("WAIT_PUBLIC_URL") || get("PUBLIC_URL", DEFAULT_PUBLIC_URL)).replace(/\/+$/, ""),
    token: get("WAIT_TRACCAR_TOKEN"),
    tz: timeZone("WAIT_TZ", get("WAIT_TZ", DEFAULT_TZ)),
    pollMs: positiveInt(get("WAIT_POLL_MS"), DEFAULT_POLL_MS),
    gapFactor: positiveInt(get("WAIT_GAP_FACTOR"), DEFAULT_GAP_FACTOR),
    traccarTimeoutMs: positiveInt(get("WAIT_TRACCAR_TIMEOUT_MS"), DEFAULT_TRACCAR_TIMEOUT_MS),
    fcm: fcmProject && fcmEmail && fcmKey ? { projectId: fcmProject, clientEmail: fcmEmail, privateKey: fcmKey } : null,
  };
}

/** The Traccar URL without credentials: `http://user:pass@host` must not reach a log line. */
function withoutUserinfo(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return "[invalid]";
  }
}

/** What may be logged at startup: never the token or any push credential. */
export function publicConfig(c: Config): Record<string, unknown> {
  return {
    port: c.port,
    traccarUrl: withoutUserinfo(c.traccarUrl),
    dbPath: c.dbPath,
    tz: c.tz,
    pollMs: c.pollMs,
    gapFactor: c.gapFactor,
    detector: c.token ? "enabled" : "disabled",
    push: c.fcm ? "configured" : "off",
  };
}
