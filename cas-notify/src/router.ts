import { maskPhone, type LogFn } from "./log";
import type { OptInLookup } from "./optin";
import { sendWhatsApp, type WhatsAppConfig } from "./whatsapp";

export interface FallbackConfig {
  url: string;
  authorization: string;
}

export interface RouterDeps {
  fetch: typeof fetch;
  optIn: OptInLookup;
  whatsapp: WhatsAppConfig | null;
  fallback: FallbackConfig | null;
  log: LogFn;
}

export interface RouteResult {
  status: number;
  via: "whatsapp" | "sms" | "none";
}

function parseBody(raw: string): { phone: string; message: string } | null {
  try {
    const data = JSON.parse(raw) as { to?: unknown; message?: unknown };
    if (typeof data.to === "string" && typeof data.message === "string" && data.to) {
      return { phone: data.to, message: data.message };
    }
  } catch {
    // handled by the caller: unparseable bodies go straight to the fallback
  }
  return null;
}

async function forwardToFallback(raw: string, deps: RouterDeps): Promise<boolean> {
  if (!deps.fallback) {
    deps.log("error", "fallback_not_configured");
    return false;
  }
  try {
    const res = await deps.fetch(deps.fallback.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: deps.fallback.authorization },
      body: raw,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) deps.log("error", "fallback_failed", { status: res.status });
    return res.ok;
  } catch (err) {
    deps.log("error", "fallback_failed", { error: String(err) });
    return false;
  }
}

/** Routes one Traccar SMS request: WhatsApp when the user opted in, SMS fallback otherwise. Never drops an alert silently. */
export async function handleSms(rawBody: string, deps: RouterDeps): Promise<RouteResult> {
  const parsed = parseBody(rawBody);
  let reason = "unparseable_body";

  if (parsed) {
    const masked = maskPhone(parsed.phone);
    reason = "not_opted_in";
    if (!deps.whatsapp) {
      reason = "whatsapp_not_configured";
    } else {
      let enabled = false;
      try {
        enabled = await deps.optIn.isEnabled(parsed.phone);
      } catch (err) {
        reason = "lookup_failed";
        deps.log("warn", "optin_lookup_failed", { error: String(err) });
      }
      if (enabled) {
        try {
          await sendWhatsApp(deps.whatsapp, parsed.phone, parsed.message, deps.fetch);
          deps.log("info", "sent", { via: "whatsapp", phone: masked });
          return { status: 200, via: "whatsapp" };
        } catch (err) {
          reason = "whatsapp_failed";
          deps.log("warn", "whatsapp_failed", { phone: masked, error: String(err) });
        }
      }
    }
    deps.log("info", "falling_back", { reason, phone: masked });
  } else {
    deps.log("warn", "falling_back", { reason });
  }

  if (await forwardToFallback(rawBody, deps)) {
    deps.log("info", "sent", { via: "sms", reason, ...(parsed ? { phone: maskPhone(parsed.phone) } : {}) });
    return { status: 200, via: "sms" };
  }
  return { status: 502, via: "none" };
}
