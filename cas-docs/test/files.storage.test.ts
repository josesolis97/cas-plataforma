import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { FileStorage, MAX_FILE_BYTES, UploadError } from "../src/files";

const PDF = Buffer.from("%PDF-1.7\nhello");
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

function withStorage(fn: (fs: FileStorage, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "cas-docs-files-"));
  const fs = new FileStorage(dir);
  fs.init();
  return fn(fs, dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

const list = (dir: string, sub: string) => readdirSync(join(dir, sub)).sort();

async function rejects(p: Promise<unknown>, status: number, code: string): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof UploadError && e.status === status && e.code === code);
}

test("init creates files/, tmp/ and backup/", () =>
  withStorage(async (_fs, dir) => {
    assert.deepEqual(readdirSync(dir).sort(), ["backup", "files", "tmp"]);
  }));

test("receive stores the bytes under a fresh id and leaves tmp/ empty", () =>
  withStorage(async (fs, dir) => {
    const { id, size } = await fs.receive(Readable.from([PDF]), "application/pdf");
    assert.equal(size, PDF.length);
    assert.deepEqual(list(dir, "files"), [id]);
    assert.deepEqual(readFileSync(join(dir, "files", id)), PDF);
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("receive sniffs a signature that arrives split over many tiny chunks", () =>
  withStorage(async (fs) => {
    const { size } = await fs.receive(Readable.from([...PDF].map((b) => Buffer.from([b]))), "application/pdf");
    assert.equal(size, PDF.length);
  }));

test("receive refuses content that does not match the declared type (415) and keeps nothing", () =>
  withStorage(async (fs, dir) => {
    await rejects(fs.receive(Readable.from([PDF]), "image/png"), 415, "unsupported_file");
    await rejects(fs.receive(Readable.from([Buffer.from("<html>")]), "application/pdf"), 415, "unsupported_file");
    assert.deepEqual(list(dir, "files"), []);
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("receive refuses an empty body (400 empty_file)", () =>
  withStorage(async (fs, dir) => {
    await rejects(fs.receive(Readable.from([]), "application/pdf"), 400, "empty_file");
    assert.deepEqual(list(dir, "tmp"), []);
  }));

function bytes(total: number): Readable {
  const chunk = 64 * 1024;
  const head = Buffer.from("%PDF-1.7\n");
  let sent = 0;
  return Readable.from(
    (function* () {
      while (sent < total) {
        const n = Math.min(chunk, total - sent);
        const b = Buffer.alloc(n, 0x20);
        if (sent === 0) head.copy(b);
        sent += n;
        yield b;
      }
    })(),
  );
}

test("the cap is inclusive: exactly 10 MiB is stored, one byte more is 413", () =>
  withStorage(async (fs, dir) => {
    const ok = await fs.receive(bytes(MAX_FILE_BYTES), "application/pdf");
    assert.equal(ok.size, MAX_FILE_BYTES);
    await rejects(fs.receive(bytes(MAX_FILE_BYTES + 1), "application/pdf"), 413, "file_too_large");
    assert.deepEqual(list(dir, "files"), [ok.id]);
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("a stream that fails midway leaves nothing behind", () =>
  withStorage(async (fs, dir) => {
    const src = new Readable({ read() {} });
    src.push(PDF);
    const p = fs.receive(src, "application/pdf");
    setImmediate(() => src.destroy(new Error("client went away")));
    await assert.rejects(p, /client went away/);
    assert.deepEqual(list(dir, "files"), []);
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("remove deletes a file, tolerates a missing one and rejects ids that are not UUIDs", () =>
  withStorage(async (fs, dir) => {
    writeFileSync(join(dir, "files", UUID_A), "x");
    await fs.remove(UUID_A);
    await fs.remove(UUID_A);
    assert.deepEqual(list(dir, "files"), []);
    await assert.rejects(fs.remove("../tmp/x"), /invalid file id/);
  }));

test("sweep empties tmp/ and deletes files nobody references", () =>
  withStorage(async (fs, dir) => {
    writeFileSync(join(dir, "files", UUID_A), "keep");
    writeFileSync(join(dir, "files", UUID_B), "orphan");
    writeFileSync(join(dir, "tmp", "abc.part"), "partial");
    mkdirSync(join(dir, "tmp", "weird"));
    const res = await fs.sweep(new Set([UUID_A]));
    assert.deepEqual(res, { partials: 2, orphans: 1 });
    assert.deepEqual(list(dir, "files"), [UUID_A]);
    assert.deepEqual(list(dir, "tmp"), []);
  }));
