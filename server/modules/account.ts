/** §7 Sign-in, two-step, sessions, password, devices and notification choices. */
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Ctx, ModuleDef } from "../types.ts";
import { auditAnon, clientIp } from "../audit.ts";
import { createSession, endSession, hashPassword, needsRehash, tokenHash, userToSession, verifyPassword } from "../session.ts";
import { findUserByLogin, loginName } from "../identity.ts";
import { checkCode, issueCode } from "../otp.ts";
import { maskPhone } from "../messaging.ts";
import { ROLES } from "../../lib/sx/constants.ts";

/* The demo sign-ins, in the order the sign-in page lists them, with what
   each one shows. Any other active demo sign-in is listed after these with
   its role's name. */
const DEMO_LABELS: Array<[string, string]> = [
  ["owner", "Owner — the whole group"],
  ["s.owner1", "Super owner — every figure, no access control"],
  ["s.owner2", "Super owner — every figure, no access control"],
  ["accounts1", "Accounts — the whole group"],
  ["accounts2", "Accounts — Road Stars & Mazaya only"],
  ["ops1", "Operations — the whole group"],
  ["ops2", "Operations — Al Amoudi only"],
  ["hr", "HR — people only, no stock or costs"],
  ["staff1", "Staff — Road Stars: check in, leave, papers"],
  ["staff2", "Staff — Mazaya: check in, leave, papers"],
];
/** The demo's made-up sign-ins all have an address at this domain. */
export const DEMO_DOMAIN = "essaygroup.ae";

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

  /** A positive number from a setting, or the fallback when it is not one. */
  /** Whether this role is asked for a phone or app code after its password. */
  async function codeAtSignIn(role: string): Promise<boolean> {
    if (role === "developer") return false;
    const list = String(await store.setting("auth.codeAtSignIn", "") ?? "");
    return list.split(",").map((r) => r.trim()).filter(Boolean).includes(role);
  }

  const positive = (v: unknown, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };

  /* The per-network window: THROTTLE_MAX failures in THROTTLE_WINDOW. A
     shop's staff share one address, so the number is generous; it is there
     to stop a script, not a person who mistypes twice. */
  const THROTTLE_MAX = 30;
  const THROTTLE_WINDOW = 15 * 60_000;

  /** Minutes left on a block, or 0 when this network may try. */
  async function ipBlocked(key: string): Promise<number> {
    const row = await store.one<{ window_start: number; failures: number }>(
      "SELECT window_start, failures FROM auth_throttle WHERE key = ?", [key]);
    if (!row) return 0;
    const ends = Number(row.window_start) + THROTTLE_WINDOW;
    if (ends < Date.now() || Number(row.failures) < THROTTLE_MAX) return 0;
    return Math.max(1, Math.ceil((ends - Date.now()) / 60_000));
  }

  async function noteFailure(key: string): Promise<void> {
    const now = Date.now();
    await store.run(
      `INSERT INTO auth_throttle (key, window_start, failures) VALUES (?, ?, 1)
       ON CONFLICT (key) DO UPDATE SET
         failures = CASE WHEN auth_throttle.window_start < ? THEN 1 ELSE auth_throttle.failures + 1 END,
         window_start = CASE WHEN auth_throttle.window_start < ? THEN excluded.window_start ELSE auth_throttle.window_start END`,
      [key, now, now - THROTTLE_WINDOW, now - THROTTLE_WINDOW],
    );
  }

  return {
    action: "account",
    routes: {
      /* { login, password, code? }: login is a username, a phone number or
         an email address. The older { email, ... } still works. */
      "POST auth/sign-in": async (req) => {
        const b = (req.body ?? {}) as { login?: string; email?: string; password?: string; code?: string; device?: string };
        const typed = typeof b.login === "string" ? b.login : typeof b.email === "string" ? b.email : null;
        /* What was typed, as the audit records it. Lower case, so "Owner"
           and "owner" are one line of history. */
        const login = typed === null ? null : u.str(typed)?.toLowerCase().slice(0, 320) ?? null;
        const password = typeof b.password === "string" ? b.password : null;
        if (!login || !password) bad("Enter your username and password.");
        if (password.length > 1_000) bad("That password is too long.");

        const cfg = await store.settings();
        /* A setting that is not a number must not switch the lockout off:
           Number("abc") is NaN, and `attempts >= NaN` is never true. */
        const maxAttempts = positive(cfg["security.lockoutAttempts"], 5);
        const lockMinutes = positive(cfg["security.lockoutMinutes"], 15);

        /* One network may only get so many wrong answers in a quarter of an
           hour, whichever accounts it tries. Account lockout alone let one
           machine try a common password against every account in turn. */
        const ip = clientIp(req.headers) ?? "unknown";
        const throttleKey = `ip:${ip}`;
        const throttled = await ipBlocked(throttleKey);
        if (throttled) {
          await auditAnon(ctx, "auth.throttled", login, "refused", { ip });
          bad(`Too many failed sign-ins from this network. Wait ${throttled} ${throttled === 1 ? "minute" : "minutes"} and try again.`, 429);
        }

        const user = await findUserByLogin(store, login);

        const refuse = "That username and password do not match an account.";
        if (!user || !user.active) {
          /* The same work and the same answer as a wrong password, so the
             time taken does not say whether the address has an account. */
          verifyPassword(password, null, null);
          await noteFailure(throttleKey);
          await auditAnon(ctx, "auth.signin", login, "refused", { why: "no such account" });
          bad(refuse, 401);
        }
        /* From here the account is known: the log names it by its username. */
        const who = loginName(user);
        if (user.locked_until && Number(user.locked_until) > Date.now()) {
          const mins = Math.ceil((Number(user.locked_until) - Date.now()) / 60_000);
          await auditAnon(ctx, "auth.signin", who, "refused", { why: "locked" });
          bad(`This account is locked for another ${mins} ${mins === 1 ? "minute" : "minutes"} after too many wrong attempts.`, 403);
        }

        /* Counted in the database, not read-then-written, so two wrong
           attempts at the same moment are two, not one. */
        const fail = async (why: string): Promise<never> => {
          await store.run("UPDATE users SET failed_attempts = failed_attempts + 1 WHERE id = ?", [user.id]);
          const now = await store.one<{ failed_attempts: number }>("SELECT failed_attempts FROM users WHERE id = ?", [user.id]);
          const attempts = Number(now?.failed_attempts ?? 1);
          const lock = attempts >= maxAttempts ? Date.now() + lockMinutes * 60_000 : null;
          if (lock) await store.run("UPDATE users SET locked_until = ? WHERE id = ?", [lock, user.id]);
          await noteFailure(throttleKey);
          await auditAnon(ctx, lock ? "auth.lockout" : why === "code" ? "auth.twostep" : "auth.signin", who, "refused", { attempts });
          if (lock) bad(`Too many wrong attempts. This account is locked for ${lockMinutes} minutes.`, 401);
          bad(why === "code" ? "That code is not right. Try again, or use a recovery code." : refuse, 401);
        };

        if (!verifyPassword(password, user.password_hash, user.password_salt)) return fail("password");
        if (needsRehash(user.password_salt)) {
          const fresh = hashPassword(password);
          /* Only over the hash just checked: a password reset saved in the
             meantime must not be put back to the old password. */
          await store.run("UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ? AND password_salt = ?",
            [fresh.hash, fresh.salt, user.id, user.password_salt]);
        }

        if (Number(user.two_factor_enabled) === 1 && !user.two_factor_secret) {
          /* Enabled with nothing to check against would lock the account out
             of itself. Treat it as off and let them set it up again. */
          await store.run("UPDATE users SET two_factor_enabled = 0 WHERE id = ?", [user.id]);
        } else if (Number(user.two_factor_enabled) === 1) {
          const code = typeof b.code === "string" ? u.str(b.code)?.replace(/\s+/g, "").slice(0, 40) ?? null : null;
          if (!code) return { needsCode: true, message: "Enter the six-digit code from your authenticator app." };
          const secret = user.two_factor_secret ?? "";
          const now = Date.now();
          /* A code is good once. The step it was accepted for is kept, and
             only a later step counts, so a code read over a shoulder cannot
             be used again inside its 90 seconds. */
          const step = [0, -30_000, 30_000]
            .map((drift) => ({ step: Math.floor((now + drift) / 30_000), ok: totp(secret, now + drift) === code }))
            .find((s) => s.ok && s.step > Number(user.last_totp_step ?? 0));
          if (step) {
            await store.run("UPDATE users SET last_totp_step = ? WHERE id = ?", [step.step, user.id]);
          } else {
            const recovery = await store.query<{ id: number; code_hash: string }>(
              "SELECT id, code_hash FROM recovery_codes WHERE user_id = ? AND used_at IS NULL", [user.id]);
            const hit = recovery.find((r) => r.code_hash === createHash("sha256").update(code.toUpperCase()).digest("hex")
              || r.code_hash === createHash("sha256").update(code).digest("hex"));
            /* Wrong codes count towards the lockout like wrong passwords.
               They did not, so once a password was known the million codes
               could be tried at leisure. */
            if (!hit) return fail("code");
            const used = await store.run("UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL", [Date.now(), hit.id]);
            if (used.changes === 0) return fail("code");
            await auditAnon(ctx, "auth.recovery", who, "ok");
          }
        } else if (await codeAtSignIn(user.role)) {
          /* A one-time code to the person's phone or app, for the roles the
             administrator chose. An authenticator app, above, takes its place. */
          const code = typeof b.code === "string" ? u.str(b.code)?.replace(/\s+/g, "").slice(0, 12) ?? null : null;
          if (!code) {
            const sent = await issueCode(ctx, { userId: user.id, purpose: "signin", target: null, phone: user.phone ?? null });
            if (!sent.sent) {
              await auditAnon(ctx, "auth.signin", who, "refused", { why: "code not sent", reason: sent.reason });
              if (sent.status === 429) bad(sent.reason, 429);
              bad(`We could not send your sign-in code. ${sent.reason} Ask an administrator.`, 503);
            }
            return {
              needsCode: true, codeSentTo: sent.to,
              message: `We sent a code to ${sent.to}. Enter it to finish signing in. It works for a few minutes.`,
            };
          }
          const checked = await checkCode(ctx, { userId: user.id, purpose: "signin", code, target: null });
          if (!checked.ok) {
            await store.run("UPDATE users SET failed_attempts = failed_attempts + 1 WHERE id = ?", [user.id]);
            await noteFailure(throttleKey);
            await auditAnon(ctx, "auth.twostep", who, "refused", { why: checked.reason });
            bad(checked.message, 401);
          }
        }

        await store.run("UPDATE users SET failed_attempts = 0, locked_until = NULL, last_seen_at = ? WHERE id = ?",
          [Date.now(), user.id]);
        const device = typeof b.device === "string" ? u.str(b.device) : null;
        const token = await createSession(ctx, user.id, device ?? "A browser", ip === "unknown" ? null : ip);
        await auditAnon(ctx, "auth.signin", who, "ok");
        const session = await userToSession(ctx, user);
        return {
          token,
          /* A temporary password from an administrator: the app sends them
             to choose their own before anything else. */
          mustChangePassword: session.mustChangePassword,
          user: { name: session.name, username: session.username, role: session.roleLabel, permissions: session.permissions },
        };
      },

      /** The one-time link from an invitation or an administrator's reset. */
      "POST auth/set-password": async (req) => {
        const b = (req.body ?? {}) as { token?: string; password?: string };
        const token = u.str(b.token), password = u.str(b.password);
        if (!token) bad("This link is not complete. Open the whole link you were sent.");
        const minLength = positive(await store.setting("security.passwordLength", "10"), 10);
        if (!password || password.length < minLength) bad(`A password needs at least ${minLength} characters.`);
        const row = await store.one<{ id: number; user_id: number; expires_at: number; used_at: number | null; purpose: string }>(
          "SELECT id, user_id, expires_at, used_at, purpose FROM password_tokens WHERE token_hash = ?", [tokenHash(token)]);
        if (!row || row.used_at !== null || Number(row.expires_at) < Date.now()) {
          await auditAnon(ctx, "auth.setpassword", null, "refused", { why: row ? "used or expired" : "unknown link" });
          bad("This link has been used or has run out. Ask whoever sent it for a new one.", 410);
        }
        const user = await store.one<{ email: string | null; username: string | null; name: string; active: number }>(
          "SELECT email, username, name, active FROM users WHERE id = ?", [row.user_id]);
        if (!user || !Number(user.active)) bad("This sign-in has been switched off. Ask an administrator.", 403);
        const { hash, salt } = hashPassword(password);
        await store.tx(async (t) => {
          await t.run("UPDATE users SET password_hash = ?, password_salt = ?, failed_attempts = 0, locked_until = NULL, must_change_password = 0 WHERE id = ?",
            [hash, salt, row.user_id]);
          /* Every link for this person stops working, and so does every session. */
          await t.run("UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", [Date.now(), row.user_id]);
          await t.run("DELETE FROM sessions WHERE user_id = ?", [row.user_id]);
        });
        await auditAnon(ctx, "auth.setpassword", loginName(user), "ok", { purpose: row.purpose });
        return {
          ok: true, username: user.username, email: user.email,
          message: user.username ? `Your password is set. Sign in as ${user.username} with it now.` : "Your password is set. Sign in with it now.",
        };
      },

      /**
       * "I forgot my password." A one-time code goes to the person's phone
       * (WhatsApp or SMS) or to the app on their phone. When nothing can
       * carry it, the administrators are told instead, as before. The answer
       * is the same whether or not there is such an account, so this cannot
       * be used to find out who works here. Takes { login } (a username,
       * phone number or email address) or the older { email }.
       */
      "POST auth/forgot": async (req) => {
        const b = (req.body ?? {}) as { login?: string; email?: string } | null;
        const login = u.str(b?.login ?? b?.email)?.toLowerCase().slice(0, 320) ?? null;
        if (!login) bad("Enter your username or phone number.");
        const answer = {
          ok: true, next: "code",
          message: "If that matches an account, a code is on its way to its phone or app. It works for 10 minutes. If nothing arrives, an administrator has been asked to help.",
        };
        const user = await findUserByLogin(store, login);
        if (!user || !Number(user.active)) {
          await auditAnon(ctx, "auth.forgot", login, "refused", { why: "no such account" });
          return answer;
        }
        const sent = await issueCode(ctx, { userId: user.id, purpose: "reset", target: null, phone: user.phone ?? null });
        if (sent.sent) {
          await auditAnon(ctx, "auth.forgot", loginName(user), "ok", { channel: sent.channel, to: sent.to });
          return answer;
        }
        /* No code went out (no phone, no app, no provider, or asked too
           often): tell the administrators, at most once a quarter hour. */
        const recent = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'reset' AND link_ref = ? AND at > ?",
          [String(user.id), Date.now() - 15 * 60_000]);
        if (Number(recent?.n ?? 0) === 0) {
          const admins = await store.query<{ id: number; role: string }>("SELECT id, role FROM users WHERE active = 1 AND id <> ?", [user.id]);
          const roles = new Map((await store.query<{ key: string; permissions: string }>("SELECT key, permissions FROM roles"))
            .map((r) => [r.key, (r.permissions ?? "").split(",")]));
          const at = Date.now();
          for (const a of admins) {
            if (!(roles.get(a.role) ?? []).includes("users.manage")) continue;
            await store.run(
              `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref) VALUES (?, ?, 'reset', ?, ?, 'user', ?)`,
              [a.id, at, `${user.name} has forgotten their password`,
                "No code could reach them. Set them a temporary password from Sign-ins, or make them a reset link.", String(user.id)]);
          }
        }
        await auditAnon(ctx, "auth.forgot", loginName(user), "refused", { why: "code not sent", reason: sent.reason });
        return answer;
      },

      /** A forgotten password: the code that was sent, and the new password. */
      "POST auth/reset-with-code": async (req) => {
        const b = (req.body ?? {}) as { login?: string; code?: string; password?: string };
        const login = typeof b.login === "string" ? u.str(b.login)?.toLowerCase().slice(0, 320) ?? null : null;
        const code = typeof b.code === "string" ? b.code.replace(/\s+/g, "").slice(0, 12) : "";
        const password = typeof b.password === "string" ? b.password : "";
        if (!login || !code) bad("Enter your username and the code you were sent.");
        const minLength = positive(await store.setting("security.passwordLength", "10"), 10);
        if (password.length < minLength) bad(`A password needs at least ${minLength} characters.`);
        if (password.length > 1_000) bad("That password is too long.");
        const ip = clientIp(req.headers) ?? "unknown";
        const throttleKey = `ip:${ip}`;
        const blocked = await ipBlocked(throttleKey);
        if (blocked) bad(`Too many wrong attempts from this network. Wait ${blocked} ${blocked === 1 ? "minute" : "minutes"} and try again.`, 429);
        const user = await findUserByLogin(store, login);
        const refuse = "That code is not right, or it has run out. Ask for a new one.";
        if (!user || !Number(user.active)) {
          await noteFailure(throttleKey);
          await auditAnon(ctx, "auth.resetcode", login, "refused", { why: "no such account" });
          bad(refuse, 400);
        }
        const checked = await checkCode(ctx, { userId: user.id, purpose: "reset", code, target: null });
        if (!checked.ok) {
          await noteFailure(throttleKey);
          await auditAnon(ctx, "auth.resetcode", loginName(user), "refused", { why: checked.reason });
          bad(checked.reason === "wrong" ? checked.message : refuse, checked.reason === "tries" ? 429 : 400);
        }
        const { hash, salt } = hashPassword(password);
        await store.tx(async (t) => {
          await t.run(
            "UPDATE users SET password_hash = ?, password_salt = ?, failed_attempts = 0, locked_until = NULL, must_change_password = 0 WHERE id = ?",
            [hash, salt, user.id]);
          await t.run("UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", [Date.now(), user.id]);
          await t.run("DELETE FROM sessions WHERE user_id = ?", [user.id]);
        });
        await auditAnon(ctx, "auth.resetcode", loginName(user), "ok");
        return {
          ok: true, username: user.username ?? null,
          message: user.username ? `Your new password is set. Sign in as ${user.username}.` : "Your new password is set. Sign in with it.",
        };
      },

      /** Send a code to the phone number on my sign-in, to confirm it is mine. */
      "POST account/phone/code": async (req) => {
        if (!req.user.id) bad("Sign in first.", 401);
        const me = await store.one<{ phone: string | null; phone_verified_at: number | null }>(
          "SELECT phone, phone_verified_at FROM users WHERE id = ?", [req.user.id]);
        if (!me?.phone) bad("There is no phone number on your sign-in yet. Ask an administrator to add it.");
        const sent = await issueCode(ctx, {
          userId: req.user.id, purpose: "phone", target: me.phone, phone: me.phone, only: ["whatsapp", "sms"],
        });
        if (!sent.sent) bad(sent.status === 429 ? sent.reason : `We could not send a code to ${maskPhone(me.phone)}. ${sent.reason}`, sent.status);
        return { ok: true, to: sent.to, channel: sent.channel, message: `We sent a code to ${sent.to}. Enter it below.` };
      },

      "POST account/phone/confirm": async (req) => {
        if (!req.user.id) bad("Sign in first.", 401);
        const code = typeof (req.body as { code?: unknown } | null)?.code === "string"
          ? String((req.body as { code: string }).code).replace(/\s+/g, "").slice(0, 12) : "";
        if (!code) bad("Enter the code you were sent.");
        const me = await store.one<{ phone: string | null }>("SELECT phone FROM users WHERE id = ?", [req.user.id]);
        if (!me?.phone) bad("There is no phone number on your sign-in.");
        const checked = await checkCode(ctx, { userId: req.user.id, purpose: "phone", code, target: me.phone });
        if (!checked.ok) bad(checked.message, checked.reason === "tries" ? 429 : 400);
        await store.run("UPDATE users SET phone_verified_at = ? WHERE id = ? AND phone = ?", [Date.now(), req.user.id, me.phone]);
        return { ok: true, message: "Your phone number is confirmed." };
      },

      /**
       * The demo sign-ins for the sign-in page: only while the server holds a
       * shared demo password (PF_DEMO_PASSWORD) AND the "Show demo sign-ins"
       * setting is on. Either one off, and the list is empty. Lists only
       * demo sign-ins that exist and are switched on.
       */
      "GET auth/demo": async () => {
        const password = process.env.PF_DEMO_PASSWORD ?? "";
        const on = String(await store.setting("auth.demoSignIns", "1")) === "1";
        if (!password || !on) return { password: null, accounts: [] };
        const rows = await store.query<{ username: string | null; email: string | null; role: string }>(
          /* Never the platform administrator: a shortcut on a public page
             to the console that can clear every row is not a demo. */
          "SELECT username, email, role FROM users WHERE active = 1 AND LOWER(email) LIKE ? AND username IS NOT NULL AND role <> 'developer'",
          [`%@${DEMO_DOMAIN}`]);
        const roleLabel = new Map<string, string>(ROLES.map((r) => [r.key, r.label]));
        const order = new Map(DEMO_LABELS.map(([name], i) => [name, i]));
        const label = new Map(DEMO_LABELS);
        const accounts = rows
          .map((r) => ({
            login: r.username as string,
            label: label.get(r.username as string) ?? roleLabel.get(r.role) ?? r.role,
          }))
          .sort((a, b) => (order.get(a.login) ?? 999) - (order.get(b.login) ?? 999) || a.login.localeCompare(b.login));
        return { password, accounts };
      },

      "POST auth/sign-out": async (req) => {
        const token = req.headers["x-pf-session"];
        if (token) await endSession(ctx, token);
        return { ok: true };
      },

      "GET account/me": async (req) => {
        const rows = await store.query<Record<string, unknown>>(
          "SELECT token, created_at, expires_at, device, last_used_at FROM sessions WHERE user_id = ? ORDER BY last_used_at DESC",
          [req.user.id]);
        const current = req.headers["x-pf-session"] ? tokenHash(req.headers["x-pf-session"]) : null;
        const user = await store.one<{
          two_factor_enabled: number; ai_app_access: number; email: string | null; name: string;
          username: string | null; phone: string | null; phone_verified_at: number | null; must_change_password: number;
        }>(
          `SELECT two_factor_enabled, ai_app_access, email, name, username, phone, phone_verified_at, must_change_password
             FROM users WHERE id = ?`, [req.user.id]);
        const recovery = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL", [req.user.id]);
        return {
          name: user?.name, email: user?.email ?? null, role: req.user.roleLabel,
          username: user?.username ?? null, phone: user?.phone ?? null,
          phoneConfirmed: user?.phone_verified_at !== null && user?.phone_verified_at !== undefined,
          mustChangePassword: Number(user?.must_change_password ?? 0) === 1,
          twoFactorEnabled: Number(user?.two_factor_enabled ?? 0) === 1,
          recoveryCodesLeft: Number(recovery?.n ?? 0),
          aiAppAccess: Number(user?.ai_app_access ?? 0) === 1,
          devices: rows.map((r) => ({
            id: String(r.token).slice(0, 10),
            device: r.device, createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: r.last_used_at,
            current: r.token === current,
          })),
        };
      },

      "POST account/password": async (req) => {
        const b = (req.body ?? {}) as { current?: string; next?: string };
        const current = u.str(b.current), next = u.str(b.next);
        const minLength = positive(await store.setting("security.passwordLength", "10"), 10);
        if (!current || !next) bad("Enter your current password and the new one.");
        if (next.length < minLength) bad(`A password needs at least ${minLength} characters.`);
        if (next.length > 200) bad("A password can be 200 characters at most.");
        const user = await store.one<{ password_hash: string; password_salt: string; must_change_password: number }>(
          "SELECT password_hash, password_salt, must_change_password FROM users WHERE id = ?", [req.user.id]);
        if (!user || !verifyPassword(current, user.password_hash, user.password_salt)) {
          bad("Your current password is not right.", 401);
        }
        if (next === current) bad("Choose a new password, not the one you have now.");
        const { hash, salt } = hashPassword(next);
        const token = req.headers["x-pf-session"];
        await store.tx(async (t) => {
          /* Choosing your own ends a temporary one. */
          await t.run("UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 0 WHERE id = ?", [hash, salt, req.user.id]);
          /* changing a password signs out every other device */
          await t.run("DELETE FROM sessions WHERE user_id = ?" + (token ? " AND token <> ?" : ""),
            token ? [req.user.id, tokenHash(token)] : [req.user.id]);
        });
        return { ok: true, message: "Password changed. You have been signed out on every other device." };
      },

      "POST account/two-step": async (req) => {
        const b = (req.body ?? {}) as { action?: string; code?: string };
        if (b.action === "start") {
          /* A new secret while two-step is on would break the authenticator
             that works now, from a session alone. */
          const on = await store.one<{ e: number }>("SELECT two_factor_enabled AS e FROM users WHERE id = ?", [req.user.id]);
          if (Number(on?.e ?? 0) === 1) bad("Two-step sign-in is already on. Switch it off first to set up a new phone.", 409);
          const secret = base32Encode(randomBytes(20));
          await store.run("UPDATE users SET two_factor_secret = ? WHERE id = ?", [secret, req.user.id]);
          const cfg = await store.settings();
          const issuer = encodeURIComponent(cfg["branding.productName"] ?? "Al Amoudi Control Center");
          return {
            secret,
            uri: `otpauth://totp/${issuer}:${encodeURIComponent(loginName(req.user))}?secret=${secret}&issuer=${issuer}&period=30&digits=6`,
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
          /* A session alone must not be enough to remove the second step:
             it takes the code showing now, or one of the recovery codes. */
          const given = (u.str(b.code) ?? "").replace(/\s+/g, "").toUpperCase();
          const cur = await store.one<{ two_factor_secret: string | null; two_factor_enabled: number }>(
            "SELECT two_factor_secret, two_factor_enabled FROM users WHERE id = ?", [req.user.id]);
          const on = Number(cur?.two_factor_enabled ?? 0) === 1;
          const byApp = !on || !!cur?.two_factor_secret && /^\d{6}$/.test(given) && totp(cur.two_factor_secret) === given;
          const byRecovery = !byApp && given.length > 0 && !!(await store.one(
            "SELECT 1 FROM recovery_codes WHERE user_id = ? AND used_at IS NULL AND code_hash = ?",
            [req.user.id, createHash("sha256").update(given).digest("hex")]));
          if (!byApp && !byRecovery) bad("Enter the six-digit code your app shows now, or a recovery code, to switch two-step off.");
          await store.run("UPDATE users SET two_factor_enabled = 0, two_factor_secret = NULL WHERE id = ?", [req.user.id]);
          await store.run("DELETE FROM recovery_codes WHERE user_id = ?", [req.user.id]);
          return { ok: true, message: "Two-step sign-in is off." };
        }
        bad("Say what to do: start, confirm or off.");
      },

      "POST account/sign-out-device": async (req) => {
        const b = (req.body ?? {}) as { id?: string; all?: boolean };
        if (b.all) {
          const token = req.headers["x-pf-session"];
          await store.run("DELETE FROM sessions WHERE user_id = ?" + (token ? " AND token <> ?" : ""),
            token ? [req.user.id, tokenHash(token)] : [req.user.id]);
          return { ok: true, message: "Signed out everywhere else." };
        }
        const id = u.str(b.id);
        if (!id) bad("Choose a device first.");
        const rows = await store.query<{ token: string }>("SELECT token FROM sessions WHERE user_id = ?", [req.user.id]);
        const match = rows.find((r) => r.token.startsWith(id));
        if (!match) bad("We could not find that device.", 404);
        await store.run("DELETE FROM sessions WHERE token = ?", [match.token]);
        return { ok: true, message: "That device has been signed out." };
      },
    },

    idem: ["POST account/two-step"],
  };
};
