import type { Config } from "./config";
import { createDetector, createDisabledDetector, type Detector } from "./detector";
import type { LogFn } from "./log";
import type { WaitStore } from "./store";
import { createTraccarReader } from "./traccar";

export interface DetectorWiring {
  config: Config;
  store: WaitStore;
  fetch: typeof fetch;
  log: LogFn;
  /** Shutdown signal handed to every in-flight Traccar call. */
  signal: AbortSignal;
}

/**
 * The detector needs the service token. Without a valid one it starts DISABLED (a warning, no Traccar calls) while the
 * HTTP API stays up, so the service can be deployed before the technical Traccar user exists.
 */
export function buildDetector({ config, store, fetch: doFetch, log, signal }: DetectorWiring): Detector {
  const disabled = (reason: string): Detector => {
    log("warn", "wait.detector.disabled", { reason });
    return createDisabledDetector(reason);
  };
  if (!config.token) return disabled("WAIT_TRACCAR_TOKEN is not set");
  // HTTP header values must be plain visible ASCII; anything else is a paste accident, and fetch would throw on it.
  if (/[^\x21-\x7e]/.test(config.token)) {
    return disabled(/[^\x00-\x7f]/.test(config.token) ? "WAIT_TRACCAR_TOKEN contains non-ASCII characters" : "WAIT_TRACCAR_TOKEN contains whitespace or control characters");
  }
  let reader;
  try {
    reader = createTraccarReader({ fetch: doFetch, traccarUrl: config.traccarUrl, token: config.token, timeoutMs: config.traccarTimeoutMs, signal });
  } catch {
    // The reader's message never contains the token; we do not forward anything else either.
    return disabled("WAIT_TRACCAR_TOKEN is malformed");
  }
  return createDetector({ reader, store, pollMs: config.pollMs, gapFactor: config.gapFactor, log, signal });
}
