import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeTemplateParam, sendWhatsApp } from "../src/whatsapp";

test("sanitizeTemplateParam collapses newlines, tabs and long space runs", () => {
  assert.equal(sanitizeTemplateParam("  a\nb\t\tc      d \r\n"), "a b c d");
});

test("sanitizeTemplateParam caps the length", () => {
  const out = sanitizeTemplateParam("x".repeat(5000));
  assert.equal(out.length, 1000);
});

test("sanitizeTemplateParam never returns an empty string", () => {
  assert.equal(sanitizeTemplateParam("  \n "), "-");
});

const wa = {
  token: "tok",
  phoneNumberId: "123",
  apiVersion: "v23.0",
  templateName: "cas_alerta",
  templateLang: "es_AR",
  stripArgentineNine: true,
};

test("sendWhatsApp posts a template message to the Graph API", async () => {
  let seen: { url: string; init?: RequestInit } | undefined;
  const fetchMock: typeof fetch = async (input, init) => {
    seen = { url: String(input), init };
    return Response.json({ messages: [{ id: "wamid" }] });
  };
  await sendWhatsApp(wa, "+5491112345678", "Línea 1\nLínea 2", fetchMock);
  assert.equal(seen?.url, "https://graph.facebook.com/v23.0/123/messages");
  assert.equal(new Headers(seen?.init?.headers).get("authorization"), "Bearer tok");
  assert.deepEqual(JSON.parse(String(seen?.init?.body)), {
    messaging_product: "whatsapp",
    to: "541112345678",
    type: "template",
    template: {
      name: "cas_alerta",
      language: { code: "es_AR" },
      components: [{ type: "body", parameters: [{ type: "text", text: "Línea 1 Línea 2" }] }],
    },
  });
});

test("sendWhatsApp throws on non 2xx", async () => {
  const fetchMock: typeof fetch = async () => new Response("bad", { status: 400 });
  await assert.rejects(sendWhatsApp(wa, "+5491112345678", "x", fetchMock), /400/);
});
