import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "./config";
import { log } from "./log";
import { createScheduler, disabledScheduler } from "./scheduler";
import { createApp } from "./server";
import { createUserTraccar } from "./session";
import { createShutdown } from "./shutdown";
import { OdometerStore } from "./store";
import { createTraccarReader } from "./traccar";

const FORCE_EXIT_MS = 8_000;

function fatal(event: string, error: unknown): never {
  log("error", event, { error });
  process.exit(1);
}

// Once the app is running a rejection takes the normal shutdown path (exit code 1); before that there is nothing to close.
let shutdown: ((signal: string, exitCode?: number) => Promise<void>) | null = null;
process.on("unhandledRejection", (error) => {
  if (!shutdown) return fatal("odometer.unhandled_rejection", error);
  log("error", "odometer.unhandled_rejection", { error });
  void shutdown("unhandledRejection", 1);
});

let config: ReturnType<typeof loadConfig>;
let store: OdometerStore;
try {
  config = loadConfig(process.env);
  mkdirSync(dirname(config.dbPath), { recursive: true });
  store = new OdometerStore(config.dbPath);
} catch (error) {
  fatal("odometer.startup.failed", error);
}

const stopSignal = new AbortController();

const reader = config.token
  ? createTraccarReader({
      fetch,
      traccarUrl: config.traccarUrl,
      token: config.token,
      timeoutMs: config.traccarTimeoutMs,
      signal: stopSignal.signal,
    })
  : null;

const scheduler = reader
  ? createScheduler({
      reader,
      store,
      tz: config.tz,
      backfillDays: config.backfillDays,
      log,
      signal: stopSignal.signal,
    })
  : disabledScheduler("no_token", log);

const app = createApp({
  store,
  scheduler,
  user: createUserTraccar({ fetch, traccarUrl: config.traccarUrl }),
  reader,
  publicUrl: config.publicUrl,
  tz: config.tz,
});
app.on("error", (error) => fatal("odometer.server.failed", error));

app.listen(config.port, () => {
  log("info", "listening", { port: config.port, dbPath: config.dbPath, tz: config.tz });
  scheduler.start();
});

shutdown = createShutdown({
  abort: () => stopSignal.abort(),
  scheduler,
  server: app,
  store,
  exit: (code) => process.exit(code),
  log,
  setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
  forceExitMs: FORCE_EXIT_MS,
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutdown?.(signal));
