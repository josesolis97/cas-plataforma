export type LogFn = (level: "info" | "warn" | "error", event: string, fields?: Record<string, unknown>) => void;

const SECRET_KEY = /token|authorization|secret|password|apikey|api_key|cookie|bearer|jwt|credential/i;
const MAX_DEPTH = 6;

function sanitize(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value instanceof Error) {
    const out: Record<string, unknown> = { name: value.name, message: value.message };
    const own = value as unknown as Record<string, unknown>;
    for (const k of ["kind", "path", "status", "code"]) if (own[k] !== undefined) out[k] = own[k];
    if (value.cause !== undefined) out.cause = sanitize(value.cause, depth + 1, seen);
    return out;
  }
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Map) return sanitize([...value.entries()], depth, seen);
  if (value instanceof Set) return sanitize([...value.values()], depth, seen);
  if (seen.has(value)) return "[circular]";
  if (depth >= MAX_DEPTH) return "[truncated]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : sanitize(v, depth + 1, seen);
  return out;
}

export function serialize(level: string, event: string, fields: Record<string, unknown> = {}): string {
  const safe = sanitize(fields, 0, new WeakSet()) as Record<string, unknown>;
  return JSON.stringify({ ...safe, ts: new Date().toISOString(), level, event });
}

export const log: LogFn = (level, event, fields = {}) => {
  (level === "error" ? process.stderr : process.stdout).write(serialize(level, event, fields) + "\n");
};
