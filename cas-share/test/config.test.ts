import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config";

test("defaults", () => {
  const c = loadConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.publicUrl, "https://gps.castecnologia.com.ar");
});

test("trims trailing slashes and whitespace", () => {
  const c = loadConfig({ PUBLIC_URL: " https://a.b/// ", TRACCAR_URL: "http://t:1/" });
  assert.equal(c.publicUrl, "https://a.b");
  assert.equal(c.traccarUrl, "http://t:1");
});
