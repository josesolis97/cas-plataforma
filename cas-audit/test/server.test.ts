import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server";
import { loadConfig } from "../src/config";
import { UpstreamError, type TraccarSession } from "../src/session";
import { VisitStore } from "../src/store";

const config = loadConfig({});
const admin: TraccarSession = { id: 1, email: "admin@x.y", name: "Admin", administrator: true };
const user: TraccarSession = { id: 2, email: "user@x.y", name: "User", administrator: false };
const CHROME_ANDROID =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

async function withServer(
  sessionFor: (cookie: string | undefined) => Promise<TraccarSession | null>,
  fn: (base: string, store: VisitStore) => Promise<void>,
) {
  const store = new VisitStore(":memory:");
  const server = createApp({ config, store, resolveSession: sessionFor, log: () => {} });
  await new Promise<void>((r) => server.listen(0, r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, store);
  } finally {
    server.close();
    store.close();
  }
}

const bySession = async (c: string | undefined) => (c === "admin" ? admin : c === "user" ? user : null);
const post = (base: string, cookie: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + "/audit/visit", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { ...(cookie ? { cookie } : {}), "user-agent": CHROME_ANDROID, ...headers },
  });

test("health needs no session", async () => {
  await withServer(bySession, async (base) => {
    assert.equal((await fetch(base + "/audit/health")).status, 200);
  });
});

test("POST /audit/visit rejects callers without a Traccar session", async () => {
  await withServer(bySession, async (base, store) => {
    assert.equal((await post(base, undefined, { kind: "open" })).status, 401);
    assert.equal((await post(base, "bogus", { kind: "open" })).status, 401);
    assert.equal(store.list({ limit: 10 }).length, 0);
  });
});

test("POST /audit/visit stores a parsed visit with IP, country and device", async () => {
  await withServer(bySession, async (base, store) => {
    const res = await post(
      base, "user",
      { kind: "login", standalone: true, screen: "412x915", language: "es-AR", timezone: "America/Argentina/Buenos_Aires",
        uaData: { mobile: true, platform: "Android", platformVersion: "14.0.0", model: "Pixel 8" } },
      { "x-forwarded-for": "200.89.138.27, 162.158.195.230", "cf-ipcountry": "AR" },
    );
    assert.equal(res.status, 202);
    const [v] = store.list({ limit: 10 });
    assert.ok(v);
    assert.deepEqual(
      [v.userId, v.email, v.kind, v.ip, v.country, v.deviceType, v.os, v.osVersion, v.model, v.browser, v.standalone, v.screen],
      [2, "user@x.y", "login", "200.89.138.27", "AR", "mobile", "Android", "14", "Pixel 8", "Chrome", true, "412x915"],
    );
  });
});

test("POST /audit/visit dedupes repeated opens and validates input", async () => {
  await withServer(bySession, async (base, store) => {
    assert.equal(((await (await post(base, "user", { kind: "open" })).json()) as { stored: boolean }).stored, true);
    assert.equal(((await (await post(base, "user", { kind: "open" })).json()) as { stored: boolean }).stored, false);
    assert.equal(store.list({ limit: 10 }).length, 1);
    assert.equal((await post(base, "user", { kind: "nope" })).status, 400);
    const bad = await fetch(base + "/audit/visit", { method: "POST", body: "{", headers: { cookie: "user" } });
    assert.equal(bad.status, 400);
    const big = await post(base, "user", { kind: "open", pad: "x".repeat(20_000) });
    assert.equal(big.status, 413);
  });
});

test("GET /audit/visits: 401 anonymous, 403 non-admin, 200 admin", async () => {
  await withServer(bySession, async (base) => {
    assert.equal((await fetch(base + "/audit/visits")).status, 401);
    assert.equal((await fetch(base + "/audit/visits", { headers: { cookie: "user" } })).status, 403);
    const ok = await fetch(base + "/audit/visits", { headers: { cookie: "admin" } });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), []);
  });
});

test("GET /audit/visits filters by userId and date, rejects bad params", async () => {
  await withServer(bySession, async (base) => {
    await post(base, "user", { kind: "open" });
    await post(base, "admin", { kind: "open" });
    const get = (qs: string) => fetch(base + "/audit/visits" + qs, { headers: { cookie: "admin" } });
    assert.equal(((await (await get("")).json()) as unknown[]).length, 2);
    assert.equal(((await (await get("?userId=2")).json()) as unknown[]).length, 1);
    assert.equal(((await (await get("?from=2999-01-01T00:00:00Z")).json()) as unknown[]).length, 0);
    assert.equal((await get("?from=garbage")).status, 400);
    assert.equal((await get("?userId=abc")).status, 400);
  });
});

test("Traccar being down yields 502, not a pass", async () => {
  await withServer(async () => { throw new UpstreamError("down"); }, async (base) => {
    assert.equal((await fetch(base + "/audit/visits", { headers: { cookie: "admin" } })).status, 502);
  });
});
