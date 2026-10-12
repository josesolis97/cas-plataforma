import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server";
import { loadConfig } from "../src/config";

const config = loadConfig({ INBOUND_TOKEN: "in", FALLBACK_SMS_URL: "http://phone/", FALLBACK_SMS_AUTHORIZATION: "fb" });

async function withServer(fn: (base: string, fallbackCalls: number[]) => Promise<void>) {
  const fallbackCalls: number[] = [];
  const server = createApp(
    config,
    {
      fetch: (async () => (fallbackCalls.push(1), new Response("{}", { status: 200 }))) as typeof fetch,
      optIn: { isEnabled: async () => false },
      whatsapp: null,
      fallback: config.fallback,
      log: () => {},
    },
    { ageSeconds: () => 3 },
    () => {},
  );
  await new Promise<void>((r) => server.listen(0, r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, fallbackCalls);
  } finally {
    server.close();
  }
}

test("rejects missing or wrong Authorization with 401", async () => {
  await withServer(async (base, calls) => {
    const noAuth = await fetch(base, { method: "POST", body: "{}" });
    const bad = await fetch(base + "/sms", { method: "POST", body: "{}", headers: { authorization: "x" } });
    assert.equal(noAuth.status, 401);
    assert.equal(bad.status, 401);
    assert.equal(calls.length, 0);
  });
});

test("accepts POST on / and /sms with the right token", async () => {
  await withServer(async (base, calls) => {
    const body = JSON.stringify({ to: "+5491112345678", message: "hi" });
    for (const path of ["/", "/sms"]) {
      const res = await fetch(base + path, { method: "POST", body, headers: { authorization: "in" } });
      assert.equal(res.status, 200);
    }
    assert.equal(calls.length, 2);
  });
});

test("health reports configuration and cache age", async () => {
  await withServer(async (base) => {
    const res = await fetch(base + "/health");
    assert.deepEqual(await res.json(), {
      status: "ok",
      whatsappConfigured: false,
      fallbackConfigured: true,
      optInCacheAgeSeconds: 3,
    });
  });
});

test("loadConfig requires INBOUND_TOKEN and enables WhatsApp only when fully set", () => {
  assert.throws(() => loadConfig({}));
  assert.equal(loadConfig({ INBOUND_TOKEN: "a", WA_TOKEN: "t" }).whatsapp, null);
  const full = loadConfig({ INBOUND_TOKEN: "a", WA_TOKEN: "t", WA_PHONE_NUMBER_ID: "1", WA_TEMPLATE_NAME: "n" });
  assert.equal(full.whatsapp?.templateLang, "es_AR");
  assert.equal(full.whatsapp?.stripArgentineNine, true);
});
