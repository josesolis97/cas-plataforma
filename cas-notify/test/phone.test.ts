import { test } from "node:test";
import assert from "node:assert/strict";
import { digitsOnly, toWhatsAppNumber } from "../src/phone";

test("digitsOnly strips every non digit", () => {
  assert.equal(digitsOnly("+54 9 (11) 1234-5678"), "5491112345678");
  assert.equal(digitsOnly(""), "");
});

test("toWhatsAppNumber strips the 9 after 54 for Argentine mobiles", () => {
  assert.equal(toWhatsAppNumber("+5491112345678", true), "541112345678");
});

test("toWhatsAppNumber keeps the 9 when the flag is off", () => {
  assert.equal(toWhatsAppNumber("+5491112345678", false), "5491112345678");
});

test("toWhatsAppNumber leaves non Argentine numbers alone", () => {
  assert.equal(toWhatsAppNumber("+14155550123", true), "14155550123");
  assert.equal(toWhatsAppNumber("+56912345678", true), "56912345678");
});

test("toWhatsAppNumber leaves Argentine numbers without the 9 alone", () => {
  assert.equal(toWhatsAppNumber("541112345678", true), "541112345678");
});
