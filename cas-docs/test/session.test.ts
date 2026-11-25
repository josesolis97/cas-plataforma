import { test } from "node:test";
import assert from "node:assert/strict";
import { casTrips, createUserTraccar, UpstreamError } from "../src/session";
import { getOnly } from "../src/traccar";

type Call = { url: string; method: string | undefined; cookie: string | undefined };

function fake(handler: (url: URL) => Response | Promise<Response>, extra: { now?: () => number; cacheTtlMs?: number; cacheMax?: number } = {}) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, cookie: (init?.headers as Record<string, string>)?.cookie });
    return handler(new URL(String(url)));
  }) as typeof fetch;
  return { calls, user: createUserTraccar({ fetch: f, traccarUrl: "http://traccar.test", ...extra }) };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

test("session: no cookie means no session and no call", async () => {
  const { user, calls } = fake(() => json({}));
  assert.equal(await user.session(undefined), null);
  assert.equal(calls.length, 0);
});

test("session: forwards the cookie to GET /api/session and maps the permission flags", async () => {
  const { user, calls } = fake(() => json({ id: 3, name: "Ana", administrator: false, readonly: true, deviceReadonly: false }));
  assert.deepEqual(await user.session("JSESSIONID=abc"), { id: 3, name: "Ana", administrator: false, readonly: true, deviceReadonly: false, casTrips: false });
  assert.equal(calls[0]!.url, "http://traccar.test/api/session");
  assert.equal(calls[0]!.cookie, "JSESSIONID=abc");
});

test("session: a 403 from /api/session is no session", async () => {
  assert.equal(await fake(() => json({}, 403)).user.session("c"), null);
});

test("session: 401/404 or a malformed body is null, other failures are upstream errors", async () => {
  assert.equal(await fake(() => json({}, 401)).user.session("c"), null);
  assert.equal(await fake(() => json({}, 404)).user.session("c"), null);
  assert.equal(await fake(() => json({ nope: 1 })).user.session("c"), null);
  await assert.rejects(fake(() => json({}, 500)).user.session("c"), UpstreamError);
  await assert.rejects(fake(() => { throw new TypeError("down"); }).user.session("c"), UpstreamError);
});

test("canSeeDevice: membership in the caller's own GET /api/devices?all=true list, never the ?id= form", async () => {
  const { user, calls } = fake((u) => json(u.pathname === "/api/devices" ? [{ id: 7 }] : []));
  assert.equal(await user.canSeeDevice("c", 7), true);
  assert.equal(await user.canSeeDevice("c", 8), false);
  assert.ok(calls.every((c) => c.url === "http://traccar.test/api/devices?all=true" && c.method === "GET" && c.cookie === "c"));
  assert.ok(calls.every((c) => !c.url.includes("id=")));
});

// Models Traccar 6.16: without `all` (and with ?id=) the permission filter applies even to admins; all=true gives admins everything.
function traccarModel(administrator: boolean) {
  return (u: URL) => {
    if (u.pathname === "/api/session") return json({ id: 1, name: "U", administrator });
    if (u.pathname !== "/api/devices") return json([], 404);
    const linked = [{ id: 1, name: "Linked" }];
    return json(administrator && u.searchParams.get("all") === "true" ? [...linked, { id: 2, name: "Unlinked" }] : linked);
  };
}

test("an administrator sees a device that is not linked to them (all=true lists it; the ?id= form would not)", async () => {
  const { user } = fake(traccarModel(true));
  await user.session("c");
  assert.equal(await user.canSeeDevice("c", 2), true);
  assert.equal(await user.canSeeDevice("c", 2, { fresh: true }), true);
  assert.deepEqual((await user.visibleDevices("c")).map((d) => d.id), [1, 2]);
});

test("a non-administrator still does not see a device that is not linked to them", async () => {
  const { user } = fake(traccarModel(false));
  await user.session("c");
  assert.equal(await user.canSeeDevice("c", 2), false);
  assert.equal(await user.canSeeDevice("c", 2, { fresh: true }), false);
  assert.equal(await user.canSeeDevice("c", 1), true);
  assert.deepEqual((await user.visibleDevices("c")).map((d) => d.id), [1]);
});

test("canSeeDevice: 403/404 mean no access, an unexpected id in the answer does not grant it", async () => {
  assert.equal(await fake(() => json({}, 403)).user.canSeeDevice("c", 1), false);
  assert.equal(await fake(() => json({}, 404)).user.canSeeDevice("c", 1), false);
  assert.equal(await fake(() => json([{ id: 2 }])).user.canSeeDevice("c", 1), false);
  await assert.rejects(fake(() => json({}, 502)).user.canSeeDevice("c", 1), UpstreamError);
});

test("visibleDevices: ids and names", async () => {
  const { user } = fake(() => json([{ id: 2, name: "B" }, { id: 1, name: "A" }, { id: 3 }]));
  assert.deepEqual(await user.visibleDevices("c"), [{ id: 1, name: "A" }, { id: 2, name: "B" }, { id: 3, name: "" }]);
});

test("visibleDevices: one GET /api/devices?all=true", async () => {
  const { user, calls } = fake(() => json([{ id: 1 }, { id: 2 }, { name: "bad" }]));
  assert.deepEqual((await user.visibleDevices("c")).map((d) => d.id), [1, 2]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://traccar.test/api/devices?all=true");
});

const sessionBody = { id: 3, name: "Ana", readonly: false };

test("cache: the session and the device list are reused within the TTL, per cookie", async () => {
  let t = 1000;
  const { user, calls } = fake((u) => (u.pathname === "/api/session" ? json(sessionBody) : json([{ id: 1, name: "A" }])), { now: () => t });
  await user.session("a");
  await user.session("a");
  await user.visibleDevices("a");
  await user.visibleDevices("a");
  assert.equal(await user.canSeeDevice("a", 1), true);
  assert.equal(await user.canSeeDevice("a", 2), false);
  assert.deepEqual(calls.map((c) => c.url), ["http://traccar.test/api/session", "http://traccar.test/api/devices?all=true"]);
  await user.session("b");
  assert.equal(calls.length, 3);
  t += 9_999;
  await user.session("a");
  assert.equal(calls.length, 3);
});

test("cache: entries expire after 10 s", async () => {
  let t = 1000;
  const { user, calls } = fake(() => json(sessionBody), { now: () => t });
  await user.session("a");
  t += 10_000;
  await user.session("a");
  assert.equal(calls.length, 2);
});

test("cache: failed or missing sessions are never cached", async () => {
  let status = 401;
  const { user, calls } = fake(() => (status === 200 ? json(sessionBody) : json({}, status)));
  assert.equal(await user.session("a"), null);
  status = 200;
  assert.notEqual(await user.session("a"), null);
  assert.equal(calls.length, 2);
});

test("cache: bounded by max entries, oldest evicted first", async () => {
  const { user, calls } = fake(() => json(sessionBody), { cacheMax: 2 });
  await user.session("a");
  await user.session("b");
  await user.session("c");
  assert.equal(calls.length, 3);
  await user.session("c");
  await user.session("b");
  assert.equal(calls.length, 3);
  await user.session("a");
  assert.equal(calls.length, 4);
});

test("cache key is the JSESSIONID value only: junk cookies do not create new entries", async () => {
  const { user, calls } = fake(() => json(sessionBody));
  await user.session("JSESSIONID=abc; _ga=1");
  await user.session("_ga=2; JSESSIONID=abc; theme=dark");
  await user.session("JSESSIONID=abc");
  assert.equal(calls.length, 1);
  await user.session("JSESSIONID=other; _ga=1");
  assert.equal(calls.length, 2);
  // Without a JSESSIONID the full header is the key.
  await user.session("a=1");
  await user.session("a=1");
  await user.session("a=2");
  assert.equal(calls.length, 4);
});

test("fresh session bypasses the cache, refreshes it on success and evicts it when revoked", async () => {
  let status = 200;
  const { user, calls } = fake(() => (status === 200 ? json(sessionBody) : json({}, status)));
  await user.session("c");
  await user.session("c", { fresh: true });
  assert.equal(calls.length, 2);
  await user.session("c");
  assert.equal(calls.length, 2);
  status = 401;
  assert.equal(await user.session("c", { fresh: true }), null);
  assert.equal(await user.session("c"), null);
  assert.equal(calls.length, 4);
});

test("fresh canSeeDevice ignores the cached device list", async () => {
  let visible = [1];
  const { user, calls } = fake((u) => (u.pathname === "/api/session" ? json(sessionBody) : json(visible.map((id) => ({ id })))));
  await user.session("c");
  await user.visibleDevices("c");
  visible = [];
  assert.equal(await user.canSeeDevice("c", 1), true);
  assert.equal(await user.canSeeDevice("c", 1, { fresh: true }), false);
  assert.equal(calls.at(-1)!.url, "http://traccar.test/api/devices?all=true");
});

test("visibleDevices: a 401/403 from Traccar means an empty list, 5xx fails closed", async () => {
  assert.deepEqual(await fake(() => json({}, 401)).user.visibleDevices("c"), []);
  await assert.rejects(fake(() => json({}, 503)).user.visibleDevices("c"), UpstreamError);
  await assert.rejects(fake(() => { throw new TypeError("down"); }).user.visibleDevices("c"), UpstreamError);
});

test("an unreadable or non-array device payload is an upstream error, never an empty grant", async () => {
  await assert.rejects(fake(() => new Response("<html>", { status: 200 })).user.canSeeDevice("c", 1), UpstreamError);
  await assert.rejects(fake(() => json({ id: 1 })).user.visibleDevices("c"), UpstreamError);
});

test("getOnly refuses non-GET methods", () => {
  const send = getOnly((async () => new Response("")) as typeof fetch);
  assert.throws(() => send("http://x", { method: "POST" }), /only issues GET/);
  assert.doesNotThrow(() => send("http://x"));
});

test("getOnly also refuses a Request input whose method is not GET", () => {
  const send = getOnly((async () => new Response("")) as typeof fetch);
  assert.throws(() => send(new Request("http://x", { method: "POST", body: "a" })), /only issues GET/);
  assert.throws(() => send(new Request("http://x", { method: "DELETE" })), /only issues GET/);
  assert.doesNotThrow(() => send(new Request("http://x")));
  // an explicit init.method wins over the Request's own, as fetch does
  assert.doesNotThrow(() => send(new Request("http://x", { method: "POST", body: "a" }), { method: "GET" }));
  assert.throws(() => send(new Request("http://x"), { method: "POST" }), /only issues GET/);
});

test("casTrips: only boolean true or a string that trims+lowercases to \"true\" enables", () => {
  for (const v of [true, "true", " TRUE ", "True", "\ttrue\n"]) assert.equal(casTrips({ attributes: { casTrips: v } }), true, String(v));
  for (const v of ["1", 1, false, "false", "0", 0, "", "yes", null, undefined, {}, [], ["true"], "tru e"]) assert.equal(casTrips({ attributes: { casTrips: v } }), false, JSON.stringify(v));
  assert.equal(casTrips({ attributes: {} }), false);
  assert.equal(casTrips({}), false);
  assert.equal(casTrips({ attributes: null }), false);
  assert.equal(casTrips({ attributes: "true" }), false);
  assert.equal(casTrips(null), false);
});

test("session: casTrips comes from the user attribute, with no administrator bypass", async () => {
  const user = (attributes: unknown, administrator = false) => fake(() => json({ id: 3, name: "Ana", administrator, attributes })).user.session("c");
  assert.equal((await user({ casTrips: true }))?.casTrips, true);
  assert.equal((await user({ casTrips: " TRUE " }))?.casTrips, true);
  assert.equal((await user({ casTrips: "1" }))?.casTrips, false);
  assert.equal((await user({}, true))?.casTrips, false);
  assert.equal((await user(undefined, true))?.casTrips, false);
});

test("session: the flag is read from the cached session on each request and follows the TTL", async () => {
  let t = 0;
  let flag: unknown = true;
  const { user, calls } = fake(() => json({ id: 3, name: "Ana", attributes: { casTrips: flag } }), { now: () => t, cacheTtlMs: 10_000 });
  assert.equal((await user.session("c"))?.casTrips, true);
  flag = false;
  assert.equal((await user.session("c"))?.casTrips, true, "stale for at most one TTL");
  assert.equal(calls.length, 1);
  assert.equal((await user.session("c", { fresh: true }))?.casTrips, false, "a fresh read (mutations) sees the revocation at once");
  flag = true;
  t = 20_000;
  assert.equal((await user.session("c"))?.casTrips, true);
  assert.equal(calls.length, 3);
});

const GEOS = [
  { id: 7, name: "Depot", area: "CIRCLE (-34.6 -58.4, 100)", attributes: { x: 1 } },
  { id: 2, name: "Client", area: "POLYGON ((0 0, 0 1, 1 1, 0 0))" },
  { id: 9, name: 5 },
  { name: "no id" },
];

test("geofences: GET /api/geofences?all=true with the user's cookie, sorted, normalised, never written", async () => {
  const { user, calls } = fake((url) => (url.pathname === "/api/session" ? json({ id: 1, name: "A" }) : json(GEOS)));
  await user.session("JSESSIONID=abc");
  const list = await user.visibleGeofences("JSESSIONID=abc");
  assert.deepEqual(list, [
    { id: 2, name: "Client", area: "POLYGON ((0 0, 0 1, 1 1, 0 0))" },
    { id: 7, name: "Depot", area: "CIRCLE (-34.6 -58.4, 100)" },
    { id: 9, name: "", area: "" },
  ]);
  const geo = calls.find((c) => c.url.includes("/api/geofences"))!;
  assert.equal(geo.url, "http://traccar.test/api/geofences?all=true");
  assert.equal(geo.method, "GET");
  assert.equal(geo.cookie, "JSESSIONID=abc");
  assert.ok(calls.every((c) => c.method === "GET"));
});

test("geofences: cached alongside the session, fresh bypasses and replaces, copies are returned", async () => {
  let t = 0;
  let body: unknown = GEOS;
  const { user, calls } = fake((url) => (url.pathname === "/api/session" ? json({ id: 1, name: "A" }) : json(body)), { now: () => t, cacheTtlMs: 10_000 });
  await user.session("c");
  const n = () => calls.filter((c) => c.url.includes("geofences")).length;
  (await user.visibleGeofences("c"))[0]!.name = "mutated";
  assert.equal((await user.geofence("c", 2))?.name, "Client");
  (await user.geofence("c", 2))!.name = "mutated";
  assert.equal((await user.geofence("c", 2))?.name, "Client", "geofence() returns a copy, not the cached object");
  assert.equal(n(), 1);
  body = [{ id: 2, name: "Renamed", area: "" }];
  assert.equal((await user.geofence("c", 2, { fresh: true }))?.name, "Renamed");
  assert.equal(n(), 2);
  assert.equal((await user.geofence("c", 2))?.name, "Renamed", "the fresh read replaced the cached list");
  assert.equal(await user.geofence("c", 7), null);
  t = 20_000;
  await user.session("c");
  await user.geofence("c", 2);
  assert.equal(n(), 3, "expires with the session entry");
});

test("geofences: 401/403/404 mean none visible; Traccar down or odd answers are upstream errors", async () => {
  for (const status of [401, 403, 404]) assert.deepEqual(await fake(() => json({}, status)).user.visibleGeofences("c"), []);
  assert.equal(await fake(() => json({}, 403)).user.geofence("c", 1), null);
  await assert.rejects(fake(() => json({}, 500)).user.visibleGeofences("c"), UpstreamError);
  await assert.rejects(fake(() => { throw new TypeError("down"); }).user.visibleGeofences("c"), UpstreamError);
  await assert.rejects(fake(() => json({ a: 1 })).user.visibleGeofences("c"), UpstreamError);
  await assert.rejects(fake(() => new Response("nope", { status: 200 })).user.visibleGeofences("c"), UpstreamError);
});
