import { retentionCutoff } from "./localdate";
import type { LogFn } from "./log";
import { startSnapshotJob, type JobDeps } from "./snapshot";
import type { WaitStore } from "./store";

/** Waits deleted per transaction: short write locks, so the detector's writes interleave with the purge. */
export const PURGE_BATCH = 500;

export interface RetentionDeps {
  store: Pick<WaitStore, "purgeBatch">;
  now: Date;
  tz: string;
  log: LogFn;
  /** Gives the event loop (and the detector) a turn between batches. */
  yieldFn?: () => Promise<void>;
}

const defaultYield = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Purges closed waits that ended before the 12-calendar-month cutoff (local midnight in `tz`) and their outbox rows, in
 * batches of PURGE_BATCH with a yield between them. Open waits are never touched. Idempotent, so it is safe to run at
 * every start. Never throws: a failure is logged and the service keeps running (returns null).
 */
export async function runRetention({ store, now, tz, log, yieldFn = defaultYield }: RetentionDeps): Promise<{ waits: number; outbox: number } | null> {
  const cutoff = retentionCutoff(now, tz);
  const total = { waits: 0, outbox: 0 };
  try {
    for (;;) {
      const batch = store.purgeBatch(cutoff.getTime(), PURGE_BATCH);
      total.waits += batch.waits;
      total.outbox += batch.outbox;
      if (batch.waits < PURGE_BATCH) break;
      await yieldFn();
    }
    log("info", "wait.retention.done", { ...total, cutoff: cutoff.toISOString() });
    return total;
  } catch (error) {
    log("error", "wait.retention.failed", { error, cutoff: cutoff.toISOString(), purgedBeforeFailure: total.waits });
    return null;
  }
}

/** Runs `run` now and then every 24 h. Returns the function that stops it. */
export function startRetentionJob(deps: JobDeps): () => void {
  return startSnapshotJob(deps);
}
