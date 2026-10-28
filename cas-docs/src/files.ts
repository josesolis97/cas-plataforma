import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";

/** Largest accepted upload, inclusive: exactly 10 MiB is stored, one byte more is refused. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export const FILE_MIMES = ["application/pdf", "image/jpeg", "image/png"] as const;
export type FileMime = (typeof FILE_MIMES)[number];

const EXTENSION: Record<FileMime, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
const MAX_NAME_CHARS = 200;

export class FileNameError extends Error {}

/** The allowed MIME type named by a Content-Type header (parameters and case ignored), else null. */
export function isFileMime(contentType: string | undefined): FileMime | null {
  const essence = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  return (FILE_MIMES as readonly string[]).includes(essence) ? (essence as FileMime) : null;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The type the leading bytes actually are (declared types are never trusted), else null. */
export function sniffMime(head: Buffer): FileMime | null {
  if (head.length >= 5 && head.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((b, i) => head[i] === b)) return "image/png";
  return null;
}

/**
 * The display name from the URI-encoded X-File-Name header. The name is metadata only (the file is stored under a random
 * id), but it ends up in a response header, so control characters, quotes and path separators are removed.
 */
export function parseFileName(raw: string | undefined, mime: FileMime): string {
  let decoded = raw ?? "";
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    throw new FileNameError("X-File-Name is not valid percent-encoding");
  }
  const cleaned = [...decoded.replace(/[\u0000-\u001f\u007f-\u009f"'/\\]/g, "")].slice(0, MAX_NAME_CHARS).join("").trim();
  return cleaned === "" || /^\.+$/.test(cleaned) ? `documento.${EXTENSION[mime]}` : cleaned;
}

/** Content-Disposition with a safe ASCII `filename` and the real name in `filename*` (RFC 5987/6266). */
export function contentDisposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** An upload refused for a reason the client can act on; `code` is the API error code. */
export class UploadError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SNIFF_BYTES = 8;

/**
 * Files live under `<dataDir>/files/<uuid>` and are written via `<dataDir>/tmp/<uuid>.part` on the same filesystem, so the
 * final rename is atomic: a reader sees either no file or the whole file, never a partial one.
 */
export class FileStorage {
  readonly filesDir: string;
  readonly tmpDir: string;
  readonly backupDir: string;

  constructor(readonly dataDir: string) {
    this.filesDir = join(dataDir, "files");
    this.tmpDir = join(dataDir, "tmp");
    this.backupDir = join(dataDir, "backup");
  }

  init(): void {
    for (const dir of [this.filesDir, this.tmpDir, this.backupDir]) mkdirSync(dir, { recursive: true });
  }

  /** Only UUIDs ever reach the filesystem, so a stored or forged id cannot escape `files/`. */
  private pathOf(id: string): string {
    if (!UUID.test(id)) throw new Error("invalid file id");
    return join(this.filesDir, id);
  }

  /**
   * Streams `src` to disk (fsync, then atomic rename) and returns the new file id and size. Fails with an UploadError for an
   * empty body (400), more than MAX_FILE_BYTES (413) or content that is not the declared type (415); in every failure
   * nothing is left on disk. On a refusal the rest of `src` keeps being drained, so the caller can still answer.
   */
  async receive(src: Readable, declared: FileMime): Promise<{ id: string; size: number }> {
    const id = randomUUID();
    const tmp = join(this.tmpDir, `${id}.part`);
    // The source can fail while the temp file is still being created; without a listener that would be an uncaught error.
    let early: unknown = null;
    const onEarly = (err?: unknown): void => void (early ??= err ?? new Error("upload aborted"));
    src.on("error", onEarly).on("close", onEarly);
    let fh;
    try {
      fh = await open(tmp, "wx", 0o600);
    } finally {
      src.off("error", onEarly).off("close", onEarly);
    }
    try {
      if (early) throw early;
      const size = await new Promise<number>((resolve, reject) => {
        let total = 0;
        let head = Buffer.alloc(0);
        let sniffed = false;
        let settled = false;
        let refused = false;
        const fail = (err: unknown): void => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const refuse = (err: UploadError): void => {
          refused = true;
          fail(err);
        };
        const sniff = (): void => {
          sniffed = true;
          if (sniffMime(head) !== declared) refuse(new UploadError(415, "unsupported_file"));
        };
        src.on("data", (chunk: Buffer) => {
          if (refused) return; // keep draining
          total += chunk.length;
          if (total > MAX_FILE_BYTES) return refuse(new UploadError(413, "file_too_large"));
          if (!sniffed) {
            head = Buffer.concat([head, chunk.subarray(0, SNIFF_BYTES - head.length)]);
            if (head.length >= SNIFF_BYTES) sniff();
            if (refused) return;
          }
          src.pause();
          fh.write(chunk).then(() => src.resume(), fail);
        });
        src.on("end", () => {
          if (settled) return;
          if (!sniffed && total > 0) sniff();
          if (settled) return;
          settled = true;
          resolve(total);
        });
        src.on("error", fail);
        src.on("close", () => fail(new Error("upload aborted")));
      });
      if (size === 0) throw new UploadError(400, "empty_file");
      await fh.sync();
      await fh.close();
      await rename(tmp, this.pathOf(id));
      return { id, size };
    } catch (err) {
      await fh.close().catch(() => {});
      await rm(tmp, { force: true });
      throw err;
    }
  }

  /** Opens a stored file for reading; null when it is not on disk. */
  async openRead(id: string): Promise<{ stream: Readable; size: number } | null> {
    const path = this.pathOf(id);
    let fh;
    try {
      fh = await open(path, "r");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
    try {
      const { size } = await fh.stat();
      return { stream: fh.createReadStream({ autoClose: true }), size };
    } catch (err) {
      await fh.close().catch(() => {});
      throw err;
    }
  }

  /** Deletes a stored file; a file that is already gone is fine. */
  async remove(id: string): Promise<void> {
    await rm(this.pathOf(id), { force: true });
  }

  /** Startup cleanup: drops leftover partial uploads and every file no database row references. */
  async sweep(referenced: Set<string>): Promise<{ partials: number; orphans: number }> {
    let partials = 0;
    for (const name of await readdir(this.tmpDir)) {
      await rm(join(this.tmpDir, name), { recursive: true, force: true });
      partials++;
    }
    let orphans = 0;
    for (const name of await readdir(this.filesDir)) {
      if (referenced.has(name)) continue;
      await rm(join(this.filesDir, name), { recursive: true, force: true });
      orphans++;
    }
    return { partials, orphans };
  }
}
