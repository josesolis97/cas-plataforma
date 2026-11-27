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
  if (file !== "server.ts") {
    // A quoted key, or a value that is not a string literal, would hide the method from the literal scan above.
    for (const m of src.matchAll(/["'`]method["'`]\s*:/g)) out.push(`${file}: quoted method key ${m[0]}`);
    for (const m of src.matchAll(/(?<![\w.])method\s*:\s*(?!["'`])(\S+)/g)) out.push(`${file}: non-literal method ${m[1]}`);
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
  assert.equal(violations("traccar.ts", `send(u, { "method": "GET" })`).length, 1);
  assert.equal(violations("a.ts", `send(u, { 'method' : m })`).length, 1);
  assert.equal(violations("a.ts", `send(u, { method: verb })`).length, 1);
  assert.equal(violations("a.ts", `send(u, { method:\n verb() })`).length, 1);
  assert.deepEqual(violations("a.ts", `send(u, { method: "GET" })`), []);
  assert.deepEqual(violations("server.ts", `{ method: verb, "method": 1 }`), []);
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

test("static: alert-reader.ts sends only through the GET-only wrapper and reaches only /api/devices and /api/positions", () => {
  const src = readFileSync(join(SRC, "alert-reader.ts"), "utf8");
  assert.match(src, /getOnly\(deps\.fetch\)/);
  assert.doesNotMatch(src, /deps\.fetch\s*\(/);
  assert.doesNotMatch(src, /node:https?/);
  // Every request goes through get("<path>", ...) and every path literal is one of the two allowed routes.
  assert.deepEqual([...new Set([...src.matchAll(/\bget\(\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]))].sort(), ["/api/devices", "/api/positions"]);
  assert.deepEqual([...new Set([...src.matchAll(/["'`](\/api\/[^"'`?]*)/g)].map((m) => m[1]))].sort(), ["/api/devices", "/api/positions"]);
  assert.deepEqual([...src.matchAll(/method\s*:\s*["'`]([A-Za-z]+)["'`]/g)].map((m) => m[1]), ["GET"]);
  // deps.fetch is referenced exactly once: as the argument of getOnly. No other path to a raw fetch.
  assert.equal([...src.matchAll(/\bdeps\.fetch\b/g)].length, 1);
  assert.doesNotMatch(src, /\bglobalThis\b|\beval\b|\bFunction\s*\(|\bimport\s*\(|\brequire\s*\(/);
  // W2: every get( call has a literal first argument and there are exactly three of them (devices, positions by id, positions by range).
  const calls = [...src.matchAll(/(?<![\w.])get\(/g)];
  assert.equal(calls.length, 4, "one declaration plus three call sites");
  assert.equal([...src.matchAll(/(?<![\w.])get\(\s*["'`]\/api\/[a-z]+["'`]/g)].length, 3);
  assert.match(src, /async function get\(path: string,/);
});

// Mail transports live behind mailer.ts only. The check is source-wide so it holds before mailer.ts exists and after.
const MAIL_MODULES = /["'`](?:nodemailer|(?:node:)?(?:net|tls))["'`]/;
const MAIL_USE = new RegExp(`(?:from\\s*|require\\s*\\(\\s*|import\\s*\\(\\s*|import\\s+)${MAIL_MODULES.source}`, "g");

export function mailImports(file: string, src: string): string[] {
  return file === "mailer.ts" ? [] : [...src.matchAll(MAIL_USE)].map((m) => `${file}: imports ${m[0].trim()}`);
}

test("static: only mailer.ts may import nodemailer, node:net or node:tls", () => {
  for (const f of files) assert.deepEqual(mailImports(f, readFileSync(join(SRC, f), "utf8")), [], f);
});

test("static: the mail-import scanner flags the things it is meant to flag and exempts only mailer.ts", () => {
  assert.equal(mailImports("a.ts", `import nodemailer from "nodemailer";`).length, 1);
  assert.equal(mailImports("a.ts", `import { createTransport } from 'nodemailer'`).length, 1);
  assert.equal(mailImports("a.ts", `import net from "node:net";`).length, 1);
  assert.equal(mailImports("a.ts", `import tls from "tls"; const n = require("net");`).length, 2);
  assert.equal(mailImports("a.ts", `await import("node:tls")`).length, 1);
  assert.deepEqual(mailImports("a.ts", `import { x } from "./netting"; import y from "node:crypto";`), []);
  assert.deepEqual(mailImports("mailer.ts", `import nodemailer from "nodemailer"; import net from "node:net";`), []);
});

test("static: mailer.ts is the one module that imports nodemailer, once, and it opens no raw socket itself", () => {
  const importers = files.filter((f) => /(?:from\s*|require\s*\(\s*|import\s+)["'`]nodemailer["'`]/.test(readFileSync(join(SRC, f), "utf8")));
  assert.deepEqual(importers, ["mailer.ts"]);
  const mailer = readFileSync(join(SRC, "mailer.ts"), "utf8");
  assert.equal([...mailer.matchAll(/^import\s+nodemailer\s+from\s+["']nodemailer["'];?$/gm)].length, 1);
  // The transport is nodemailer's: no hand-rolled client over net/tls inside the mailer either.
  assert.doesNotMatch(mailer, /["'`](?:node:)?(?:net|tls)["'`]/);
  // Only the alert mailer creates transports.
  assert.deepEqual(files.filter((f) => /\bcreateTransport\s*\(/.test(readFileSync(join(SRC, f), "utf8"))), ["mailer.ts"]);
});
