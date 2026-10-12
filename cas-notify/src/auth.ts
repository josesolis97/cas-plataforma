import { createHash, timingSafeEqual } from "node:crypto";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Constant-time token comparison. An empty expected token never matches. */
export function tokenMatches(received: string | undefined, expected: string): boolean {
  if (!expected || received === undefined) return false;
  return timingSafeEqual(sha256(received), sha256(expected));
}
