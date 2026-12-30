import assert from "node:assert/strict";
import { test } from "node:test";
import { capabilities, parseOrder, progress, toCommand, type Order } from "../src/camera";

const NOW = 1_798_630_634_000;
const S = NOW / 1000;
const caps = capabilities({});
const video: Order = { kind: "video", cameras: ["rear"], from: S - 120, duration: 5 };
const photo: Order = { kind: "photo", cameras: ["rear"], from: null, duration: null };
const result = (text: string, at = NOW + 3000) => ({ type: "commandResult", time: at, attributes: { result: text } });
const media = (kind: string, at = NOW + 60_000) => ({ type: "media", time: at, attributes: { media: kind, file: "x" } });

test("capabilities: defaults and overrides", () => {
  assert.deepEqual(caps, { photo: ["front", "rear"], video: ["front", "rear"] });
  assert.deepEqual(capabilities({ "camera.video": "rear, front", "camera.photo": "none" }), { photo: [], video: ["front", "rear"] });
});

test("orders become the documented commands", () => {
  const cmd = (body: unknown) => toCommand(parseOrder(body, caps, NOW) as Order);
  assert.equal(cmd({ kind: "photo", cameras: ["front"] }), "camreq:1,1");
  assert.equal(cmd({ kind: "photo", cameras: ["rear"] }), "camreq:1,2");
  assert.equal(cmd({ kind: "photo", cameras: ["rear", "front"] }), "camreq:1,3");
  assert.equal(cmd({ kind: "video", cameras: ["rear"], from: S - 120, duration: 5 }), `camreq:0,2,${S - 120},5`);
  assert.equal(cmd({ kind: "video", cameras: ["front"], from: S - 120, duration: 5 }), `camreq:0,1,${S - 120},5`);
});

test("orders outside the rules are refused", () => {
  const v = { kind: "video", cameras: ["rear"], from: S - 120, duration: 5 };
  assert.equal(parseOrder({ ...v, cameras: ["front"] }, capabilities({ "camera.video": "rear" }), NOW), "camera_not_available");
  const cases: [unknown, string][] = [
    [null, "invalid_body"],
    [{ kind: "reboot", cameras: ["rear"] }, "invalid_body"],
    [{ kind: "photo", cameras: [] }, "invalid_camera"],
    [{ kind: "photo", cameras: ["1;setdigout 1"] }, "invalid_camera"],
    [{ ...v, duration: 31 }, "invalid_duration"],
    [{ ...v, duration: "5,evil" }, "invalid_duration"],
    [{ ...v, from: "1" }, "invalid_time"],
    [{ ...v, from: S - 5 }, "too_recent"],
    [{ ...v, from: S - 41 * 3600 }, "too_old"],
  ];
  for (const [body, code] of cases) assert.equal(parseOrder(body, caps, NOW), code);
});

test("progress reads the real answers of the unit", () => {
  const p = (o: Order, ...e: Parameters<typeof progress>[2]) => progress(o, NOW, e, NOW + 90_000);
  assert.deepEqual(p(video), { state: "waiting", failure: null });
  const ok = result("Video request from source 2 for 5 seconds since 2026-12-30 08:34:36. Preparing to send file from timestamp 1798630476.");
  assert.equal(p(video, ok).state, "sending");
  assert.equal(p(video, ok, media("video")).state, "done");
  assert.equal(p(video, ok, media("image")).state, "sending");
  assert.equal(p(video, result("Video request from source 2 for 5 seconds since X. Another footage upload is already in progress")).failure, "busy");
  assert.equal(p(video, result("Video request from source 2 for 5 seconds since X. Error: requested file does not exist.")).failure, "no_footage");
  assert.equal(p(video, result("Error: Front Camera TF card problem: 1.")).failure, "no_card");
  assert.equal(p(photo, result("Error: Ignition not detected!")).failure, "ignition_off");
});

test("progress ignores what is not about this request", () => {
  const p = (o: Order, ...e: Parameters<typeof progress>[2]) => progress(o, NOW, e, NOW + 90_000).state;
  assert.equal(p(video, media("video", NOW - 1)), "waiting");
  assert.equal(p(photo, result("Video request from source 2 for 5 seconds since X. Error: requested file does not exist.")), "waiting");
  assert.equal(p(photo, result("Error: param ID not found")), "waiting");
});

test("both cameras need two photos, and silence ends in timeout", () => {
  const both: Order = { ...photo, cameras: ["front", "rear"] };
  assert.equal(progress(both, NOW, [media("image")], NOW + 90_000).state, "waiting");
  assert.equal(progress(both, NOW, [media("image"), media("image")], NOW + 90_000).state, "done");
  assert.equal(progress(photo, NOW, [], NOW + 7 * 60_000).failure, "timeout");
  assert.equal(progress(video, NOW, [], NOW + 7 * 60_000).state, "waiting");
});
