import { test } from "node:test";
import assert from "node:assert/strict";
import { FileNameError, MAX_FILE_BYTES, contentDisposition, isFileMime, parseFileName, sniffMime } from "../src/files";

const PDF = Buffer.from("%PDF-1.7\n");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

test("MAX_FILE_BYTES is 10 MiB", () => {
  assert.equal(MAX_FILE_BYTES, 10 * 1024 * 1024);
});

test("isFileMime accepts exactly the three types (parameters and case ignored)", () => {
  assert.equal(isFileMime("application/pdf"), "application/pdf");
  assert.equal(isFileMime("IMAGE/PNG; foo=bar"), "image/png");
  assert.equal(isFileMime("image/jpeg"), "image/jpeg");
  assert.equal(isFileMime("image/gif"), null);
  assert.equal(isFileMime("application/json"), null);
  assert.equal(isFileMime(undefined), null);
});

test("sniffMime recognises PDF, JPEG and PNG by magic bytes", () => {
  assert.equal(sniffMime(PDF), "application/pdf");
  assert.equal(sniffMime(JPEG), "image/jpeg");
  assert.equal(sniffMime(PNG), "image/png");
});

test("sniffMime rejects other content, including truncated signatures", () => {
  assert.equal(sniffMime(Buffer.from("<html>")), null);
  assert.equal(sniffMime(Buffer.from("%PDF")), null);
  assert.equal(sniffMime(PNG.subarray(0, 7)), null);
  assert.equal(sniffMime(Buffer.alloc(0)), null);
});

test("parseFileName decodes percent-encoding", () => {
  assert.equal(parseFileName(encodeURIComponent("Póliza seguro.pdf"), "application/pdf"), "Póliza seguro.pdf");
});

test("parseFileName rejects malformed percent-encoding", () => {
  assert.throws(() => parseFileName("%E0%A4%A", "application/pdf"), FileNameError);
  assert.throws(() => parseFileName("%", "application/pdf"), FileNameError);
});

test("parseFileName strips control characters, quotes and slashes", () => {
  assert.equal(parseFileName("a%0D%0Ab%00c.pdf", "application/pdf"), "abc.pdf");
  assert.equal(parseFileName('x%22y%27z.pdf', "application/pdf"), "xyz.pdf");
  assert.equal(parseFileName("..%2F..%2Fetc%2Fpasswd", "application/pdf"), "....etcpasswd");
  assert.equal(parseFileName("a%5Cb.pdf", "application/pdf"), "ab.pdf");
});

test("parseFileName falls back to documento.<ext> when nothing usable is left", () => {
  assert.equal(parseFileName(undefined, "application/pdf"), "documento.pdf");
  assert.equal(parseFileName("", "image/jpeg"), "documento.jpg");
  assert.equal(parseFileName("%22%2F%00", "image/png"), "documento.png");
  assert.equal(parseFileName("%20%20", "application/pdf"), "documento.pdf");
});

test("parseFileName caps the name at 200 characters", () => {
  assert.equal([...parseFileName("a".repeat(500), "application/pdf")].length, 200);
});

test("contentDisposition: ASCII fallback plus an RFC 5987 filename*", () => {
  const h = contentDisposition("inline", "Póliza (1).pdf");
  assert.equal(h, `inline; filename="P_liza (1).pdf"; filename*=UTF-8''P%C3%B3liza%20%281%29.pdf`);
});

test("contentDisposition: attachment, and a name with quotes or backslashes never breaks out of the quoted string", () => {
  const h = contentDisposition("attachment", 'a"b\\c\r\n.pdf');
  assert.match(h, /^attachment; filename="[^"\\\r\n]*"; filename\*=UTF-8''/);
});
