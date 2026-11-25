import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { COOKIES, NOW, PUBLIC_URL, withApp, type Harness } from "./helpers";
import { MAX_FILE_BYTES } from "../src/files";
import { MAX_REMITO_FILES } from "../src/trips-store";

const { w, r, x } = COOKIES;
const P = "/docs-api";
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from("remito proof")]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png")]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpg")]);
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const stored = (h: Harness) => readdirSync(join(h.dataDir, "files")).filter((n) => !n.startsWith("."));
const uuid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

async function setup(h: Harness, device = 1): Promise<{ tripId: number; remitoId: number }> {
  const trip = (await h.call("POST", `${P}/devices/${device}/trips`, { cookie: w, body: {} })).json;
  const remito = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R-1", customer: "ACME" } })).json;
  return { tripId: trip.id, remitoId: remito.id };
}

function up(h: Harness, remitoId: number | string, body: Buffer | string = PDF, o: { cookie?: string; type?: string; name?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "content-type": o.type ?? "application/pdf", ...(o.headers ?? {}) };
  if (o.name !== undefined) headers["x-file-name"] = encodeURIComponent(o.name);
  return h.call("POST", `${P}/remitos/${remitoId}/files`, { cookie: o.cookie ?? w, body, headers, json: false });
}

test("POST stores a PDF, a PNG and a JPEG, describes them and lists them on the trip", () =>
  withApp(async (h) => {
    const { tripId, remitoId } = await setup(h);
    for (const [type, bytes, name] of [
      ["application/pdf", PDF, "remito 1.pdf"],
      ["image/png", PNG, "foto.png"],
      ["image/jpeg", JPEG, "foto.jpg"],
    ] as const) {
      const res = await up(h, remitoId, bytes, { type, name });
      assert.equal(res.status, 201);
      assert.equal(res.json.name, name);
      assert.equal(res.json.mime, type);
      assert.equal(res.json.size, bytes.length);
      assert.ok(res.json.id && res.json.uploadedAt);
    }
    assert.equal(stored(h).length, 3);
    assert.deepEqual(readdirSync(join(h.dataDir, "tmp")), []);
    const trip = (await h.call("GET", `${P}/trips/${tripId}`, { cookie: r })).json.trip;
    assert.equal(trip.remitos[0].files.length, 3);
  }));

test("GET serves the bytes with hardened headers; ?download=1 forces an attachment", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const file = (await up(h, remitoId, PDF, { name: "Remito (1).pdf" })).json;
    const res = await h.call("GET", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: r });
    assert.equal(res.status, 200);
    assert.deepEqual(res.bytes, PDF);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.match(res.headers.get("content-disposition") ?? "", /^inline;/);
    const dl = await h.call("GET", `${P}/remitos/${remitoId}/files/${file.id}?download=1`, { cookie: r });
    assert.match(dl.headers.get("content-disposition") ?? "", /^attachment;/);
  }));

test("every file route needs a session; readonly users can only download", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const file = (await up(h, remitoId)).json;
    const url = `${P}/remitos/${remitoId}/files`;
    assert.equal((await h.call("POST", url, { body: PDF, headers: { "content-type": "application/pdf" }, json: false })).status, 401);
    assert.equal((await h.call("GET", `${url}/${file.id}`)).status, 401);
    assert.equal((await h.call("DELETE", `${url}/${file.id}`)).status, 401);
    assert.equal((await up(h, remitoId, PDF, { cookie: r })).status, 403);
    assert.equal((await h.call("DELETE", `${url}/${file.id}`, { cookie: r })).status, 403);
    // 403 comes before any lookup: a missing remito answers the same.
    assert.equal((await up(h, 9999, PDF, { cookie: r })).status, 403);
    assert.equal((await h.call("GET", `${url}/${file.id}`, { cookie: r })).status, 200);
    assert.equal(stored(h).length, 1);
  }));

test("CSRF: a foreign origin, no origin and a wrong content type are refused and store nothing", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const url = `${P}/remitos/${remitoId}/files`;
    const send = (headers: Record<string, string>) => h.call("POST", url, { cookie: w, body: PDF, headers, json: false });
    assert.equal((await send({ "content-type": "application/pdf", origin: "https://evil.test" })).status, 403);
    assert.equal((await send({ "content-type": "application/pdf", origin: "" })).status, 403);
    assert.equal((await send({ "content-type": "text/plain" })).status, 415);
    assert.equal((await send({ "content-type": "application/json" })).status, 415);
    assert.deepEqual(stored(h), []);
  }));

test("a device the caller cannot see is the same 404 as a missing remito, for every verb, and stores nothing", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const file = (await up(h, remitoId)).json;
    const before = stored(h);
    const hidden = await up(h, remitoId, PDF, { cookie: x });
    const missing = await up(h, 9999, PDF, { cookie: x });
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden.json, missing.json);
    assert.equal((await h.call("GET", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: x })).status, 404);
    assert.equal((await h.call("DELETE", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: x })).status, 404);
    assert.deepEqual(stored(h), before);
    assert.equal(h.store.trips.getRemito(remitoId)!.files.length, 1);
  }));

test("writes check visibility fresh and downloads re-verify access on every request", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    h.user.calls.length = 0;
    const file = (await up(h, remitoId)).json;
    const upCalls = h.user.calls.filter((c) => c.fn === "session" || c.fn === "canSeeDevice");
    assert.ok(upCalls.length >= 2 && upCalls.every((c) => c.fresh));
    h.user.calls.length = 0;
    await h.call("GET", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: w });
    const rel = h.user.calls.filter((c) => c.fn === "session" || c.fn === "canSeeDevice");
    assert.deepEqual(rel.map((c) => c.fn), ["session", "canSeeDevice"]);
    assert.ok(rel.every((c) => c.fresh));
    h.user.down = true;
    assert.equal((await h.call("GET", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: w })).status, 503);
  }));

test("404 for a file of another remito, an unknown id, or a malformed id; a bad remito id is 400", () =>
  withApp(async (h) => {
    const { tripId, remitoId } = await setup(h);
    const other = (await h.call("POST", `${P}/trips/${tripId}/remitos`, { cookie: w, body: { number: "R-2", customer: "B" } })).json;
    const file = (await up(h, remitoId)).json;
    for (const id of [file.id, uuid(7), "not-a-uuid", "..%2F..%2Fetc"]) {
      assert.equal((await h.call("GET", `${P}/remitos/${other.id}/files/${id}`, { cookie: w })).status, 404, id);
      assert.equal((await h.call("DELETE", `${P}/remitos/${other.id}/files/${id}`, { cookie: w })).status, 404, id);
    }
    assert.equal((await h.call("GET", `${P}/remitos/abc/files/${file.id}`, { cookie: w })).status, 400);
    assert.equal(stored(h).length, 1);
  }));

test("upload validation mirrors documents: sniffing, empty, size, name", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const fake = await up(h, remitoId, Buffer.from("not a pdf at all"));
    assert.equal(fake.status, 415);
    assert.deepEqual(fake.json, { error: "unsupported_file" });
    assert.equal((await up(h, remitoId, "")).status, 400);
    const big = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(MAX_FILE_BYTES)]);
    assert.equal((await up(h, remitoId, big)).status, 413);
    assert.deepEqual(stored(h), []);
    assert.deepEqual(readdirSync(join(h.dataDir, "tmp")), []);
    assert.equal(h.store.trips.getRemito(remitoId)!.files.length, 0);
  }));

test("a closed trip refuses upload and delete with 409 trip_closed, and keeps proofs readable", () =>
  withApp(async (h) => {
    const { tripId, remitoId } = await setup(h);
    const file = (await up(h, remitoId)).json;
    const close = await h.call("POST", `${P}/trips/${tripId}/close`, { cookie: w, body: {} });
    assert.equal(close.status, 200);
    const before = stored(h);
    const late = await up(h, remitoId);
    assert.equal(late.status, 409);
    assert.deepEqual(late.json, { error: "trip_closed" });
    const del = await h.call("DELETE", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: w });
    assert.equal(del.status, 409);
    assert.deepEqual(del.json, { error: "trip_closed" });
    assert.deepEqual(stored(h), before);
    const dl = await h.call("GET", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: r });
    assert.equal(dl.status, 200);
    assert.deepEqual(dl.bytes, PDF);
  }));

test("the 11th file is 409 too_many_files, refused before any byte is stored", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    for (let i = 0; i < MAX_REMITO_FILES; i++) assert.equal((await up(h, remitoId)).status, 201);
    let received = 0;
    const orig = h.files.receive.bind(h.files);
    h.files.receive = (...a) => ((received++), orig(...a));
    const res = await up(h, remitoId);
    assert.equal(res.status, 409);
    assert.deepEqual(res.json, { error: "too_many_files" });
    assert.equal(received, 0, "pre-flight refused it before touching the disk");
    assert.equal(stored(h).length, MAX_REMITO_FILES);
  }));

test("race: the trip closes while the bytes are arriving, so the stored file is removed", () =>
  withApp(async (h) => {
    const { tripId, remitoId } = await setup(h);
    const orig = h.files.receive.bind(h.files);
    h.files.receive = async (...a) => {
      const res = await orig(...a);
      (h.store as unknown as { db: import("node:sqlite").DatabaseSync }).db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run(NOW.toISOString(), tripId);
      return res;
    };
    const res = await up(h, remitoId);
    assert.equal(res.status, 409);
    assert.deepEqual(res.json, { error: "trip_closed" });
    assert.deepEqual(stored(h), []);
    assert.equal(h.store.trips.getRemito(remitoId)!.files.length, 0);
  }));

test("race: the remito fills up while the bytes are arriving, so the stored file is removed", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const orig = h.files.receive.bind(h.files);
    h.files.receive = async (...a) => {
      const res = await orig(...a);
      for (let i = 1; i <= MAX_REMITO_FILES; i++) h.store.trips.addFile(remitoId, { id: uuid(i), name: "x.pdf", mime: "application/pdf", size: 1 }, 1, NOW);
      return res;
    };
    const res = await up(h, remitoId);
    assert.equal(res.status, 409);
    assert.deepEqual(res.json, { error: "too_many_files" });
    assert.deepEqual(stored(h), []);
  }));

test("race: the remito is deleted while the bytes are arriving, so the stored file is removed and the answer is 404", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const orig = h.files.receive.bind(h.files);
    h.files.receive = async (...a) => {
      const res = await orig(...a);
      h.store.trips.removeRemito(remitoId);
      return res;
    };
    assert.equal((await up(h, remitoId)).status, 404);
    assert.deepEqual(stored(h), []);
  }));

test("a duplicate storage id is a 500 that never deletes the file the other row still points at", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const first = (await up(h, remitoId)).json;
    const orig = h.files.receive.bind(h.files);
    h.files.receive = async (...a) => {
      await orig(...a);
      return { id: first.id as string, size: 1 };
    };
    const res = await up(h, remitoId);
    assert.equal(res.status, 500);
    assert.ok(h.entries.some((e) => e.level === "error" && e.event === "docs.remito_file.duplicate_id"));
    assert.equal(h.store.trips.getRemito(remitoId)!.files.length, 1);
    assert.ok(stored(h).includes(first.id));
  }));

test("DELETE removes the row first and drops the bytes after the commit", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const file = (await up(h, remitoId)).json;
    const orig = h.files.remove.bind(h.files);
    let rowsWhenDropped = -1;
    h.files.remove = async (id) => {
      rowsWhenDropped = h.store.trips.getRemito(remitoId)!.files.length;
      return orig(id);
    };
    const res = await h.call("DELETE", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: w });
    assert.equal(res.status, 204);
    assert.equal(rowsWhenDropped, 0);
    assert.deepEqual(stored(h), []);
    assert.equal((await h.call("DELETE", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: w })).status, 404);
  }));

test("DELETE tolerates a failed byte drop: the row is gone, the answer is 204 and a warning is logged", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const file = (await up(h, remitoId)).json;
    h.files.remove = async () => {
      throw new Error("disk on fire");
    };
    const res = await h.call("DELETE", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: w });
    assert.equal(res.status, 204);
    assert.equal(h.store.trips.getRemito(remitoId)!.files.length, 0);
    assert.ok(h.entries.some((e) => e.level === "warn" && e.event === "docs.remito_file.remove_failed"));
  }));

test("a file whose bytes vanished from disk is 404 and is logged", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const file = (await up(h, remitoId)).json;
    await h.files.remove(file.id);
    assert.equal((await h.call("GET", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: w })).status, 404);
    assert.ok(h.logs.some((l) => l.event === "docs.remito_file.missing_on_disk"));
  }));

test("the concurrent upload cap applies to remito uploads and a refused one stores nothing", () =>
  withApp(
    async (h) => {
      const { remitoId } = await setup(h);
      let finish!: () => void;
      const first = new Promise<number>((resolve, reject) => {
        const req = request(new URL(`${h.base}${P}/remitos/${remitoId}/files`), { method: "POST", headers: { origin: PUBLIC_URL, cookie: w, "content-type": "application/pdf" } }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.write(PDF);
        finish = () => req.end(Buffer.from(" more"));
      });
      await sleep(100);
      const busy = await up(h, remitoId);
      assert.equal(busy.status, 503);
      assert.deepEqual(busy.json, { error: "busy" });
      finish();
      assert.equal(await first, 201);
      assert.equal(stored(h).length, 1);
    },
    { deps: { limits: { maxUploads: 1 } } },
  ));

test("timeouts: a slow remito upload is not cut by the short request limit", () =>
  withApp(
    async (h) => {
      const { remitoId } = await setup(h);
      const status = await new Promise<number>((resolve, reject) => {
        const req = request(new URL(`${h.base}${P}/remitos/${remitoId}/files`), { method: "POST", headers: { origin: PUBLIC_URL, cookie: w, "content-type": "application/pdf" } }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.write(PDF);
        setTimeout(() => req.end(Buffer.from(" more")), 700); // well past requestMs
      });
      assert.equal(status, 201);
    },
    { deps: { timeouts: { requestMs: 300, uploadMs: 5000 } } },
  ));

test("the startup sweep keeps uploaded remito proofs and still quarantines true orphans", () =>
  withApp(async (h) => {
    const { remitoId } = await setup(h);
    const file = (await up(h, remitoId)).json;
    const orphan = await h.files.receive(
      (await import("node:stream")).Readable.from([PDF]),
      "application/pdf",
    );
    const res = await h.files.sweep(h.store.fileIds());
    assert.equal(res.refused, false);
    assert.equal(res.quarantined, 1);
    assert.deepEqual(stored(h), [file.id]);
    assert.ok(readdirSync(join(h.dataDir, "files", ".quarantine")).includes(orphan.id));
    assert.equal((await h.call("GET", `${P}/remitos/${remitoId}/files/${file.id}`, { cookie: w })).status, 200);
  }));
