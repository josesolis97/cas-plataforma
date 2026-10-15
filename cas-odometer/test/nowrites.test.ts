import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTraccarReader } from "../src/traccar";

// Hard constraint: cas-odometer never writes to Traccar. Every outbound call must be a GET.

const SRC = join(__dirname, "..", "..", "src");
// server.ts declares the HTTP verbs of our OWN routes, not outbound calls.
const outbound = readdirSync(SRC).filter((f) => f.endsWith(".ts") && f !== "server.ts");

test("static: no outbound module declares a method other than GET", () => {
  assert.ok(outbound.includes("traccar.ts"));
  for (const f of outbound) {
    const src = readFileSync(join(SRC, f), "utf8");
    for (const m of src.matchAll(/method\s*:\s*["'`]([A-Za-z]+)["'`]/g)) {
      assert.equal(m[1], "GET", `${f} issues a ${m[1]} request`);
    }
  }
});

test("static: the reader interface exposes only the known read methods", () => {
  const src = readFileSync(join(SRC, "traccar.ts"), "utf8");
  const body = /export interface TraccarReader \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? "";
  const members = [...body.matchAll(/^\s{2}(\w+)\(/gm)].map((m) => m[1]);
  assert.deepEqual(members, ["listDevices", "summary", "latestPosition"]);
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
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.method, "GET");
    assert.equal(c.auth, "Bearer tok");
  }
});
