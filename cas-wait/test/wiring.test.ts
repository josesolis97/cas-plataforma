import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config";
import { buildDetector } from "../src/wiring";
import { WaitStore } from "../src/store";

const setup = (env: Record<string, string>) => {
  const logs: { level: string; event: string; fields?: Record<string, unknown> }[] = [];
  let fetched = 0;
  const detector = buildDetector({
    config: loadConfig(env),
    store: new WaitStore(":memory:"),
    fetch: (async () => {
      fetched++;
      return new Response("[]");
    }) as typeof fetch,
    log: (level, event, fields) => void logs.push({ level, event, fields }),
    signal: new AbortController().signal,
  });
  return { detector, logs, fetched: () => fetched };
};

test("without WAIT_TRACCAR_TOKEN the detector starts disabled, warns, and never calls Traccar", async () => {
  const { detector, logs, fetched } = setup({});
  detector.start();
  await detector.runOnce();
  assert.equal(detector.status().enabled, false);
  assert.match(detector.status().reason ?? "", /WAIT_TRACCAR_TOKEN/);
  assert.deepEqual(logs.map((l) => [l.level, l.event]), [["warn", "wait.detector.disabled"]]);
  assert.equal(fetched(), 0);
});

test("a malformed token also disables the detector, and the log never repeats it", () => {
  const { detector, logs } = setup({ WAIT_TRACCAR_TOKEN: "bad token\nvalue" });
  assert.equal(detector.status().enabled, false);
  assert.equal(logs[0]!.level, "warn");
  assert.ok(!JSON.stringify(logs).includes("bad token"));
});

test("a valid token builds the real detector", () => {
  const { detector, logs } = setup({ WAIT_TRACCAR_TOKEN: "good-token" });
  assert.equal(detector.status().enabled, true);
  assert.deepEqual(logs, []);
});

test("a token with non-ASCII characters disables the detector with a clear reason and is never logged", () => {
  const { detector, logs } = setup({ WAIT_TRACCAR_TOKEN: "tókén-secreto" });
  assert.equal(detector.status().enabled, false);
  assert.match(detector.status().reason ?? "", /non-ASCII/);
  assert.ok(!JSON.stringify(logs).includes("secreto"));
});
