/** Optional per-unit operation sensor: a Traccar position attribute plus a trigger condition. */

export interface SensorConfig {
  attributeKey: string;
  triggerKind: "equals" | "rising";
  triggerValue: string;
}

export interface SensorResult {
  fired: boolean;
  /** The current value, to be stored as the device's "previous" value. Null when the attribute is absent. */
  value: string | null;
}

/** Reads an attribute as text so booleans (true) and numbers (1) share one comparison space. */
export function readAttribute(attributes: Record<string, unknown> | undefined, key: string): string | null {
  const v = attributes?.[key];
  if (v === undefined || v === null) return null;
  return typeof v === "string" ? v : String(v);
}

function same(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const na = Number(a);
  const nb = Number(b);
  return a.trim() !== "" && b.trim() !== "" && Number.isFinite(na) && Number.isFinite(nb) && na === nb;
}

/**
 * `equals` is a level: it fires whenever the current value matches. `rising` needs a KNOWN previous value that
 * differs from the target and a current value equal to it; a null previous (first sight, restart) never fires.
 */
export function evaluateSensor(config: SensorConfig, previous: string | null, current: string | null): SensorResult {
  if (current === null) return { fired: false, value: null };
  const atTarget = same(current, config.triggerValue);
  if (config.triggerKind === "equals") return { fired: atTarget, value: current };
  const fired = atTarget && previous !== null && !same(previous, config.triggerValue);
  return { fired, value: current };
}
