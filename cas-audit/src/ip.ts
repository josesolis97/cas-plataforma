import { isIP } from "node:net";

type Headers = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

function valid(candidate: string): string | null {
  // IPv4-mapped IPv6 ("::ffff:1.2.3.4") -> plain IPv4
  const ip = candidate.replace(/^::ffff:/i, "");
  return isIP(ip) ? ip : null;
}

/**
 * Client IP as asserted by our own nginx front (frontend/nginx.conf), which REPLACES X-Forwarded-For with the
 * single trusted address (the real client behind Cloudflare, or the connecting peer otherwise). So only the first
 * entry is read; CF-Connecting-IP is deliberately ignored because it is forgeable on direct requests. Falls back
 * to the socket address.
 */
export function clientIp(headers: Headers, socketAddress: string | undefined): string | null {
  const firstXff = first(headers["x-forwarded-for"]).split(",")[0]?.trim() ?? "";
  return valid(firstXff) ?? valid(socketAddress ?? "");
}
