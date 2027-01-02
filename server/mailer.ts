/**
 * Email: Settings → Email, the outgoing queue, and the two ways it leaves.
 *
 *   SMTP              any mailbox (Microsoft 365, Google Workspace, ZeptoMail),
 *                     through nodemailer. Railway blocks outbound SMTP below
 *                     its Pro plan.
 *   Resend email API  one HTTPS request, so it works on any Railway plan.
 *
 * Nothing sends an email directly: queueMail() writes it to email_outbox and
 * the email.queue job (server/jobs.ts) sends what is due, at most
 * email.perHour an hour, retrying on email.backoffMinutes until
 * email.maxTries. Staff are reached by app notification, WhatsApp or SMS
 * (server/messaging.ts); email goes to the people who read it: the daily
 * digest, the monthly scorecard to customers, and an order to its supplier.
 *
 * email.enabled is the master switch: off, nothing leaves, people's own
 * mailboxes included. Each kind below has its own switch under it, and one
 * switched off is not sent, then or later, even when it was already queued.
 */
import nodemailer from "nodemailer";
import type { Ctx } from "./types.ts";
import type { Querier } from "./db.ts";
import { decrypt } from "./crypto.ts";

export interface Mail {
  to: string; subject: string; text: string; html?: string | null;
  /** A person's own mailbox: their address instead of the sender's, cc and threading headers. */
  from?: string; cc?: string[]; headers?: Record<string, string>;
}
export type Sender = (m: Mail) => Promise<string | null>;

export interface MailConfig {
  enabled: boolean;
  transport: "smtp" | "resend";
  /** what has to be filled in before anything can be sent */
  missing: string[];
  from: string;
  replyTo: string | null;
  appAddress: string;
  perHour: number;
  maxTries: number;
  timeoutMs: number;
  backoffMs: number[];
  smtp: { host: string; port: number; security: string; user: string; password: string };
  apiKey: string;
}

/** The product's own emails, by email_outbox.kind: the setting that switches each, and its standard. */
export const EMAIL_KINDS: Record<string, { setting: string; on: boolean }> = {
  digest: { setting: "email.digestEnabled", on: true },
  scorecard: { setting: "outreach.scorecardEnabled", on: false },
  order: { setting: "email.ordersEnabled", on: true },
};

export async function emailKindOn(ctx: Ctx, kind: string): Promise<boolean> {
  const k = EMAIL_KINDS[kind];
  return k ? ctx.u.flag(k.setting, k.on) : true;
}

const UNREADABLE = "(saved, but it cannot be read: PF_SECRET_KEY has changed or is not set. Save it again.)";
export const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export async function mailConfig(ctx: Ctx): Promise<MailConfig> {
  const v = await ctx.store.settings();
  const text = (k: string) => (v[`email.${k}`] ?? "").trim();
  const num = (k: string, d: number) => { const n = Number(text(k)); return Number.isFinite(n) && n > 0 ? n : d; };
  const secret = (k: string) => {
    const raw = text(k);
    if (!raw) return { value: "", unreadable: false };
    const plain = decrypt(raw);
    return plain === null ? { value: "", unreadable: true } : { value: plain.trim(), unreadable: false };
  };
  const transport = text("transport") === "resend" ? "resend" : "smtp";
  const missing: string[] = [];
  const address = text("senderAddress");
  if (!address) missing.push("Sender address");
  else if (!EMAIL_RE.test(address)) missing.push("Sender address (it does not look like an email address)");

  const password = secret("password");
  const apiKey = secret("apiKey");
  if (transport === "smtp") {
    if (!text("host")) missing.push("SMTP host");
    if (password.unreadable) missing.push(`SMTP password ${UNREADABLE}`);
  } else if (apiKey.unreadable) missing.push(`Resend API key ${UNREADABLE}`);
  else if (!apiKey.value) missing.push("Resend API key");

  const name = text("senderName").replace(/["<>\r\n]/g, "");
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "";
  return {
    enabled: text("enabled") === "1",
    transport, missing,
    from: name && address ? `${name} <${address}>` : address,
    replyTo: EMAIL_RE.test(text("replyTo")) ? text("replyTo") : null,
    appAddress: (text("appAddress") || railway).replace(/\/+$/, ""),
    perHour: num("perHour", 120),
    maxTries: num("maxTries", 5),
    timeoutMs: num("timeoutSec", 30) * 1000,
    backoffMs: (text("backoffMinutes") || "1,5,15,60,240").split(",").map(Number).filter((n) => n > 0).map((n) => n * 60_000),
    smtp: { host: text("host"), port: num("port", 587), security: text("security") || "starttls", user: text("user"), password: password.value },
    apiKey: apiKey.value,
  };
}

/** A function that sends one email the configured way and returns the provider's id for it. */
export function sender(cfg: MailConfig): Sender {
  if (cfg.transport === "resend") {
    return async (m) => {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: m.from ?? cfg.from, to: m.to.split(",").map((a) => a.trim()).filter(Boolean), subject: m.subject, text: m.text,
          ...(m.html ? { html: m.html } : {}), ...(!m.from && cfg.replyTo ? { reply_to: cfg.replyTo } : {}),
          ...(m.cc?.length ? { cc: m.cc } : {}), ...(m.headers ? { headers: m.headers } : {}),
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      const body = await r.json().catch(() => ({})) as { id?: string; message?: string };
      if (!r.ok) throw new Error(`Resend refused it (${r.status}): ${body.message ?? r.statusText}`);
      return body.id ?? null;
    };
  }
  const s = cfg.smtp;
  const t = nodemailer.createTransport({
    host: s.host, port: s.port,
    secure: s.security === "tls", requireTLS: s.security === "starttls", ignoreTLS: s.security === "none",
    auth: s.user ? { user: s.user, pass: s.password } : undefined,
    connectionTimeout: cfg.timeoutMs, greetingTimeout: cfg.timeoutMs, socketTimeout: cfg.timeoutMs,
  });
  return async (m) => {
    const info = await t.sendMail({
      from: m.from ?? cfg.from, to: m.to, subject: m.subject, text: m.text,
      ...(m.html ? { html: m.html } : {}), ...(!m.from && cfg.replyTo ? { replyTo: cfg.replyTo } : {}),
      ...(m.cc?.length ? { cc: m.cc } : {}), ...(m.headers ? { headers: m.headers } : {}),
    });
    return info.messageId ?? null;
  };
}

/** Put an email in the queue. With a dedupe key, a second one for the same
 *  key is dropped; returns whether it was queued. */
export async function queueMail(store: Querier, m: Mail & { kind: string; dedupe?: string | null }, now = Date.now()): Promise<boolean> {
  if (!EMAIL_RE.test(m.to)) return false;
  const r = await store.run(
    `INSERT INTO email_outbox (kind, dedupe, to_addr, subject, body_text, body_html, created_at, next_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe) DO NOTHING`,
    [m.kind, m.dedupe ?? null, m.to, m.subject.slice(0, 300), m.text, m.html ?? null, now, now]);
  return r.changes > 0;
}

const plural = (n: number, one: string) => `${n.toLocaleString("en-GB")} ${one}${n === 1 ? "" : "s"}`;

/** Send what is due. The email.queue job. `send` replaces the real sender in tests. */
export async function sendQueue(ctx: Ctx, now = Date.now(), send?: Sender): Promise<string> {
  const s = ctx.store;
  const cfg = await mailConfig(ctx);
  /* First, so it happens whatever stops the sending below. Nothing is kept for
     later: a digest or an order that went out weeks after it was written, when
     somebody switched email back on, would be wrong by then. */
  const off: string[] = [];
  for (const k of Object.keys(EMAIL_KINDS)) if (!(await emailKindOn(ctx, k))) off.push(k);
  const dropped = (await s.run(
    `UPDATE email_outbox SET failed_at = ?, error = ? WHERE sent_at IS NULL AND failed_at IS NULL
        AND (created_at < ? OR (kind = 'digest' AND created_at < ?)${off.length ? ` OR kind IN (${off.map(() => "?").join(", ")})` : ""})`,
    [now, "Not sent: this kind of email was switched off, or it was out of date.", now - 3 * 86_400_000, now - 86_400_000, ...off])).changes;
  const waiting = Number((await s.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM email_outbox WHERE sent_at IS NULL AND failed_at IS NULL"))?.n ?? 0);
  if (!cfg.enabled) return `Email is off (Settings → Email); ${plural(waiting, "email")} waiting.`;
  if (cfg.missing.length) throw new Error(`Email is on but not set up: ${cfg.missing.join(", ")}. ${plural(waiting, "email")} waiting.`);

  const lastHour = Number((await s.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM email_outbox WHERE sent_at > ?", [now - 3_600_000]))?.n ?? 0);
  const room = Math.min(50, cfg.perHour - lastHour);
  if (room <= 0) return `The hourly limit of ${cfg.perHour} is reached; ${plural(waiting, "email")} waiting.`;

  const due = await s.query<{ id: number; to_addr: string; subject: string; body_text: string; body_html: string | null; tries: number; next_at: number }>(
    `SELECT id, to_addr, subject, body_text, body_html, tries, next_at FROM email_outbox
      WHERE sent_at IS NULL AND failed_at IS NULL AND next_at <= ? ORDER BY next_at, id LIMIT ?`, [now, room]);
  if (due.length === 0) return dropped ? `${plural(dropped, "email")} not sent: switched off or out of date.`
    : waiting ? `Nothing due; ${plural(waiting, "email")} waiting to retry.` : "Nothing to send.";

  const deliver = send ?? sender(cfg);
  let sent = 0, retry = 0, failed = 0;
  for (const m of due) {
    /* Take the row first, so another instance's run cannot send it too. */
    const took = await s.run("UPDATE email_outbox SET next_at = ? WHERE id = ? AND next_at = ? AND sent_at IS NULL",
      [now + 10 * 60_000, m.id, m.next_at]);
    if (took.changes === 0) continue;
    const tries = Number(m.tries) + 1;
    try {
      const ref = await deliver({ to: m.to_addr, subject: m.subject, text: m.body_text, html: m.body_html });
      await s.run("UPDATE email_outbox SET sent_at = ?, tries = ?, error = NULL, provider_ref = ? WHERE id = ?",
        [Date.now(), tries, ref?.slice(0, 200) ?? null, m.id]);
      sent++;
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).slice(0, 480);
      if (tries >= cfg.maxTries) {
        await s.run("UPDATE email_outbox SET tries = ?, error = ?, failed_at = ? WHERE id = ?", [tries, error, now, m.id]);
        failed++;
      } else {
        const wait = cfg.backoffMs[Math.min(tries - 1, cfg.backoffMs.length - 1)] ?? 60_000;
        await s.run("UPDATE email_outbox SET tries = ?, error = ?, next_at = ? WHERE id = ?", [tries, error, now + wait, m.id]);
        retry++;
      }
    }
  }
  return `${plural(sent, "email")} sent${retry ? `, ${retry} to retry` : ""}${failed ? `, ${failed} given up` : ""}.`;
}

/** Escape text for the HTML part of an email. */
export const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
