/**
 * A mailbox for each person: mail_boxes, mail_messages, mail_attachments.
 *
 *   In   Resend receives mail for the mail domain (Settings → Email → Mail
 *        domain) and posts an email.received event to /api/mail/inbound.
 *        receive() checks the signature, fetches the body and attachments
 *        from Resend, and files a copy in the mailbox of every person it was
 *        addressed to, with a notification (bell and phone).
 *   Out  sendFromMailbox() sends through the Resend API from the person's
 *        own address, with the threading headers when it is a reply.
 *
 * Both need the Resend API key (Settings → Email), whatever sends the
 * product's own emails. Resend retries an event that is not answered 2xx,
 * and every event is filed once, so a failed fetch is simply tried again.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Ctx } from "./types.ts";
import type { Querier } from "./db.ts";
import { decrypt } from "./crypto.ts";
import { featuresOff } from "../lib/domain/features.ts";
import { EMAIL_RE, mailConfig, sender, type Sender } from "./mailer.ts";
/** fetch, or a stand-in for it in tests. */
export type MailFetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> }>;

/** A signed event older or newer than this is refused (a replayed one). */
const TOLERANCE_S = 5 * 60;
/* ponytail: attachments are kept in the database as base64, up to this much
   per email; a bigger one is listed with no file. Move them to object storage
   if mail volume makes the database heavy. */
export const MAX_STORED_BYTES = 15 * 1024 * 1024;

export interface BoxSetup { apiKey: string; secret: string; domain: string; missing: string[] }

export async function boxSetup(ctx: Ctx): Promise<BoxSetup> {
  const cfg = await mailConfig(ctx);
  const v = await ctx.store.settings();
  const raw = (v["email.inboundSecret"] ?? "").trim();
  const secret = raw ? (decrypt(raw) ?? "").trim() : "";
  const domain = (v["email.mailDomain"] ?? "").trim().toLowerCase().replace(/^@/, "");
  const missing: string[] = [];
  if (!cfg.apiKey) missing.push("Resend API key");
  if (!domain) missing.push("Mail domain");
  if (!secret) missing.push(raw ? "Receiving webhook secret (saved, but it cannot be read: save it again)" : "Receiving webhook secret");
  return { apiKey: cfg.apiKey, secret, domain, missing };
}

/** Svix's signature, which Resend's webhooks carry: HMAC-SHA256 over
 *  "id.timestamp.body" with the base64 secret after "whsec_". */
export function verifyWebhook(secret: string, raw: string, h: Record<string, string | undefined>, nowS = Math.floor(Date.now() / 1000)): boolean {
  const id = h["svix-id"], ts = h["svix-timestamp"], sigs = h["svix-signature"];
  if (!secret || !id || !ts || !sigs) return false;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(nowS - t) > TOLERANCE_S) return false;
  const expected = createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${id}.${ts}.${raw}`).digest();
  return sigs.split(" ").some((s) => {
    const [version, b64] = s.split(",");
    if (version !== "v1" || !b64) return false;
    const got = Buffer.from(b64, "base64");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/** "Name <a@b.com>" → { addr: "a@b.com", name: "Name" }. */
export function parseAddress(s: string): { addr: string; name: string | null } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(s ?? "");
  if (m) return { addr: m[2].trim().toLowerCase(), name: m[1].trim() || null };
  return { addr: String(s ?? "").trim().toLowerCase(), name: null };
}

const list = (x: unknown): string[] => (Array.isArray(x) ? x : x ? [x] : []).map(String).filter(Boolean);

interface Received {
  id: string; from: string; to: unknown; cc: unknown; received_for?: unknown; subject?: string;
  text?: string | null; html?: string | null; message_id?: string | null;
  headers?: Record<string, string>; authentication?: Record<string, string>;
  attachments?: Array<{ id: string; filename?: string; content_type?: string; size?: number }>;
}

async function getJson<T>(fetchImpl: MailFetch, url: string, key: string): Promise<T> {
  const r = await fetchImpl(url, { method: "GET", headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
  const text = await r.text();
  if (!r.ok) throw new Error(`Resend answered ${r.status} for ${url.replace(/\/emails\/receiving\/.*/, "/emails/receiving/…")}`);
  return JSON.parse(text) as T;
}

/** The webhook. Answers what the route sends back to Resend. */
export async function receive(
  ctx: Ctx, raw: string, headers: Record<string, string | undefined>,
  fetchImpl: MailFetch = fetch as unknown as MailFetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const setup = await boxSetup(ctx);
  if (!setup.secret) return { status: 503, body: { error: "Receiving is not set up." } };
  if (!verifyWebhook(setup.secret, raw, headers)) return { status: 401, body: { error: "The signature does not match." } };
  let event: { type?: string; data?: { email_id?: string } };
  try { event = JSON.parse(raw); } catch { return { status: 400, body: { error: "Not JSON." } }; }
  if (event.type !== "email.received") return { status: 200, body: { ignored: event.type ?? "no type" } };
  const emailId = String(event.data?.email_id ?? "");
  if (!emailId) return { status: 400, body: { error: "No email_id." } };

  const store = ctx.store;
  if (await store.one("SELECT id FROM mail_messages WHERE provider_id = ? AND direction = 'in'", [emailId])) {
    return { status: 200, body: { duplicate: true } };
  }
  /* Without the key the body cannot be fetched; a 503 makes Resend try again later. */
  if (!setup.apiKey) return { status: 503, body: { error: "The Resend API key is not set." } };

  const base = `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`;
  const email = await getJson<Received>(fetchImpl, `${base}?html_format=cid`, setup.apiKey);

  /* The files: fetched now, while Resend's links are fresh. */
  const files: Array<{ filename: string; contentType: string | null; size: number; data: string | null }> = [];
  if (email.attachments?.length) {
    const found = await getJson<{ data: Array<{ filename?: string; content_type?: string; size?: number; download_url?: string }> }>(
      fetchImpl, `${base}/attachments?limit=100`, setup.apiKey);
    let kept = 0;
    for (const a of found.data ?? []) {
      const size = Number(a.size ?? 0);
      let data: string | null = null;
      if (a.download_url?.startsWith("https://") && kept + size <= MAX_STORED_BYTES) {
        const r = await fetchImpl(a.download_url, { method: "GET", headers: {}, signal: AbortSignal.timeout(60_000) });
        if (!r.ok) throw new Error(`An attachment could not be downloaded (${r.status}).`);
        const bytes = Buffer.from(await r.arrayBuffer());
        data = bytes.toString("base64");
        kept += bytes.length;
      }
      files.push({ filename: (a.filename || "attachment").slice(0, 200), contentType: a.content_type ?? null, size, data });
    }
  }

  const sender = parseAddress(email.headers?.from ?? email.from);
  const to = list(email.to).map((a) => parseAddress(a).addr);
  const cc = list(email.cc).map((a) => parseAddress(a).addr);
  const recipients = [...new Set([...list(email.received_for).map((a) => parseAddress(a).addr), ...to, ...cc])];
  const boxes = recipients.length
    ? await store.query<{ id: number; user_id: number }>(
      `SELECT id, user_id FROM mail_boxes WHERE active = 1 AND address IN (${recipients.map(() => "?").join(", ")})`, recipients)
    : [];
  const auth = email.authentication ? ["spf", "dkim", "dmarc"].map((k) => `${k}=${email.authentication![k] ?? "unknown"}`).join(" ") : null;
  const subject = (email.subject ?? "").slice(0, 500) || "(no subject)";
  const now = Date.now();
  /* Mailboxes switched off: the mail is still filed, so none is lost, but
     nobody is told about an email they cannot open. */
  const tell = !featuresOff(await store.settings()).includes("mail");
  const returning = store.dialect === "postgres" ? " RETURNING id" : "";

  await store.tx(async (t) => {
    for (const box of boxes.length ? boxes : [null]) {
      const ins = await t.run(
        `INSERT INTO mail_messages (mailbox_id, direction, provider_id, message_id, in_reply_to, refs, from_addr, from_name,
           to_addrs, cc_addrs, subject, body_text, body_html, at, folder, auth)
         VALUES (?, 'in', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'inbox', ?)${returning}`,
        [box?.id ?? null, emailId, email.message_id ?? null, email.headers?.["in-reply-to"] ?? null, email.headers?.references ?? null,
          sender.addr, sender.name, to.join(", "), cc.join(", ") || null, subject, email.text ?? null, email.html ?? null, now, auth]);
      const messageId = ins.lastId;
      for (const f of files) {
        await t.run("INSERT INTO mail_attachments (message_id, filename, content_type, size, data) VALUES (?, ?, ?, ?, ?)",
          [messageId, f.filename, f.contentType, f.size, f.data]);
      }
      if (box && tell) {
        await t.run(
          `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref) VALUES (?, ?, 'mail', ?, ?, 'url', ?)`,
          [box.user_id, now, `New email from ${(sender.name ?? sender.addr).slice(0, 120)}`, subject, `/dashboard/mail?id=${messageId}`]);
      }
    }
  });
  return { status: 200, body: { filed: boxes.length || 0 } };
}

export interface Outgoing { to: string[]; cc?: string[]; subject: string; text: string; replyTo?: number | null }

/** Send from a person's own mailbox and keep a copy in their Sent. */
export async function sendFromMailbox(ctx: Ctx, userId: number, m: Outgoing, send?: Sender): Promise<{ id: number | null }> {
  const store = ctx.store;
  const bad = ctx.bad;
  const box = await store.one<{ id: number; address: string; name: string }>(
    "SELECT b.id, b.address, u.name FROM mail_boxes b JOIN users u ON u.id = b.user_id WHERE b.user_id = ? AND b.active = 1", [userId]);
  if (!box) bad("You do not have a mailbox yet. Whoever manages Team & access can give you one.", 403);
  const to = m.to.map((a) => a.trim().toLowerCase()).filter(Boolean);
  const cc = (m.cc ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean);
  if (to.length === 0) bad("Who is it to? Add at least one address.");
  const wrong = [...to, ...cc].find((a) => !EMAIL_RE.test(a));
  if (wrong) bad(`${wrong} does not look like an email address.`);
  if (to.length + cc.length > 20) bad("Send it to 20 addresses at most.");
  const subject = m.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 300) || "(no subject)";
  const text = m.text.slice(0, 100_000);
  if (!text.trim()) bad("Write something before you send it.");

  let headers: Record<string, string> | undefined;
  if (m.replyTo) {
    const orig = await store.one<{ message_id: string | null; refs: string | null }>(
      "SELECT message_id, refs FROM mail_messages WHERE id = ? AND mailbox_id = ?", [m.replyTo, box!.id]);
    if (!orig) bad("We cannot find the email you are replying to.", 404);
    if (orig!.message_id) {
      headers = { "In-Reply-To": orig!.message_id, References: `${orig!.refs ?? ""} ${orig!.message_id}`.trim() };
    }
  }

  const cfg = await mailConfig(ctx);
  if (!cfg.enabled) bad("Email is switched off at the moment, so nothing was sent. Keep a copy of what you wrote.", 503);
  let deliver = send;
  if (!deliver) {
    if (!cfg.apiKey) bad("Email is not set up yet: the Resend API key is missing (Settings → Email).", 503);
    deliver = sender({ ...cfg, transport: "resend" });
  }
  const name = box!.name.replace(/["<>\r\n]/g, "").trim();
  let providerId: string | null;
  try {
    providerId = await deliver({ from: name ? `${name} <${box!.address}>` : box!.address, to: to.join(", "), cc, subject, text, headers });
  } catch (e) {
    console.error(`[mail] send failed: ${e instanceof Error ? e.message : String(e)}`);
    bad("The email could not be sent. Try again in a minute.", 502);
  }
  const now = Date.now();
  const r = await store.run(
    `INSERT INTO mail_messages (mailbox_id, direction, provider_id, in_reply_to, refs, from_addr, from_name, to_addrs, cc_addrs,
       subject, body_text, at, read_at, folder)
     VALUES (?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent')${store.dialect === "postgres" ? " RETURNING id" : ""}`,
    [box!.id, providerId!, headers?.["In-Reply-To"] ?? null, headers?.References ?? null, box!.address, name || null,
      to.join(", "), cc.join(", ") || null, subject, text, now, now]);
  return { id: r.lastId };
}

/* ------------------------------------------------- addresses, given out */


async function mailDomain(store: Querier): Promise<string> {
  const row = await store.one<{ value: string | null }>("SELECT value FROM settings WHERE key = 'email.mailDomain'");
  return (row?.value ?? "").trim().toLowerCase().replace(/^@/, "");
}

/** "Ahmed K." → "ahmed.k": the part before the @, from the username, else the name. */
export function localPart(p: { username?: string | null; name?: string | null; email?: string | null; id: number }): string {
  const tidy = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9.\-\s]/g, "")
    .trim().replace(/\s+/g, ".").replace(/\.{2,}/g, ".").replace(/^[.-]+|[.-]+$/g, "").slice(0, 40);
  for (const s of [p.username, p.name, p.email?.split("@")[0]]) {
    const t = s ? tidy(s) : "";
    if (t) return t;
  }
  return `user${p.id}`;
}

/**
 * Give a person their own mailbox address on the mail domain, if the domain
 * is set and they have none yet (a mailbox someone switched off stays off).
 * A taken address gets a number: ahmed, ahmed2, ahmed3. Returns the address,
 * or null when nothing was given.
 */
export async function giveMailbox(store: Querier, userId: number, domain?: string): Promise<string | null> {
  const d = domain ?? await mailDomain(store);
  if (!d) return null;
  if (await store.one("SELECT id FROM mail_boxes WHERE user_id = ?", [userId])) return null;
  const u = await store.one<{ username: string | null; name: string | null; email: string | null }>(
    "SELECT username, name, email FROM users WHERE id = ? AND active = 1", [userId]);
  if (!u) return null;
  const base = localPart({ ...u, id: userId });
  for (let n = 1; n < 100; n++) {
    const address = `${n === 1 ? base : `${base}${n}`}@${d}`;
    const r = await store.run(
      "INSERT INTO mail_boxes (user_id, address, active, created_at) VALUES (?, ?, 1, ?) ON CONFLICT DO NOTHING",
      [userId, address, Date.now()]);
    if (r.changes > 0) return address;
    /* the person got one meanwhile (another request): theirs stands */
    if (await store.one("SELECT id FROM mail_boxes WHERE user_id = ?", [userId])) return null;
  }
  return null;
}

/**
 * The mail domain was saved: everyone active without a mailbox gets one, and
 * addresses on the old domain move to the new one (their mail stays).
 */
export async function mailDomainChanged(store: Querier, oldDomain: string | null): Promise<{ given: number; moved: number }> {
  const d = await mailDomain(store);
  if (!d) return { given: 0, moved: 0 };
  let moved = 0;
  const old = (oldDomain ?? "").trim().toLowerCase().replace(/^@/, "");
  if (old && old !== d) {
    for (const b of await store.query<{ id: number; address: string }>("SELECT id, address FROM mail_boxes WHERE address LIKE ?", [`%@${old}`])) {
      const next = `${b.address.slice(0, -old.length - 1)}@${d}`;
      const r = await store.run("UPDATE mail_boxes SET address = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM mail_boxes WHERE address = ?)",
        [next, b.id, next]);
      moved += r.changes;
    }
  }
  let given = 0;
  for (const p of await store.query<{ id: number }>(
    "SELECT id FROM users WHERE active = 1 AND id NOT IN (SELECT user_id FROM mail_boxes) ORDER BY id")) {
    if (await giveMailbox(store, Number(p.id), d)) given++;
  }
  return { given, moved };
}
