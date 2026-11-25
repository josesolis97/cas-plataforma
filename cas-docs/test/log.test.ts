import { test } from "node:test";
import assert from "node:assert/strict";
import { serialize } from "../src/log";

const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>;

test("Error values are serialized with name, message and cause", () => {
  const err = new Error("boom", { cause: new TypeError("inner") });
  const out = parse(serialize("error", "x", { err }));
  assert.deepEqual(out.err, { name: "Error", message: "boom", cause: { name: "TypeError", message: "inner" } });
});

test("secret-looking keys are redacted at any depth", () => {
  const out = parse(
    serialize("info", "x", { token: "abc", Authorization: "Bearer abc", nested: { db_password: "p", ok: 1 }, list: [{ secret: "s" }] }),
  );
  assert.equal(out.token, "[redacted]");
  assert.equal(out.Authorization, "[redacted]");
  assert.deepEqual(out.nested, { db_password: "[redacted]", ok: 1 });
  assert.deepEqual(out.list, [{ secret: "[redacted]" }]);
});

test("plain fields and base keys are kept", () => {
  const out = parse(serialize("warn", "evt", { n: 1 }));
  assert.equal(out.level, "warn");
  assert.equal(out.event, "evt");
  assert.equal(out.n, 1);
  assert.ok(typeof out.ts === "string");
});

test("circular structures do not throw", () => {
  const a: Record<string, unknown> = {};
  a.self = a;
  assert.doesNotThrow(() => serialize("info", "x", { a }));
});

test("Error own fields kind, path, status and code are kept", () => {
  const err = Object.assign(new Error("nope"), { kind: "auth", path: "/api/devices", status: 401 });
  const out = parse(serialize("error", "x", { err })).err as Record<string, unknown>;
  assert.equal(out.kind, "auth");
  assert.equal(out.path, "/api/devices");
  assert.equal(out.status, 401);
  const sys = Object.assign(new Error("e"), { code: "ECONNREFUSED" });
  assert.equal((parse(serialize("error", "x", { sys })).sys as Record<string, unknown>).code, "ECONNREFUSED");
});

test("Date, Map and Set values survive sanitizing", () => {
  const d = new Date("2026-03-10T03:00:00.000Z");
  const out = parse(serialize("info", "x", { d, m: new Map([["a", 1]]), s: new Set([1, 2]), nested: { d } }));
  assert.equal(out.d, "2026-03-10T03:00:00.000Z");
  assert.deepEqual(out.m, [["a", 1]]);
  assert.deepEqual(out.s, [1, 2]);
  assert.deepEqual(out.nested, { d: "2026-03-10T03:00:00.000Z" });
});

test("callers cannot overwrite ts, level or event", () => {
  const out = parse(serialize("info", "real", { ts: "fake", level: "fake", event: "fake" }));
  assert.equal(out.level, "info");
  assert.equal(out.event, "real");
  assert.notEqual(out.ts, "fake");
});

test("wider secret keys are redacted", () => {
  const out = parse(serialize("info", "x", { apiKey: "1", api_key: "2", Cookie: "3", bearer: "4", jwt: "5", credentials: "6", ok: 7 }));
  for (const k of ["apiKey", "api_key", "Cookie", "bearer", "jwt", "credentials"]) assert.equal(out[k], "[redacted]", k);
  assert.equal(out.ok, 7);
});

test("raw errors and request-like objects never print cookies or headers", () => {
  const cookie = "JSESSIONID=super-secret-session";
  const err = Object.assign(new Error("upstream failed"), { headers: { cookie }, request: { headers: { cookie } }, config: { cookie } });
  const req = { method: "GET", headers: { cookie, host: "x" } };
  const line = serialize("error", "docs.request.failed", { error: err, req });
  assert.ok(!line.includes("super-secret-session"), line);
});
