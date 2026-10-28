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
