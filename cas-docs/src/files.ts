import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { type FileHandle, mkdir, open as fsOpen, readdir, rename, rm, stat, statfs, utimes } from "node:fs/promises";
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
const QUARANTINE_DIR = ".quarantine";
/** How long a file the sweep found unreferenced is kept (in files/.quarantine) before it is deleted for good. */
export const QUARANTINE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface FileStorageOptions {
  /** Test seam: how temp files are opened. */
  open?: typeof fsOpen;
}

/**
 * Files live under `<dataDir>/files/<uuid>` and are written via `<dataDir>/tmp/<uuid>.part` on the same filesystem, so the
 * final rename is atomic: a reader sees either no file or the whole file, never a partial one.
 */
export class FileStorage {
  readonly filesDir: string;
  readonly tmpDir: string;
  readonly backupDir: string;

  private readonly open: typeof fsOpen;

  constructor(
    readonly dataDir: string,
    opts: FileStorageOptions = {},
  ) {
    this.open = opts.open ?? fsOpen;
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
      fh = await this.open(tmp, "wx", 0o600);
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
        let ended = false;
        // 'end' can be emitted while the last write is still in flight; the size is only final once it has finished.
        let pending: Promise<void> = Promise.resolve();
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
          pending = writeAll(fh!, chunk);
          pending.then(() => src.resume(), fail);
        });
        src.on("end", () => {
          ended = true;
          pending.then(() => {
            if (settled) return;
            if (!sniffed && total > 0) sniff();
            if (settled) return;
            settled = true;
            resolve(total);
          }, fail);
        });
        src.on("error", fail);
        src.on("close", () => ended || fail(new Error("upload aborted")));
      });
      if (size === 0) throw new UploadError(400, "empty_file");
      // Never publish a file that is not exactly what was received.
      if ((await fh.stat()).size !== size) throw new Error("stored size does not match the bytes received");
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
      fh = await fsOpen(path, "r");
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

  /** Free bytes on the volume that holds the data directory. */
  async freeBytes(): Promise<number> {
    const st = await statfs(this.dataDir);
    return Number(st.bavail) * Number(st.bsize);
  }

  /**
   * Startup cleanup. Leftover partial uploads are deleted. Files no row references are MOVED to files/.quarantine (never
   * deleted outright: a restored or wrongly empty database must not wipe the files) and purged after QUARANTINE_DAYS.
   * With no referenced file at all while files/ holds some, the database is more likely wrong than the files, so nothing
   * is touched (`refused`).
   */
  async sweep(
    referenced: Set<string>,
    now: Date = new Date(),
  ): Promise<{ refused: boolean; partials: number; quarantined: number; purged: number }> {
    const names = (await readdir(this.filesDir)).filter((n) => n !== QUARANTINE_DIR);
    if (referenced.size === 0 && names.length > 0) return { refused: true, partials: 0, quarantined: 0, purged: 0 };

    let partials = 0;
    for (const name of await readdir(this.tmpDir)) {
      await rm(join(this.tmpDir, name), { recursive: true, force: true });
      partials++;
    }

    const quarantine = join(this.filesDir, QUARANTINE_DIR);
    await mkdir(quarantine, { recursive: true });
    const fresh = new Set<string>();
    for (const name of names) {
      if (referenced.has(name)) continue;
      await rename(join(this.filesDir, name), join(quarantine, name));
      // The retention clock starts now, not at upload time.
      await utimes(join(quarantine, name), now, now);
      fresh.add(name);
    }

    let purged = 0;
    for (const name of await readdir(quarantine)) {
      if (fresh.has(name)) continue;
      const { mtimeMs } = await stat(join(quarantine, name));
      if (now.getTime() - mtimeMs > QUARANTINE_DAYS * DAY_MS) {
        await rm(join(quarantine, name), { recursive: true, force: true });
        purged++;
      }
    }
    return { refused: false, partials, quarantined: fresh.size, purged };
  }
}

/** Writes the whole chunk: a write may accept fewer bytes than asked, so loop until none are left. */
async function writeAll(fh: FileHandle, chunk: Buffer): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await fh.write(chunk, offset, chunk.length - offset);
    if (bytesWritten <= 0) throw new Error("write made no progress");
    offset += bytesWritten;
  }
}
