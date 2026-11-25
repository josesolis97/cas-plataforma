import { test } from "node:test";
import assert from "node:assert/strict";
import { createShutdown } from "../src/shutdown";

function setup(opts: { closeServer?: (cb: (err?: Error) => void) => void; drain?: () => Promise<void> } = {}) {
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
    ...(opts.drain ? { drain: opts.drain } : {}),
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

test("drain runs after the server closes and before the store closes", async () => {
  const s = setup({ drain: async () => void s.order.push("drain") });
  await s.shutdown("SIGTERM");
  assert.deepEqual(s.order, ["abort", "server.close", "drain", "store.close"]);
  assert.deepEqual(s.exits, [0]);
});

test("shutdown waits for a slow drain, then closes the store", async () => {
  let finish!: () => void;
  const s = setup({ drain: () => new Promise<void>((resolve) => (finish = resolve)) });
  const done = s.shutdown("SIGTERM");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.order, ["abort", "server.close"], "the store stays open while the drain runs");
  finish();
  await done;
  assert.deepEqual(s.order, ["abort", "server.close", "store.close"]);
});

test("a drain that never settles is cut after 5 s and the store still closes", async () => {
  const s = setup({ drain: () => new Promise<void>(() => {}) });
  const done = s.shutdown("SIGTERM");
  await new Promise((r) => setImmediate(r));
  const bound = s.timers.find((t) => t.ms === 5000);
  assert.ok(bound, "a 5 s timer bounds the drain");
  assert.deepEqual(s.order, ["abort", "server.close"]);
  bound.fn();
  await done;
  assert.deepEqual(s.order, ["abort", "server.close", "store.close"]);
  assert.deepEqual(s.exits, [0]);
});

test("a failing drain is logged and does not stop the store from closing", async () => {
  const logs: string[] = [];
  const order: string[] = [];
  const exits: number[] = [];
  const shutdown = createShutdown({
    abort: () => {},
    server: { close: (cb) => cb() },
    store: { close: () => order.push("store.close") },
    exit: (code) => exits.push(code),
    log: (_l, event) => logs.push(event),
    setTimer: () => null,
    forceExitMs: 8000,
    drain: async () => {
      throw new Error("x");
    },
  });
  await shutdown("SIGTERM");
  assert.deepEqual(order, ["store.close"]);
  assert.deepEqual(exits, [0]);
  assert.ok(logs.includes("docs.shutdown.drain_failed"));
});
