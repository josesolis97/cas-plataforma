import type { FallbackConfig } from "./router";
import type { TraccarAccess } from "./optin";
import type { WhatsAppConfig } from "./whatsapp";

export interface Config {
  port: number;
  inboundToken: string;
  traccar: TraccarAccess;
  optInCacheSeconds: number;
  whatsapp: WhatsAppConfig | null;
  fallback: FallbackConfig | null;
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): Config {
  const get = (key: string, fallback = ""): string => (env[key] ?? "").trim() || fallback;
  const inboundToken = get("INBOUND_TOKEN");
  if (!inboundToken) throw new Error("INBOUND_TOKEN is required");
  if (inboundToken === "change-me") throw new Error("INBOUND_TOKEN still has the .env.example placeholder");

  const waToken = get("WA_TOKEN");
  const waPhoneId = get("WA_PHONE_NUMBER_ID");
  const waTemplate = get("WA_TEMPLATE_NAME");
  const whatsapp: WhatsAppConfig | null =
    waToken && waPhoneId && waTemplate
      ? {
          token: waToken,
          phoneNumberId: waPhoneId,
          apiVersion: get("WA_API_VERSION", "v23.0"),
          templateName: waTemplate,
          templateLang: get("WA_TEMPLATE_LANG", "es_AR"),
          stripArgentineNine: get("WA_AR_STRIP_9", "true").toLowerCase() !== "false",
        }
      : null;

  const fallbackUrl = get("FALLBACK_SMS_URL");
  const ttl = Number(get("OPT_IN_CACHE_SECONDS", "60"));

  return {
    port: Number(get("PORT", "3000")),
    inboundToken,
    traccar: {
      url: get("TRACCAR_URL", "http://traccar-app:8082"),
      user: get("TRACCAR_USER"),
      password: get("TRACCAR_PASSWORD"),
    },
    optInCacheSeconds: Number.isFinite(ttl) && ttl >= 0 ? ttl : 60,
    whatsapp,
    fallback: fallbackUrl ? { url: fallbackUrl, authorization: get("FALLBACK_SMS_AUTHORIZATION") } : null,
  };
}
