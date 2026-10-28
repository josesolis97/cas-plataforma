import { test } from "node:test";
import assert from "node:assert/strict";
import { createTraccarReader, getOnly, TraccarError } from "../src/traccar";

const TOKEN = "tok-SECRET-123";

type Call = { url: string; method: string | undefined; headers: Record<string, string> };

function fake(handler: (url: URL) => Response | Promise<Response>, extra: { signal?: AbortSignal; sleeps?: number[] } = {}) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, headers: init?.headers as Record<string, string> });
    return handler(new URL(String(url)));
  }) as typeof fetch;
  const reader = createTraccarReader({
    fetch: f,
    traccarUrl: "http://traccar.test",
    token: TOKEN,
    sleep: async (ms) => void extra.sleeps?.push(ms),
    signal: extra.signal,
  });
  return { calls, reader };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

test("the token is only ever an Authorization: Bearer header, never in the URL", async () => {
  const { reader, calls } = fake(() => json([]));
  await reader.listDevices();
  await reader.listGeofences();
  await reader.positions([1, 2]);
  await reader.replay(1, new Date(0), new Date(1000));
  await reader.users();
  await reader.devicesOfUser(5);
  await reader.geofencesOfUser(5);
  assert.ok(calls.length >= 7);
  for (const c of calls) {
    assert.equal(c.method, "GET");
    assert.equal(c.headers.authorization, `Bearer ${TOKEN}`);
    assert.ok(!c.url.includes(TOKEN), c.url);
    assert.ok(!c.url.toLowerCase().includes("token"), c.url);
  }
});

test("a token with whitespace or control characters is refused without echoing it", () => {
  for (const bad of ["", "a b", "a\nb", "a\u0000b"]) {
    assert.throws(
      () => createTraccarReader({ fetch, traccarUrl: "http://t", token: bad }),
      (e: Error) => /Traccar token/.test(e.message) && !e.message.includes(bad || "\u0001"),
    );
  }
});

test("devices?all=true: id, name and positionId (null when absent)", async () => {
  const { reader, calls } = fake(() => json([{ id: 2, name: "B", positionId: 20 }, { id: 1, name: "A" }, { nope: true }]));
  assert.deepEqual(await reader.listDevices(), [
    { id: 2, name: "B", positionId: 20 },
    { id: 1, name: "A", positionId: null },
  ]);
  assert.equal(calls[0]!.url, "http://traccar.test/api/devices?all=true");
});

test("geofences?all=true: id, name and WKT area", async () => {
  const { reader, calls } = fake(() => json([{ id: 4, name: "Dock", area: "CIRCLE (1 2, 3)" }, { id: 5, name: "x" }]));
  assert.deepEqual(await reader.listGeofences(), [{ id: 4, name: "Dock", area: "CIRCLE (1 2, 3)" }]);
  assert.equal(calls[0]!.url, "http://traccar.test/api/geofences?all=true");
});

test("positions?id= goes in chunks of 50 with a pause between chunks, and maps the fields", async () => {
  const sleeps: number[] = [];
  const { reader, calls } = fake(
    (u) =>
      json(
        u.searchParams.getAll("id").map((id) => ({
          id: Number(id),
          deviceId: Number(id) + 1000,
          fixTime: "2026-10-28T10:00:00.000+00:00",
          serverTime: "2026-10-28T10:00:05.000+00:00",
          valid: true,
          latitude: -34.6,
          longitude: -58.4,
          attributes: { door: true },
        })),
      ),
    { sleeps },
  );
  const ids = Array.from({ length: 120 }, (_, i) => i + 1);
  const out = await reader.positions(ids);
  assert.equal(out.length, 120);
  assert.deepEqual(calls.map((c) => new URL(c.url).searchParams.getAll("id").length), [50, 50, 20]);
  assert.deepEqual(sleeps, [250, 250]);
  assert.deepEqual(out[0], {
    id: 1,
    deviceId: 1001,
    fixTime: Date.parse("2026-10-28T10:00:00Z"),
    serverTime: Date.parse("2026-10-28T10:00:05Z"),
    valid: true,
    lat: -34.6,
    lon: -58.4,
    attributes: { door: true },
  });
});

test("a position without a usable fixTime or id is dropped; bad coordinates make it invalid", async () => {
  const { reader } = fake(() =>
    json([
      { id: 1, deviceId: 1, fixTime: "garbage", valid: true, latitude: 1, longitude: 1 },
      { deviceId: 2, fixTime: "2026-10-28T10:00:00Z", valid: true },
      { id: 3, deviceId: 3, fixTime: "2026-10-28T10:00:00Z", valid: true, latitude: "x", longitude: null },
      { id: 4, deviceId: 4, fixTime: "2026-10-28T10:00:00Z", valid: false, latitude: 5, longitude: 6 },
    ]),
  );
  const out = await reader.positions([1]);
  assert.deepEqual(out.map((p) => [p.id, p.valid]), [[3, false], [4, false]]);
  assert.equal(out[0]!.serverTime, null);
  assert.deepEqual(out[0]!.attributes, {});
});

test("replay: GET /api/positions?deviceId&from&to with ISO instants", async () => {
  const { reader, calls } = fake(() => json([]));
  await reader.replay(9, new Date("2026-10-28T10:00:00Z"), new Date("2026-10-28T11:00:00Z"));
  const u = new URL(calls[0]!.url);
  assert.equal(u.pathname, "/api/positions");
  assert.equal(u.searchParams.get("deviceId"), "9");
  assert.equal(u.searchParams.get("from"), "2026-10-28T10:00:00.000Z");
  assert.equal(u.searchParams.get("to"), "2026-10-28T11:00:00.000Z");
});

test("users, devices?userId= and geofences?userId=", async () => {
  const { reader, calls } = fake((u) => {
    if (u.pathname === "/api/users") return json([{ id: 1, attributes: { notificationTokens: "a,b" } }, { id: 2 }, { x: 1 }]);
    if (u.pathname === "/api/devices") return json([{ id: 7 }, { id: 8 }]);
    return json([{ id: 3 }]);
  });
  assert.deepEqual(await reader.users(), [{ id: 1, attributes: { notificationTokens: "a,b" } }, { id: 2, attributes: {} }]);
  assert.deepEqual(await reader.devicesOfUser(5), [7, 8]);
  assert.deepEqual(await reader.geofencesOfUser(5), [3]);
  assert.equal(calls[1]!.url, "http://traccar.test/api/devices?userId=5&excludeAttributes=true");
  assert.equal(calls[2]!.url, "http://traccar.test/api/geofences?userId=5");
});

test("error kinds: 401/403 auth, 5xx/408/429 transient, other 4xx and bad payloads protocol, network transient", async () => {
  const kind = async (res: () => Response) => {
    try {
      await fake(res).reader.listDevices();
    } catch (e) {
      return (e as TraccarError).kind;
    }
    return "ok";
  };
  assert.equal(await kind(() => json({}, 401)), "auth");
  assert.equal(await kind(() => json({}, 403)), "auth");
  assert.equal(await kind(() => json({}, 500)), "transient");
  assert.equal(await kind(() => json({}, 429)), "transient");
  assert.equal(await kind(() => json({}, 408)), "transient");
  assert.equal(await kind(() => json({}, 400)), "protocol");
  assert.equal(await kind(() => json({ not: "array" })), "protocol");
  assert.equal(await kind(() => new Response("<html>", { status: 200 })), "protocol");
  assert.equal(await kind(() => { throw new TypeError("fetch failed"); }), "transient");
});

test("errors never carry the token, the query string or a response body", async () => {
  for (const res of [() => json({ detail: TOKEN }, 401), () => { throw new TypeError(`boom ${TOKEN}`); }]) {
    try {
      await fake(res).reader.positions([1, 2, 3]);
      assert.fail("expected an error");
    } catch (e) {
      const err = e as TraccarError;
      assert.equal(err.name, "TraccarError");
      assert.equal(err.path, "/api/positions");
      assert.ok(!err.message.includes(TOKEN));
      assert.ok(!err.message.includes("?"));
    }
  }
});

test("an aborted caller signal is reported as aborted, not as a Traccar failure", async () => {
  const ctl = new AbortController();
  const { reader } = fake(() => { ctl.abort(); throw new TypeError("aborted"); }, { signal: ctl.signal });
  await assert.rejects(reader.listDevices(), (e: TraccarError) => e.kind === "aborted");
});

test("an abort between chunks stops the remaining chunks", async () => {
  const ctl = new AbortController();
  const { reader, calls } = fake(() => json([]), { signal: ctl.signal });
  const slow = createTraccarReader({
    fetch: (async (u: string | URL) => { calls.push({ url: String(u), method: "GET", headers: {} }); return json([]); }) as typeof fetch,
    traccarUrl: "http://t",
    token: TOKEN,
    signal: ctl.signal,
    sleep: async () => ctl.abort(),
  });
  void reader;
  await assert.rejects(slow.positions(Array.from({ length: 120 }, (_, i) => i)), (e: TraccarError) => e.kind === "aborted");
  assert.equal(calls.length, 1);
});

test("getOnly refuses writes, including a method set on a Request", () => {
  const send = getOnly((async () => new Response("[]")) as typeof fetch);
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.throws(() => send("http://t/api/devices", { method: m }), /only issues GET/);
    assert.throws(() => send(new Request("http://t/api/devices", { method: m, body: "x" })), /only issues GET/);
  }
});
