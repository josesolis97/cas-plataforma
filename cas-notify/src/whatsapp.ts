import { toWhatsAppNumber } from "./phone";

export interface WhatsAppConfig {
  token: string;
  phoneNumberId: string;
  apiVersion: string;
  templateName: string;
  templateLang: string;
  stripArgentineNine: boolean;
}

const MAX_PARAM_LENGTH = 1000;

/** Meta rejects newlines, tabs and runs of 5+ spaces in template parameters. */
export function sanitizeTemplateParam(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, MAX_PARAM_LENGTH).trim();
  return clean || "-";
}

export async function sendWhatsApp(
  config: WhatsAppConfig,
  phone: string,
  message: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const url = `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: toWhatsAppNumber(phone, config.stripArgentineNine),
      type: "template",
      template: {
        name: config.templateName,
        language: { code: config.templateLang },
        components: [{ type: "body", parameters: [{ type: "text", text: sanitizeTemplateParam(message) }] }],
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`WhatsApp API answered ${res.status}: ${detail}`);
  }
}
