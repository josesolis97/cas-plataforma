import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { COOKIES, PUBLIC_URL, withApp, type Harness } from "./helpers";
import { MAX_FILE_BYTES } from "../src/files";

const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from("body")]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png")]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpg")]);

const list = (h: Harness, sub: string) => readdirSync(join(h.dataDir, sub)).sort();

async function newDoc(h: Harness, deviceId = 1, type = "VTV"): Promise<number> {
  const r = await h.call("POST", `/docs-api/devices/${deviceId}/documents`, { cookie: COOKIES.w, body: { type } });
  assert.equal(r.status, 201);
  return r.json.id;
}

function put(h: Harness, id: number | string, body: Buffer | string, o: { cookie?: string; type?: string; name?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "content-type": o.type ?? "application/pdf", ...(o.headers ?? {}) };
  if (o.name !== undefined) headers["x-file-name"] = encodeURIComponent(o.name);
  return h.call("PUT", `/docs-api/documents/${id}/file`, { cookie: o.cookie ?? COOKIES.w, body, headers, json: false });
}

test("PUT stores a PDF, a PNG and a JPEG and describes the file", () =>
  withApp(async (h) => {
    for (const [type, bytes, name] of [
      ["application/pdf", PDF, "VTV 2026.pdf"],
      ["image/png", PNG, "foto.png"],
      ["image/jpeg", JPEG, "foto.jpg"],
    ] as const) {
      const id = await newDoc(h, 1, type === "application/pdf" ? "VTV" : type === "image/png" ? "SEGURO" : "ANMAT");
      const r = await put(h, id, bytes, { type, name });
      assert.equal(r.status, 200);
      assert.equal(r.json.file.name, name);
      assert.equal(r.json.file.mime, type);
      assert.equal(r.json.file.size, bytes.length);
      assert.ok(r.json.file.uploadedAt);
      assert.equal("id" in r.json.file, false, "the storage id is never exposed");
    }
    assert.equal(list(h, "files").length, 3);
    assert.deepEqual(list(h, "tmp"), []);
  }));

test("PUT replaces the previous file and removes it from disk", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    await put(h, id, PDF, { name: "a.pdf" });
    const [first] = list(h, "files");
    const r = await put(h, id, PNG, { type: "image/png", name: "b.png" });
    assert.equal(r.status, 200);
    const files = list(h, "files");
    assert.equal(files.length, 1);
    assert.notEqual(files[0], first);
    assert.deepEqual(readFileSync(join(h.dataDir, "files", files[0]!)), PNG);
  }));

test("PUT with bytes that are not the declared type is 415 unsupported_file and stores nothing", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    const r = await put(h, id, PDF, { type: "image/png" });
    assert.equal(r.status, 415);
    assert.equal(r.json.error, "unsupported_file");
    assert.deepEqual(list(h, "files"), []);
    assert.deepEqual(list(h, "tmp"), []);
    const doc = (await h.call("GET", "/docs-api/devices/1/documents", { cookie: COOKIES.w })).json.documents[0];
    assert.equal(doc.file, null);
  }));

test("PUT with a missing or unsupported Content-Type is 415 content_type", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    for (const type of ["text/plain", "application/json", "image/gif", "multipart/form-data; boundary=x"]) {
      const r = await put(h, id, PDF, { type });
      assert.equal(r.status, 415, type);
      assert.equal(r.json.error, "content_type");
    }
    const none = await h.call("PUT", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w, body: PDF, json: false });
    assert.equal(none.status, 415);
  }));

test("PUT with an empty body is 400 empty_file", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    const r = await put(h, id, Buffer.alloc(0));
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "empty_file");
    assert.deepEqual(list(h, "tmp"), []);
  }));

test("the 10 MiB cap is inclusive and checked from Content-Length", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    const exact = Buffer.alloc(MAX_FILE_BYTES, 0x20);
    PDF.copy(exact);
    const ok = await put(h, id, exact);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.file.size, MAX_FILE_BYTES);
    const tooBig = Buffer.alloc(MAX_FILE_BYTES + 1, 0x20);
    PDF.copy(tooBig);
    const r = await put(h, id, tooBig);
    assert.equal(r.status, 413);
    assert.equal(r.json.error, "file_too_large");
    assert.equal(list(h, "files").length, 1, "the earlier file is untouched");
    assert.deepEqual(list(h, "tmp"), []);
  }));

test("the cap is also enforced on the bytes received when there is no Content-Length (chunked)", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    const chunk = Buffer.alloc(64 * 1024, 0x20);
    PDF.copy(chunk);
    const total = MAX_FILE_BYTES + 1;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (sent >= total) return ctrl.close();
        const n = Math.min(chunk.length, total - sent);
        ctrl.enqueue(chunk.subarray(0, n));
        sent += n;
      },
    });
    const res = await fetch(`${h.base}/docs-api/documents/${id}/file`, {
      method: "PUT",
      headers: { origin: PUBLIC_URL, cookie: COOKIES.w, "content-type": "application/pdf" },
      body,
      // @ts-expect-error Node's fetch needs duplex for streamed request bodies
      duplex: "half",
    });
    assert.equal(res.status, 413);
    assert.equal(((await res.json()) as { error: string }).error, "file_too_large");
    assert.deepEqual(list(h, "files"), []);
    assert.deepEqual(list(h, "tmp"), []);
  }));

test("X-File-Name: malformed percent-encoding is 400 invalid_file_name; control characters and quotes are stripped", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    const bad = await put(h, id, PDF, { headers: { "x-file-name": "%E0%A4%A" } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, "invalid_file_name");
    assert.deepEqual(list(h, "files"), []);
    const r = await put(h, id, PDF, { name: 'a\r\nb"c/../d.pdf' });
    assert.equal(r.status, 200);
    assert.equal(r.json.file.name, "abc..d.pdf");
    const none = await put(h, id, PDF);
    assert.equal(none.json.file.name, "documento.pdf");
  }));

test("PUT needs a session and the same origin", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    assert.equal((await put(h, id, PDF, { cookie: "JSESSIONID=nope" })).status, 401);
    assert.equal((await put(h, id, PDF, { headers: { origin: "https://evil.test" } })).status, 403);
    const noOrigin = await put(h, id, PDF, { headers: { origin: "" } });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json.error, "forbidden_origin");
    assert.deepEqual(list(h, "files"), []);
  }));

test("check order: readonly is 403 even for a document that is invisible or does not exist; a writer gets 404", () =>
  withApp(async (h) => {
    const mine = await newDoc(h, 1);
    h.store.create({ deviceId: 3, type: "VTV", userId: 1 }, new Date());
    const invisibleId = (await h.store.listByDevice(3))[0]!.id;
    for (const id of [mine, invisibleId, 9999]) {
      const r = await put(h, id, PDF, { cookie: COOKIES.r });
      assert.equal(r.status, 403, `readonly on ${id}`);
      assert.equal(r.json.error, "readonly");
    }
    const d = await put(h, mine, PDF, { cookie: COOKIES.d });
    assert.equal(d.status, 403);
    assert.equal((await put(h, invisibleId, PDF)).status, 404);
    assert.equal((await put(h, 9999, PDF)).status, 404);
    assert.equal((await put(h, "abc", PDF)).status, 400);
    assert.deepEqual(list(h, "files"), []);
  }));

test("PUT re-checks session and device visibility fresh", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    h.user.calls.length = 0;
    await put(h, id, PDF);
    assert.ok(h.user.calls.filter((c) => c.fn === "session" || c.fn === "canSeeDevice").every((c) => c.fresh));
  }));

test("a failing database commit removes the new file and keeps the old one", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    await put(h, id, PDF, { name: "old.pdf" });
    const [old] = list(h, "files");
    (h.store as any).setFile = () => {
      throw new Error("disk I/O error");
    };
    const r = await put(h, id, PNG, { type: "image/png" });
    assert.equal(r.status, 500);
    assert.deepEqual(list(h, "files"), [old]);
    assert.deepEqual(list(h, "tmp"), []);
  }));

test("a document deleted while the upload was in flight yields 404 and leaves no file", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    const real = h.store.setFile.bind(h.store);
    h.store.setFile = (...args) => {
      h.store.remove(id);
      return real(...args);
    };
    const r = await put(h, id, PDF);
    assert.equal(r.status, 404);
    assert.deepEqual(list(h, "files"), []);
  }));

test("DELETE /documents/:id/file removes the file from disk and the document keeps its data", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    await put(h, id, PDF);
    const r = await h.call("DELETE", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w });
    assert.equal(r.status, 204);
    assert.deepEqual(list(h, "files"), []);
    assert.equal((await h.call("GET", "/docs-api/devices/1/documents", { cookie: COOKIES.w })).json.documents[0].file, null);
    assert.equal((await h.call("DELETE", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w })).status, 404);
  }));

test("DELETE file: readonly 403 before 404, invisible 404, no session 401", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    await put(h, id, PDF);
    assert.equal((await h.call("DELETE", `/docs-api/documents/${id}/file`, { cookie: COOKIES.r })).status, 403);
    assert.equal((await h.call("DELETE", `/docs-api/documents/9999/file`, { cookie: COOKIES.r })).status, 403);
    assert.equal((await h.call("DELETE", `/docs-api/documents/${id}/file`, { cookie: COOKIES.x })).status, 404);
    assert.equal((await h.call("DELETE", `/docs-api/documents/${id}/file`)).status, 401);
    assert.equal(list(h, "files").length, 1);
  }));

test("DELETE /documents/:id also removes its file from disk", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    await put(h, id, PDF);
    assert.equal(list(h, "files").length, 1);
    assert.equal((await h.call("DELETE", `/docs-api/documents/${id}`, { cookie: COOKIES.w })).status, 204);
    assert.deepEqual(list(h, "files"), []);
  }));

test("PATCH leaves the attached file alone", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    await put(h, id, PDF, { name: "keep.pdf" });
    const r = await h.call("PATCH", `/docs-api/documents/${id}`, { cookie: COOKIES.w, body: { notes: "x" } });
    assert.equal(r.status, 200);
    assert.equal(r.json.file.name, "keep.pdf");
  }));

test("JSON writes still require a JSON content type", () =>
  withApp(async (h) => {
    const r = await h.call("POST", "/docs-api/devices/1/documents", { cookie: COOKIES.w, body: PDF, headers: { "content-type": "application/pdf" }, json: false });
    assert.equal(r.status, 415);
  }));
