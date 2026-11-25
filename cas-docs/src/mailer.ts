import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { SmtpConfig } from "./config";

/** What the alert worker needs to send a message. */
export interface MailMessage {
  to: string[];
  subject: string;
  text: string;
  html?: string;
}

/** Rejects only with `MailError`. */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/**
 * The only failure the rest of the app ever sees. It carries the SMTP error code and the SMTP reply code and nothing
 * else: the library message and the server's reply text can echo addresses, the user name or auth details.
 */
export class MailError extends Error {
  readonly code?: string;
  readonly responseCode?: number;

  constructor(fields: { code?: string; responseCode?: number } = {}) {
    super("smtp send failed");
    if (fields.code !== undefined) this.code = fields.code;
    if (fields.responseCode !== undefined) this.responseCode = fields.responseCode;
  }
}

MailError.prototype.name = "MailError"; // on the prototype so it is not an own (serialised) field

/** The slice of a nodemailer transporter that the mailer uses; tests inject a fake. */
export interface MailTransport {
  sendMail(message: Record<string, unknown>): Promise<unknown>;
}

export interface MailerDeps {
  createTransport?: (options: SMTPTransport.Options) => MailTransport;
}

// Well under the 8 s forced shutdown exit: a hung server must not hold the process.
const CONNECTION_TIMEOUT_MS = 3000;
const GREETING_TIMEOUT_MS = 3000;
const SOCKET_TIMEOUT_MS = 5000;
const IMPLICIT_TLS_PORT = 465;

export function smtpTransportOptions(smtp: SmtpConfig): SMTPTransport.Options {
  const implicitTls = smtp.port === IMPLICIT_TLS_PORT;
  return {
    host: smtp.host,
    port: smtp.port,
    secure: implicitTls,
    // Never fall back to plaintext on the STARTTLS ports.
    ...(implicitTls ? {} : { requireTLS: true }),
    auth: { user: smtp.user, pass: smtp.password },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    // nodemailer logs envelopes, addresses and (with debug) the whole dialogue.
    logger: false,
    debug: false,
    // Messages are built from our own strings only.
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

const CODE = /^[A-Z][A-Z0-9_]{1,31}$/;

/** Keeps only an error code like `EAUTH` and a numeric SMTP reply code; everything else is dropped. */
function toMailError(err: unknown): MailError {
  const src = (typeof err === "object" && err !== null ? err : {}) as { code?: unknown; responseCode?: unknown };
  const code = typeof src.code === "string" && CODE.test(src.code) ? src.code : undefined;
  const rc = src.responseCode;
  const responseCode = typeof rc === "number" && Number.isInteger(rc) && rc >= 100 && rc <= 599 ? rc : undefined;
  return new MailError({ ...(code !== undefined ? { code } : {}), ...(responseCode !== undefined ? { responseCode } : {}) });
}

const hasLineBreak = (s: string): boolean => /[\r\n]/.test(s);

const complete = (smtp: SmtpConfig | null | undefined): smtp is SmtpConfig =>
  !!smtp && !!smtp.host && !!smtp.user && !!smtp.password && !!smtp.from && Number.isInteger(smtp.port) && smtp.port > 0;

/**
 * SMTP mailer. Unconfigured (`null` or an incomplete set) it never creates a transport and every send fails with
 * `MailError("UNCONFIGURED")`. The transport is created on the first send, so building a mailer never connects.
 */
export function createMailer(smtp: SmtpConfig | null | undefined, deps: MailerDeps = {}): Mailer {
  const make = deps.createTransport ?? ((options: SMTPTransport.Options): MailTransport => nodemailer.createTransport(options));
  let transport: MailTransport | null = null;
  return {
    async send(message) {
      if (!complete(smtp)) throw new MailError({ code: "UNCONFIGURED" });
      if (message.to.length === 0 || message.to.some(hasLineBreak) || hasLineBreak(message.subject)) throw new MailError({ code: "EINVALID" });
      try {
        transport ??= make(smtpTransportOptions(smtp));
        const info = (await transport.sendMail({
          from: smtp.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html !== undefined ? { html: message.html } : {}),
        })) as { accepted?: unknown } | undefined;
        if (Array.isArray(info?.accepted) && info.accepted.length === 0) throw new MailError({ code: "ENOACCEPT" });
      } catch (err) {
        throw err instanceof MailError ? err : toMailError(err);
      }
    },
  };
}
