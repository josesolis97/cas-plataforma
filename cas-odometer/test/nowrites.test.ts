import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTraccarReader } from "../src/traccar";

// Hard constraint: cas-odometer never writes to Traccar. Every outbound call must be a GET.

// Walk up from the compiled test location (.test-build/test) or the source one (test) to the package root.
function findSrc(): string {
  for (let dir = __dirname; dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json")) && existsSync(join(dir, "src", "traccar.ts"))) return join(dir, "src");
  }
  throw new Error("cannot locate cas-odometer/src");
}

const SRC = findSrc();
const files = readdirSync(SRC).filter((f) => f.endsWith(".ts"));

const HTTP_MODULES = /["'`](?:node:)?(?:https?|undici|axios|node-fetch)["'`]/;
const MODULE_USE = new RegExp(`(?:from\\s*|require\\s*\\(\\s*|import\\s*\\(\\s*|import\\s+)${HTTP_MODULES.source}`);

/**
 * Violations of the no-writes policy in one source file. server.ts (our OWN inbound HTTP routes, added later) is
 * the only module allowed to import `node:http`; it is still barred from any outbound call or other client library.
 */
export function violations(file: string, src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/method\s*:\s*["'`]([A-Za-z]+)["'`]/g)) {
    if (m[1] !== "GET" && file !== "server.ts") out.push(`${file}: method ${m[1]}`);
  }
  for (const m of src.matchAll(new RegExp(MODULE_USE.source, "g"))) {
    const isNodeHttp = /["'`]node:http["'`]/.test(m[0]);
    if (!(file === "server.ts" && isNodeHttp)) out.push(`${file}: imports ${m[0].trim()}`);
  }
  if (file !== "traccar.ts" && /(?<![\w.])fetch\s*\(|globalThis\s*\.\s*fetch\s*\(/.test(src)) out.push(`${file}: calls fetch()`);
  return out;
}

test("static: no module issues non-GET methods, imports an HTTP client or calls fetch outside traccar.ts", () => {
  assert.ok(files.includes("traccar.ts"));
  for (const f of files) assert.deepEqual(violations(f, readFileSync(join(SRC, f), "utf8")), [], f);
});

test("static: the scanner flags the things it is meant to flag", () => {
  assert.ok(violations("a.ts", `fetch(url, { method: "POST" })`).length >= 2);
  assert.ok(violations("a.ts", `import https from "node:https";`).length === 1);
  assert.ok(violations("a.ts", `import x from "undici"; const y = require("axios");`).length === 2);
  assert.ok(violations("a.ts", `await import("node-fetch")`).length === 1);
  assert.ok(violations("a.ts", `globalThis.fetch(u)`).length === 1);
  assert.deepEqual(violations("traccar.ts", `fetch(u, { method: "GET" })`), []);
  assert.deepEqual(violations("server.ts", `import http from "node:http"; res.method = { method: "POST" }`), []);
  assert.equal(violations("server.ts", `import axios from "axios"`).length, 1);
  assert.equal(violations("server.ts", `fetch(u)`).length, 1);
});

test("static: the reader interface exposes only the known read methods", () => {
  const src = readFileSync(join(SRC, "traccar.ts"), "utf8");
  const body = /export interface TraccarReader \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? "";
  const members = [...body.matchAll(/^\s{2}(\w+)\(/gm)].map((m) => m[1]);
  assert.deepEqual(members, ["listDevices", "summary", "summaryFor", "latestPosition", "devicesWithGroup", "groups", "route"]);
});

test("runtime: every request the reader makes is a GET with the Bearer token", async () => {
  const calls: { url: string; method: string | undefined; auth: string | undefined }[] = [];
  const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, auth: (init?.headers as Record<string, string>)?.authorization });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const t = createTraccarReader({ fetch: fakeFetch, traccarUrl: "http://traccar.test", token: "tok" });
  await t.listDevices();
  await t.summary([1, 2], new Date("2026-03-10T03:00:00Z"), new Date("2026-03-11T03:00:00Z"));
  await t.latestPosition(1);
  await t.devicesWithGroup();
  await t.groups();
  await t.route(1, new Date("2026-03-10T03:00:00Z"), new Date("2026-03-11T03:00:00Z"));
  assert.equal(calls.length, 6);
  for (const c of calls) {
    assert.equal(c.method, "GET");
    assert.equal(c.auth, "Bearer tok");
  }
});

test("static: session.ts, which forwards the user's cookie, can only send through the GET-only wrapper", () => {
  const src = readFileSync(join(SRC, "session.ts"), "utf8");
  assert.match(src, /getOnly\(deps\.fetch\)/);
  // The raw injected fetch must never be called directly: every request goes through `send`.
  assert.doesNotMatch(src, /deps\.fetch\s*\(/);
});
