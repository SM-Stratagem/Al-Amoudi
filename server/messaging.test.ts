/**
 * Messaging and one-time codes (server/messaging.ts, server/otp.ts and the
 * routes in server/modules/messaging.ts).
 *
 * No message leaves this process: every provider is a fake fetch that
 * records what it was sent. Pushes are decrypted here with the subscriber's
 * own key pair, as the browser would.
 */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

const { getCtx } = await import("./ctx.ts");
const { handle } = await import("./gateway.ts");
const { userToSession } = await import("./session.ts");
const { encrypt } = await import("./crypto.ts");
const { SETTING_DEFS } = await import("./settings-defaults.ts");
const M = await import("./messaging.ts");
const OTP = await import("./otp.ts");
const { generateVapidKeys } = await import("./webpush.ts");
type FetchLike = import("./webpush.ts").FetchLike;
type SessionUser = import("./types.ts").SessionUser;

const OWNER = "owner@essaygroup.ae";
const DEV = "developer@sm-stratagem.com";

const ctx = await getCtx();

async function userId(email: string): Promise<number> {
  const row = await ctx.store.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [email]);
  assert.ok(row, `the fixture should hold ${email}`);
  return Number(row!.id);
}

async function as(email: string): Promise<SessionUser> {
  const row = await ctx.store.one<{
    id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number;
  }>("SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [email]);
  return userToSession(ctx, row!);
}

async function call(email: string, method: string, path: string, body?: unknown, query: Record<string, string> = {}) {
  return handle({ method, path, query, body, user: await as(email), headers: {} });
}

/* -------------------------------------------------------------- set-up */

const SECRET = new Set(SETTING_DEFS.filter((d) => d.type === "secret").map((d) => d.key));

/** Every messaging setting back to standard, then these. */
async function configure(values: Record<string, string>): Promise<void> {
  for (const d of SETTING_DEFS.filter((x) => x.group === "messaging")) {
    await ctx.store.setSetting(d.key, d.default);
  }
  for (const [k, v] of Object.entries(values)) {
    await ctx.store.setSetting(`messaging.${k}`, SECRET.has(`messaging.${k}`) && v ? encrypt(v) : v);
  }
  await ctx.store.run("DELETE FROM otp_codes");
  await ctx.store.run("DELETE FROM message_log");
  await ctx.store.run("DELETE FROM push_subscriptions");
}

const vapid = generateVapidKeys();
const PUSH = { vapidPublicKey: vapid.publicKey, vapidPrivateKey: vapid.privateKey, vapidSubject: "mailto:it@example.com" };
const META = { whatsappProvider: "meta", metaPhoneNumberId: "1098765", metaAccessToken: "EAAG-meta-token", metaCodeTemplate: "login_code", metaLinkTemplate: "setup_link" };
const TWILIO = {
  twilioAccountSid: "AC123", twilioAuthToken: "twilio-secret-token", twilioSmsFrom: "ALAMOUDI",
  twilioWhatsappFrom: "+14155550123", twilioCodeContentSid: "HXcode", twilioLinkContentSid: "HXlink",
};

interface Sent { url: string; headers: Record<string, string>; body: Uint8Array | string | undefined }

/** A fake network: answers by URL, records every call. */
function network(answer: (url: string) => { status: number; json?: unknown }) {
  const calls: Sent[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const a = answer(url);
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => JSON.stringify(a.json ?? {}) };
  };
  return { calls, fetchImpl };
}

const ok = (url: string) => url.includes("graph.facebook.com")
  ? { status: 200, json: { messages: [{ id: "wamid.1" }] } }
  : url.includes("twilio.com") ? { status: 201, json: { sid: "SM1" } } : { status: 201 };

/** A device that has switched notifications on: its keys are kept so the
 *  test can read what was pushed to it. */
async function device(uid: number, host = "fcm.googleapis.com") {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = randomBytes(16);
  const endpoint = `https://${host}/fcm/send/${randomBytes(8).toString("hex")}`;
  await ctx.store.run(
    "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device, created_at, failures) VALUES (?, ?, ?, ?, ?, ?, 0)",
    [uid, endpoint, ua.getPublicKey().toString("base64url"), auth.toString("base64url"), "Test phone", Date.now()]);
  return {
    endpoint,
    read(body: Uint8Array | string | undefined): { title: string; body: string; url: string; tag: string | null } {
      const b = Buffer.from(body as Uint8Array);
      const salt = b.subarray(0, 16);
      const asPublic = b.subarray(21, 21 + b[20]);
      const rec = b.subarray(21 + b[20]);
      const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]);
      const ikm = Buffer.from(hkdfSync("sha256", ua.computeSecret(asPublic), auth, keyInfo, 32));
      const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
      const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
      const d = createDecipheriv("aes-128-gcm", cek, nonce);
      d.setAuthTag(rec.subarray(rec.length - 16));
      const plain = Buffer.concat([d.update(rec.subarray(0, rec.length - 16)), d.final()]);
      return JSON.parse(plain.subarray(0, plain.lastIndexOf(0x02)).toString("utf8"));
    },
  };
}

const logRows = () => ctx.store.query<{
  channel: string; provider: string | null; purpose: string; to_masked: string | null; status: string;
  error: string | null; provider_ref: string | null; preview: string | null;
}>("SELECT channel, provider, purpose, to_masked, status, error, provider_ref, preview FROM message_log ORDER BY id");

/** The code in an SMS body, as the person reads it. */
const codeIn = (s: Sent) => /code is (\d+)/.exec(new URLSearchParams(String(s.body)).get("Body") ?? "")?.[1] ?? null;

/* --------------------------------------------------------------- phones */

test("phone numbers: local UAE numbers get +971, and only the last four digits show", () => {
  assert.equal(M.normalizePhone("050 123 4567"), "+971501234567");
  assert.equal(M.normalizePhone("+971 50 123 4567"), "+971501234567");
  assert.equal(M.normalizePhone("00971501234567"), "+971501234567");
  assert.equal(M.normalizePhone("501234567"), "+971501234567");
  assert.equal(M.normalizePhone("+44 20 7946 0958"), "+442079460958");
  assert.equal(M.normalizePhone("12"), null);
  assert.equal(M.normalizePhone("call me"), null);
  assert.equal(M.normalizePhone(null), null);
  assert.equal(M.maskPhone("+971501234567"), "+971 •• ••• 4567");
  assert.equal(M.maskPhone("+442079460958"), "+44 •• ••• 0958");
});

/* ------------------------------------------------------------- channels */

test("channels: nothing is set up on a fresh install, and each says what it is missing", async () => {
  await configure({});
  const c = await M.channels(ctx);
  assert.deepEqual(c.order, ["push", "whatsapp", "sms"]);
  assert.equal(c.testMode, false);
  assert.deepEqual(c.usable, []);
  assert.ok(c.channels.push.missing.includes("App notifications: public key"));
  assert.equal(c.channels.whatsapp.provider, null);

  await configure({ whatsappProvider: "meta", metaPhoneNumberId: "1" });
  const w = await M.channels(ctx);
  assert.deepEqual(w.channels.whatsapp.missing, ["Meta: access token", "Meta: code template"]);

  await configure({ ...PUSH, ...META, ...TWILIO, smsProvider: "twilio", channelOrder: "sms,push" });
  const all = await M.channels(ctx);
  assert.deepEqual(all.usable, ["sms", "push"], "the order is the administrator's, and whatsapp is left out of it");
  assert.equal(all.channels.whatsapp.configured, true);
  assert.equal(all.channels.whatsapp.usable, false);
});

test("a secret that cannot be decrypted counts as missing, and says why", async () => {
  await configure({ ...PUSH });
  await ctx.store.setSetting("messaging.vapidPrivateKey", "v1.not.a.secret");
  const c = await M.channels(ctx);
  assert.equal(c.channels.push.configured, false);
  assert.ok(c.channels.push.missing.some((m) => m.includes("cannot be read")));
});

test("with nothing set up, a code is not sent and the reason says where to set it up", async () => {
  await configure({});
  const net = network(ok);
  const r = await M.sendCode(ctx, { userId: await userId(OWNER), phone: "+971501234567", purpose: "reset", code: "123456", fetchImpl: net.fetchImpl });
  assert.equal(r.sent, false);
  assert.match((r as { reason: string }).reason, /admin/);
  assert.equal(net.calls.length, 0);
});

/* ------------------------------------------------------------ test mode */

test("test mode sends nothing and keeps the message, code and all, for the administrator", async () => {
  await configure({ testMode: "1" });
  const net = network(ok);
  const r = await M.sendCode(ctx, { userId: await userId(OWNER), phone: "0501234567", purpose: "reset", code: "424242", fetchImpl: net.fetchImpl });
  assert.deepEqual(r, { sent: true, channel: "whatsapp", to: "+971 •• ••• 4567", test: true },
    "no app on record, so WhatsApp is next in the order");
  assert.equal(net.calls.length, 0, "nothing went to a provider");
  const rows = await logRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "test");
  assert.equal(rows[0].preview, "Your code is 424242. It expires in 10 minutes.");

  const log = await call(DEV, "GET", "messaging/log");
  assert.equal(log.status, 200);
  assert.equal((log.body as { rows: Array<{ preview: string | null }> }).rows[0].preview, "Your code is 424242. It expires in 10 minutes.");
});

/* ------------------------------------------------------------- fallback */

test("fallback: app, then WhatsApp, then SMS; every attempt is logged and the code is never in the log", async () => {
  await configure({ ...PUSH, ...META, ...TWILIO, smsProvider: "twilio" });
  const owner = await userId(OWNER);
  await device(owner);
  const net = network((url) => url.includes("fcm.googleapis.com") ? { status: 500 }
    : url.includes("graph.facebook.com") ? { status: 400, json: { error: { message: "Template login_code does not exist", code: 132001 } } }
    : { status: 201, json: { sid: "SM99" } });
  const r = await M.sendCode(ctx, { userId: owner, phone: "+971501234567", purpose: "signin", code: "777888", fetchImpl: net.fetchImpl });
  assert.deepEqual(r, { sent: true, channel: "sms", to: "+971 •• ••• 4567", test: false });
  assert.deepEqual(net.calls.map((c) => new URL(c.url).hostname), ["fcm.googleapis.com", "graph.facebook.com", "api.twilio.com"]);
  const rows = await logRows();
  assert.deepEqual(rows.map((x) => [x.channel, x.status]), [["push", "failed"], ["whatsapp", "failed"], ["sms", "sent"]]);
  assert.match(rows[1].error ?? "", /Meta 400 \(132001\): Template login_code does not exist/);
  assert.equal(rows[2].provider_ref, "SM99");
  for (const x of rows) {
    assert.equal(x.preview, null, "no text outside test mode");
    assert.ok(!JSON.stringify(x).includes("777888"), "the code is never logged");
  }
  const sub = await ctx.store.one<{ failures: number }>("SELECT failures FROM push_subscriptions WHERE user_id = ?", [owner]);
  assert.equal(Number(sub?.failures), 1, "a failed device is counted, not dropped");
});

test("an app on record wins: the code goes to every device and nothing else is tried", async () => {
  await configure({ ...PUSH, ...TWILIO, smsProvider: "twilio" });
  const owner = await userId(OWNER);
  const a = await device(owner);
  const b = await device(owner, "updates.push.services.mozilla.com");
  const net = network(ok);
  const r = await M.sendCode(ctx, { userId: owner, phone: "+971501234567", purpose: "reset", code: "112233", fetchImpl: net.fetchImpl });
  assert.deepEqual(r, { sent: true, channel: "push", to: "this phone's app", test: false });
  assert.equal(net.calls.length, 2);
  const shown = a.read(net.calls.find((c) => c.url === a.endpoint)!.body);
  assert.equal(shown.body, "Your code is 112233. It expires in 10 minutes.");
  assert.equal(shown.tag, "code-reset", "a second code replaces the first on the lock screen");
  assert.equal(b.read(net.calls.find((c) => c.url === b.endpoint)!.body).body, shown.body);
  assert.equal(net.calls[0].headers.Urgency, "high");
  assert.equal(net.calls[0].headers.TTL, "600", "kept only as long as the code lasts");
});

test("a device the browser has dropped (410) is deleted", async () => {
  await configure({ ...PUSH, ...TWILIO, smsProvider: "twilio" });
  const owner = await userId(OWNER);
  await device(owner);
  const net = network((url) => url.includes("fcm") ? { status: 410 } : ok(url));
  const r = await M.sendCode(ctx, { userId: owner, phone: "+971501234567", purpose: "reset", code: "135790", fetchImpl: net.fetchImpl });
  assert.equal(r.sent && r.channel, "sms");
  const left = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?", [owner]);
  assert.equal(Number(left?.n), 0);
});

test("every channel failing is a plain refusal, with no provider's text in it", async () => {
  await configure({ ...TWILIO, smsProvider: "twilio" });
  const net = network(() => ({ status: 400, json: { code: 21211, message: "Invalid 'To' Phone Number" } }));
  const r = await M.sendCode(ctx, { userId: await userId(OWNER), phone: "+971501234567", purpose: "reset", code: "246810", fetchImpl: net.fetchImpl });
  assert.deepEqual(r, { sent: false, reason: "We could not send it just now. Try again in a few minutes." });
  const rows = await logRows();
  assert.equal(rows[0].status, "failed");
  assert.match(rows[0].error ?? "", /Twilio 400 \(21211\)/);
});

test("no phone and no app: told there is nowhere to send it", async () => {
  await configure({ ...PUSH, ...TWILIO, smsProvider: "twilio" });
  const r = await M.sendCode(ctx, { userId: await userId(OWNER), phone: null, purpose: "reset", code: "1", fetchImpl: network(ok).fetchImpl });
  assert.deepEqual(r, { sent: false, reason: "There is no phone number or app on record to send it to." });
});

/* ------------------------------------------------------- request shapes */

test("Meta: an authentication template with the code in the body and on the copy-code button", async () => {
  await configure({ ...META, channelOrder: "whatsapp" });
  const net = network(ok);
  const r = await M.sendCode(ctx, { userId: await userId(OWNER), phone: "+971501234567", purpose: "phone", code: "908172", fetchImpl: net.fetchImpl });
  assert.equal(r.sent, true);
  const [c] = net.calls;
  assert.equal(c.url, "https://graph.facebook.com/v21.0/1098765/messages");
  assert.equal(c.headers.Authorization, "Bearer EAAG-meta-token");
  assert.deepEqual(JSON.parse(String(c.body)), {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "971501234567",
    type: "template",
    template: {
      name: "login_code",
      language: { code: "en" },
      components: [
        { type: "body", parameters: [{ type: "text", text: "908172" }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "908172" }] },
      ],
    },
  });
  assert.equal((await logRows())[0].provider_ref, "wamid.1");
});

test("Meta: a message that is not a code uses the message template, with no button", async () => {
  await configure({ ...META, channelOrder: "whatsapp" });
  const net = network(ok);
  const text = "Your account is ready. Set your password: https://example.com/set-password?t=abc";
  const r = await M.sendText(ctx, { userId: await userId(OWNER), phone: "+971501234567", purpose: "setup", text, fetchImpl: net.fetchImpl });
  assert.equal(r.sent, true);
  const body = JSON.parse(String(net.calls[0].body)) as { template: { name: string; components: unknown[] } };
  assert.equal(body.template.name, "setup_link");
  assert.deepEqual(body.template.components, [{ type: "body", parameters: [{ type: "text", text }] }]);
});

test("Twilio: WhatsApp with a content template, SMS with a body", async () => {
  await configure({ ...TWILIO, whatsappProvider: "twilio", smsProvider: "twilio", channelOrder: "whatsapp,sms" });
  const net = network(ok);
  const uid = await userId(OWNER);
  await M.sendCode(ctx, { userId: uid, phone: "+971501234567", purpose: "signin", code: "555111", fetchImpl: net.fetchImpl });
  const wa = net.calls[0];
  assert.equal(wa.url, "https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
  assert.equal(wa.headers.Authorization, `Basic ${Buffer.from("AC123:twilio-secret-token").toString("base64")}`);
  assert.equal(wa.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(wa.body))), {
    From: "whatsapp:+14155550123", To: "whatsapp:+971501234567", ContentSid: "HXcode", ContentVariables: "{\"1\":\"555111\"}",
  });

  const sms = network(ok);
  await M.sendCode(ctx, { userId: uid, phone: "+971501234567", purpose: "signin", code: "555222", fetchImpl: sms.fetchImpl, only: ["sms"] });
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(sms.calls[0].body))), {
    From: "ALAMOUDI", To: "+971501234567", Body: "Your code is 555222. It expires in 10 minutes.",
  });
});

test("MSG91: WhatsApp and SMS templates, a text without its template skipped, and a 200 with an error is a failure", async () => {
  const MSG91 = {
    whatsappProvider: "msg91", smsProvider: "msg91", msg91AuthKey: "m91-secret-key", msg91WhatsappNumber: "+971 4 000 0000",
    msg91CodeTemplate: "login_code", msg91SmsCodeTemplate: "65f0code", channelOrder: "whatsapp,sms",
  };
  await configure(MSG91);
  const uid = await userId(OWNER);
  const net = network(() => ({ status: 200, json: { status: "success", hasError: false, request_id: "r-1" } }));
  assert.equal((await M.sendCode(ctx, { userId: uid, phone: "+971501234567", purpose: "signin", code: "246810", fetchImpl: net.fetchImpl })).sent, true);
  const wa = net.calls[0];
  assert.equal(wa.url, "https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/");
  assert.equal(wa.headers.authkey, "m91-secret-key");
  assert.deepEqual(JSON.parse(String(wa.body)), {
    integrated_number: "97140000000",
    content_type: "template",
    payload: {
      messaging_product: "whatsapp", type: "template",
      template: {
        name: "login_code", language: { code: "en", policy: "deterministic" },
        to_and_components: [{ to: ["971501234567"], components: {
          body_1: { type: "text", value: "246810" }, button_1: { subtype: "url", type: "text", value: "246810" },
        } }],
      },
    },
  });
  assert.equal((await logRows())[0].provider_ref, "r-1");

  const sms = network(() => ({ status: 200, json: { type: "success", message: "3567" } }));
  await M.sendCode(ctx, { userId: uid, phone: "+971501234567", purpose: "signin", code: "135790", fetchImpl: sms.fetchImpl, only: ["sms"] });
  assert.equal(sms.calls[0].url, "https://control.msg91.com/api/v5/flow");
  assert.deepEqual(JSON.parse(String(sms.calls[0].body)), {
    template_id: "65f0code", short_url: "0", recipients: [{ mobiles: "971501234567", var1: "135790" }],
  });

  /* no message templates: a text goes nowhere rather than through the code template */
  const none = network(() => ({ status: 200 }));
  const r = await M.sendText(ctx, { userId: uid, phone: "+971501234567", purpose: "setup", text: "Hello", fetchImpl: none.fetchImpl });
  assert.equal(r.sent, false);
  assert.equal(none.calls.length, 0);

  /* MSG91 can answer 200 with an error in the body */
  await configure({ ...MSG91, channelOrder: "sms" });
  const bad = network(() => ({ status: 200, json: { type: "error", message: "Invalid authkey m91-secret-key" } }));
  assert.equal((await M.sendCode(ctx, { userId: uid, phone: "+971501234567", purpose: "signin", code: "1", fetchImpl: bad.fetchImpl })).sent, false);
  const [row] = await logRows();
  assert.equal(row.status, "failed");
  assert.ok(row.error?.startsWith("MSG91 200:") && !row.error.includes("m91-secret-key"), row.error ?? "");
});

test("a provider's error never carries the token back into the log", async () => {
  await configure({ ...TWILIO, smsProvider: "twilio" });
  const net = network(() => ({ status: 401, json: { code: 20003, message: "Authenticate twilio-secret-token failed" } }));
  await M.sendCode(ctx, { userId: await userId(OWNER), phone: "+971501234567", purpose: "reset", code: "1", fetchImpl: net.fetchImpl });
  const [row] = await logRows();
  assert.ok(!(row.error ?? "").includes("twilio-secret-token"));
});

/* -------------------------------------------------------- notifications */

test("notifyUser: a row in the bell and a push to the person's devices", async () => {
  await configure({ ...PUSH });
  const owner = await userId(OWNER);
  const d = await device(owner);
  const net = network(ok);
  const r = await M.notifyUser(ctx, owner, { title: "Leave approved", body: "Your leave for 3 March is approved.", url: "/dashboard/me?tab=leave", fetchImpl: net.fetchImpl });
  assert.equal(r.delivered, 1);
  const shown = d.read(net.calls[0].body);
  assert.equal(shown.title, "Leave approved");
  assert.equal(shown.url, "/dashboard/me?tab=leave");
  const row = await ctx.store.one<{ pushed_at: number | null; link_kind: string }>("SELECT pushed_at, link_kind FROM notifications WHERE id = ?", [r.id!]);
  assert.ok(row?.pushed_at, "marked as pushed, so pushPending does not send it again");

  const bell = await call(OWNER, "GET", "notifications");
  const top = (bell.body as { rows: Array<{ title: string; link: { href: string } | null }> }).rows[0];
  assert.equal(top.title, "Leave approved");
  assert.equal(top.link?.href, "/dashboard/me?tab=leave");

  const offsite = await M.notifyUser(ctx, owner, { title: "x", body: "y", url: "https://evil.example/", fetchImpl: network(ok).fetchImpl });
  const off = await ctx.store.one<{ link_ref: string }>("SELECT link_ref FROM notifications WHERE id = ?", [offsite.id!]);
  assert.equal(off?.link_ref, "/dashboard", "a notification never opens another site");
});

test("pushPending: notifications any module wrote reach the devices once, and old ones are left alone", async () => {
  await configure({ ...PUSH });
  const owner = await userId(OWNER);
  const dev = await userId(DEV);
  const d = await device(owner);
  const now = Date.now();
  await ctx.store.run("UPDATE notifications SET pushed_at = ? WHERE pushed_at IS NULL", [now]);
  const ins = (uid: number, at: number, title: string) => ctx.store.run(
    "INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref) VALUES (?, ?, 'task', ?, 'A task for you.', 'task', '42')",
    [uid, at, title]);
  await ins(owner, now - 60_000, "Task assigned to you");
  await ins(owner, now - 2 * 3_600_000, "An old one");
  await ins(dev, now - 60_000, "For somebody with no device");

  const net = network(ok);
  const first = await M.pushPending(ctx, { fetchImpl: net.fetchImpl, now });
  assert.deepEqual(first, { notifications: 1, delivered: 1 });
  const shown = d.read(net.calls[0].body);
  assert.equal(shown.title, "Task assigned to you");
  assert.equal(shown.url, "/dashboard/tasks?id=42");

  const again = await M.pushPending(ctx, { fetchImpl: net.fetchImpl, now });
  assert.deepEqual(again, { notifications: 0, delivered: 0 }, "never twice");
  assert.equal(net.calls.length, 1);
});

/* ------------------------------------------------------------------ OTP */

/** A code issued over SMS, read back from the fake network. */
async function issue(uid: number, purpose: "reset" | "signin" | "phone" = "reset", target: string | null = null, now?: number) {
  const net = network(ok);
  const r = await OTP.issueCode(ctx, { userId: uid, purpose, target, phone: "+971501234567", fetchImpl: net.fetchImpl, now });
  return { r, code: net.calls.length ? codeIn(net.calls[net.calls.length - 1]) : null };
}

const SMS_ONLY = { ...TWILIO, smsProvider: "twilio", channelOrder: "sms" };

test("otp: a code works once, and only its hash is kept", async () => {
  await configure(SMS_ONLY);
  const uid = await userId(OWNER);
  const { r, code } = await issue(uid);
  assert.equal(r.sent, true);
  assert.equal(r.sent && r.channel, "sms");
  assert.match(code ?? "", /^\d{6}$/);
  const row = await ctx.store.one<{ code_hash: string; channel: string }>("SELECT code_hash, channel FROM otp_codes WHERE user_id = ?", [uid]);
  assert.notEqual(row?.code_hash, code);
  assert.ok(!String(row?.code_hash).includes(code!));
  assert.equal(row?.channel, "sms");
  assert.deepEqual(await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: code!, target: null }), { ok: true });
  const twice = await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: code!, target: null });
  assert.equal(twice.ok, false, "single use");
});

test("otp: wrong tries are counted, and after the last one the right code no longer works", async () => {
  await configure({ ...SMS_ONLY, codeMaxTries: "3" });
  const uid = await userId(OWNER);
  const { code } = await issue(uid);
  const wrong = code === "000000" ? "111111" : "000000";
  const a = await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: wrong, target: null });
  assert.deepEqual([a.ok, !a.ok && a.reason, !a.ok && a.triesLeft], [false, "wrong", 2]);
  assert.match(!a.ok ? a.message : "", /2 tries left/);
  await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: "not a code", target: null });
  const c = await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: wrong, target: null });
  assert.equal(!c.ok && c.reason, "tries");
  const d = await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: code!, target: null });
  assert.equal(!d.ok && d.reason, "tries", "the right code is refused once the tries are used");
});

test("otp: an expired code is refused", async () => {
  await configure(SMS_ONLY);
  const uid = await userId(OWNER);
  const { code, r } = await issue(uid);
  assert.ok(r.sent);
  const late = (r as { expiresAt: number }).expiresAt + 1;
  const out = await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: code!, target: null, now: late });
  assert.equal(!out.ok && out.reason, "expired");
});

test("otp: a code is bound to its target and its purpose", async () => {
  await configure(SMS_ONLY);
  const uid = await userId(OWNER);
  const { code } = await issue(uid, "phone", "+971501234567");
  const other = await OTP.checkCode(ctx, { userId: uid, purpose: "phone", code: code!, target: "+971509999999" });
  assert.equal(!other.ok && other.reason, "wrong", "the same code for another number does not confirm it");
  const purpose = await OTP.checkCode(ctx, { userId: uid, purpose: "signin", code: code!, target: "+971501234567" });
  assert.equal(purpose.ok, false, "nor does it sign anybody in");
  assert.deepEqual(await OTP.checkCode(ctx, { userId: uid, purpose: "phone", code: code!, target: "+971501234567" }), { ok: true });
});

test("otp: a new code must wait, and voids the one before it", async () => {
  await configure(SMS_ONLY);
  const uid = await userId(OWNER);
  const t0 = Date.now();
  const first = await issue(uid, "reset", null, t0);
  const soon = await issue(uid, "reset", null, t0 + 10_000);
  assert.equal(soon.r.sent, false);
  assert.equal(!soon.r.sent && soon.r.status, 429);
  assert.equal(!soon.r.sent && soon.r.retryAfter, 50);
  assert.match(!soon.r.sent ? soon.r.reason : "", /Wait 50 seconds/);

  const second = await issue(uid, "reset", null, t0 + 61_000);
  assert.equal(second.r.sent, true);
  const old = await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: first.code!, target: null, now: t0 + 62_000 });
  if (first.code !== second.code) assert.equal(old.ok, false, "the older code stopped working");
  assert.deepEqual(await OTP.checkCode(ctx, { userId: uid, purpose: "reset", code: second.code!, target: null, now: t0 + 62_000 }), { ok: true });
});

test("otp: at most so many codes an hour, across purposes", async () => {
  await configure({ ...SMS_ONLY, maxPerHour: "3", resendSeconds: "0" });
  const uid = await userId(OWNER);
  const t0 = Date.now();
  assert.equal((await issue(uid, "reset", null, t0)).r.sent, true);
  assert.equal((await issue(uid, "signin", null, t0 + 1_000)).r.sent, true);
  assert.equal((await issue(uid, "phone", "+971501234567", t0 + 2_000)).r.sent, true);
  const fourth = await issue(uid, "reset", null, t0 + 3_000);
  assert.equal(!fourth.r.sent && fourth.r.status, 429);
  assert.match(!fourth.r.sent ? fourth.r.reason : "", /3 codes in the last hour. Try again in 60 minutes/);
  assert.equal((await issue(uid, "reset", null, t0 + 3_600_001)).r.sent, true, "an hour later it works again");
});

test("otp: when nothing can send it, the code cannot be used and the reason is passed on", async () => {
  await configure({});
  const uid = await userId(OWNER);
  const r = await OTP.issueCode(ctx, { userId: uid, purpose: "reset", target: null, phone: "+971501234567", fetchImpl: network(ok).fetchImpl });
  assert.equal(!r.sent && r.status, 503);
  const row = await ctx.store.one<{ expires_at: number; created_at: number }>("SELECT expires_at, created_at FROM otp_codes WHERE user_id = ?", [uid]);
  assert.ok(Number(row?.expires_at) <= Date.now(), "voided");
});

test("otp: in test mode the administrator can read the code, and it works", async () => {
  await configure({ testMode: "1", channelOrder: "sms" });
  const uid = await userId(OWNER);
  const r = await OTP.issueCode(ctx, { userId: uid, purpose: "signin", target: null, phone: "+971501234567" });
  assert.equal(r.sent && r.test, true);
  const [row] = await logRows();
  const code = /code is (\d+)/.exec(row.preview ?? "")?.[1];
  assert.ok(code);
  assert.deepEqual(await OTP.checkCode(ctx, { userId: uid, purpose: "signin", code: code!, target: null }), { ok: true });
});

test("otp: codes have the configured length and keep their leading zeros", () => {
  for (let i = 0; i < 50; i++) assert.match(OTP.newCode(6), /^\d{6}$/);
  assert.match(OTP.newCode(4), /^\d{4}$/);
});

/* --------------------------------------------------------------- routes */

test("routes: the messaging console is the platform administrator's alone", async () => {
  await configure({});
  for (const [method, path] of [["GET", "messaging/status"], ["GET", "messaging/log"], ["POST", "messaging/test"], ["POST", "messaging/vapid"]] as const) {
    const r = await call(OWNER, method, path, {});
    assert.equal(r.status, 403, `${method} ${path}`);
  }
  const s = await call(DEV, "GET", "messaging/status");
  assert.equal(s.status, 200);
  assert.equal((s.body as { ready: boolean }).ready, false);
  assert.equal((s.body as { secretKey: boolean }).secretKey,
    Boolean(process.env.PF_SECRET_KEY || process.env.NEXTAUTH_SECRET), "says whether the encryption key is set");

  const put = await call(OWNER, "PUT", "settings", { values: { "messaging.testMode": "1" } });
  assert.equal(put.status, 403, "an owner with settings.manage still cannot change messaging");
  const devPut = await call(DEV, "PUT", "settings", { values: { "messaging.testMode": "1", "messaging.codeLength": "6" } });
  assert.equal(devPut.status, 200);
  const tooLong = await call(DEV, "PUT", "settings", { values: { "messaging.codeLength": "30" } });
  assert.equal(tooLong.status, 400);
});

test("routes: keys are made once, and replacing them needs a yes and drops the old devices", async () => {
  await configure({});
  const first = await call(DEV, "POST", "messaging/vapid", {});
  assert.equal(first.status, 200);
  const pub = (first.body as { publicKey: string }).publicKey;
  const key = await call(OWNER, "GET", "push/key");
  assert.deepEqual(key.body, { publicKey: null }, "no contact yet, so not ready");
  await ctx.store.setSetting("messaging.vapidSubject", "mailto:it@example.com");
  assert.deepEqual((await call(OWNER, "GET", "push/key")).body, { publicKey: pub });

  await device(await userId(OWNER));
  const again = await call(DEV, "POST", "messaging/vapid", {});
  assert.equal(again.status, 409);
  assert.match((again.body as { error: string }).error, /1 device/);
  const replaced = await call(DEV, "POST", "messaging/vapid", { replace: true });
  assert.equal(replaced.status, 200);
  assert.equal((replaced.body as { removedDevices: number }).removedDevices, 1);
  assert.notEqual((replaced.body as { publicKey: string }).publicKey, pub);
  const priv = await ctx.store.setting("messaging.vapidPrivateKey", "");
  assert.match(priv, /^v1\./, "the private key is stored encrypted");
});

test("routes: switching notifications on checks the subscription, and off removes it", async () => {
  await configure({ ...PUSH });
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const good = {
    endpoint: "https://fcm.googleapis.com/fcm/send/route-test",
    keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") },
    device: "Chrome on Android",
  };
  for (const badBody of [
    { ...good, endpoint: "http://fcm.googleapis.com/fcm/send/x" },
    { ...good, endpoint: "https://internal.example/hook" },
    { ...good, keys: { ...good.keys, p256dh: "short" } },
    { ...good, keys: { ...good.keys, auth: randomBytes(15).toString("base64url") } },
    { endpoint: good.endpoint },
  ]) {
    const r = await call(OWNER, "POST", "account/push", badBody);
    assert.equal(r.status, 400, JSON.stringify(badBody).slice(0, 80));
  }
  const on = await call(OWNER, "POST", "account/push", good);
  assert.equal(on.status, 200);
  const mine = await call(OWNER, "GET", "account/push");
  assert.equal((mine.body as { devices: Array<{ device: string }> }).devices[0].device, "Chrome on Android");

  /* another person cannot switch it off for them */
  await call(DEV, "DELETE", "account/push", { endpoint: good.endpoint });
  assert.equal((await ctx.store.query("SELECT id FROM push_subscriptions WHERE endpoint = ?", [good.endpoint])).length, 1);
  const off = await call(OWNER, "DELETE", "account/push", { endpoint: good.endpoint });
  assert.equal((off.body as { removed: number }).removed, 1);
});

test("routes: the administrator's test goes by the channel asked for, and test mode says so", async () => {
  await configure({ testMode: "1" });
  const r = await call(DEV, "POST", "messaging/test", { channel: "sms", phone: "050 123 4567" });
  assert.equal(r.status, 200);
  assert.deepEqual([(r.body as { channel: string }).channel, (r.body as { test: boolean }).test], ["sms", true]);
  const bad = await call(DEV, "POST", "messaging/test", { channel: "sms" });
  assert.equal(bad.status, 400);
  const badPhone = await call(DEV, "POST", "messaging/test", { phone: "abc" });
  assert.equal(badPhone.status, 400);
  const status = await call(DEV, "GET", "messaging/status");
  assert.equal((status.body as { last24h: { test: number } }).last24h.test, 1);
});
