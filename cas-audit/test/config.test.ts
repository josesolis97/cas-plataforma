import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config";

test("defaults", () => {
  const c = loadConfig({});
  assert.deepEqual([c.port, c.traccarUrl, c.dbPath, c.retentionDays], [3000, "http://traccar-app:8082", "/data/audit.db", 90]);
});

test("overrides and invalid retention fall back", () => {
  assert.equal(loadConfig({ AUDIT_RETENTION_DAYS: "30", TRACCAR_URL: "http://t:1/" }).retentionDays, 30);
  assert.equal(loadConfig({ TRACCAR_URL: "http://t:1/" }).traccarUrl, "http://t:1");
  assert.equal(loadConfig({ AUDIT_RETENTION_DAYS: "-5" }).retentionDays, 90);
  assert.equal(loadConfig({ AUDIT_RETENTION_DAYS: "abc" }).retentionDays, 90);
});

test("PUBLIC_URL defaults to the production origin and loses trailing slashes", () => {
  assert.equal(loadConfig({}).publicUrl, "https://gps.castecnologia.com.ar");
  assert.equal(loadConfig({ PUBLIC_URL: "https://x.test/" }).publicUrl, "https://x.test");
});
