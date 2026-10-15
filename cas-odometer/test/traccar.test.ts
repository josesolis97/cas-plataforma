import { test } from "node:test";
import assert from "node:assert/strict";
import { createTraccarReader } from "../src/traccar";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const reader = (handler: (url: URL) => Response) => {
  const urls: URL[] = [];
  const fake = (async (u: string | URL) => {
    const url = new URL(String(u));
    urls.push(url);
    return handler(url);
  }) as typeof fetch;
  return { urls, t: createTraccarReader({ fetch: fake, traccarUrl: "http://traccar.test", token: "tok" }) };
};

const FROM = new Date("2026-03-10T03:00:00Z");
const TO = new Date("2026-03-11T03:00:00Z");

test("listDevices returns ids", async () => {
  const { t } = reader(() => json([{ id: 1, name: "A" }, { id: 2, name: "B" }, { name: "bad" }]));
  assert.deepEqual(await t.listDevices(), [1, 2]);
});

test("summary sends one explicit range with daily=false and converts meters to km", async () => {
  const { t, urls } = reader(() => json([{ deviceId: 1, distance: 12_345.6 }, { deviceId: 2, distance: -50 }]));
  const out = await t.summary([1, 2], FROM, TO);
  assert.equal(urls.length, 1);
  assert.equal(urls[0]!.pathname, "/api/reports/summary");
  assert.deepEqual(urls[0]!.searchParams.getAll("deviceId"), ["1", "2"]);
  assert.equal(urls[0]!.searchParams.get("daily"), "false");
  assert.equal(urls[0]!.searchParams.get("from"), FROM.toISOString());
  assert.equal(urls[0]!.searchParams.get("to"), TO.toISOString());
  assert.ok(Math.abs(out.get(1)! - 12.3456) < 1e-9);
  assert.ok(Math.abs(out.get(2)! + 0.05) < 1e-9); // clamping is the store's job
});

test("summary chunks device ids by 50", async () => {
  const ids = Array.from({ length: 120 }, (_, i) => i + 1);
  const { t, urls } = reader(() => json([]));
  await t.summary(ids, FROM, TO);
  assert.deepEqual(urls.map((u) => u.searchParams.getAll("deviceId").length), [50, 50, 20]);
});

test("summary with no devices makes no request", async () => {
  const { t, urls } = reader(() => json([]));
  assert.equal((await t.summary([], FROM, TO)).size, 0);
  assert.equal(urls.length, 0);
});

test("latestPosition maps odometer first (device) then totalDistance (gps), meters to km", async () => {
  let r = reader(() => json([{ id: 9, attributes: { odometer: 150_000, totalDistance: 1 } }]));
  assert.deepEqual(await r.t.latestPosition(1), { km: 150, source: "device", positionId: 9 });
  assert.equal(r.urls[0]!.searchParams.get("deviceId"), "1");
  r = reader(() => json([{ id: 10, attributes: { totalDistance: 2_500 } }]));
  assert.deepEqual(await r.t.latestPosition(1), { km: 2.5, source: "gps", positionId: 10 });
});

test("latestPosition is null when the device has no position or no distance", async () => {
  assert.equal(await reader(() => json([])).t.latestPosition(1), null);
  assert.equal(await reader(() => json([{ id: 1, attributes: {} }])).t.latestPosition(1), null);
});

test("non-2xx or malformed payloads throw", async () => {
  await assert.rejects(reader(() => json({}, 500)).t.listDevices());
  await assert.rejects(reader(() => json({ not: "array" })).t.listDevices());
  await assert.rejects(reader(() => json({ not: "array" })).t.summary([1], FROM, TO));
});
