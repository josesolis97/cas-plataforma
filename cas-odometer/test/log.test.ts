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
