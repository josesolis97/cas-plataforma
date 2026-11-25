import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getOnly } from "../src/traccar";

// Hard constraint: cas-docs never writes to Traccar. Every outbound call must be a GET.

// Walk up from the compiled test location (.test-build/test) or the source one (test) to the package root.
function findSrc(): string {
  for (let dir = __dirname; dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json")) && existsSync(join(dir, "src", "traccar.ts"))) return join(dir, "src");
  }
  throw new Error("cannot locate cas-docs/src");
}

const SRC = findSrc();
const files = readdirSync(SRC).filter((f) => f.endsWith(".ts"));

const HTTP_MODULES = /["'`](?:node:)?(?:https?|undici|axios|node-fetch)["'`]/;
const MODULE_USE = new RegExp(`(?:from\\s*|require\\s*\\(\\s*|import\\s*\\(\\s*|import\\s+)${HTTP_MODULES.source}`);

/**
 * Violations of the no-writes policy in one source file. server.ts (our OWN inbound HTTP routes, added in a later slice) is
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

test("runtime: the wrapped fetch lets GET through and refuses every other method", async () => {
  const seen: string[] = [];
  const send = getOnly((async (_u: string | URL | Request, init?: RequestInit) => {
    seen.push(init?.method ?? "GET");
    return new Response("[]");
  }) as typeof fetch);
  await send("http://traccar.test/api/devices");
  await send("http://traccar.test/api/devices", { method: "GET" });
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) assert.throws(() => send("http://traccar.test/api/devices", { method: m }), /only issues GET/);
  assert.deepEqual(seen, ["GET", "GET"]);
});

test("static: session.ts, which forwards the user's cookie, can only send through the GET-only wrapper", () => {
  const src = readFileSync(join(SRC, "session.ts"), "utf8");
  assert.match(src, /getOnly\(deps\.fetch\)/);
  // The raw injected fetch must never be called directly: every request goes through `send`.
  assert.doesNotMatch(src, /deps\.fetch\s*\(/);
  // Geofence reads (trip stops) are plain GETs through the same wrapper.
  assert.match(src, /\/api\/geofences\?all=true/);
  assert.deepEqual([...src.matchAll(/get\(\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]).sort(), ["/api/geofences?all=true", "/api/session"].sort());
});

test("static: positions.ts, which forwards the user's cookie, can only send through the GET-only wrapper", () => {
  const src = readFileSync(join(SRC, "positions.ts"), "utf8");
  assert.match(src, /getOnly\(deps\.fetch\)/);
  assert.doesNotMatch(src, /deps\.fetch\s*\(/);
  assert.doesNotMatch(src, /node:https?/);
});
