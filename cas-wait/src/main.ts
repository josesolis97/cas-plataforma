import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, publicConfig } from "./config";
import { log } from "./log";
import { geofenceRoutes } from "./geofenceRoutes";
import { liveRoutes } from "./liveRoutes";
import { reportRoutes } from "./reportRoutes";
import { startRetentionJob, runRetention } from "./retention";
import { sensorRoutes } from "./sensorRoutes";
import { createApp } from "./server";
import { createUserTraccar } from "./session";
import { createShutdown } from "./shutdown";
import { runSnapshot, startSnapshotJob } from "./snapshot";
import { WaitStore } from "./store";
import { buildDetector } from "./wiring";

const FORCE_EXIT_MS = 8_000;

function fatal(event: string, error: unknown): never {
  log("error", event, { error });
  process.exit(1);
}

// Once the app is running a rejection takes the normal shutdown path (exit code 1); before that there is nothing to close.
let shutdown: ((signal: string, exitCode?: number) => Promise<void>) | null = null;
process.on("unhandledRejection", (error) => {
  if (!shutdown) return fatal("wait.unhandled_rejection", error);
  log("error", "wait.unhandled_rejection", { error });
  void shutdown("unhandledRejection", 1);
});

let config: ReturnType<typeof loadConfig>;
let store: WaitStore;
let backupDir: string;
try {
  config = loadConfig(process.env);
  mkdirSync(dirname(config.dbPath), { recursive: true });
  backupDir = join(config.dataDir, "backup");
  mkdirSync(backupDir, { recursive: true });
  store = new WaitStore(config.dbPath);
} catch (error) {
  fatal("wait.startup.failed", error);
}

const stopping = new AbortController();
// Without a token the detector is a no-op and the API still serves: the service can be deployed before the Traccar user exists.
const detector = buildDetector({ config, store, fetch, log, signal: stopping.signal });

const user = createUserTraccar({ fetch, traccarUrl: config.traccarUrl, timeoutMs: config.traccarTimeoutMs });
const app = createApp({
  store,
  user,
  detector,
  routes: [...geofenceRoutes(store, user), ...sensorRoutes(store, user), ...liveRoutes(store, user, detector), ...reportRoutes(store, user, config.tz)],
  publicUrl: config.publicUrl,
  tz: config.tz,
});
app.on("error", (error) => fatal("wait.server.failed", error));

let stopSnapshots = (): void => {};
let stopRetention = (): void => {};

app.listen(config.port, () => {
  log("info", "listening", publicConfig(config));
  detector.start();
  stopSnapshots = startSnapshotJob({
    run: () => void runSnapshot({ store, dir: backupDir, now: new Date(), tz: config.tz, log }),
    setTimer: (fn, ms) => setInterval(fn, ms).unref(),
    clearTimer: (handle) => clearInterval(handle as NodeJS.Timeout),
  });
  // Runs once now (idempotent) and then daily
  stopRetention = startRetentionJob({
    run: () => void runRetention({ store, now: new Date(), tz: config.tz, log }),
    setTimer: (fn, ms) => setInterval(fn, ms).unref(),
    clearTimer: (handle) => clearInterval(handle as NodeJS.Timeout),
  });
});

shutdown = createShutdown({
  // Stop the loop first and cancel in-flight Traccar calls, so nothing writes to the database while it closes.
  abort: () => {
    stopSnapshots();
    stopRetention();
    detector.stop();
    stopping.abort();
  },
  server: app,
  store,
  exit: (code) => process.exit(code),
  log,
  setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
  forceExitMs: FORCE_EXIT_MS,
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutdown?.(signal));
