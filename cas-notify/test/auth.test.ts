import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenMatches } from "../src/auth";

test("tokenMatches accepts the exact token", () => {
  assert.equal(tokenMatches("secret", "secret"), true);
});

test("tokenMatches rejects wrong, missing or different length tokens", () => {
  assert.equal(tokenMatches("secre7", "secret"), false);
  assert.equal(tokenMatches(undefined, "secret"), false);
  assert.equal(tokenMatches("secret-and-more", "secret"), false);
  assert.equal(tokenMatches("", "secret"), false);
});

test("tokenMatches rejects everything when no token is configured", () => {
  assert.equal(tokenMatches("", ""), false);
  assert.equal(tokenMatches(undefined, ""), false);
});
