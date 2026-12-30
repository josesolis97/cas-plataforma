import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { UnitEvent } from "../src/camera";
import { createApp } from "../src/server";
import { createUnitGateway, UpstreamError, type UnitGateway, type UserTraccar } from "../src/traccar";

const ORIGIN = "https://gps.example.com";
const PHOTO = { kind: "photo", cameras: ["rear"] };

async function start(over: { gateway?: Partial<UnitGateway> | null; user?: Partial<UserTraccar> } = {}) {
  const sent: string[] = [];
  const events: UnitEvent[] = [];
  const clock = { now: Date.now() };
  const app = createApp({
    user: {
      session: async (c) => (c ? { id: 7, name: "Ana", temporary: c.includes("temp") } : null),
      canSeeDevice: async (_c, id) => id !== 99,
      ...over.user,
    },
    gateway:
      over.gateway === null
        ? null
        : { attributes: async (id) => (id === 5 ? null : {}), send: async (_id, c) => (sent.push(c), "sent"), events: async () => events, ...over.gateway },
    deviceIds: new Set([1, 5]),
    publicUrl: ORIGIN,
    log: () => {},
    now: () => clock.now,
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/camera-api`;
  const get = (path: string, cookie = "JSESSIONID=a") => fetch(base + path, { headers: cookie ? { cookie } : {} });
  const post = (id: number, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/units/${id}/requests`, {
      method: "POST",
      headers: { cookie: "JSESSIONID=a", origin: ORIGIN, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  return { sent, events, clock, get, post, stop: () => new Promise((r) => (app.close(r), app.closeAllConnections())) };
}

test("a user who can see the unit gets a photo", async () => {
  const s = await start();
  assert.equal((await s.post(1, PHOTO)).status, 202);
  assert.deepEqual(s.sent, ["camreq:1,2"]);
  assert.equal((await s.post(1, PHOTO)).status, 409);
  s.events.push({ type: "media", time: s.clock.now + 20_000, attributes: { media: "image" } });
  s.clock.now += 30_000;
  const body = (await (await s.get("/units/1")).json()) as { request: { state: string; userName: string } };
  assert.equal(body.request.state, "done");
  assert.equal(body.request.userName, "Ana");
  assert.equal((await s.post(1, PHOTO)).status, 202);
  await s.stop();
});

test("nobody else can send anything", async () => {
  const s = await start();
  assert.equal((await s.get("/units/1", "")).status, 401);
  assert.equal((await s.post(99, PHOTO)).status, 403);
  assert.equal((await s.post(1, PHOTO, { cookie: "JSESSIONID=temp" })).status, 403);
  assert.equal((await s.post(1, PHOTO, { origin: "https://evil.example" })).status, 403);
  assert.equal((await s.post(1, PHOTO, { "content-type": "text/plain" })).status, 415);
  assert.equal((await s.post(5, PHOTO)).status, 404);
  assert.equal((await s.post(2, PHOTO)).status, 404);
  assert.deepEqual(await (await s.get("/units/2")).json(), { photo: [], video: [], request: null });
  assert.equal((await s.post(1, { kind: "photo", cameras: ["rear"], pad: "x".repeat(5000) })).status, 413);
  assert.deepEqual(s.sent, []);
  await s.stop();
});

test("two simultaneous requests send one command", async () => {
  const s = await start();
  const codes = (await Promise.all([s.post(1, PHOTO), s.post(1, PHOTO)])).map((r) => r.status).sort();
  assert.deepEqual(codes, [202, 409]);
  assert.equal(s.sent.length, 1);
  await s.stop();
});

test("a failed send leaves the unit free to ask again", async () => {
  let mode: "offline" | "down" = "offline";
  const s = await start({ gateway: { send: async () => { if (mode === "down") throw new UpstreamError("x"); return "offline"; } } });
  const first = await s.post(1, PHOTO);
  assert.equal(first.status, 409);
  assert.deepEqual(await first.json(), { error: "unit_offline" });
  mode = "down";
  assert.equal((await s.post(1, PHOTO)).status, 503);
  await s.stop();
});

test("without a token no unit offers a camera", async () => {
  const s = await start({ gateway: null });
  assert.deepEqual(await (await s.get("/units/1")).json(), { photo: [], video: [], request: null });
  assert.equal((await s.post(1, PHOTO)).status, 404);
  await s.stop();
});

test("the gateway sends without queueing and tells a missing unit from a bad token", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  let reply = new Response("{}", { status: 200 });
  const g = createUnitGateway((async (url: string, init: RequestInit) => (calls.push({ url, init }), reply)) as unknown as typeof fetch, "http://t", "tok");
  assert.equal(await g.send(1, "camreq:1,1"), "sent");
  assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { deviceId: 1, type: "custom", attributes: { data: "camreq:1,1", noQueue: true } });
  reply = new Response("Failed to send command - RuntimeException (CommandsManager:126)", { status: 400 });
  assert.equal(await g.send(1, "camreq:1,1"), "offline");
  reply = new Response("Device access denied - SecurityException", { status: 400 });
  await assert.rejects(g.send(1, "camreq:1,1"), UpstreamError);
  reply = new Response("Device access denied - SecurityException", { status: 400 });
  assert.equal(await g.attributes(1), null);
  reply = new Response("", { status: 401 });
  await assert.rejects(g.attributes(1), UpstreamError);
});
