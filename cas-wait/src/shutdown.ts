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
}

/** Graceful shutdown: abort in-flight calls, stop accepting connections, close the database. A stalled shutdown is force-exited. */
export function createShutdown(deps: ShutdownDeps): (signal: string, exitCode?: number) => Promise<void> {
  let shuttingDown = false;
  return async (signal, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    deps.log("info", "wait.shutdown", { signal });
    deps.setTimer(() => {
      deps.log("error", "wait.shutdown.forced", { afterMs: deps.forceExitMs });
      deps.exit(1);
    }, deps.forceExitMs);
    try {
      deps.abort();
      await new Promise<void>((resolve, reject) => deps.server.close((err) => (err ? reject(err) : resolve())));
      deps.store.close();
      deps.exit(exitCode);
    } catch (error) {
      deps.log("error", "wait.shutdown.failed", { error });
      deps.exit(1);
    }
  };
}
