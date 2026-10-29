import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTraccarReader, getOnly } from "../src/traccar";

// Hard constraint: cas-wait never writes to Traccar. Every outbound call to Traccar must be a GET, for the service
// token client (traccar.ts) and for the cookie client (session.ts) alike.

// Walk up from the compiled test location (.test-build/test) or the source one (test) to the package root.
function findSrc(): string {
  for (let dir = __dirname; dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json")) && existsSync(join(dir, "src", "traccar.ts"))) return join(dir, "src");
  }
  throw new Error("cannot locate cas-wait/src");
}

const SRC = findSrc();
const files = readdirSync(SRC).filter((f) => f.endsWith(".ts"));

const HTTP_MODULES = /["'`](?:node:)?(?:https?|undici|axios|node-fetch)["'`]/;
const MODULE_USE = new RegExp(`(?:from\\s*|require\\s*\\(\\s*|import\\s*\\(\\s*|import\\s+)${HTTP_MODULES.source}`);

/**
 * Violations of the no-writes policy in one source file. server.ts (our OWN inbound HTTP routes) is the only module
 * allowed to import `node:http`; it is still barred from any outbound call or other client library. route modules (`ROUTE_FILES`)
 * modules only DECLARE inbound routes (`method: "PUT"` is the route's own verb); they stay barred from HTTP clients and fetch.
 */
/** Modules that only DECLARE inbound routes; add a file here deliberately. */
const ROUTE_FILES = ["geofenceRoutes.ts", "sensorRoutes.ts", "liveRoutes.ts", "reportRoutes.ts"];

export function violations(file: string, src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/method\s*:\s*["'`]([A-Za-z]+)["'`]/g)) {
    if (m[1] !== "GET" && file !== "server.ts" && !ROUTE_FILES.includes(file)) out.push(`${file}: method ${m[1]}`);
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

test("static: route modules may declare inbound verbs but still cannot fetch or import clients", () => {
  assert.deepEqual(violations("geofenceRoutes.ts", `{ method: "PUT", pattern: /x/ }`), []);
  assert.deepEqual(violations("session.ts", `{ method: "PUT", pattern: /x/ }`), ["session.ts: method PUT"]);
  assert.deepEqual(violations("otherRoutes.ts", `{ method: "PUT", pattern: /x/ }`), ["otherRoutes.ts: method PUT"]);
  assert.deepEqual(violations("sensorRoutes.ts", `{ method: "DELETE", pattern: /x/ }`), []);
  assert.equal(violations("sensorRoutes.ts", `fetch(u)`).length, 1);
  assert.equal(violations("geofenceRoutes.ts", `fetch(u)`).length, 1);
  assert.equal(violations("geofenceRoutes.ts", `import https from "node:https";`).length, 1);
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

test("static: traccar.ts and session.ts can only send through the GET-only wrapper", () => {
  for (const f of ["traccar.ts", "session.ts"]) {
    const src = readFileSync(join(SRC, f), "utf8");
    assert.match(src, /getOnly\(deps\.fetch\)/, f);
    // The raw injected fetch must never be called directly: every request goes through `send`.
    assert.doesNotMatch(src, /deps\.fetch\s*\(/, f);
  }
});

test("static: the service token is only ever placed in the Authorization header", () => {
  for (const f of files) {
    const src = readFileSync(join(SRC, f), "utf8");
    for (const [i, line] of src.split("\n").entries()) {
      if (!/\btoken\b/i.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      // Any use of the secret inside a template string/URL is a leak candidate; only the Bearer header may interpolate it.
      if (/\$\{[^}]*\btoken\b[^}]*\}/i.test(line) && !/authorization:\s*`Bearer \$\{deps\.token\}`/.test(line)) {
        assert.fail(`${f}:${i + 1} interpolates a token outside the Authorization header: ${line.trim()}`);
      }
      assert.doesNotMatch(line, /[?&]token=|access_token|searchParams[^;]*token/i, `${f}:${i + 1}`);
    }
  }
});

test("runtime: the token client sends GET only, with Bearer and no secret in any URL, across every method", async () => {
  const TOKEN = "tok-xyz";
  const seen: { url: string; method: string | undefined; auth: string | undefined }[] = [];
  const reader = createTraccarReader({
    fetch: (async (u: string | URL, init?: RequestInit) => {
      seen.push({ url: String(u), method: init?.method, auth: (init?.headers as Record<string, string>).authorization });
      return new Response("[]");
    }) as typeof fetch,
    traccarUrl: "http://traccar.test",
    token: TOKEN,
    sleep: async () => {},
  });
  await reader.listDevices();
  await reader.listGeofences();
  await reader.positions([1]);
  await reader.replay(1, new Date(0), new Date(1));
  assert.equal(seen.length, 4);
  for (const s of seen) {
    assert.equal(s.method, "GET");
    assert.equal(s.auth, `Bearer ${TOKEN}`);
    assert.ok(!s.url.includes(TOKEN));
  }
  // The reader exposes reads only.
  assert.deepEqual(Object.keys(reader).sort(), ["listDevices", "listGeofences", "positions", "replay"]);
});
