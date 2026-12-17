/** Better Auth over the app's own connection.
 *
 *  Better Auth owns the credentials (password hashes, one-time codes) and the
 *  sessions. The app's `users` table still owns who a person IS here: role,
 *  company scope, active, audit. The two are joined on email. Sign-in checks
 *  (lockout, two-step) stay in modules/account.ts; a session is minted only
 *  after they pass, with `ctx.internalAdapter.createSession`. */
import { betterAuth } from "better-auth";
import { phoneNumber } from "better-auth/plugins";
import { getMigrations } from "better-auth/db/migration";
import type { Ctx } from "./types.ts";
import type { Store } from "./db.ts";
import { normalisePhone, sender, takeChannel } from "./otp.ts";

export type Auth = Awaited<ReturnType<typeof buildAuth>>;

function secret(): string {
  const s = process.env.BETTER_AUTH_SECRET ?? process.env.PF_SECRET_KEY;
  if (s) return s;
  if (process.env.NODE_ENV === "production") throw new Error("Set BETTER_AUTH_SECRET (or PF_SECRET_KEY) before running in production.");
  return "dev-only-secret-not-for-production-0123456789";
}

export async function buildAuth(store: Store, ctx: Ctx) {
  const hours = Number(await ctx.store.setting("security.sessionHours", "12")) || 12;
  const auth = betterAuth({
    database: store.raw as never,
    secret: secret(),
    baseURL: process.env.BETTER_AUTH_URL ?? process.env.PF_PUBLIC_URL ?? "http://localhost:3000",
    emailAndPassword: { enabled: true, disableSignUp: true },
    session: { expiresIn: hours * 3600 },
    plugins: [phoneNumber({
      otpLength: 6, expiresIn: 300, allowedAttempts: 3,
      phoneNumberValidator: (p) => normalisePhone(p) !== null,
      sendOTP: async ({ phoneNumber: to, code }) => { await sender().send(takeChannel(to), to, code); },
    })],
  });
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
  return auth;
}

interface AppUser { email: string; name: string; phone?: string | null }

/** The Better Auth user for an app user, made on first need. Phone is kept in step. */
export async function ensureAuthUser(ctx: Ctx, app: AppUser) {
  const c = await (await ctx.auth()).$context;
  const phone = app.phone ? normalisePhone(app.phone) : null;
  const found = await c.internalAdapter.findUserByEmail(app.email.toLowerCase());
  if (!found) {
    // createUser drops plugin fields such as phoneNumber; updateUser keeps them
    const made = await c.internalAdapter.createUser(
      { email: app.email.toLowerCase(), name: app.name, emailVerified: true }, undefined as never); // 2nd arg only feeds user.validateUserInfo, not set
    if (!phone) return made;
    return c.internalAdapter.updateUser(made.id, { phoneNumber: phone, phoneNumberVerified: false });
  }
  if (phone && (found.user as { phoneNumber?: string }).phoneNumber !== phone) {
    await c.internalAdapter.updateUser(found.user.id, { phoneNumber: phone, phoneNumberVerified: false });
  }
  return found.user;
}

/** Check a password. First time round, a person who still has only the old
 *  scrypt hash is moved across: the old hash is checked, then the password is
 *  stored the Better Auth way and the old one is left to wither. */
export async function checkPassword(
  ctx: Ctx, app: AppUser & { password_hash: string | null; password_salt: string | null }, password: string,
): Promise<{ ok: boolean; userId?: string }> {
  const { verifyPassword } = await import("./session.ts");
  const c = await (await ctx.auth()).$context;
  const user = await ensureAuthUser(ctx, app);
  const cred = await c.internalAdapter.findCredentialAccount(user.id);
  if (cred?.password) {
    return { ok: await c.password.verify({ hash: cred.password, password }), userId: user.id };
  }
  if (app.password_hash && app.password_salt && verifyPassword(password, app.password_hash, app.password_salt)) {
    await c.internalAdapter.linkAccount({
      userId: user.id, providerId: "credential", accountId: user.id, password: await c.password.hash(password),
    });
    return { ok: true, userId: user.id };
  }
  return { ok: false };
}

export async function setAuthPassword(ctx: Ctx, app: AppUser, password: string): Promise<void> {
  const c = await (await ctx.auth()).$context;
  const user = await ensureAuthUser(ctx, app);
  const hash = await c.password.hash(password);
  if (await c.internalAdapter.findCredentialAccount(user.id)) await c.internalAdapter.updatePassword(user.id, hash);
  else await c.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });
}
