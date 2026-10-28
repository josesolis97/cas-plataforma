import { test } from "node:test";
import assert from "node:assert/strict";
import { createShutdown } from "../src/shutdown";

function setup(opts: { closeServer?: (cb: (err?: Error) => void) => void } = {}) {
  const order: string[] = [];
  const exits: number[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const shutdown = createShutdown({
    abort: () => order.push("abort"),
    server: { close: (cb) => { order.push("server.close"); (opts.closeServer ?? ((c) => c()))(cb); } },
    store: { close: () => order.push("store.close") },
    exit: (code) => exits.push(code),
    log: () => {},
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return null; },
    forceExitMs: 8000,
  });
  return { shutdown, order, exits, timers };
}

test("order: abort, close server, close store, exit 0", async () => {
  const s = setup();
  await s.shutdown("SIGTERM");
  assert.deepEqual(s.order, ["abort", "server.close", "store.close"]);
  assert.deepEqual(s.exits, [0]);
});

test("a second signal is a no-op", async () => {
  const s = setup();
  await s.shutdown("SIGTERM");
  await s.shutdown("SIGINT");
  assert.deepEqual(s.exits, [0]);
});

test("a failing server close exits 1 and the force timer is armed", async () => {
  const s = setup({ closeServer: (cb) => cb(new Error("x")) });
  await s.shutdown("SIGTERM");
  assert.deepEqual(s.exits, [1]);
  assert.equal(s.timers[0]!.ms, 8000);
  s.timers[0]!.fn();
  assert.deepEqual(s.exits, [1, 1]);
});
