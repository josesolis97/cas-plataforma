import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config";

test("defaults", () => {
  const c = loadConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.traccarUrl, "http://traccar-app:8082");
  assert.equal(c.dataDir, "/data");
  assert.equal(c.dbPath, "/data/docs.db");
  assert.equal(c.tz, "America/Argentina/Buenos_Aires");
  assert.equal(c.publicUrl, "https://gps.castecnologia.com.ar");
});

test("overrides, trailing slashes trimmed", () => {
  const c = loadConfig({ PORT: "8080", TRACCAR_URL: "http://t:1/", DOCS_PUBLIC_URL: "https://x.test/", DOCS_DATA_DIR: "/tmp/d" });
  assert.equal(c.port, 8080);
  assert.equal(c.traccarUrl, "http://t:1");
  assert.equal(c.publicUrl, "https://x.test");
  assert.equal(c.dbPath, "/tmp/d/docs.db");
});

test("strict numbers fall back, bad url or zone throws", () => {
  assert.equal(loadConfig({ PORT: "8080abc" }).port, 3000);
  assert.equal(loadConfig({ PORT: "1e3" }).port, 3000);
  assert.throws(() => loadConfig({ TRACCAR_URL: "nope" }), /TRACCAR_URL/);
  assert.throws(() => loadConfig({ TRACCAR_URL: "ftp://x" }), /http/);
  assert.throws(() => loadConfig({ DOCS_TZ: "Mars/Base" }), /DOCS_TZ/);
});

test("the generic TZ variable is ignored", () => {
  assert.equal(loadConfig({ TZ: "UTC" }).tz, "America/Argentina/Buenos_Aires");
});

test("stop minimum dwell defaults to 2 minutes, is overridable and strict", () => {
  assert.equal(loadConfig({}).stopMinDwellMs, 120_000);
  assert.equal(loadConfig({ DOCS_STOP_MIN_DWELL_MS: "300000" }).stopMinDwellMs, 300_000);
  assert.equal(loadConfig({ DOCS_STOP_MIN_DWELL_MS: "5m" }).stopMinDwellMs, 120_000);
});
