import { retentionCutoff } from "./localdate";
import type { LogFn } from "./log";
import { startSnapshotJob, type JobDeps } from "./snapshot";
import type { WaitStore } from "./store";

export interface RetentionDeps {
  store: Pick<WaitStore, "purgeClosedBefore">;
  now: Date;
  tz: string;
  log: LogFn;
}

/**
 * Purges closed waits that ended before the 12-calendar-month cutoff (local midnight in `tz`) and their outbox rows.
 * Open waits are never touched. Idempotent, so it is safe to run at every start. Never throws: a failure is logged and
 * the service keeps running (returns null).
 */
export function runRetention({ store, now, tz, log }: RetentionDeps): { waits: number; outbox: number } | null {
  const cutoff = retentionCutoff(now, tz);
  try {
    const purged = store.purgeClosedBefore(cutoff.getTime());
    log("info", "wait.retention.done", { ...purged, cutoff: cutoff.toISOString() });
    return purged;
  } catch (error) {
    log("error", "wait.retention.failed", { error, cutoff: cutoff.toISOString() });
    return null;
  }
}

/** Runs `run` now and then every 24 h. Returns the function that stops it. */
export function startRetentionJob(deps: JobDeps): () => void {
  return startSnapshotJob(deps);
}
