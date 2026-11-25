import type { LogFn } from "./log";

export interface ShutdownDeps {
  /** Aborts the shared signal handed to in-flight Traccar calls. */
  abort: () => void;
  server: { close(cb: (err?: Error) => void): unknown };
  store: { close(): void };
  exit: (code: number) => void;
  log: LogFn;
  /** Must return a timer that does not keep the process alive. */
  setTimer: (fn: () => void, ms: number) => unknown;
  forceExitMs: number;
  /** Waits for background work (the alert worker) to finish; bounded by `drainMs` and run before the store closes. */
  drain?: () => Promise<void>;
  /** Upper bound for `drain`; must stay under `forceExitMs`. Default 5 s. */
  drainMs?: number;
}

const DEFAULT_DRAIN_MS = 5_000;

/** Graceful shutdown: abort in-flight calls, stop accepting connections, let background work finish (bounded), close the database. A stalled shutdown is force-exited. */
export function createShutdown(deps: ShutdownDeps): (signal: string, exitCode?: number) => Promise<void> {
  let shuttingDown = false;
  return async (signal, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    deps.log("info", "docs.shutdown", { signal });
    deps.setTimer(() => {
      deps.log("error", "docs.shutdown.forced", { afterMs: deps.forceExitMs });
      deps.exit(1);
    }, deps.forceExitMs);
    try {
      deps.abort();
      await new Promise<void>((resolve, reject) => deps.server.close((err) => (err ? reject(err) : resolve())));
      if (deps.drain) await drainBounded(deps);
      deps.store.close();
      deps.exit(exitCode);
    } catch (error) {
      deps.log("error", "docs.shutdown.failed", { error });
      deps.exit(1);
    }
  };
}

/** Never rejects and never waits longer than `drainMs`: a stuck worker must not keep the database open past the force-exit. */
function drainBounded(deps: ShutdownDeps): Promise<void> {
  return new Promise<void>((resolve) => {
    deps.setTimer(resolve, deps.drainMs ?? DEFAULT_DRAIN_MS);
    deps.drain!().then(resolve, (error) => {
      deps.log("error", "docs.shutdown.drain_failed", { error });
      resolve();
    });
  });
}
