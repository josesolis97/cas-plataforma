import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIp } from "../src/ip";

test("CF-Connecting-IP is ignored: only the nginx-set X-Forwarded-For counts", () => {
  assert.equal(clientIp({ "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "200.89.138.27" }, "172.18.0.5"), "200.89.138.27");
  assert.equal(clientIp({ "cf-connecting-ip": "9.9.9.9" }, "172.18.0.5"), "172.18.0.5");
});

test("falls back to the first X-Forwarded-For entry, then the socket", () => {
  assert.equal(clientIp({ "x-forwarded-for": "200.89.138.27, 162.158.195.230" }, "172.18.0.5"), "200.89.138.27");
  assert.equal(clientIp({}, "172.18.0.5"), "172.18.0.5");
  assert.equal(clientIp({}, "::ffff:172.18.0.5"), "172.18.0.5");
});

test("ignores a garbage first entry and supports IPv6", () => {
  assert.equal(clientIp({ "x-forwarded-for": "not-an-ip, 1.2.3.4" }, "172.18.0.5"), "172.18.0.5");
  assert.equal(clientIp({ "x-forwarded-for": "2001:db8::1, 10.0.0.1" }, undefined), "2001:db8::1");
  assert.equal(clientIp({}, undefined), null);
});
