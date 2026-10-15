import { test } from "node:test";
import assert from "node:assert/strict";
import { createUserTraccar, UpstreamError } from "../src/session";

type Call = { url: string; method: string | undefined; cookie: string | undefined };

function fake(handler: (url: URL) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, cookie: (init?.headers as Record<string, string>)?.cookie });
    return handler(new URL(String(url)));
  }) as typeof fetch;
  return { calls, user: createUserTraccar({ fetch: f, traccarUrl: "http://traccar.test" }) };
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

test("session: 401/404 or a malformed body is null, other failures are upstream errors", async () => {
  assert.equal(await fake(() => json({}, 401)).user.session("c"), null);
  assert.equal(await fake(() => json({}, 404)).user.session("c"), null);
  assert.equal(await fake(() => json({ nope: 1 })).user.session("c"), null);
  await assert.rejects(fake(() => json({}, 500)).user.session("c"), UpstreamError);
  await assert.rejects(fake(() => { throw new TypeError("down"); }).user.session("c"), UpstreamError);
});

test("canSeeDevice: GET /api/devices?id= with the user's cookie", async () => {
  const { user, calls } = fake((u) => json(u.searchParams.get("id") === "7" ? [{ id: 7 }] : []));
  assert.equal(await user.canSeeDevice("c", 7), true);
  assert.equal(await user.canSeeDevice("c", 8), false);
  assert.equal(calls[0]!.url, "http://traccar.test/api/devices?id=7");
  assert.ok(calls.every((c) => c.method === "GET" && c.cookie === "c"));
});

test("canSeeDevice: 403/404 mean no access, an unexpected id in the answer does not grant it", async () => {
  assert.equal(await fake(() => json({}, 403)).user.canSeeDevice("c", 1), false);
  assert.equal(await fake(() => json({}, 404)).user.canSeeDevice("c", 1), false);
  assert.equal(await fake(() => json([{ id: 2 }])).user.canSeeDevice("c", 1), false);
  await assert.rejects(fake(() => json({}, 502)).user.canSeeDevice("c", 1), UpstreamError);
});

test("visibleDeviceIds: one GET /api/devices", async () => {
  const { user, calls } = fake(() => json([{ id: 1 }, { id: 2 }, { name: "bad" }]));
  assert.deepEqual(await user.visibleDeviceIds("c"), [1, 2]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://traccar.test/api/devices");
});
