import { test } from "node:test";
import assert from "node:assert/strict";
import { createUserTraccar, UpstreamError } from "../src/session";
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
  assert.deepEqual(await user.session("JSESSIONID=abc"), { id: 3, name: "Ana", administrator: false, readonly: true, deviceReadonly: false });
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

test("an administrator sees a device that is not linked to them (all=true lists it; the ?id= form would not)", async () => {
  // Models Traccar 6.16: without `all` (and with ?id=) the permission filter applies even to admins; with all=true admins get everything
  const { user } = fake((u) => {
    if (u.pathname === "/api/session") return json({ id: 1, name: "Admin", administrator: true });
    if (u.pathname !== "/api/devices") return json([], 404);
    return json(u.searchParams.get("all") === "true" ? [{ id: 1, name: "Linked" }, { id: 2, name: "Unlinked" }] : [{ id: 1, name: "Linked" }]);
  });
  await user.session("c");
  assert.equal(await user.canSeeDevice("c", 2), true);
  assert.equal(await user.canSeeDevice("c", 2, { fresh: true }), true);
  assert.deepEqual((await user.visibleDevices("c")).map((d) => d.id), [1, 2]);
});

test("the same holds for geofences: all=true on every list call", async () => {
  const { user, calls } = fake((u) => (u.pathname === "/api/session" ? json({ id: 1, name: "Admin", administrator: true }) : json(u.searchParams.get("all") === "true" ? [{ id: 4, name: "Far" }] : [])));
  await user.session("c");
  assert.equal(await user.canSeeGeofence("c", 4, { fresh: true }), true);
  assert.deepEqual((await user.visibleGeofences("c")).map((g) => g.id), [4]);
  assert.deepEqual([...new Set(calls.slice(1).map((c) => c.url))], ["http://traccar.test/api/geofences?all=true"]);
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
  let t = 1000;
  const { user, calls } = fake(() => (status === 200 ? json(sessionBody) : json({}, status)), { now: () => t });
  assert.equal(await user.session("a"), null);
  status = 200;
  t += 3_000; // past the short negative cache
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
  let t = 1000;
  const { user, calls } = fake(() => (status === 200 ? json(sessionBody) : json({}, status)), { now: () => t });
  await user.session("c");
  await user.session("c", { fresh: true });
  assert.equal(calls.length, 2);
  await user.session("c");
  assert.equal(calls.length, 2);
  status = 401;
  assert.equal(await user.session("c", { fresh: true }), null);
  assert.equal(await user.session("c"), null);
  assert.equal(calls.length, 3, "the revocation is remembered for a moment");
  t += 3_000;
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

test("visibleGeofences: one GET /api/geofences with the user's cookie, sorted, cached per session", async () => {
  const { user, calls } = fake((u) => (u.pathname === "/api/session" ? json(sessionBody) : json([{ id: 5, name: "E" }, { id: 2, name: "B" }, { name: "bad" }])));
  await user.session("c");
  assert.deepEqual(await user.visibleGeofences("c"), [{ id: 2, name: "B" }, { id: 5, name: "E" }]);
  await user.visibleGeofences("c");
  assert.deepEqual(calls.map((c) => c.url), ["http://traccar.test/api/session", "http://traccar.test/api/geofences?all=true"]);
  assert.ok(calls.every((c) => c.method === "GET" && c.cookie === "c"));
});

test("canSeeGeofence: fresh bypasses the cached list; an unlisted id is never granted", async () => {
  let visible = [1];
  const { user } = fake((u) => (u.pathname === "/api/session" ? json(sessionBody) : json(visible.map((id) => ({ id })))));
  await user.session("c");
  await user.visibleGeofences("c");
  visible = [];
  assert.equal(await user.canSeeGeofence("c", 1), true);
  assert.equal(await user.canSeeGeofence("c", 1, { fresh: true }), false);
  assert.equal(await user.canSeeGeofence("c", 9, { fresh: true }), false);
});

test("geofence lookups fail closed on upstream errors and treat 403 as an empty list", async () => {
  assert.deepEqual(await fake(() => json({}, 403)).user.visibleGeofences("c"), []);
  await assert.rejects(fake(() => json({}, 500)).user.visibleGeofences("c"), UpstreamError);
  await assert.rejects(fake(() => json({ id: 1 })).user.canSeeGeofence("c", 1), UpstreamError);
});

test("session carries the administrator flag", async () => {
  const s = await fake(() => json({ id: 1, name: "Root", administrator: true })).user.session("c");
  assert.equal(s?.administrator, true);
});

test("negative cache: a failed lookup is remembered for 3 s per cookie, even for fresh calls", async () => {
  let t = 1000;
  const { user, calls } = fake(() => json({}, 401), { now: () => t });
  assert.equal(await user.session("JSESSIONID=bad"), null);
  assert.equal(await user.session("JSESSIONID=bad"), null);
  assert.equal(await user.session("JSESSIONID=bad", { fresh: true }), null);
  assert.equal(calls.length, 1);
  assert.equal(await user.session("JSESSIONID=other"), null);
  assert.equal(calls.length, 2, "another cookie is looked up on its own");
  t += 2_999;
  await user.session("JSESSIONID=bad");
  assert.equal(calls.length, 2);
  t += 1;
  await user.session("JSESSIONID=bad");
  assert.equal(calls.length, 3);
});

test("negative cache: upstream errors are not remembered, and a later valid session is not blocked", async () => {
  let status = 500;
  const { user, calls } = fake(() => (status === 200 ? json({ id: 3, name: "A" }) : json({}, status)));
  await assert.rejects(user.session("JSESSIONID=a"), UpstreamError);
  await assert.rejects(user.session("JSESSIONID=a"), UpstreamError);
  assert.equal(calls.length, 2);
  status = 200;
  assert.equal((await user.session("JSESSIONID=a"))?.id, 3);
});

test("negative cache is bounded", async () => {
  const { user, calls } = fake(() => json({}, 401), { cacheMax: 2 });
  for (const c of ["a", "b", "c"]) await user.session(`JSESSIONID=${c}`);
  await user.session("JSESSIONID=a"); // evicted: looked up again
  assert.equal(calls.length, 4);
});

test("geofenceArea: the visible geofence's WKT from the caller's own list; fresh visibility is reused, not re-fetched", async () => {
  const { user, calls } = fake((u) => (u.pathname === "/api/session" ? json(sessionBody) : json([{ id: 2, name: "B", area: "CIRCLE (1 2, 30)" }, { id: 3, name: "C" }])));
  await user.session("c", { fresh: true });
  assert.equal(await user.canSeeGeofence("c", 2, { fresh: true }), true);
  assert.equal(await user.geofenceArea("c", 2), "CIRCLE (1 2, 30)");
  assert.equal(await user.geofenceArea("c", 3), "");
  assert.equal(await user.geofenceArea("c", 9), null);
  assert.deepEqual(calls.map((c) => c.url), ["http://traccar.test/api/session", "http://traccar.test/api/geofences?all=true"]);
  assert.deepEqual(await user.visibleGeofences("c"), [{ id: 2, name: "B" }, { id: 3, name: "C" }]);
});

test("geofenceArea fails closed on upstream errors and treats 403 as not visible", async () => {
  assert.equal(await fake(() => json({}, 403)).user.geofenceArea("c", 1), null);
  await assert.rejects(fake(() => json({}, 500)).user.geofenceArea("c", 1), UpstreamError);
});

test("latestAttributes: GET /api/positions?deviceId= with the caller's cookie, newest matching position", async () => {
  const { user, calls } = fake(() =>
    json([
      { id: 1, deviceId: 5, fixTime: "2026-10-28T10:00:00.000+00:00", attributes: { old: 1 } },
      { id: 2, deviceId: 5, fixTime: "2026-10-28T11:00:00.000+00:00", attributes: { puertaCarga: true, power: 12.5 } },
      { id: 3, deviceId: 6, fixTime: "2026-10-28T12:00:00.000+00:00", attributes: { other: 1 } },
    ]),
  );
  assert.deepEqual(await user.latestAttributes("c", 5), { puertaCarga: true, power: 12.5 });
  assert.equal(calls[0]!.url, "http://traccar.test/api/positions?deviceId=5");
  assert.equal(calls[0]!.method, "GET");
  assert.equal(calls[0]!.cookie, "c");
});

test("latestAttributes: no position or no attributes object is null; 403/404 are null; upstream failures throw", async () => {
  assert.equal(await fake(() => json([])).user.latestAttributes("c", 5), null);
  assert.equal(await fake(() => json([{ id: 1, deviceId: 5, fixTime: "2026-10-28T10:00:00Z" }])).user.latestAttributes("c", 5), null);
  assert.equal(await fake(() => json([{ id: 1, deviceId: 5, fixTime: "2026-10-28T10:00:00Z", attributes: [1] }])).user.latestAttributes("c", 5), null);
  assert.equal(await fake(() => json({}, 403)).user.latestAttributes("c", 5), null);
  assert.equal(await fake(() => json({}, 404)).user.latestAttributes("c", 5), null);
  await assert.rejects(fake(() => json({}, 500)).user.latestAttributes("c", 5), UpstreamError);
  await assert.rejects(fake(() => json({ nope: 1 })).user.latestAttributes("c", 5), UpstreamError);
});
