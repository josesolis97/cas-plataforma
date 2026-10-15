import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server";
import { OdometerStore } from "../src/store";
import { disabledScheduler } from "../src/scheduler";
import { createUserTraccar } from "../src/session";

async function withServer(store: Pick<OdometerStore, "pragma">, fn: (base: string) => Promise<void>) {
  const app = createApp({
    store: store as OdometerStore,
    scheduler: disabledScheduler("no_token", () => {}),
    user: createUserTraccar({ fetch: (async () => new Response("{}", { status: 401 })) as typeof fetch, traccarUrl: "http://traccar.test" }),
    reader: null,
    publicUrl: "https://gps.test",
    tz: "America/Argentina/Buenos_Aires",
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(app.address() as AddressInfo).port}`);
  } finally {
    await new Promise((r) => app.close(r));
  }
}

test("GET /odometer-api/health reports liveness, db and scheduler state", async () => {
  await withServer(new OdometerStore(":memory:"), async (base) => {
    const res = await fetch(`${base}/odometer-api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.status, "ok");
    assert.equal(body.db, "ok");
    assert.deepEqual(body.scheduler, {
      enabled: false,
      reason: "no_token",
      running: false,
      lastSuccessAt: null,
      lastErrorKind: null,
      lastErrorAt: null,
      nextRunAt: null,
      consecutiveFailures: 0,
      failedDates: [],
    });
  });
});

test("health answers 503 when the database check fails", async () => {
  const broken = { pragma: () => { throw new Error("db closed"); } };
  await withServer(broken, async (base) => {
    const res = await fetch(`${base}/odometer-api/health`);
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as { db: string }).db, "error");
  });
});

test("unknown routes and wrong methods are 404", async () => {
  await withServer(new OdometerStore(":memory:"), async (base) => {
    assert.equal((await fetch(`${base}/odometer-api/nope`)).status, 404);
    assert.equal((await fetch(`${base}/odometer-api/health`, { method: "POST" })).status, 404);
  });
});
