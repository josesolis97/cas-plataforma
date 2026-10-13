import { isIP } from "node:net";

type Headers = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

function valid(candidate: string): string | null {
  // IPv4-mapped IPv6 ("::ffff:1.2.3.4") -> plain IPv4
  const ip = candidate.replace(/^::ffff:/i, "");
  return isIP(ip) ? ip : null;
}

/**
 * Real client IP. CF-Connecting-IP is set by Cloudflare itself (clients cannot spoof it through the
 * proxy), so it wins; then the FIRST X-Forwarded-For entry; finally the socket address.
 */
export function clientIp(headers: Headers, socketAddress: string | undefined): string | null {
  const firstXff = first(headers["x-forwarded-for"]).split(",")[0]?.trim() ?? "";
  return valid(first(headers["cf-connecting-ip"])) ?? valid(firstXff) ?? valid(socketAddress ?? "");
}
