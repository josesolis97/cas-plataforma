import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { abortableSleep } from "../src/sleep";

test("a normal timeout resolves and leaves no listener on the signal", async () => {
  const ac = new AbortController();
  const p = abortableSleep(5, ac.signal);
  assert.equal(getEventListeners(ac.signal, "abort").length, 1);
  await p;
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
});

test("an abort resolves early, clears the timer and leaves no listener", async () => {
  const ac = new AbortController();
  const clear = mock.method(globalThis, "clearTimeout");
  try {
    const started = Date.now();
    const p = abortableSleep(60_000, ac.signal);
    ac.abort();
    await p;
    assert.ok(Date.now() - started < 1000);
    assert.equal(clear.mock.callCount(), 1);
    assert.equal(getEventListeners(ac.signal, "abort").length, 0);
  } finally {
    clear.mock.restore();
  }
});

test("an already aborted signal resolves immediately without arming anything", async () => {
  const ac = new AbortController();
  ac.abort();
  await abortableSleep(60_000, ac.signal);
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
});
