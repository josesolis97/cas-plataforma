import type { Route, RouteContext } from "./server";
import { HttpError } from "./server";
import type { SensorConfig } from "./sensor";
import type { UserTraccar } from "./session";
import type { WaitStore } from "./store";

export const MAX_KEY_LENGTH = 64;
export const MAX_VALUE_LENGTH = 64;
const MAX_ATTRIBUTES = 200;
const MAX_NUMBER = 1e15;
const KEY = new RegExp(`^[A-Za-z_][A-Za-z0-9_]{0,${MAX_KEY_LENGTH - 1}}$`);

type Value = boolean | number | string;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A safe identifier that cannot reach Object.prototype members (`__proto__`, `constructor`, ...). */
const validKey = (v: unknown): v is string => typeof v === "string" && KEY.test(v) && !(v in {});
const validValue = (v: unknown): v is Value =>
  typeof v === "boolean" ||
  (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_NUMBER) ||
  (typeof v === "string" && v.trim() !== "" && v.length <= MAX_VALUE_LENGTH);

/** The sensor compares text, so the value is stored as text and given back in the closest original type. */
function valueOf(stored: string): Value {
  if (stored === "true") return true;
  if (stored === "false") return false;
  const n = Number(stored);
  return stored.trim() !== "" && Number.isFinite(n) && String(n) === stored ? n : stored;
}

const view = (s: SensorConfig) => ({ attributeKey: s.attributeKey, mode: s.triggerKind, value: valueOf(s.triggerValue) });

/**
 * Unit sensor config (administrators only). The server has already applied: 404 unknown, CSRF, 401, readonly 403 on writes,
 * admin_only 403, id 400 and fresh device visibility 404. A change applies to subsequent fixes only: nothing here touches
 * an open wait.
 */
export function sensorRoutes(store: WaitStore, user: Pick<UserTraccar, "latestAttributes">): Route[] {
  const target = { kind: "device", group: 1 } as const;
  const pattern = (tail: string) => new RegExp(`^/devices/([^/]+)/${tail}$`);

  async function read(c: RouteContext): Promise<void> {
    const s = store.sensorOf(c.targetId as number);
    c.send(200, { sensor: s ? view(s) : null });
  }

  async function save(c: RouteContext): Promise<void> {
    const deviceId = c.targetId as number;
    const body = await c.readJson();
    if (!isRecord(body) || Object.keys(body).some((k) => k !== "attributeKey" && k !== "mode" && k !== "value")) throw new HttpError(400, "invalid_body");
    if (!validKey(body.attributeKey)) return c.send(400, { error: "invalid_attribute_key", field: "attributeKey" });
    if (body.mode !== "equals" && body.mode !== "rising") return c.send(400, { error: "invalid_mode", field: "mode" });
    if (!validValue(body.value)) return c.send(400, { error: "invalid_value", field: "value" });
    store.setSensor({ deviceId, attributeKey: body.attributeKey, triggerKind: body.mode, triggerValue: String(body.value), userId: c.session.id }, c.now);
    c.send(200, { deviceId, attributeKey: body.attributeKey, mode: body.mode, value: body.value });
  }

  async function clear(c: RouteContext): Promise<void> {
    store.clearSensor(c.targetId as number);
    c.send(204, null);
  }

  /** What the device reports now, so the admin picks a real key. Primitives only: those are what a sensor can compare. */
  async function attributes(c: RouteContext): Promise<void> {
    const reported = (await user.latestAttributes(c.cookie, c.targetId as number)) ?? {};
    const items: { key: string; value: Value; type: "boolean" | "number" | "string"; truncated?: true }[] = [];
    for (const key of Object.keys(reported).filter(validKey).sort()) {
      const v = reported[key];
      if (typeof v === "boolean") items.push({ key, value: v, type: "boolean" });
      // Only what PUT would accept as a value: larger numbers (IMEI-like ids) cannot be a trigger, so they are not offered
      else if (typeof v === "number" && validValue(v)) items.push({ key, value: v, type: "number" });
      // A cut sample is not the real value: it is flagged so the picker cannot offer it as an `equals` target
      else if (typeof v === "string") items.push({ key, value: v.slice(0, MAX_VALUE_LENGTH), type: "string", ...(v.length > MAX_VALUE_LENGTH ? { truncated: true as const } : {}) });
      if (items.length >= MAX_ATTRIBUTES) break;
    }
    c.send(200, { attributes: items });
  }

  return [
    { method: "GET", pattern: pattern("sensor"), adminOnly: true, target, handler: read },
    { method: "PUT", pattern: pattern("sensor"), adminOnly: true, target, handler: save },
    { method: "DELETE", pattern: pattern("sensor"), adminOnly: true, target, handler: clear },
    { method: "GET", pattern: pattern("attributes"), adminOnly: true, target, handler: attributes },
  ];
}
