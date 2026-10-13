import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUserAgent } from "../src/ua";

const CHROME_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const EDGE_WIN = CHROME_WIN + " Edg/126.0.2592.87";
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0";
const SAFARI_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const SAFARI_IPAD =
  "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const CHROME_ANDROID =
  "Mozilla/5.0 (Linux; Android 10; SM-G960F Build/QP1A.190711.020) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const CHROME_ANDROID_REDUCED =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const ANDROID_TABLET =
  "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const SAMSUNG =
  "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36";
const OPERA = CHROME_WIN + " OPR/111.0.0.0";
const CHROMEOS =
  "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

test("Chrome on Windows is a desktop", () => {
  assert.deepEqual(parseUserAgent(CHROME_WIN), {
    deviceType: "desktop", os: "Windows", osVersion: "10", browser: "Chrome", browserVersion: "126", model: null,
  });
});

test("Edge, Opera and Samsung win over the Chrome token", () => {
  assert.equal(parseUserAgent(EDGE_WIN).browser, "Edge");
  assert.equal(parseUserAgent(OPERA).browser, "Opera");
  const s = parseUserAgent(SAMSUNG);
  assert.equal(s.browser, "Samsung Internet");
  assert.equal(s.browserVersion, "25");
  assert.equal(s.model, "SM-S918B");
});

test("Firefox on Linux and Safari on macOS", () => {
  const f = parseUserAgent(FIREFOX_LINUX);
  assert.deepEqual([f.os, f.browser, f.browserVersion, f.deviceType], ["Linux", "Firefox", "127", "desktop"]);
  const s = parseUserAgent(SAFARI_MAC);
  assert.deepEqual([s.os, s.browser, s.browserVersion], ["macOS", "Safari", "17"]);
});

test("iPhone is mobile iOS, iPad is a tablet iPadOS", () => {
  const p = parseUserAgent(SAFARI_IPHONE);
  assert.deepEqual([p.deviceType, p.os, p.osVersion, p.model, p.browser], ["mobile", "iOS", "17.5.1", "iPhone", "Safari"]);
  const t = parseUserAgent(SAFARI_IPAD);
  assert.deepEqual([t.deviceType, t.os, t.model], ["tablet", "iPadOS", "iPad"]);
});

test("a Mac UA with a touch screen is an iPad in desktop mode", () => {
  const t = parseUserAgent(SAFARI_MAC, null, { maxTouchPoints: 5 });
  assert.deepEqual([t.deviceType, t.os], ["tablet", "iPadOS"]);
});

test("Android phone vs tablet, model from the UA, reduced-UA placeholder ignored", () => {
  const p = parseUserAgent(CHROME_ANDROID);
  assert.deepEqual([p.deviceType, p.os, p.osVersion, p.model], ["mobile", "Android", "10", "SM-G960F"]);
  assert.equal(parseUserAgent(CHROME_ANDROID_REDUCED).model, null);
  assert.equal(parseUserAgent(ANDROID_TABLET).deviceType, "tablet");
});

test("ChromeOS", () => {
  const c = parseUserAgent(CHROMEOS);
  assert.deepEqual([c.os, c.deviceType], ["ChromeOS", "desktop"]);
});

test("unknown UA", () => {
  const u = parseUserAgent("curl/8.0");
  assert.deepEqual([u.deviceType, u.os, u.browser], ["unknown", null, null]);
});

test("uaData wins: Windows 11, model and specific brand", () => {
  const r = parseUserAgent(EDGE_WIN.replace("Edg/126.0.2592.87", ""), {
    mobile: false,
    platform: "Windows",
    platformVersion: "15.0.0",
    fullVersionList: [
      { brand: "Not/A)Brand", version: "8.0.0.0" },
      { brand: "Chromium", version: "126.0.6478.62" },
      { brand: "Microsoft Edge", version: "126.0.2592.87" },
    ],
  });
  assert.deepEqual([r.os, r.osVersion, r.browser, r.browserVersion], ["Windows", "11", "Edge", "126"]);
});

test("uaData: Android model and version, mobile flag, Chromium-only falls back to the UA", () => {
  const r = parseUserAgent(CHROME_ANDROID_REDUCED, {
    mobile: true,
    platform: "Android",
    platformVersion: "14.0.0",
    model: "Pixel 8",
    brands: [{ brand: "Chromium", version: "126" }, { brand: "Not.A/Brand", version: "24" }],
  });
  assert.deepEqual([r.deviceType, r.osVersion, r.model, r.browser], ["mobile", "14", "Pixel 8", "Chrome"]);
});

test("uaData: Chrome brand name is normalised; macOS keeps minor version; Windows 10", () => {
  const mac = parseUserAgent(SAFARI_MAC.replace("Version/17.5 Safari", "Chrome/126.0.0.0 Safari"), {
    platform: "macOS",
    platformVersion: "14.5.0",
    brands: [{ brand: "Google Chrome", version: "126" }],
  });
  assert.deepEqual([mac.os, mac.osVersion, mac.browser], ["macOS", "14.5", "Chrome"]);
  assert.equal(parseUserAgent(CHROME_WIN, { platform: "Windows", platformVersion: "10.0.0" }).osVersion, "10");
});
