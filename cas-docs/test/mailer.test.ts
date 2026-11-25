import { test } from "node:test";
import assert from "node:assert/strict";
import { MailError, createMailer, smtpTransportOptions } from "../src/mailer";
import type { MailTransport } from "../src/mailer";
import { serialize } from "../src/log";

const SMTP = { host: "smtp.example.com", port: 587, user: "mail-user-xyz", password: "p4ss-SECRET-w0rd", from: "alerts@example.com" };

interface Sent {
  [k: string]: unknown;
}

function fake(behaviour: (msg: Sent) => unknown = () => ({ accepted: ["a@x.com"], rejected: [] })) {
  const created: Record<string, unknown>[] = [];
  const sent: Sent[] = [];
  const transport: MailTransport = {
    sendMail: async (msg) => {
      sent.push(msg as Sent);
      const r = behaviour(msg as Sent);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const createTransport = (options: object): MailTransport => {
    created.push(options as Record<string, unknown>);
    return transport;
  };
  return { created, sent, createTransport };
}

const MSG = { to: ["a@x.com", "b@y.com"], subject: "[CAS] Asunto", text: "cuerpo", html: "<p>cuerpo</p>" };

// ---- transport options (R16-R18, gate C5) ----

test("port 587 uses STARTTLS with requireTLS and no implicit TLS", () => {
  const o = smtpTransportOptions(SMTP);
  assert.equal(o.host, "smtp.example.com");
  assert.equal(o.port, 587);
  assert.equal(o.secure, false);
  assert.equal(o.requireTLS, true);
  assert.deepEqual(o.auth, { user: "mail-user-xyz", pass: "p4ss-SECRET-w0rd" });
});

test("port 465 uses implicit TLS; any other port still requires STARTTLS", () => {
  const o465 = smtpTransportOptions({ ...SMTP, port: 465 });
  assert.equal(o465.secure, true);
  assert.notEqual(o465.requireTLS, true);
  const o25 = smtpTransportOptions({ ...SMTP, port: 25 });
  assert.equal(o25.secure, false);
  assert.equal(o25.requireTLS, true);
});

test("timeouts stay under the shutdown budget and the nodemailer logger and debug are off", () => {
  for (const port of [587, 465]) {
    const o = smtpTransportOptions({ ...SMTP, port });
    assert.equal(o.connectionTimeout, 3000);
    assert.equal(o.greetingTimeout, 3000);
    assert.equal(o.socketTimeout, 5000);
    assert.equal(o.logger, false);
    assert.equal(o.debug, false);
    assert.equal(o.pool, undefined);
    assert.equal(o.disableFileAccess, true);
    assert.equal(o.disableUrlAccess, true);
  }
});

// ---- sending ----

test("send builds one message from the configured sender and hands the recipients over", async () => {
  const f = fake();
  const mailer = createMailer(SMTP, { createTransport: f.createTransport });
  await mailer.send(MSG);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0]!.from, "alerts@example.com");
  assert.deepEqual(f.sent[0]!.to, ["a@x.com", "b@y.com"]);
  assert.equal(f.sent[0]!.subject, "[CAS] Asunto");
  assert.equal(f.sent[0]!.text, "cuerpo");
  assert.equal(f.sent[0]!.html, "<p>cuerpo</p>");
  assert.equal(f.created.length, 1);
  assert.equal(f.created[0]!.port, 587);
});

test("send without an html part sends text only, and the transport is reused across sends", async () => {
  const f = fake();
  const mailer = createMailer(SMTP, { createTransport: f.createTransport });
  await mailer.send({ to: ["a@x.com"], subject: "s", text: "t" });
  await mailer.send({ to: ["a@x.com"], subject: "s2", text: "t2" });
  assert.equal("html" in f.sent[0]!, false);
  assert.equal(f.sent.length, 2);
  assert.equal(f.created.length, 1);
});

// ---- unconfigured (S19, R17) ----

test("an unconfigured mailer fails with a MailError and never creates a transport", async () => {
  for (const smtp of [null, undefined, { ...SMTP, password: "" }, { ...SMTP, host: "" }, { ...SMTP, user: "" }, { ...SMTP, from: "" }]) {
    const f = fake();
    const mailer = createMailer(smtp, { createTransport: f.createTransport });
    await assert.rejects(mailer.send(MSG), (e: unknown) => e instanceof MailError && e.code === "UNCONFIGURED");
    assert.equal(f.created.length, 0);
    assert.equal(f.sent.length, 0);
  }
});

// ---- failures (S20, R18, gate C5) ----

test("failures are rethrown as MailError with only code and responseCode", async () => {
  const leak = Object.assign(new Error(`535 5.7.8 Authentication failed for ${SMTP.user} password ${SMTP.password} a@x.com`), {
    code: "EAUTH",
    responseCode: 535,
    response: `535 5.7.8 bad credentials for ${SMTP.user}`,
    command: "AUTH PLAIN",
  });
  const f = fake(() => leak);
  const mailer = createMailer(SMTP, { createTransport: f.createTransport });
  let caught: unknown;
  try {
    await mailer.send(MSG);
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof MailError);
  assert.equal(caught.code, "EAUTH");
  assert.equal(caught.responseCode, 535);
  assert.equal(caught.message, "smtp send failed");
  assert.equal(caught.cause, undefined);
  const everything = [caught.message, caught.stack ?? "", JSON.stringify(caught), String(caught), serialize("error", "x", { err: caught }), Object.keys(caught).join(",")].join("\n");
  for (const secret of [SMTP.password, SMTP.user, "a@x.com", "bad credentials", "AUTH PLAIN", "535 5.7.8"]) {
    assert.ok(!everything.includes(secret), `leaked ${secret}`);
  }
  assert.deepEqual(Object.keys(caught).sort(), ["code", "responseCode"]);
});

test("unknown or unsafe error fields are dropped, so a free-text code cannot smuggle secrets", async () => {
  const cases: Array<[Error, string | undefined, number | undefined]> = [
    [Object.assign(new Error("x"), { code: "ETIMEDOUT" }), "ETIMEDOUT", undefined],
    [Object.assign(new Error("x"), { code: `login ${SMTP.password} failed`, responseCode: 421 }), undefined, 421],
    [Object.assign(new Error("x"), { code: 12, responseCode: "550" }), undefined, undefined],
    [Object.assign(new Error("x"), { responseCode: 9999 }), undefined, undefined],
    [new Error(`boom ${SMTP.password}`), undefined, undefined],
  ];
  for (const [err, code, responseCode] of cases) {
    const f = fake(() => err);
    const mailer = createMailer(SMTP, { createTransport: f.createTransport });
    await assert.rejects(mailer.send(MSG), (e: unknown) => {
      assert.ok(e instanceof MailError);
      assert.equal(e.code, code);
      assert.equal(e.responseCode, responseCode);
      assert.ok(!JSON.stringify(e).includes(SMTP.password) && !e.message.includes(SMTP.password));
      return true;
    });
  }
  // a non-Error rejection is handled too
  const weird = createMailer(SMTP, { createTransport: () => ({ sendMail: () => Promise.reject("string failure with " + SMTP.password) }) });
  await assert.rejects(weird.send(MSG), (e: unknown) => e instanceof MailError && e.message === "smtp send failed" && e.code === undefined);
});

test("a failure to create the transport is also a MailError", async () => {
  const mailer = createMailer(SMTP, {
    createTransport: () => {
      throw Object.assign(new Error(`bad config ${SMTP.password}`), { code: "ECONFIG" });
    },
  });
  await assert.rejects(mailer.send(MSG), (e: unknown) => e instanceof MailError && e.code === "ECONFIG" && !e.message.includes(SMTP.password));
});

test("a send that no recipient accepted is a failure; a partial accept is a success", async () => {
  const none = createMailer(SMTP, { createTransport: fake(() => ({ accepted: [], rejected: ["a@x.com", "b@y.com"] })).createTransport });
  await assert.rejects(none.send(MSG), (e: unknown) => e instanceof MailError && e.code === "ENOACCEPT");
  const partial = createMailer(SMTP, { createTransport: fake(() => ({ accepted: ["a@x.com"], rejected: ["b@y.com"] })).createTransport });
  await partial.send(MSG);
});

// ---- header safety ----

test("CR or LF in recipients or subject is refused before anything is sent", async () => {
  const bad = [
    { ...MSG, to: ["a@x.com\r\nBcc: evil@z.com"] },
    { ...MSG, to: ["a@x.com", "b@y.com\n"] },
    { ...MSG, subject: "ok\r\nBcc: evil@z.com" },
    { ...MSG, to: [] },
  ];
  for (const msg of bad) {
    const f = fake();
    const mailer = createMailer(SMTP, { createTransport: f.createTransport });
    await assert.rejects(mailer.send(msg), (e: unknown) => e instanceof MailError && e.code === "EINVALID");
    assert.equal(f.sent.length, 0);
  }
});
