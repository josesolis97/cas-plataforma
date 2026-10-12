import { test } from "node:test";
import assert from "node:assert/strict";
import { computeOptedInPhones, OptInCache, loadOptedInPhones } from "../src/optin";

test("computeOptedInPhones keeps only users with a whatsapp notification", () => {
  const users = [
    { id: 1, phone: "+5491112345678" },
    { id: 2, phone: "+5491100000000" },
    { id: 3, phone: "" },
    { id: 4 },
  ];
  const notifications = new Map<number, Array<{ attributes?: Record<string, unknown> }>>([
    [1, [{ attributes: { channel: "whatsapp" } }]],
    [2, [{ attributes: { channel: "sms" } }, { attributes: {} }, {}]],
    [3, [{ attributes: { channel: "whatsapp" } }]],
  ]);
  const set = computeOptedInPhones(users, notifications);
  assert.deepEqual([...set], ["5491112345678"]);
});

test("loadOptedInPhones queries users then notifications with basic auth", async () => {
  const calls: Array<{ url: string; auth: string | null }> = [];
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url.endsWith("/api/users")) {
      return Response.json([{ id: 7, phone: "+54 9 11 1234-5678" }, { id: 8 }]);
    }
    if (url.endsWith("/api/notifications?userId=7")) {
      return Response.json([{ attributes: { channel: "whatsapp" } }]);
    }
    return new Response("nope", { status: 404 });
  };
  const set = await loadOptedInPhones(
    { url: "http://traccar:8082/", user: "admin", password: "pw" },
    fetchMock,
  );
  assert.deepEqual([...set], ["5491112345678"]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.auth, "Basic " + Buffer.from("admin:pw").toString("base64"));
});

test("loadOptedInPhones throws when Traccar answers with an error", async () => {
  const fetchMock: typeof fetch = async () => new Response("x", { status: 500 });
  await assert.rejects(
    loadOptedInPhones({ url: "http://t", user: "a", password: "b" }, fetchMock),
  );
});

test("OptInCache caches within the TTL and refreshes after it", async () => {
  let now = 1_000_000;
  let loads = 0;
  const cache = new OptInCache(
    async () => {
      loads += 1;
      return new Set(["5491112345678"]);
    },
    60_000,
    () => now,
  );
  assert.equal(await cache.isEnabled("+54 9 11 1234 5678"), true);
  assert.equal(await cache.isEnabled("+5491100000000"), false);
  assert.equal(loads, 1);
  now += 61_000;
  await cache.isEnabled("+5491112345678");
  assert.equal(loads, 2);
});

test("OptInCache dedupes concurrent refreshes and reports its age", async () => {
  let now = 5_000;
  let loads = 0;
  const cache = new OptInCache(async () => (loads++, new Set<string>()), 60_000, () => now);
  assert.equal(cache.ageSeconds(), null);
  await Promise.all([cache.isEnabled("1"), cache.isEnabled("2")]);
  assert.equal(loads, 1);
  now += 12_500;
  assert.equal(cache.ageSeconds(), 12);
});

test("OptInCache propagates loader failures and retries next time", async () => {
  let fail = true;
  const cache = new OptInCache(
    async () => {
      if (fail) throw new Error("down");
      return new Set(["1"]);
    },
    60_000,
    () => 0,
  );
  await assert.rejects(cache.isEnabled("1"));
  fail = false;
  assert.equal(await cache.isEnabled("1"), true);
});
