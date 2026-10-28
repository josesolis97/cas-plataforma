import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEEP_SNAPSHOTS, runSnapshot, startSnapshotJob } from "../src/snapshot";
import { DocsStore } from "../src/store";

const TZ = "America/Argentina/Buenos_Aires";
const NOW = new Date("2026-10-28T15:00:00Z");

function setup(fn: (ctx: { dir: string; store: DocsStore; logs: string[]; log: (l: string, e: string) => void }) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "cas-docs-snap-"));
  const store = new DocsStore(":memory:");
  store.create({ deviceId: 1, type: "VTV", userId: 1 }, NOW);
  const logs: string[] = [];
  try {
    fn({ dir, store, logs, log: (l, e) => void logs.push(`${l}:${e}`) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const names = (dir: string) => readdirSync(dir).sort();

test("writes docs-<local date>.db, a database that opens and holds the data", () =>
  setup(({ dir, store, log }) => {
    assert.equal(runSnapshot({ store, dir, now: NOW, tz: TZ, log }), true);
    assert.deepEqual(names(dir), ["docs-2026-10-28.db"]);
    const copy = new DocsStore(join(dir, "docs-2026-10-28.db"));
    assert.equal(copy.listByDevice(1).length, 1);
    copy.close();
  }));

test("the date is the Buenos Aires day, not the UTC one", () =>
  setup(({ dir, store, log }) => {
    runSnapshot({ store, dir, now: new Date("2026-10-29T02:59:00Z"), tz: TZ, log });
    runSnapshot({ store, dir, now: new Date("2026-10-29T03:00:00Z"), tz: TZ, log });
    assert.deepEqual(names(dir), ["docs-2026-10-28.db", "docs-2026-10-29.db"]);
  }));

test("the first good snapshot of the day is kept: a second run does not overwrite it", () =>
  setup(({ dir, store, logs, log }) => {
    runSnapshot({ store, dir, now: NOW, tz: TZ, log });
    store.create({ deviceId: 1, type: "SEGURO", userId: 1 }, NOW);
    assert.equal(runSnapshot({ store, dir, now: NOW, tz: TZ, log }), true);
    const copy = new DocsStore(join(dir, "docs-2026-10-28.db"));
    assert.equal(copy.listByDevice(1).length, 1);
    copy.close();
    assert.deepEqual(names(dir), ["docs-2026-10-28.db"]);
    assert.deepEqual(logs, ["info:docs.snapshot.done", "info:docs.snapshot.skipped"]);
  }));

test("a stale temp file from a crashed run does not block the snapshot", () =>
  setup(({ dir, store, log }) => {
    writeFileSync(join(dir, ".docs-2026-10-28.db.tmp"), "garbage");
    assert.equal(runSnapshot({ store, dir, now: NOW, tz: TZ, log }), true);
    assert.deepEqual(names(dir), ["docs-2026-10-28.db"]);
  }));

test("keeps only the newest 7 snapshots and leaves unrelated files alone", () =>
  setup(({ dir, store, log }) => {
    for (let d = 1; d <= 10; d++) writeFileSync(join(dir, `docs-2026-10-${String(d).padStart(2, "0")}.db`), "old");
    writeFileSync(join(dir, "notes.txt"), "mine");
    runSnapshot({ store, dir, now: NOW, tz: TZ, log });
    const snaps = names(dir).filter((n) => n.startsWith("docs-"));
    assert.equal(snaps.length, KEEP_SNAPSHOTS);
    assert.equal(KEEP_SNAPSHOTS, 7);
    assert.equal(snaps.at(-1), "docs-2026-10-28.db");
    assert.equal(snaps[0], "docs-2026-10-05.db");
    assert.ok(existsSync(join(dir, "notes.txt")));
  }));

test("a failing snapshot is logged, returns false, leaves no temp file and keeps older snapshots", () =>
  setup(({ dir, store, logs, log }) => {
    writeFileSync(join(dir, "docs-2026-10-27.db"), "yesterday");
    store.snapshotTo = () => {
      writeFileSync(join(dir, ".docs-2026-10-28.db.tmp"), "half");
      throw new Error("disk full");
    };
    assert.equal(runSnapshot({ store, dir, now: NOW, tz: TZ, log }), false);
    assert.deepEqual(names(dir), ["docs-2026-10-27.db"]);
    assert.deepEqual(logs, ["error:docs.snapshot.failed"]);
  }));

test("a missing backup directory is a logged failure, never a throw", () =>
  setup(({ dir, store, logs, log }) => {
    assert.equal(runSnapshot({ store, dir: join(dir, "nope"), now: NOW, tz: TZ, log }), false);
    assert.deepEqual(logs, ["error:docs.snapshot.failed"]);
  }));

test("the job runs once at start, then on every interval, and stop() cancels it", () => {
  let runs = 0;
  let tick: (() => void) | null = null;
  let cleared = false;
  const stop = startSnapshotJob({
    run: () => void runs++,
    intervalMs: 1000,
    setTimer: (fn, ms) => {
      assert.equal(ms, 1000);
      tick = fn;
      return "handle";
    },
    clearTimer: (h) => {
      assert.equal(h, "handle");
      cleared = true;
    },
  });
  assert.equal(runs, 1);
  tick!();
  tick!();
  assert.equal(runs, 3);
  stop();
  assert.ok(cleared);
});
