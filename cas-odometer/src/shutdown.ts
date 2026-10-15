import type { LogFn } from "./log";

export interface ShutdownDeps {
  /** Aborts the shared signal handed to the Traccar reader and the scheduler. */
  abort: () => void;
  scheduler: { stop(): void; idle(): Promise<void> };
  server: { close(cb: (err?: Error) => void): unknown };
  store: { close(): void };
  exit: (code: number) => void;
  log: LogFn;
  /** Must return a timer that does not keep the process alive. */
  setTimer: (fn: () => void, ms: number) => unknown;
  forceExitMs: number;
}

/**
 * Graceful shutdown: abort in-flight Traccar calls, stop timers, stop accepting connections, wait for the running
 * job to notice the abort, then close the database. A second signal is a no-op and a stalled shutdown is force-exited.
 */
export function createShutdown(deps: ShutdownDeps): (signal: string, exitCode?: number) => Promise<void> {
  let shuttingDown = false;
  return async (signal, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    deps.log("info", "odometer.shutdown", { signal });
    deps.setTimer(() => {
      deps.log("error", "odometer.shutdown.forced", { afterMs: deps.forceExitMs });
      deps.exit(1);
    }, deps.forceExitMs);
    try {
      deps.abort();
      deps.scheduler.stop();
      await new Promise<void>((resolve, reject) => deps.server.close((err) => (err ? reject(err) : resolve())));
      await deps.scheduler.idle();
      deps.store.close();
      deps.exit(exitCode);
    } catch (error) {
      deps.log("error", "odometer.shutdown.failed", { error });
      deps.exit(1);
    }
  };
}
