/** §7 Sign-in, two-step, sessions, password, devices and notification choices. */
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Ctx, ModuleDef } from "../types.ts";
import { auditAnon } from "../audit.ts";
import { createSession, endSession, hashPassword, tokenHash, userToSession, verifyPassword } from "../session.ts";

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
          id: number; email: string; name: string; role: string; password_hash: string; password_salt: string;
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
        if (!verifyPassword(password, user.password_hash, user.password_salt)) {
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
        const token = await createSession(ctx, user.id, u.str(b.device) ?? "A browser");
        await auditAnon(ctx, "auth.signin", email, "ok");
        const session = await userToSession(ctx, user);
        return { token, user: { name: session.name, role: session.roleLabel, permissions: session.permissions } };
      },

      /** The one-time link from an invitation or an administrator's reset. */
      "POST auth/set-password": async (req) => {
        const b = (req.body ?? {}) as { token?: string; password?: string };
        const token = u.str(b.token), password = u.str(b.password);
        if (!token) bad("This link is not complete. Open the whole link you were sent.");
        const minLength = Number(await store.setting("security.passwordLength", "10"));
        if (!password || password.length < minLength) bad(`A password needs at least ${minLength} characters.`);
        const row = await store.one<{ id: number; user_id: number; expires_at: number; used_at: number | null; purpose: string }>(
          "SELECT id, user_id, expires_at, used_at, purpose FROM password_tokens WHERE token_hash = ?", [tokenHash(token)]);
        if (!row || row.used_at !== null || Number(row.expires_at) < Date.now()) {
          await auditAnon(ctx, "auth.setpassword", null, "refused", { why: row ? "used or expired" : "unknown link" });
          bad("This link has been used or has run out. Ask whoever sent it for a new one.", 410);
        }
        const user = await store.one<{ email: string; active: number }>("SELECT email, active FROM users WHERE id = ?", [row.user_id]);
        if (!user || !Number(user.active)) bad("This sign-in has been switched off. Ask an administrator.", 403);
        const { hash, salt } = hashPassword(password);
        await store.tx(async (t) => {
          await t.run("UPDATE users SET password_hash = ?, password_salt = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?",
            [hash, salt, row.user_id]);
          /* Every link for this person stops working, and so does every session. */
          await t.run("UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", [Date.now(), row.user_id]);
          await t.run("DELETE FROM sessions WHERE user_id = ?", [row.user_id]);
        });
        await auditAnon(ctx, "auth.setpassword", user.email, "ok", { purpose: row.purpose });
        return { ok: true, email: user.email, message: "Your password is set. Sign in with it now." };
      },

      /**
       * "I forgot my password." There is no email here to send a link by, so
       * the administrators are told, and one of them makes a reset link. The
       * answer is the same whether or not the address has an account, so
       * this cannot be used to find out who works here.
       */
      "POST auth/forgot": async (req) => {
        const email = u.str((req.body as { email?: string } | null)?.email)?.toLowerCase();
        if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) bad("Enter the email address you sign in with.");
        const answer = { ok: true, message: "If that address has an account, an administrator has been asked to send you a link to set a new password." };
        const user = await store.one<{ id: number; name: string; active: number }>("SELECT id, name, active FROM users WHERE email = ?", [email]);
        if (!user || !Number(user.active)) {
          await auditAnon(ctx, "auth.forgot", email, "refused", { why: "no such account" });
          return answer;
        }
        /* Once every quarter of an hour is plenty. */
        const recent = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'reset' AND link_ref = ? AND at > ?",
          [String(user.id), Date.now() - 15 * 60_000]);
        if (Number(recent?.n ?? 0) > 0) return answer;
        const admins = await store.query<{ id: number; role: string }>("SELECT id, role FROM users WHERE active = 1 AND id <> ?", [user.id]);
        const roles = new Map((await store.query<{ key: string; permissions: string }>("SELECT key, permissions FROM roles"))
          .map((r) => [r.key, (r.permissions ?? "").split(",")]));
        const at = Date.now();
        for (const a of admins) {
          if (!(roles.get(a.role) ?? []).includes("users.manage")) continue;
          await store.run(
            `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref) VALUES (?, ?, 'reset', ?, ?, 'user', ?)`,
            [a.id, at, `${user.name} has forgotten their password`,
              "Make them a reset link from Team & access and send it to them.", String(user.id)]);
        }
        await auditAnon(ctx, "auth.forgot", email, "ok");
        return answer;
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
            device: r.device, createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: r.last_used_at,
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
        const user = await store.one<{ password_hash: string; password_salt: string }>(
          "SELECT password_hash, password_salt FROM users WHERE id = ?", [req.user.id]);
        if (!user || !verifyPassword(current, user.password_hash, user.password_salt)) {
          bad("Your current password is not right.", 401);
        }
        const { hash, salt } = hashPassword(next);
        const token = req.headers["x-pf-session"];
        await store.tx(async (t) => {
          await t.run("UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?", [hash, salt, req.user.id]);
          /* changing a password signs out every other device */
          await t.run("DELETE FROM sessions WHERE user_id = ?" + (token ? " AND token <> ?" : ""),
            token ? [req.user.id, tokenHash(token)] : [req.user.id]);
        });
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
