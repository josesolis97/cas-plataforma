import { test } from "node:test";
import assert from "node:assert/strict";
import { createShutdown } from "../src/shutdown";
import { fakeTimers } from "./helpers";

function setup(opts: { idle?: () => Promise<void>; closeServer?: (cb: (err?: Error) => void) => void; closeStore?: () => void } = {}) {
  const order: string[] = [];
  const exits: number[] = [];
  const logs: string[] = [];
  const timers = fakeTimers();
  const shutdown = createShutdown({
    abort: () => order.push("abort"),
    scheduler: {
      stop: () => order.push("stop"),
      idle: opts.idle ?? (async () => void order.push("idle")),
    },
    server: {
      close: (cb) => {
        order.push("server.close");
        (opts.closeServer ?? ((c) => c()))(cb);
      },
    },
    store: { close: opts.closeStore ?? (() => void order.push("store.close")) },
    exit: (code) => exits.push(code),
    log: (_l, event) => logs.push(event),
    setTimer: timers.setTimer,
    forceExitMs: 8000,
  });
  return { shutdown, order, exits, logs, timers };
}

test("shutdown order: abort, stop scheduler, close server, wait for the run, close store, exit 0", async () => {
  const s = setup();
  await s.shutdown("SIGTERM");
  assert.deepEqual(s.order, ["abort", "stop", "server.close", "idle", "store.close"]);
  assert.deepEqual(s.exits, [0]);
});

test("a second signal is a no-op", async () => {
  const s = setup();
  await s.shutdown("SIGTERM");
  await s.shutdown("SIGINT");
  assert.deepEqual(s.order.filter((o) => o === "abort").length, 1);
  assert.deepEqual(s.exits, [0]);
});

test("a stalled shutdown is force-exited with code 1 by the unref'd timer", async () => {
  const s = setup({ closeServer: () => {} }); // never calls back
  void s.shutdown("SIGTERM");
  assert.equal(s.timers.active().length, 1);
  assert.equal(s.timers.active()[0]!.ms, 8000);
  s.timers.active()[0]!.fn();
  assert.deepEqual(s.exits, [1]);
});

test("an error in the shutdown chain logs and exits 1", async () => {
  const s = setup({ closeStore: () => { throw new Error("db"); } });
  await s.shutdown("SIGTERM");
  assert.deepEqual(s.exits, [1]);
  assert.ok(s.logs.includes("odometer.shutdown.failed"));
});

test("a fatal error goes through the same path and exits 1 after closing the store", async () => {
  const s = setup();
  await s.shutdown("unhandledRejection", 1);
  assert.deepEqual(s.order, ["abort", "stop", "server.close", "idle", "store.close"]);
  assert.deepEqual(s.exits, [1]);
});
