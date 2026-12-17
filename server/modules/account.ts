/** §7 Sign-in, two-step, sessions, password, devices and notification choices. */
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Ctx, ModuleDef } from "../types.ts";
import { auditAnon } from "../audit.ts";
import { createSession, endSession, listSessions, revokeSessions, userToSession } from "../session.ts";
import { checkPassword, ensureAuthUser, setAuthPassword } from "../auth.ts";
import { normalisePhone, wantChannel, type Channel } from "../otp.ts";

/* A dependency-free TOTP, so the engine keeps its no-dependency rule. */
function base32Decode(s: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) {
    const i = alphabet.indexOf(c);
    if (i === -1) continue;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

function base32Encode(buf: Buffer): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, out = "";
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

export function totp(secretB32: string, at = Date.now()): string {
  const counter = Math.floor(at / 30_000);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", base32Decode(secretB32)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code = ((hmac[offset] & 0x7f) << 24 | hmac[offset + 1] << 16 | hmac[offset + 2] << 8 | hmac[offset + 3]) % 1_000_000;
  return String(code).padStart(6, "0");
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /* per-number send times, for a simple throttle; one process, so memory is enough */
  const sends = new Map<string, number[]>();

  return {
    action: "account",
    routes: {
      "POST auth/sign-in": async (req) => {
        const b = (req.body ?? {}) as { email?: string; password?: string; code?: string; device?: string };
        const email = u.str(b.email)?.toLowerCase();
        const password = u.str(b.password);
        if (!email || !password) bad("Enter your email address and password.");

        const cfg = await store.settings();
        const maxAttempts = Number(cfg["security.lockoutAttempts"] ?? 5);
        const lockMinutes = Number(cfg["security.lockoutMinutes"] ?? 15);

        const user = await store.one<{
          id: number; email: string; name: string; role: string; password_hash: string | null; password_salt: string | null; phone: string | null;
          active: number; two_factor_enabled: number; two_factor_secret: string | null;
          failed_attempts: number; locked_until: number | null;
        }>("SELECT * FROM users WHERE email = ?", [email]);

        if (!user || !user.active) {
          await auditAnon(ctx, "auth.signin", email, "refused", { why: "no such account" });
          bad("That email address and password do not match an account.", 401);
        }
        if (user.locked_until && user.locked_until > Date.now()) {
          const mins = Math.ceil((user.locked_until - Date.now()) / 60_000);
          await auditAnon(ctx, "auth.signin", email, "refused", { why: "locked" });
          bad(`This account is locked for another ${mins} ${mins === 1 ? "minute" : "minutes"} after too many wrong passwords.`, 403);
        }
        const pw = await checkPassword(ctx, user, password);
        if (!pw.ok || !pw.userId) {
          const attempts = Number(user.failed_attempts) + 1;
          const lock = attempts >= maxAttempts ? Date.now() + lockMinutes * 60_000 : null;
          await store.run("UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?", [attempts, lock, user.id]);
          await auditAnon(ctx, lock ? "auth.lockout" : "auth.signin", email, "refused", { attempts });
          bad(lock
            ? `Too many wrong passwords. This account is locked for ${lockMinutes} minutes.`
            : "That email address and password do not match an account.", 401);
        }

        if (Number(user.two_factor_enabled) === 1 && !user.two_factor_secret) {
          /* Enabled with nothing to check against would lock the account out
             of itself. Treat it as off and let them set it up again. */
          await store.run("UPDATE users SET two_factor_enabled = 0 WHERE id = ?", [user.id]);
        } else if (Number(user.two_factor_enabled) === 1) {
          const code = u.str(b.code);
          if (!code) return { needsCode: true, message: "Enter the six-digit code from your authenticator app." };
          const secret = user.two_factor_secret ?? "";
          const now = Date.now();
          const ok = [0, -30_000, 30_000].some((drift) => totp(secret, now + drift) === code);
          if (!ok) {
            const recovery = await store.query<{ id: number; code_hash: string }>(
              "SELECT id, code_hash FROM recovery_codes WHERE user_id = ? AND used_at IS NULL", [user.id]);
            const hit = recovery.find((r) => r.code_hash === createHash("sha256").update(code).digest("hex"));
            if (!hit) {
              await auditAnon(ctx, "auth.twostep", email, "refused");
              bad("That code is not right. Try again, or use a recovery code.", 401);
            }
            await store.run("UPDATE recovery_codes SET used_at = ? WHERE id = ?", [Date.now(), hit.id]);
            await auditAnon(ctx, "auth.recovery", email, "ok");
          }
        }

        await store.run("UPDATE users SET failed_attempts = 0, locked_until = NULL, last_seen_at = ? WHERE id = ?",
          [Date.now(), user.id]);
        const token = await createSession(ctx, pw.userId, u.str(b.device) ?? "A browser");
        await auditAnon(ctx, "auth.signin", email, "ok");
        const session = await userToSession(ctx, user);
        return { token, user: { name: session.name, role: session.roleLabel, permissions: session.permissions } };
      },

      /* Sign in with a one-time code sent by SMS or WhatsApp. The answer to a
         send never says whether the number is known. */
      "POST auth/otp/send": async (req) => {
        const b = (req.body ?? {}) as { phone?: string; channel?: string };
        const phone = normalisePhone(u.str(b.phone) ?? "");
        if (!phone) bad("Enter your mobile number with its country code, like +971 50 123 4567.");
        const channel: Channel = b.channel === "whatsapp" ? "whatsapp" : "sms";
        const recent = (sends.get(phone) ?? []).filter((t) => t > Date.now() - 15 * 60_000);
        if (recent.length >= 5) bad("Too many codes requested. Wait a few minutes and try again.", 429);
        sends.set(phone, [...recent, Date.now()]);

        const user = await store.one<{ id: number; email: string; name: string; active: number; locked_until: number | null }>(
          "SELECT id, email, name, active, locked_until FROM users WHERE phone = ?", [phone]);
        const known = !!user && !!user.active && !(user.locked_until && user.locked_until > Date.now());
        if (known) {
          await ensureAuthUser(ctx, { email: user.email, name: user.name, phone });
          wantChannel(phone, channel);
          await (await ctx.auth()).api.sendPhoneNumberOTP({ body: { phoneNumber: phone } });
        }
        await auditAnon(ctx, "auth.otp.send", phone, known ? "ok" : "refused", { channel });
        return { sent: true, message: "If that number is registered, a six-digit code is on its way. It lasts five minutes." };
      },

      "POST auth/otp/verify": async (req) => {
        const b = (req.body ?? {}) as { phone?: string; code?: string; device?: string };
        const phone = normalisePhone(u.str(b.phone) ?? "");
        const code = u.str(b.code);
        if (!phone || !code) bad("Enter your number and the six-digit code.");
        const wrong = (): never => bad("That code is not right, or it has expired. Ask for a new one.", 401);

        const user = await store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number;
          failed_attempts: number; locked_until: number | null }>("SELECT * FROM users WHERE phone = ?", [phone]);
        if (!user || !user.active) { await auditAnon(ctx, "auth.otp.verify", phone, "refused", { why: "no such account" }); return wrong(); }
        if (user.locked_until && user.locked_until > Date.now()) {
          const mins = Math.ceil((user.locked_until - Date.now()) / 60_000);
          bad(`This account is locked for another ${mins} ${mins === 1 ? "minute" : "minutes"}.`, 403);
        }
        let authUserId: string;
        try {
          const out = await (await ctx.auth()).api.verifyPhoneNumber({ body: { phoneNumber: phone, code, disableSession: true } });
          authUserId = (out as { user?: { id: string } }).user?.id ?? "";
          if (!authUserId) throw new Error("no user");
        } catch {
          const cfg = await store.settings();
          const attempts = Number(user.failed_attempts) + 1;
          const lock = attempts >= Number(cfg["security.lockoutAttempts"] ?? 5)
            ? Date.now() + Number(cfg["security.lockoutMinutes"] ?? 15) * 60_000 : null;
          await store.run("UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?", [attempts, lock, user.id]);
          await auditAnon(ctx, lock ? "auth.lockout" : "auth.otp.verify", phone, "refused", { attempts });
          return wrong();
        }
        await store.run("UPDATE users SET failed_attempts = 0, locked_until = NULL, last_seen_at = ? WHERE id = ?", [Date.now(), user.id]);
        const token = await createSession(ctx, authUserId, u.str(b.device) ?? "A browser");
        await auditAnon(ctx, "auth.otp.verify", phone, "ok");
        const session = await userToSession(ctx, user);
        return { token, user: { name: session.name, role: session.roleLabel, permissions: session.permissions } };
      },

      /* Forgotten password: prove you hold the registered phone, then choose a new one. */
      "POST auth/password/reset": async (req) => {
        const b = (req.body ?? {}) as { phone?: string; code?: string; next?: string };
        const phone = normalisePhone(u.str(b.phone) ?? "");
        const code = u.str(b.code), next = u.str(b.next);
        if (!phone || !code || !next) bad("Enter your number, the code we sent and your new password.");
        const minLength = Number(await store.setting("security.passwordLength", "10"));
        if (next.length < minLength) bad(`A password needs at least ${minLength} characters.`);
        const user = await store.one<{ id: number; email: string; name: string; active: number }>(
          "SELECT id, email, name, active FROM users WHERE phone = ?", [phone]);
        const wrong = (): never => bad("That code is not right, or it has expired. Ask for a new one.", 401);
        if (!user || !user.active) { await auditAnon(ctx, "auth.reset", phone, "refused"); return wrong(); }
        try {
          await (await ctx.auth()).api.verifyPhoneNumber({ body: { phoneNumber: phone, code, disableSession: true } });
        } catch { await auditAnon(ctx, "auth.reset", phone, "refused"); return wrong(); }
        await setAuthPassword(ctx, { email: user.email, name: user.name, phone }, next);
        await store.run("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?", [user.id]);
        await revokeSessions(ctx, user.id);
        await auditAnon(ctx, "auth.reset", phone, "ok");
        return { ok: true, message: "Your password has been changed. Sign in with it now." };
      },

      "POST auth/sign-out": async (req) => {
        const token = req.headers["x-pf-session"];
        if (token) await endSession(ctx, token);
        return { ok: true };
      },

      "GET account/me": async (req) => {
        const rows = await listSessions(ctx, req.user.id);
        const current = req.headers["x-pf-session"] ?? null;
        const user = await store.one<{ two_factor_enabled: number; ai_app_access: number; email: string; name: string }>(
          "SELECT two_factor_enabled, ai_app_access, email, name FROM users WHERE id = ?", [req.user.id]);
        const recovery = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL", [req.user.id]);
        return {
          name: user?.name, email: user?.email, role: req.user.roleLabel,
          twoFactorEnabled: Number(user?.two_factor_enabled ?? 0) === 1,
          recoveryCodesLeft: Number(recovery?.n ?? 0),
          aiAppAccess: Number(user?.ai_app_access ?? 0) === 1,
          devices: rows.map((r) => ({
            id: String(r.token).slice(0, 10),
            device: r.device, createdAt: r.createdAt, expiresAt: r.expiresAt, lastUsedAt: r.lastUsedAt,
            current: r.token === current,
          })),
        };
      },

      "POST account/password": async (req) => {
        const b = (req.body ?? {}) as { current?: string; next?: string };
        const current = u.str(b.current), next = u.str(b.next);
        const minLength = Number(await store.setting("security.passwordLength", "10"));
        if (!current || !next) bad("Enter your current password and the new one.");
        if (next.length < minLength) bad(`A password needs at least ${minLength} characters.`);
        const user = await store.one<{ email: string; name: string; phone: string | null; password_hash: string | null; password_salt: string | null }>(
          "SELECT email, name, phone, password_hash, password_salt FROM users WHERE id = ?", [req.user.id]);
        if (!user || !(await checkPassword(ctx, user, current)).ok) bad("Your current password is not right.", 401);
        await setAuthPassword(ctx, user, next);
        /* changing a password signs out every other device */
        await revokeSessions(ctx, req.user.id, req.headers["x-pf-session"] ?? null);
        return { ok: true, message: "Password changed. You have been signed out on every other device." };
      },

      "POST account/two-step": async (req) => {
        const b = (req.body ?? {}) as { action?: string; code?: string };
        if (b.action === "start") {
          const secret = base32Encode(randomBytes(20));
          await store.run("UPDATE users SET two_factor_secret = ? WHERE id = ?", [secret, req.user.id]);
          const cfg = await store.settings();
          const issuer = encodeURIComponent(cfg["branding.productName"] ?? "Al Amoudi Control Center");
          return {
            secret,
            uri: `otpauth://totp/${issuer}:${encodeURIComponent(req.user.email)}?secret=${secret}&issuer=${issuer}&period=30&digits=6`,
            message: "Scan this with your authenticator app, then enter the six-digit code it shows.",
          };
        }
        if (b.action === "confirm") {
          const code = u.str(b.code);
          const user = await store.one<{ two_factor_secret: string | null }>(
            "SELECT two_factor_secret FROM users WHERE id = ?", [req.user.id]);
          if (!user?.two_factor_secret) bad("Start the set-up first.");
          if (!code || totp(user.two_factor_secret) !== code) bad("That code is not right. Try the one showing now.");
          const codes = Array.from({ length: 10 }, () => randomBytes(5).toString("hex").toUpperCase());
          await store.tx(async (t) => {
            await t.run("UPDATE users SET two_factor_enabled = 1 WHERE id = ?", [req.user.id]);
            await t.run("DELETE FROM recovery_codes WHERE user_id = ?", [req.user.id]);
            for (const c of codes) {
              await t.run("INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)",
                [req.user.id, createHash("sha256").update(c).digest("hex")]);
            }
          });
          return { ok: true, recoveryCodes: codes, message: "Two-step sign-in is on. Keep these recovery codes somewhere safe — they are shown once." };
        }
        if (b.action === "off") {
          await store.run("UPDATE users SET two_factor_enabled = 0, two_factor_secret = NULL WHERE id = ?", [req.user.id]);
          await store.run("DELETE FROM recovery_codes WHERE user_id = ?", [req.user.id]);
          return { ok: true, message: "Two-step sign-in is off." };
        }
        bad("Say what to do: start, confirm or off.");
      },

      "POST account/sign-out-device": async (req) => {
        const b = (req.body ?? {}) as { id?: string; all?: boolean };
        if (b.all) {
          await revokeSessions(ctx, req.user.id, req.headers["x-pf-session"] ?? null);
          return { ok: true, message: "Signed out everywhere else." };
        }
        const id = u.str(b.id);
        if (!id) bad("Choose a device first.");
        const match = (await listSessions(ctx, req.user.id)).find((r) => r.token.startsWith(id));
        if (!match) bad("We could not find that device.", 404);
        await endSession(ctx, match.token);
        return { ok: true, message: "That device has been signed out." };
      },
    },

    idem: ["POST account/two-step"],
  };
};
