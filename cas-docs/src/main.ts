import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "./config";
import { log } from "./log";
import { createPositionsReader } from "./positions";
import { FileStorage } from "./files";
import { setupAlerts } from "./alerts";
import { createApp } from "./server";
import { createUserTraccar } from "./session";
import { createShutdown } from "./shutdown";
import { runSnapshot, startSnapshotJob } from "./snapshot";
import { DocsStore } from "./store";

const FORCE_EXIT_MS = 8_000;

function fatal(event: string, error: unknown): never {
  log("error", event, { error });
  process.exit(1);
}

// Once the app is running a rejection takes the normal shutdown path (exit code 1); before that there is nothing to close.
let shutdown: ((signal: string, exitCode?: number) => Promise<void>) | null = null;
process.on("unhandledRejection", (error) => {
  if (!shutdown) return fatal("docs.unhandled_rejection", error);
  log("error", "docs.unhandled_rejection", { error });
  void shutdown("unhandledRejection", 1);
});

let config: ReturnType<typeof loadConfig>;
let store: DocsStore;
let files: FileStorage;
try {
  config = loadConfig(process.env);
  mkdirSync(dirname(config.dbPath), { recursive: true });
  store = new DocsStore(config.dbPath);
  files = new FileStorage(config.dataDir);
  files.init();
} catch (error) {
  fatal("docs.startup.failed", error);
}

const app = createApp({
  store,
  files,
  user: createUserTraccar({ fetch, traccarUrl: config.traccarUrl, timeoutMs: config.traccarTimeoutMs }),
  positions: createPositionsReader({ fetch, traccarUrl: config.traccarUrl }),
  publicUrl: config.publicUrl,
  tz: config.tz,
  stopMinDwellMs: config.stopMinDwellMs,
});
app.on("error", (error) => fatal("docs.server.failed", error));

let stopSnapshots = (): void => {};

// Aborts in-flight Traccar reads of the alert worker on shutdown. Without a token or SMTP settings the worker is inert
// (one log line with the reason) and the HTTP app behaves exactly as before.
const alertsAbort = new AbortController();
const alerts = setupAlerts({ config, store: store.alerts, stopStore: store.stopAlerts, fetch, log, signal: alertsAbort.signal });

// Clean up first: nothing serves requests yet, so no upload can be mistaken for a leftover.
files
  .sweep(store.fileIds())
  .then(
    (swept) =>
      swept.refused
        ? log("error", "docs.startup.sweep_refused", { reason: "no document references a file but files/ is not empty; check the database against the volume" })
        : log("info", "docs.startup.sweep", swept),
    (error) => log("error", "docs.startup.sweep_failed", { error }),
  )
  .then(() => {
    app.listen(config.port, () => {
      log("info", "listening", { port: config.port, dbPath: config.dbPath, tz: config.tz });
    });
    stopSnapshots = startSnapshotJob({
      run: () => void runSnapshot({ store, dir: files.backupDir, now: new Date(), tz: config.tz, log }),
      setTimer: (fn, ms) => setInterval(fn, ms).unref(),
      clearTimer: (handle) => clearInterval(handle as NodeJS.Timeout),
    });
    alerts.start();
  });

shutdown = createShutdown({
  // Traccar calls carry their own timeout; the background work is the snapshot timer and the alert worker.
  abort: () => {
    stopSnapshots();
    alerts.stop();
    alertsAbort.abort();
  },
  // A send in flight finishes (its transport timeouts are under 5 s) before the database closes, at most 5 s.
  drain: () => alerts.idle(),
  server: app,
  store,
  exit: (code) => process.exit(code),
  log,
  setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
  forceExitMs: FORCE_EXIT_MS,
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutdown?.(signal));
