import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, publicConfig } from "../src/config";

test("defaults", () => {
  const c = loadConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.traccarUrl, "http://traccar-app:8082");
  assert.equal(c.dataDir, "/data");
  assert.equal(c.dbPath, "/data/wait.db");
  assert.equal(c.tz, "America/Argentina/Buenos_Aires");
  assert.equal(c.publicUrl, "https://gps.castecnologia.com.ar");
  assert.equal(c.pollMs, 30_000);
  assert.equal(c.gapFactor, 3);
  assert.equal(c.token, "");
  assert.equal(c.fcm, null);
});

test("overrides, trailing slashes trimmed", () => {
  const c = loadConfig({
    PORT: "8080",
    TRACCAR_URL: "http://t:1/",
    WAIT_PUBLIC_URL: "https://x.test/",
    WAIT_DATA_DIR: "/tmp/d",
    WAIT_POLL_MS: "10000",
    WAIT_GAP_FACTOR: "5",
    WAIT_TRACCAR_TIMEOUT_MS: "2000",
    WAIT_TRACCAR_TOKEN: "  abc  ",
  });
  assert.equal(c.port, 8080);
  assert.equal(c.traccarUrl, "http://t:1");
  assert.equal(c.publicUrl, "https://x.test");
  assert.equal(c.dbPath, "/tmp/d/wait.db");
  assert.equal(c.pollMs, 10_000);
  assert.equal(c.gapFactor, 5);
  assert.equal(c.traccarTimeoutMs, 2000);
  assert.equal(c.token, "abc");
});

test("strict numbers fall back, bad url or zone throws", () => {
  assert.equal(loadConfig({ PORT: "8080abc" }).port, 3000);
  assert.equal(loadConfig({ WAIT_POLL_MS: "1e3" }).pollMs, 30_000);
  assert.equal(loadConfig({ WAIT_POLL_MS: "0" }).pollMs, 30_000);
  assert.equal(loadConfig({ WAIT_GAP_FACTOR: "-2" }).gapFactor, 3);
  assert.throws(() => loadConfig({ TRACCAR_URL: "nope" }), /TRACCAR_URL/);
  assert.throws(() => loadConfig({ TRACCAR_URL: "ftp://x" }), /http/);
  assert.throws(() => loadConfig({ WAIT_TZ: "Mars/Base" }), /WAIT_TZ/);
});

test("the generic TZ variable is ignored", () => {
  assert.equal(loadConfig({ TZ: "UTC" }).tz, "America/Argentina/Buenos_Aires");
  assert.equal(loadConfig({ WAIT_TZ: "UTC" }).tz, "UTC");
});

test("FCM settings are all-or-nothing, and the private key keeps its newlines", () => {
  assert.equal(loadConfig({ WAIT_FCM_PROJECT_ID: "p", WAIT_FCM_CLIENT_EMAIL: "e@x" }).fcm, null);
  const c = loadConfig({ WAIT_FCM_PROJECT_ID: "p", WAIT_FCM_CLIENT_EMAIL: "e@x", WAIT_FCM_PRIVATE_KEY: "-----BEGIN-----\\nabc\\n-----END-----" });
  assert.deepEqual(c.fcm, { projectId: "p", clientEmail: "e@x", privateKey: "-----BEGIN-----\nabc\n-----END-----" });
});

test("publicConfig never carries the token or the FCM key", () => {
  const c = loadConfig({
    WAIT_TRACCAR_TOKEN: "SECRET-TOKEN",
    WAIT_FCM_PROJECT_ID: "p",
    WAIT_FCM_CLIENT_EMAIL: "e@x",
    WAIT_FCM_PRIVATE_KEY: "SECRET-KEY",
  });
  const text = JSON.stringify(publicConfig(c));
  assert.doesNotMatch(text, /SECRET/);
  assert.equal(publicConfig(c).detector, "enabled");
  assert.equal(publicConfig(loadConfig({})).detector, "disabled");
  assert.equal(publicConfig(c).push, "configured");
});

test("publicConfig strips credentials from the Traccar URL", () => {
  const c = loadConfig({ TRACCAR_URL: "http://svc:s3cret@traccar.test:8082/" });
  const text = JSON.stringify(publicConfig(c));
  assert.doesNotMatch(text, /s3cret|svc/);
  assert.equal(publicConfig(c).traccarUrl, "http://traccar.test:8082");
});
