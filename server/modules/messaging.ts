/**
 * Messages: app notifications, WhatsApp and SMS (server/messaging.ts).
 *
 * For the platform administrator (platform.admin, as /admin → Maintenance):
 *   GET  messaging/status   what is set up, what is missing, test mode, counts
 *   POST messaging/test     { channel?, phone?, userId? }  send a test code
 *   POST messaging/vapid    { replace? }  make the app-notification keys
 *   GET  messaging/log      ?limit=  the message log, newest first
 *   GET  mailer/status      email: on or off, the way it goes, what is missing, the queue
 *   POST mailer/test        { to? }  send a test email now, past the queue
 *
 * For anyone signed in:
 *   GET    push/key           the public key a browser subscribes with, or null
 *   GET    account/push       this person's devices with notifications on
 *   POST   account/push       { endpoint, keys: { p256dh, auth }, device }
 *   DELETE account/push       { endpoint }
 *   POST   account/push/test  a test notification to this person's devices
 */
import type { Ctx, ModuleDef } from "../types.ts";
import { encrypt } from "../crypto.ts";
import * as V from "../validate.ts";
import { CHANNELS, channels, normalizePhone, pushPublicKey, pushToUser, sendCode, type Channel } from "../messaging.ts";
import { newCode } from "../otp.ts";
import { EMAIL_RE, mailConfig, sender } from "../mailer.ts";
import { b64uKeyValid, generateVapidKeys, pushEndpointAllowed } from "../webpush.ts";

/** The most devices one person keeps notifications on for. */
const MAX_DEVICES = 10;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /* Anyone signed in: the same two permissions the notifications bell asks for. */
  const SIGNED_IN = ["dashboard.view", "self.service"];

  return {
    action: "messaging",
    routes: {
      /* ------------------------------------------------ administrator */

      "GET messaging/status": async (req) => {
        u.need(req, "platform.admin");
        const info = await channels(ctx);
        const day = Date.now() - 86_400_000;
        const n = async (sql: string, params: Array<string | number> = []) =>
          Number((await store.one<{ n: number }>(sql, params))?.n ?? 0);
        const byStatus = await store.query<{ status: string; n: number }>(
          "SELECT status, COUNT(*) AS n FROM message_log WHERE at > ? GROUP BY status", [day]);
        const last24h: Record<string, number> = { sent: 0, failed: 0, test: 0 };
        for (const r of byStatus) last24h[r.status] = Number(r.n);
        return {
          /* Without a fixed key, saved tokens and the notification keys are
             encrypted with a key that changes on every server start. */
          secretKey: Boolean(process.env.PF_SECRET_KEY || process.env.NEXTAUTH_SECRET),
          testMode: info.testMode,
          order: info.order,
          usable: info.usable,
          channels: info.channels,
          push: {
            publicKey: await pushPublicKey(ctx),
            devices: await n("SELECT COUNT(*) AS n FROM push_subscriptions"),
            people: await n("SELECT COUNT(DISTINCT user_id) AS n FROM push_subscriptions"),
          },
          last24h,
          codes24h: await n("SELECT COUNT(*) AS n FROM otp_codes WHERE created_at > ?", [day]),
          ready: info.usable.length > 0,
          message: info.testMode
            ? "Test mode is on. Nothing is sent. Codes show in the message log below."
            : info.usable.length === 0
              ? "No way to send codes is set up yet."
              : `Codes go out by ${info.usable.map(label).join(", then ")}.`,
        };
      },

      "POST messaging/test": async (req) => {
        u.need(req, "platform.admin");
        const b = V.obj(req.body ?? {}, "The test");
        const channel = b.channel === undefined || b.channel === null || b.channel === "" || b.channel === "any"
          ? null : V.oneOf(b.channel, "Channel", CHANNELS as readonly Channel[]);
        const rawPhone = V.optStr(b.phone, "Phone number", { max: 30 });
        const phone = rawPhone === null ? null : normalizePhone(rawPhone);
        if (rawPhone !== null && phone === null) bad("That phone number does not look right. Write it with the country code, such as +971 50 123 4567.");
        const userId = V.optNum(b.userId, "Person", { int: true, min: 1 }) ?? req.user.id;
        if (userId !== req.user.id) {
          const who = await store.one("SELECT id FROM users WHERE id = ?", [userId]);
          if (!who) bad("We could not find that person.", 404);
        }
        if ((channel === "whatsapp" || channel === "sms") && !phone) bad("Enter a phone number to send a WhatsApp or SMS test to.");
        const out = await sendCode(ctx, {
          userId, phone, purpose: "test", code: newCode(6), only: channel ? [channel] : undefined,
        });
        if (!out.sent) return { ok: false, sent: false, message: out.reason };
        return {
          ok: true, sent: true, channel: out.channel, to: out.to, test: out.test,
          message: out.test
            ? `Test mode: nothing was sent. The message is in the log below, as if it went by ${label(out.channel)} to ${out.to}.`
            : `Sent by ${label(out.channel)} to ${out.to}.`,
        };
      },

      "POST messaging/vapid": async (req) => {
        u.need(req, "platform.admin");
        const b = (req.body ?? {}) as { replace?: unknown };
        const existing = (await store.setting("messaging.vapidPublicKey", "")).trim();
        const devices = Number((await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM push_subscriptions"))?.n ?? 0);
        if (existing && !V.bool(b.replace)) {
          bad(`Keys already exist. New keys stop notifications on every device that has them on (${u.count(devices, "device")} now), `
            + "and each person has to switch them on again. Confirm to replace them.", 409);
        }
        const keys = generateVapidKeys();
        await store.setSetting("messaging.vapidPublicKey", keys.publicKey, req.user);
        await store.setSetting("messaging.vapidPrivateKey", encrypt(keys.privateKey), req.user);
        /* Subscriptions made with the old key will never accept a push signed
           with the new one. */
        const removed = existing ? (await store.run("DELETE FROM push_subscriptions")).changes : 0;
        return {
          ok: true, publicKey: keys.publicKey, removedDevices: removed,
          message: existing
            ? `New keys made. ${u.count(removed, "device")} must switch notifications on again.`
            : "Keys made. People can now switch on notifications on their devices.",
        };
      },

      "GET messaging/log": async (req, _res, q) => {
        u.need(req, "platform.admin");
        const limit = Math.min(500, Math.max(1, u.int(q.limit, 100) ?? 100));
        const rows = await store.query<{
          id: number; at: number; user_id: number | null; name: string | null; channel: string; provider: string | null;
          purpose: string; to_masked: string | null; status: string; error: string | null; provider_ref: string | null; preview: string | null;
        }>(
          `SELECT m.id, m.at, m.user_id, us.name, m.channel, m.provider, m.purpose, m.to_masked, m.status, m.error, m.provider_ref, m.preview
             FROM message_log m LEFT JOIN users us ON us.id = m.user_id
            ORDER BY m.at DESC, m.id DESC LIMIT ?`, [limit]);
        return {
          rows: rows.map((r) => ({
            id: r.id, at: r.at, userId: r.user_id, person: r.name ?? null,
            channel: r.channel, provider: r.provider, purpose: r.purpose, to: r.to_masked,
            status: r.status, error: r.error, ref: r.provider_ref,
            /* only a test-mode row ever holds the text */
            preview: r.status === "test" ? r.preview : null,
          })),
          total: rows.length,
        };
      },

      "GET mailer/status": async (req) => {
        u.need(req, "platform.admin");
        const cfg = await mailConfig(ctx);
        const day = Date.now() - 86_400_000;
        const n = async (sql: string, p: number[] = []) => Number((await store.one<{ n: number }>(sql, p))?.n ?? 0);
        const last = await store.one<{ error: string; to_addr: string; failed_at: number }>(
          "SELECT error, to_addr, failed_at FROM email_outbox WHERE failed_at IS NOT NULL ORDER BY failed_at DESC LIMIT 1");
        return {
          enabled: cfg.enabled, mailDomain: (await store.settings())["email.mailDomain"]?.trim() || null, transport: cfg.transport, missing: cfg.missing, from: cfg.from, appAddress: cfg.appAddress,
          waiting: await n("SELECT COUNT(*) AS n FROM email_outbox WHERE sent_at IS NULL AND failed_at IS NULL"),
          sent24h: await n("SELECT COUNT(*) AS n FROM email_outbox WHERE sent_at > ?", [day]),
          failed24h: await n("SELECT COUNT(*) AS n FROM email_outbox WHERE failed_at > ?", [day]),
          lastFailure: last ? { error: last.error, to: last.to_addr, at: Number(last.failed_at) } : null,
        };
      },

      "POST mailer/test": async (req) => {
        u.need(req, "platform.admin");
        const b = V.obj(req.body ?? {}, "The test");
        const mine = await store.one<{ email: string | null }>("SELECT email FROM users WHERE id = ?", [req.user.id]);
        const to = (V.optStr(b.to, "Email address", { max: 200 }) ?? mine?.email ?? "").trim();
        if (!to) bad("Enter the address to send the test to.");
        if (!EMAIL_RE.test(to)) bad("That does not look like an email address.");
        const cfg = await mailConfig(ctx);
        if (cfg.missing.length) bad(`Email is not set up yet: ${cfg.missing.join(", ")}.`);
        try {
          await sender(cfg)({
            to, subject: "Test email from the Control Center",
            text: `This is a test. If you can read it, email from the Control Center reaches ${to}.`,
          });
        } catch (e) {
          return { ok: false, sent: false, message: `It did not go: ${e instanceof Error ? e.message : String(e)}` };
        }
        return {
          ok: true, sent: true,
          message: `Sent to ${to} by ${cfg.transport === "resend" ? "the Resend email API" : "SMTP"}.`
            + (cfg.enabled ? "" : " Email is still off: switch on Send email in Settings → Email when you are ready."),
        };
      },

      /* ------------------------------------------------- anyone signed in */

      "GET push/key": async (req) => {
        u.needAny(req, SIGNED_IN);
        return { publicKey: await pushPublicKey(ctx) };
      },

      "GET account/push": async (req) => {
        u.needAny(req, SIGNED_IN);
        const rows = await store.query<{ id: number; device: string | null; created_at: number; last_ok_at: number | null }>(
          "SELECT id, device, created_at, last_ok_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC",
          [req.user.id]);
        return {
          ready: (await pushPublicKey(ctx)) !== null,
          devices: rows.map((r) => ({ id: r.id, device: r.device, createdAt: r.created_at, lastOkAt: r.last_ok_at })),
        };
      },

      "POST account/push": async (req) => {
        u.needAny(req, SIGNED_IN);
        const b = V.obj(req.body, "The subscription");
        const endpoint = V.str(b.endpoint, "Endpoint", { max: 1000 });
        if (!pushEndpointAllowed(endpoint)) {
          bad("This browser's notification service is not one we can send to. Try Chrome, Edge, Firefox or Safari.");
        }
        const keys = V.obj(b.keys, "The subscription's keys");
        if (!b64uKeyValid(keys.p256dh, 65)) bad("The subscription's p256dh key is not in the right form.");
        if (!b64uKeyValid(keys.auth, 16)) bad("The subscription's auth key is not in the right form.");
        if (!(await pushPublicKey(ctx))) bad("App notifications are not set up yet. Ask the administrator.", 409);
        const device = V.optStr(b.device, "Device", { max: 80 });
        const now = Date.now();
        await store.run(
          `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device, created_at, failures)
           VALUES (?, ?, ?, ?, ?, ?, 0)
           ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh,
             auth = excluded.auth, device = excluded.device, failures = 0`,
          [req.user.id, endpoint, String(keys.p256dh).replace(/=+$/, ""), String(keys.auth).replace(/=+$/, ""), device, now]);
        /* The oldest go when somebody has switched it on in too many places. */
        const mine = await store.query<{ id: number }>(
          "SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC, id DESC", [req.user.id]);
        for (const old of mine.slice(MAX_DEVICES)) {
          await store.run("DELETE FROM push_subscriptions WHERE id = ?", [old.id]);
        }
        return { ok: true, devices: Math.min(mine.length, MAX_DEVICES), message: "Notifications are on for this device." };
      },

      "DELETE account/push": async (req) => {
        u.needAny(req, SIGNED_IN);
        const b = V.obj(req.body, "The subscription");
        const endpoint = V.str(b.endpoint, "Endpoint", { max: 1000 });
        const r = await store.run("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", [endpoint, req.user.id]);
        return { ok: true, removed: r.changes, message: "Notifications are off for this device." };
      },

      "POST account/push/test": async (req) => {
        u.needAny(req, SIGNED_IN);
        const out = await pushToUser(ctx, req.user.id, {
          title: "Notifications work",
          body: "This is a test. Notifications from the app will show like this.",
          url: "/dashboard", tag: "push-test",
        });
        if (!out.ready) bad("App notifications are not set up yet. Ask the administrator.", 409);
        if (out.devices === 0) bad("Notifications are not on for any of your devices yet.");
        if (out.delivered === 0) {
          return { ok: false, delivered: 0, devices: out.devices, message: "We could not reach your devices. Switch notifications off and on again." };
        }
        return {
          ok: true, delivered: out.delivered, devices: out.devices,
          message: `Sent to ${u.count(out.delivered, "device")}. It should show in a few seconds.`,
        };
      },
    },
  };
};

function label(c: Channel): string {
  return c === "push" ? "app notification" : c === "whatsapp" ? "WhatsApp" : "SMS";
}

