/**
 * Messages that reach people without email: app notifications (Web Push to
 * a phone or PC where the app is installed and allowed to notify), WhatsApp
 * (Meta's Cloud API, Twilio or MSG91) and SMS (Twilio or MSG91).
 *
 * Everything is configured by the platform administrator in /admin →
 * Messages (settings group "messaging"). Codes and messages try the
 * channels in the configured order and fall back to the next one when a
 * channel is not set up, has no recipient, or fails.
 *
 * Every attempt is written to message_log with the number masked. A
 * one-time code is never written there, except in TEST MODE, where nothing
 * is sent to anybody and the message text (code included) is kept as
 * `preview` so the administrator can read it in /admin.
 *
 * A note on WhatsApp. A business may only START a conversation with an
 * approved template. Free text works only inside the 24 hours after the
 * person last wrote to the business, which a code or a set-up link never
 * is. So codes use an Authentication template (the code is body variable 1
 * and the copy-code button's parameter), and any other message uses a
 * "message" template with one body variable that carries the whole text.
 */
import { normalizePhone as normalizeIdentityPhone } from "./identity.ts";
import type { Ctx } from "./types.ts";
import { decrypt } from "./crypto.ts";
import { sendPush, vapidKeysValid, type FetchLike, type PushOptions, type Vapid } from "./webpush.ts";

export type Channel = "push" | "whatsapp" | "sms";
export const CHANNELS: readonly Channel[] = ["push", "whatsapp", "sms"];

export type { FetchLike } from "./webpush.ts";

/** What sendCode and sendText answer. `to` is already masked. */
export type SendResult =
  | { sent: true; channel: Channel; to: string; test: boolean }
  | { sent: false; reason: string };

export interface ChannelStatus {
  channel: Channel;
  /** "web push", "meta", "twilio", "msg91", or null when switched off. */
  provider: string | null;
  /** Every setting it needs is there (and readable). */
  configured: boolean;
  /** It will be tried: configured, or test mode is on. And it is in the order. */
  usable: boolean;
  /** What is missing, in the words the settings use. */
  missing: string[];
}

export interface ChannelsInfo {
  order: Channel[];
  testMode: boolean;
  channels: Record<Channel, ChannelStatus>;
  /** The usable ones, in the order they are tried. */
  usable: Channel[];
}

/* ------------------------------------------------------------ settings */

interface Config {
  order: Channel[];
  testMode: boolean;
  codeMinutes: number;
  productName: string;
  push: { vapid: Vapid | null; missing: string[] };
  whatsapp: {
    provider: "off" | "meta" | "twilio" | "msg91";
    missing: string[];
    meta: { phoneNumberId: string; token: string; codeTemplate: string; linkTemplate: string; language: string };
    twilio: { sid: string; token: string; from: string; codeSid: string; linkSid: string };
    msg91: { key: string; number: string; codeTemplate: string; linkTemplate: string; language: string };
  };
  sms: {
    provider: "off" | "twilio" | "msg91";
    missing: string[];
    twilio: { sid: string; token: string; from: string };
    msg91: { key: string; codeTemplate: string; textTemplate: string; variable: string };
  };
}

const UNREADABLE = "(saved, but it cannot be read: PF_SECRET_KEY has changed or is not set. Save it again.)";

async function loadConfig(ctx: Ctx): Promise<Config> {
  const v = await ctx.store.settings();
  const text = (k: string) => (v[`messaging.${k}`] ?? "").trim();
  /* A secret is stored encrypted; one that will not decrypt is as good as
     missing, and the administrator is told why. */
  const secret = (k: string): { value: string; unreadable: boolean } => {
    const raw = text(k);
    if (!raw) return { value: "", unreadable: false };
    const plain = decrypt(raw);
    return plain === null ? { value: "", unreadable: true } : { value: plain.trim(), unreadable: false };
  };
  const need = (missing: string[], label: string, value: string, unreadable = false) => {
    if (unreadable) missing.push(`${label} ${UNREADABLE}`);
    else if (!value) missing.push(label);
  };

  const order = text("channelOrder").split(",").map((s) => s.trim().toLowerCase())
    .filter((s, i, all): s is Channel => (CHANNELS as readonly string[]).includes(s) && all.indexOf(s) === i);

  /* push */
  const pushMissing: string[] = [];
  const pub = text("vapidPublicKey");
  const priv = secret("vapidPrivateKey");
  const subject = text("vapidSubject");
  need(pushMissing, "App notifications: public key", pub);
  need(pushMissing, "App notifications: private key", priv.value, priv.unreadable);
  if (!subject) pushMissing.push("App notifications: contact");
  else if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/i.test(subject)) {
    pushMissing.push("App notifications: contact (it must start with mailto: or https://)");
  }
  if (pub && priv.value && !vapidKeysValid({ publicKey: pub, privateKey: priv.value })) {
    pushMissing.push("App notifications: the saved keys do not make a pair. Make new keys.");
  }
  const vapid = pushMissing.length === 0 ? { publicKey: pub, privateKey: priv.value, subject } : null;

  /* WhatsApp */
  const waProvider = (["meta", "twilio", "msg91"].includes(text("whatsappProvider")) ? text("whatsappProvider") : "off") as Config["whatsapp"]["provider"];
  const metaToken = secret("metaAccessToken");
  const twToken = secret("twilioAuthToken");
  const m91Key = secret("msg91AuthKey");
  const msg91Wa = {
    key: m91Key.value, number: text("msg91WhatsappNumber").replace(/\D/g, ""),
    codeTemplate: text("msg91CodeTemplate"), linkTemplate: text("msg91LinkTemplate"),
    language: text("msg91Language") || "en",
  };
  const meta = {
    phoneNumberId: text("metaPhoneNumberId"), token: metaToken.value,
    codeTemplate: text("metaCodeTemplate"), linkTemplate: text("metaLinkTemplate"),
    language: text("metaLanguage") || "en",
  };
  const twilioWa = {
    sid: text("twilioAccountSid"), token: twToken.value, from: text("twilioWhatsappFrom").replace(/^whatsapp:/i, ""),
    codeSid: text("twilioCodeContentSid"), linkSid: text("twilioLinkContentSid"),
  };
  const waMissing: string[] = [];
  if (waProvider === "meta") {
    need(waMissing, "Meta: phone number ID", meta.phoneNumberId);
    need(waMissing, "Meta: access token", meta.token, metaToken.unreadable);
    need(waMissing, "Meta: code template", meta.codeTemplate);
  } else if (waProvider === "twilio") {
    need(waMissing, "Twilio: account SID", twilioWa.sid);
    need(waMissing, "Twilio: auth token", twilioWa.token, twToken.unreadable);
    need(waMissing, "Twilio: WhatsApp from", twilioWa.from);
    need(waMissing, "Twilio: code template SID", twilioWa.codeSid);
  } else if (waProvider === "msg91") {
    need(waMissing, "MSG91: auth key", msg91Wa.key, m91Key.unreadable);
    need(waMissing, "MSG91: WhatsApp number", msg91Wa.number);
    need(waMissing, "MSG91: code template", msg91Wa.codeTemplate);
  }

  /* SMS */
  const smsProvider = (["twilio", "msg91"].includes(text("smsProvider")) ? text("smsProvider") : "off") as Config["sms"]["provider"];
  const twilioSms = { sid: twilioWa.sid, token: twToken.value, from: text("twilioSmsFrom") };
  const msg91Sms = {
    key: m91Key.value, codeTemplate: text("msg91SmsCodeTemplate"), textTemplate: text("msg91SmsTextTemplate"),
    variable: text("msg91SmsVariable") || "var1",
  };
  const smsMissing: string[] = [];
  if (smsProvider === "twilio") {
    need(smsMissing, "Twilio: account SID", twilioSms.sid);
    need(smsMissing, "Twilio: auth token", twilioSms.token, twToken.unreadable);
    need(smsMissing, "Twilio: SMS from", twilioSms.from);
  } else if (smsProvider === "msg91") {
    need(smsMissing, "MSG91: auth key", msg91Sms.key, m91Key.unreadable);
    need(smsMissing, "MSG91: SMS code template ID", msg91Sms.codeTemplate);
  }

  const minutes = Number(text("codeMinutes"));
  return {
    order,
    testMode: text("testMode") === "1",
    codeMinutes: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 10,
    productName: (v["branding.productName"] ?? "").trim() || "Control Center",
    push: { vapid, missing: pushMissing },
    whatsapp: { provider: waProvider, missing: waMissing, meta, twilio: twilioWa, msg91: msg91Wa },
    sms: { provider: smsProvider, missing: smsMissing, twilio: twilioSms, msg91: msg91Sms },
  };
}

function statusOf(cfg: Config): ChannelsInfo {
  const inOrder = (c: Channel) => cfg.order.includes(c);
  const push: ChannelStatus = {
    channel: "push", provider: "web push",
    configured: cfg.push.vapid !== null, usable: false, missing: cfg.push.missing,
  };
  const whatsapp: ChannelStatus = {
    channel: "whatsapp", provider: cfg.whatsapp.provider === "off" ? null : cfg.whatsapp.provider,
    configured: cfg.whatsapp.provider !== "off" && cfg.whatsapp.missing.length === 0, usable: false,
    missing: cfg.whatsapp.missing,
  };
  const sms: ChannelStatus = {
    channel: "sms", provider: cfg.sms.provider === "off" ? null : cfg.sms.provider,
    configured: cfg.sms.provider !== "off" && cfg.sms.missing.length === 0, usable: false,
    missing: cfg.sms.missing,
  };
  const all = { push, whatsapp, sms };
  /* Test mode sends nothing, so it needs no account: every channel in the
     order is tried, and the whole flow can be walked before anything is
     connected. */
  for (const c of CHANNELS) all[c].usable = inOrder(c) && (all[c].configured || cfg.testMode);
  return { order: cfg.order, testMode: cfg.testMode, channels: all, usable: cfg.order.filter((c) => all[c].usable) };
}

/** Which channels are configured and usable, and what each is missing. */
export async function channels(ctx: Ctx): Promise<ChannelsInfo> {
  return statusOf(await loadConfig(ctx));
}

/** The public VAPID key a browser subscribes with, or null when app
 *  notifications are not set up. */
export async function pushPublicKey(ctx: Ctx): Promise<string | null> {
  return (await loadConfig(ctx)).push.vapid?.publicKey ?? null;
}

/* -------------------------------------------------------------- phones */

/**
 * A phone number as +<digits> (E.164), or null when it cannot be one.
 * A local number (050 123 4567) is read as the default country's.
 */
/** A phone number as +971501234567, or null when there is none or it cannot
    be read. One set of rules for the whole product: server/identity.ts. */
export function normalizePhone(raw: string | null | undefined): string | null {
  try { return normalizeIdentityPhone(raw); } catch { return null; }
}

/* Country codes this business is likely to see, longest first. Only used
   to decide how much of a number to show. */
const COUNTRY_CODES = [
  "971", "966", "965", "973", "968", "974", "962", "961", "963", "964", "967", "970", "212", "213", "216", "218",
  "249", "880", "977", "234", "254", "251", "255", "256", "20", "90", "98", "92", "91", "94", "63", "62", "60",
  "65", "66", "84", "86", "81", "82", "44", "33", "49", "39", "34", "31", "61", "27", "7", "1",
];

/** "+971 •• ••• 4567": enough to recognise your own number, no more. */
export function maskPhone(phone: string | null | undefined): string {
  const e164 = normalizePhone(phone);
  if (!e164) return "a phone number";
  const digits = e164.slice(1);
  const cc = COUNTRY_CODES.find((c) => digits.startsWith(c)) ?? digits.slice(0, 2);
  return `+${cc} •• ••• ${digits.slice(-4)}`;
}

const PUSH_TO = "this phone's app";

/* ---------------------------------------------------------------- log */

interface LogRow {
  userId: number | null; channel: Channel; provider: string | null; purpose: string;
  to: string | null; status: "sent" | "failed" | "test"; error?: string | null;
  ref?: string | null; preview?: string | null;
}

async function writeLog(ctx: Ctx, r: LogRow): Promise<void> {
  await ctx.store.run(
    `INSERT INTO message_log (at, user_id, channel, provider, purpose, to_masked, status, error, provider_ref, preview)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [Date.now(), r.userId, r.channel, r.provider, r.purpose.slice(0, 40), r.to, r.status,
      r.error ? r.error.slice(0, 300) : null, r.ref ? r.ref.slice(0, 120) : null,
      r.status === "test" ? (r.preview ?? null) : null],
  ).catch((e) => {
    /* A log row that cannot be written must not turn a sent code into an error. */
    console.error(`[messaging] could not write the message log: ${(e as Error).message}`);
  });
}

/** A provider's error, trimmed, with anything secret taken out of it. */
function cleanError(text: string, secrets: string[]): string {
  let out = text.replace(/\s+/g, " ").trim();
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("••••");
  return out.slice(0, 300) || "No reason given.";
}

/* ----------------------------------------------------------- providers */

interface ProviderAnswer { ok: boolean; ref: string | null; error: string | null }

async function readJson(res: { text(): Promise<string> }): Promise<Record<string, unknown> | null> {
  try { return JSON.parse(await res.text()) as Record<string, unknown>; } catch { return null; }
}

async function call(fetchImpl: FetchLike, url: string, init: Parameters<FetchLike>[1]): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null } | { ok: false; status: null; json: null; error: string }> {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
    return { ok: res.ok, status: res.status, json: await readJson(res) };
  } catch (e) {
    return { ok: false, status: null, json: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Meta WhatsApp Cloud API: one template message. */
async function metaTemplate(
  cfg: Config["whatsapp"]["meta"], fetchImpl: FetchLike, to: string,
  template: { name: string; body: string; copyCode: boolean },
): Promise<ProviderAnswer> {
  const components: unknown[] = [{ type: "body", parameters: [{ type: "text", text: template.body }] }];
  /* An authentication template's copy-code button carries the code too. */
  if (template.copyCode) {
    components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: template.body }] });
  }
  const r = await call(fetchImpl, `https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: to.replace(/^\+/, ""),
      type: "template",
      template: { name: template.name, language: { code: cfg.language }, components },
    }),
  });
  if ("error" in r) return { ok: false, ref: null, error: r.error };
  if (r.ok) {
    const id = (r.json?.messages as Array<{ id?: string }> | undefined)?.[0]?.id ?? null;
    return { ok: true, ref: id, error: null };
  }
  const err = r.json?.error as { message?: string; code?: number; error_data?: { details?: string } } | undefined;
  const detail = [err?.message, err?.error_data?.details].filter(Boolean).join(" ");
  return { ok: false, ref: null, error: `Meta ${r.status}${err?.code ? ` (${err.code})` : ""}: ${detail || "no reason given"}` };
}

/** Twilio Messages: SMS, or WhatsApp with a content template. */
async function twilioMessage(
  cfg: { sid: string; token: string }, fetchImpl: FetchLike, form: Record<string, string>,
): Promise<ProviderAnswer> {
  const r = await call(fetchImpl, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.sid)}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${cfg.sid}:${cfg.token}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(form).toString(),
  });
  if ("error" in r) return { ok: false, ref: null, error: r.error };
  if (r.ok) return { ok: true, ref: typeof r.json?.sid === "string" ? r.json.sid : null, error: null };
  const code = r.json?.code;
  const message = typeof r.json?.message === "string" ? r.json.message : "no reason given";
  return { ok: false, ref: null, error: `Twilio ${r.status}${code ? ` (${code})` : ""}: ${message}` };
}

/* MSG91. The request shapes follow MSG91's published examples; the first
   real send from /admin → Messages is the check that they still hold. Both
   APIs can answer 200 with an error in the body, so the body decides. */
function msg91Answer(r: Awaited<ReturnType<typeof call>>): ProviderAnswer {
  if ("error" in r) return { ok: false, ref: null, error: r.error };
  const j = r.json ?? {};
  const failed = !r.ok || j.type === "error" || j.status === "fail" || j.status === "error" || j.hasError === true;
  if (!failed) {
    const ref = [j.request_id, j.message, j.data].find((x) => typeof x === "string") as string | undefined;
    return { ok: true, ref: ref ?? null, error: null };
  }
  const detail = [j.message, j.errors, j.error].find((x) => x) ?? "no reason given";
  return { ok: false, ref: null, error: `MSG91 ${r.status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}` };
}

/** MSG91 WhatsApp: one template message, from the number integrated in MSG91. */
async function msg91WhatsApp(
  cfg: Config["whatsapp"]["msg91"], fetchImpl: FetchLike, to: string,
  template: { name: string; body: string; copyCode: boolean },
): Promise<ProviderAnswer> {
  const components: Record<string, unknown> = { body_1: { type: "text", value: template.body } };
  /* an authentication template's copy-code button carries the code too */
  if (template.copyCode) components.button_1 = { subtype: "url", type: "text", value: template.body };
  return msg91Answer(await call(fetchImpl, "https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/", {
    method: "POST",
    headers: { authkey: cfg.key, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      integrated_number: cfg.number,
      content_type: "template",
      payload: {
        messaging_product: "whatsapp",
        type: "template",
        template: {
          name: template.name,
          language: { code: cfg.language, policy: "deterministic" },
          to_and_components: [{ to: [to.replace(/^\+/, "")], components }],
        },
      },
    }),
  }));
}

/** MSG91 SMS: a template (flow) with one variable carrying the code or the text. */
async function msg91Sms(
  cfg: Config["sms"]["msg91"], fetchImpl: FetchLike, to: string, templateId: string, value: string,
): Promise<ProviderAnswer> {
  return msg91Answer(await call(fetchImpl, "https://control.msg91.com/api/v5/flow", {
    method: "POST",
    headers: { authkey: cfg.key, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      template_id: templateId,
      short_url: "0",
      recipients: [{ mobiles: to.replace(/^\+/, ""), [cfg.variable]: value }],
    }),
  }));
}

/* ----------------------------------------------------------------- push */

interface SubRow { id: number; endpoint: string; p256dh: string; auth: string; failures: number }

/** After this many failures in a row a subscription is dropped. */
const MAX_PUSH_FAILURES = 10;

async function subsOf(ctx: Ctx, userId: number): Promise<SubRow[]> {
  return ctx.store.query<SubRow>(
    "SELECT id, endpoint, p256dh, auth, failures FROM push_subscriptions WHERE user_id = ? ORDER BY id", [userId]);
}

async function pushToSubs(
  ctx: Ctx, subs: SubRow[], payload: unknown, vapid: Vapid, fetchImpl: FetchLike, opts: PushOptions = {},
): Promise<{ delivered: number; errors: string[] }> {
  const results = await Promise.all(subs.map((s) => sendPush(s, payload, vapid, fetchImpl, opts)));
  let delivered = 0;
  const errors: string[] = [];
  const now = Date.now();
  for (let i = 0; i < subs.length; i++) {
    const r = results[i];
    const s = subs[i];
    if (r.ok) {
      delivered++;
      await ctx.store.run("UPDATE push_subscriptions SET last_ok_at = ?, failures = 0 WHERE id = ?", [now, s.id]);
    } else if (r.gone || s.failures + 1 >= MAX_PUSH_FAILURES) {
      /* The browser dropped it (uninstalled, permission withdrawn), or it
         has not worked for a long time: nothing will ever arrive there. */
      await ctx.store.run("DELETE FROM push_subscriptions WHERE id = ?", [s.id]);
      errors.push(r.gone ? "a device has switched notifications off" : (r.error ?? "failed"));
    } else {
      await ctx.store.run("UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?", [s.id]);
      errors.push(r.error ?? "failed");
    }
  }
  return { delivered, errors };
}

export interface PushPayload { title: string; body: string; url?: string | null; tag?: string }

/**
 * Push to every device a person has switched notifications on for. Real
 * pushes, whatever test mode says: test mode is about codes and messages,
 * and a notification to the person's own device costs nothing.
 */
export async function pushToUser(
  ctx: Ctx, userId: number, payload: PushPayload,
  opts: PushOptions & { fetchImpl?: FetchLike } = {},
): Promise<{ devices: number; delivered: number; errors: string[]; ready: boolean }> {
  const cfg = await loadConfig(ctx);
  const subs = await subsOf(ctx, userId);
  if (!cfg.push.vapid) return { devices: subs.length, delivered: 0, errors: [], ready: false };
  if (subs.length === 0) return { devices: 0, delivered: 0, errors: [], ready: true };
  const out = await pushToSubs(ctx, subs, toPayload(payload), cfg.push.vapid, opts.fetchImpl ?? defaultFetch(), opts);
  return { devices: subs.length, ...out, ready: true };
}

function toPayload(p: PushPayload) {
  return {
    title: p.title.slice(0, 120),
    body: p.body.slice(0, 600),
    url: safeUrl(p.url),
    tag: p.tag ?? null,
  };
}

/** Only a path on this site: a notification never opens somewhere else. */
function safeUrl(url: string | null | undefined): string {
  if (!url || !url.startsWith("/") || url.startsWith("//") || url.includes("\\")) return "/dashboard";
  return url.slice(0, 500);
}

const defaultFetch = (): FetchLike => fetch as unknown as FetchLike;

/* ------------------------------------------------------------- deliver */

interface DeliverInput {
  userId: number;
  phone: string | null;
  purpose: string;
  /** The words that go out. */
  text: string;
  /** A one-time code, when this is one: it goes in the template variable. */
  code: string | null;
  url?: string | null;
  fetchImpl?: FetchLike;
  /** Only these channels (the administrator's "send a test" uses it). */
  only?: Channel[];
}

async function deliver(ctx: Ctx, input: DeliverInput): Promise<SendResult> {
  const cfg = await loadConfig(ctx);
  const info = statusOf(cfg);
  const fetchImpl = input.fetchImpl ?? defaultFetch();
  const phone = normalizePhone(input.phone);
  const masked = phone ? maskPhone(phone) : null;
  const isCode = input.code !== null;
  const order = input.only ? info.usable.filter((c) => input.only!.includes(c)) : info.usable;
  const secrets = [input.code ?? "", cfg.whatsapp.meta.token, cfg.whatsapp.twilio.token, cfg.whatsapp.msg91.key];

  if (order.length === 0) {
    return { sent: false, reason: "Messages are not set up yet. The administrator sets them up in /admin → Messages." };
  }

  let tried = 0;
  let noRecipient = 0;
  for (const channel of order) {
    if (channel === "push") {
      const subs = await subsOf(ctx, input.userId);
      if (subs.length === 0) { noRecipient++; continue; }
      tried++;
      if (cfg.testMode) {
        await writeLog(ctx, { userId: input.userId, channel, provider: "web push", purpose: input.purpose, to: PUSH_TO, status: "test", preview: input.text });
        return { sent: true, channel, to: PUSH_TO, test: true };
      }
      const out = await pushToSubs(ctx, subs, toPayload({
        title: isCode ? "Your code" : cfg.productName,
        body: input.text,
        url: input.url ?? null,
        /* a second code replaces the first on the lock screen */
        tag: `${isCode ? "code" : "msg"}-${input.purpose}`,
      }), cfg.push.vapid!, fetchImpl, isCode
        ? { ttl: cfg.codeMinutes * 60, urgency: "high", topic: `code-${input.purpose}` }
        : { ttl: 86_400, urgency: "normal" });
      if (out.delivered > 0) {
        await writeLog(ctx, { userId: input.userId, channel, provider: "web push", purpose: input.purpose, to: PUSH_TO, status: "sent", ref: `${out.delivered} of ${subs.length} devices` });
        return { sent: true, channel, to: PUSH_TO, test: false };
      }
      await writeLog(ctx, { userId: input.userId, channel, provider: "web push", purpose: input.purpose, to: PUSH_TO, status: "failed", error: cleanError(out.errors.join("; "), secrets) });
      continue;
    }

    if (!phone || !masked) { noRecipient++; continue; }

    if (channel === "whatsapp") {
      const provider = cfg.whatsapp.provider === "off" ? null : cfg.whatsapp.provider;
      /* A message that is not a code needs the message template. */
      const template = cfg.whatsapp.provider === "meta"
        ? (isCode ? cfg.whatsapp.meta.codeTemplate : cfg.whatsapp.meta.linkTemplate)
        : cfg.whatsapp.provider === "msg91"
          ? (isCode ? cfg.whatsapp.msg91.codeTemplate : cfg.whatsapp.msg91.linkTemplate)
          : (isCode ? cfg.whatsapp.twilio.codeSid : cfg.whatsapp.twilio.linkSid);
      if (!cfg.testMode && !template) continue;
      tried++;
      if (cfg.testMode) {
        await writeLog(ctx, { userId: input.userId, channel, provider, purpose: input.purpose, to: masked, status: "test", preview: input.text });
        return { sent: true, channel, to: masked, test: true };
      }
      const answer = cfg.whatsapp.provider === "meta"
        ? await metaTemplate(cfg.whatsapp.meta, fetchImpl, phone, {
          name: template, body: isCode ? input.code! : input.text, copyCode: isCode,
        })
        : cfg.whatsapp.provider === "msg91"
        ? await msg91WhatsApp(cfg.whatsapp.msg91, fetchImpl, phone, {
          name: template, body: isCode ? input.code! : input.text, copyCode: isCode,
        })
        : await twilioMessage(cfg.whatsapp.twilio, fetchImpl, {
          From: `whatsapp:${cfg.whatsapp.twilio.from}`,
          To: `whatsapp:${phone}`,
          ContentSid: template,
          ContentVariables: JSON.stringify({ 1: isCode ? input.code! : input.text }),
        });
      await writeLog(ctx, {
        userId: input.userId, channel, provider, purpose: input.purpose, to: masked,
        status: answer.ok ? "sent" : "failed", ref: answer.ref,
        error: answer.error ? cleanError(answer.error, secrets) : null,
      });
      if (answer.ok) return { sent: true, channel, to: masked, test: false };
      continue;
    }

    /* sms */
    const smsProvider = cfg.sms.provider === "off" ? null : cfg.sms.provider;
    /* MSG91 sends only approved templates: a message that is not a code
       needs the text template, and is skipped without one. */
    const m91Template = isCode ? cfg.sms.msg91.codeTemplate : cfg.sms.msg91.textTemplate;
    if (!cfg.testMode && smsProvider === "msg91" && !m91Template) continue;
    tried++;
    if (cfg.testMode) {
      await writeLog(ctx, { userId: input.userId, channel, provider: smsProvider, purpose: input.purpose, to: masked, status: "test", preview: input.text });
      return { sent: true, channel, to: masked, test: true };
    }
    const answer = smsProvider === "msg91"
      ? await msg91Sms(cfg.sms.msg91, fetchImpl, phone, m91Template, isCode ? input.code! : input.text)
      : await twilioMessage(cfg.sms.twilio, fetchImpl, { From: cfg.sms.twilio.from, To: phone, Body: input.text });
    await writeLog(ctx, {
      userId: input.userId, channel, provider: smsProvider, purpose: input.purpose, to: masked,
      status: answer.ok ? "sent" : "failed", ref: answer.ref,
      error: answer.error ? cleanError(answer.error, secrets) : null,
    });
    if (answer.ok) return { sent: true, channel, to: masked, test: false };
  }

  if (tried === 0) {
    return {
      sent: false,
      reason: noRecipient > 0
        ? "There is no phone number or app on record to send it to."
        : "None of the ways to send it is ready. The administrator can check /admin → Messages.",
    };
  }
  return { sent: false, reason: "We could not send it just now. Try again in a few minutes." };
}

/* ------------------------------------------------------------ the API */

/** The words of a code message. */
export function codeText(code: string, minutes: number): string {
  return `Your code is ${code}. It expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

/**
 * Send a one-time code by the first channel that works, in the configured
 * order: the person's app (if they have switched notifications on),
 * WhatsApp, then SMS. Never logs the code, except as the test-mode preview.
 */
export async function sendCode(ctx: Ctx, input: {
  userId: number; phone: string | null; purpose: string; code: string;
  fetchImpl?: FetchLike; only?: Channel[];
}): Promise<SendResult> {
  const cfg = await loadConfig(ctx);
  return deliver(ctx, {
    userId: input.userId, phone: input.phone, purpose: input.purpose,
    text: codeText(input.code, cfg.codeMinutes), code: input.code,
    fetchImpl: input.fetchImpl, only: input.only,
  });
}

/**
 * Send a message that is not a code, such as a set-up link. WhatsApp uses
 * the "message" template (Meta: messaging.metaLinkTemplate, Twilio:
 * messaging.twilioLinkContentSid) with the whole text as variable 1, and
 * is skipped when that template is not set. SMS and push send the text.
 */
export async function sendText(ctx: Ctx, input: {
  userId: number; phone: string | null; purpose: string; text: string; url?: string | null;
  fetchImpl?: FetchLike; only?: Channel[];
}): Promise<SendResult> {
  const text = input.text.trim().slice(0, 1000);
  if (!text) return { sent: false, reason: "There is nothing to send." };
  return deliver(ctx, {
    userId: input.userId, phone: input.phone, purpose: input.purpose,
    text, code: null, url: input.url ?? null, fetchImpl: input.fetchImpl, only: input.only,
  });
}

/**
 * A notification in the bell AND on the person's devices. `url` is a path
 * on this site, opened when the notification is tapped.
 */
export async function notifyUser(ctx: Ctx, userId: number, n: {
  title: string; body: string; url?: string | null; kind?: string; fetchImpl?: FetchLike;
}): Promise<{ id: number | null; delivered: number }> {
  const now = Date.now();
  const url = n.url ? safeUrl(n.url) : null;
  const r = await ctx.store.run(
    `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref, pushed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ${ctx.store.dialect === "postgres" ? "RETURNING id" : ""}`,
    [userId, now, n.kind ?? "message", n.title.slice(0, 200), n.body.slice(0, 2000), url ? "url" : null, url, now]);
  const out = await pushToUser(ctx, userId, {
    title: n.title, body: n.body, url, tag: r.lastId ? `n-${r.lastId}` : undefined,
  }, { fetchImpl: n.fetchImpl });
  return { id: r.lastId ?? null, delivered: out.delivered };
}

/**
 * Push the notifications written in the last hour that have not been
 * pushed yet (at most 100), and mark them. Every module that writes a
 * notifications row (a task assigned, leave decided) reaches phones this
 * way without knowing about push. Called after every write request and by
 * the scheduled jobs. Each row is claimed before it is pushed, so two runs
 * at once never push the same one twice.
 */
export async function pushPending(ctx: Ctx, opts: { fetchImpl?: FetchLike; now?: number } = {}): Promise<{ notifications: number; delivered: number }> {
  const cfg = await loadConfig(ctx);
  if (!cfg.push.vapid) return { notifications: 0, delivered: 0 };
  const now = opts.now ?? Date.now();
  const rows = await ctx.store.query<{
    id: number; user_id: number; title: string; body: string | null; link_kind: string | null; link_ref: string | null;
  }>(
    `SELECT id, user_id, title, body, link_kind, link_ref FROM notifications
      WHERE pushed_at IS NULL AND at >= ?
        AND user_id IN (SELECT user_id FROM push_subscriptions)
      ORDER BY at LIMIT 100`,
    [now - 3_600_000]);
  const fetchImpl = opts.fetchImpl ?? defaultFetch();
  const subsBy = new Map<number, SubRow[]>();
  let notifications = 0;
  let delivered = 0;
  for (const n of rows) {
    const claimed = await ctx.store.run(
      "UPDATE notifications SET pushed_at = ? WHERE id = ? AND pushed_at IS NULL", [now, n.id]);
    if (claimed.changes === 0) continue;
    if (!subsBy.has(n.user_id)) subsBy.set(n.user_id, await subsOf(ctx, n.user_id));
    const subs = subsBy.get(n.user_id)!;
    if (subs.length === 0) continue;
    const url = n.link_kind ? ctx.u.link(n.link_kind, n.link_ref ?? "", n.title).href : "/dashboard";
    const out = await pushToSubs(ctx, subs, toPayload({
      title: n.title, body: n.body ?? "", url, tag: `n-${n.id}`,
    }), cfg.push.vapid, fetchImpl);
    notifications++;
    delivered += out.delivered;
    /* a subscription dropped on the way is not tried again in this run */
    if (out.errors.length) subsBy.set(n.user_id, await subsOf(ctx, n.user_id));
  }
  return { notifications, delivered };
}
