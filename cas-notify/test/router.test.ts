import { test } from "node:test";
import assert from "node:assert/strict";
import { handleSms, type RouterDeps } from "../src/router";

const body = JSON.stringify({ to: "+5491112345678", message: "Alerta: velocidad" });

interface Call { url: string; init?: RequestInit }

function makeDeps(opts: {
  enabled?: boolean | Error;
  waStatus?: number | "throw";
  fallbackStatus?: number | "throw";
  waConfigured?: boolean;
  fallbackConfigured?: boolean;
}): { deps: RouterDeps; calls: Call[] } {
  const calls: Call[] = [];
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    const status = url.includes("graph.facebook.com") ? opts.waStatus ?? 200 : opts.fallbackStatus ?? 200;
    if (status === "throw") throw new Error("network");
    return new Response("{}", { status });
  };
  const deps: RouterDeps = {
    fetch: fetchMock,
    optIn: {
      isEnabled: async () => {
        if (opts.enabled instanceof Error) throw opts.enabled;
        return opts.enabled ?? true;
      },
    },
    whatsapp:
      opts.waConfigured === false
        ? null
        : {
            token: "t", phoneNumberId: "1", apiVersion: "v23.0",
            templateName: "cas_alerta", templateLang: "es_AR", stripArgentineNine: true,
          },
    fallback:
      opts.fallbackConfigured === false ? null : { url: "http://phone:8082/", authorization: "fb-token" },
    log: () => {},
  };
  return { deps, calls };
}

test("opted-in user is sent through WhatsApp only", async () => {
  const { deps, calls } = makeDeps({});
  const res = await handleSms(body, deps);
  assert.deepEqual(res, { status: 200, via: "whatsapp" });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.url, /graph\.facebook\.com/);
});

test("user not opted in goes to SMS fallback with the original body", async () => {
  const { deps, calls } = makeDeps({ enabled: false });
  const res = await handleSms(body, deps);
  assert.deepEqual(res, { status: 200, via: "sms" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://phone:8082/");
  assert.equal(calls[0]!.init?.body, body);
  assert.equal(new Headers(calls[0]!.init?.headers).get("authorization"), "fb-token");
  assert.equal(new Headers(calls[0]!.init?.headers).get("content-type"), "application/json");
});

test("WhatsApp failure (5xx, 4xx or network) falls back to SMS", async () => {
  for (const waStatus of [500, 400, "throw"] as const) {
    const { deps, calls } = makeDeps({ waStatus });
    const res = await handleSms(body, deps);
    assert.deepEqual(res, { status: 200, via: "sms" }, String(waStatus));
    assert.equal(calls.length, 2);
  }
});

test("lookup failure falls back to SMS", async () => {
  const { deps, calls } = makeDeps({ enabled: new Error("traccar down") });
  const res = await handleSms(body, deps);
  assert.deepEqual(res, { status: 200, via: "sms" });
  assert.equal(calls.length, 1);
});

test("WhatsApp not configured falls back to SMS", async () => {
  const { deps } = makeDeps({ waConfigured: false });
  assert.deepEqual(await handleSms(body, deps), { status: 200, via: "sms" });
});

test("502 when WhatsApp and SMS both fail", async () => {
  const { deps } = makeDeps({ waStatus: 500, fallbackStatus: 500 });
  assert.deepEqual(await handleSms(body, deps), { status: 502, via: "none" });
});

test("502 when fallback throws or is not configured", async () => {
  assert.equal((await handleSms(body, makeDeps({ enabled: false, fallbackStatus: "throw" }).deps)).status, 502);
  assert.equal((await handleSms(body, makeDeps({ enabled: false, fallbackConfigured: false }).deps)).status, 502);
});

test("unparseable body is forwarded to the fallback untouched", async () => {
  const { deps, calls } = makeDeps({});
  const res = await handleSms("not json", deps);
  assert.deepEqual(res, { status: 200, via: "sms" });
  assert.equal(calls[0]!.init?.body, "not json");
});
