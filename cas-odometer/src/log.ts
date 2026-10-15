export type LogFn = (level: "info" | "warn" | "error", event: string, fields?: Record<string, unknown>) => void;

const SECRET_KEY = /token|authorization|secret|password/i;
const MAX_DEPTH = 6;

function sanitize(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value instanceof Error) {
    const out: Record<string, unknown> = { name: value.name, message: value.message };
    if (value.cause !== undefined) out.cause = sanitize(value.cause, depth + 1, seen);
    return out;
  }
  if (typeof value !== "object" || value === null) return value;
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
  return JSON.stringify({ ts: new Date().toISOString(), level, event, ...safe });
}

export const log: LogFn = (level, event, fields = {}) => {
  (level === "error" ? process.stderr : process.stdout).write(serialize(level, event, fields) + "\n");
};
