import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { localDate } from "./localdate";
import type { LogFn } from "./log";
import type { DocsStore } from "./store";

export const KEEP_SNAPSHOTS = 7;
const SNAPSHOT_NAME = /^docs-\d{4}-\d{2}-\d{2}\.db$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SnapshotDeps {
  store: Pick<DocsStore, "snapshotTo">;
  /** `<dataDir>/backup`. */
  dir: string;
  now: Date;
  tz: string;
  log: LogFn;
}

/**
 * Writes `docs-<local date>.db` with VACUUM INTO (consistent even while the database is being written), then keeps the
 * newest KEEP_SNAPSHOTS. The copy goes to a temp name first, so a crash never leaves a half-written file under a real
 * name; a same-day run keeps the earlier file. Never throws: a failure is logged and the service keeps running.
 *
 * This is a convenience copy on the SAME volume. It does not protect against losing the volume; the host-side backup does.
 */
export function runSnapshot({ store, dir, now, tz, log }: SnapshotDeps): boolean {
  const date = localDate(now, tz);
  const target = join(dir, `docs-${date}.db`);
  const tmp = join(dir, `.docs-${date}.db.tmp`);
  try {
    // The first good snapshot of the day wins: a restart after the data was damaged must not replace it with the damage.
    if (existsSync(target)) {
      log("info", "docs.snapshot.skipped", { file: `docs-${date}.db` });
      return true;
    }
    rmSync(tmp, { force: true });
    store.snapshotTo(tmp);
    renameSync(tmp, target);
    const snapshots = readdirSync(dir).filter((n) => SNAPSHOT_NAME.test(n)).sort();
    for (const old of snapshots.slice(0, Math.max(0, snapshots.length - KEEP_SNAPSHOTS))) rmSync(join(dir, old), { force: true });
    log("info", "docs.snapshot.done", { file: `docs-${date}.db`, kept: Math.min(snapshots.length, KEEP_SNAPSHOTS) });
    return true;
  } catch (error) {
    log("error", "docs.snapshot.failed", { error });
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* nothing more to do */
    }
    return false;
  }
}

export interface JobDeps {
  run: () => void;
  intervalMs?: number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

/** Runs `run` now and then every interval (default 24 h). Returns the function that stops it. */
export function startSnapshotJob({ run, intervalMs = DAY_MS, setTimer, clearTimer }: JobDeps): () => void {
  run();
  const handle = setTimer(run, intervalMs);
  return () => clearTimer(handle);
}
