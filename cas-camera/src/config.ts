export interface Config {
  port: number;
  traccarUrl: string;
  publicUrl: string;
  /** Token of the technical Traccar user that sends the commands; empty = the feature is off. */
  token: string;
  /** Traccar ids of the units with a camera. Explicit, so a token that sees more units never enables the rest. */
  deviceIds: Set<number>;
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): Config {
  const get = (key: string, fallback = ""): string => (env[key] ?? "").trim() || fallback;
  const port = Number(get("PORT"));
  return {
    port: Number.isInteger(port) && port > 0 ? port : 3000,
    traccarUrl: get("TRACCAR_URL", "http://traccar-app:8082").replace(/\/+$/, ""),
    publicUrl: get("CAMERA_PUBLIC_URL", "https://gps.castecnologia.com.ar").replace(/\/+$/, ""),
    token: get("CAMERA_TRACCAR_TOKEN"),
    deviceIds: new Set(get("CAMERA_DEVICE_IDS").split(",").map((s) => Number(s.trim())).filter((n) => Number.isSafeInteger(n) && n > 0)),
  };
}
