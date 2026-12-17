/** Sessions, sign-in and the SessionUser the gateway hands to every module. */
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import type { Ctx, SessionUser } from "./types.ts";
import { ROLE_PERMISSIONS, ROLES } from "../lib/sx/constants.ts";

const ROLE_LABEL = Object.fromEntries(ROLES.map((r) => [r.key, r.label]));

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString("hex");
  return { hash: scryptSync(password, salt, 64).toString("hex"), salt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const a = Buffer.from(scryptSync(password, salt, 64).toString("hex"));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function newToken(): string { return randomBytes(32).toString("base64url"); }
export function tokenHash(t: string): string { return createHash("sha256").update(t).digest("hex"); }

interface UserRow {
  id: number; email: string; name: string; role: string;
  active: number; two_factor_enabled: number;
}

export async function userToSession(ctx: Ctx, user: UserRow, via: string | null = null): Promise<SessionUser> {
  const roleRow = await ctx.store.one<{ permissions: string }>(
    "SELECT permissions FROM roles WHERE key = ?", [user.role],
  );
  /* A role the database has never heard of falls back to its definition in
     the code. Without this, deploying a release that adds a role signs that
     person in with no permissions at all until the next re-seed, which reads
     as a broken account rather than a pending migration. A role that is in
     neither place still gets nothing, which is the right answer. */
  const permissions = roleRow?.permissions
    ? roleRow.permissions.split(",").filter(Boolean)
    : [...(ROLE_PERMISSIONS[user.role] ?? [])];

  const scopeRows = await ctx.store.query<{ kind: string; value: string }>(
    "SELECT kind, value FROM user_scope WHERE user_id = ?", [user.id],
  );
  const pick = (kind: string) => {
    const vals = scopeRows.filter((r) => r.kind === kind).map((r) => r.value);
    return vals.length ? vals : null;
  };

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    roleLabel: ROLE_LABEL[user.role] ?? user.role,
    permissions,
    scope: {
      companies: pick("company"), regions: pick("region"),
      locations: pick("location"), customers: pick("customer"),
    },
    via,
  };
}

/** Sessions live in Better Auth. The person is the app user with the same email. */
export async function sessionFromToken(ctx: Ctx, token: string | null): Promise<SessionUser | null> {
  if (!token) return null;
  const c = await (await ctx.auth()).$context;
  const found = await c.internalAdapter.findSession(token);
  if (!found || new Date(found.session.expiresAt).getTime() < Date.now()) return null;
  const user = await ctx.store.one<UserRow>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE LOWER(email) = ?",
    [found.user.email.toLowerCase()],
  );
  if (!user || !user.active) return null;
  return userToSession(ctx, user);
}

/**
 * The other way in: a key, for an outside agent.
 *
 * A key is not a second identity. It resolves to the person who made it and
 * carries their permissions and their scope exactly, with `via` set so every
 * audit line says which key did it. A read-only key is narrowed further by
 * the caller, which refuses anything but a GET.
 */
export interface KeySession {
  user: SessionUser;
  keyId: number;
  scopes: string;
}

export async function sessionFromApiKey(ctx: Ctx, token: string | null): Promise<KeySession | null> {
  if (!token || !token.startsWith("pf_live_")) return null;
  const row = await ctx.store.one<{
    id: number; user_id: number; name: string; scopes: string;
    expires_at: number | null; revoked_at: number | null;
  }>(
    "SELECT id, user_id, name, scopes, expires_at, revoked_at FROM api_keys WHERE token_hash = ?",
    [createHash("sha256").update(token).digest("hex")],
  );
  if (!row || row.revoked_at) return null;
  if (row.expires_at && Number(row.expires_at) < Date.now()) return null;

  const user = await ctx.store.one<UserRow>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE id = ?", [row.user_id],
  );
  if (!user || !user.active) return null;

  return {
    user: await userToSession(ctx, user, `key "${row.name}"`),
    keyId: row.id,
    scopes: row.scopes || "read",
  };
}

/** Record that a key was used, without making the caller wait for the write. */
export async function noteKeyUse(ctx: Ctx, keyId: number, route: string): Promise<void> {
  await ctx.store.run(
    "UPDATE api_keys SET last_used_at = ?, last_used_route = ?, uses = uses + 1 WHERE id = ?",
    [Date.now(), route.slice(0, 200), keyId],
  ).catch(() => {});
}

/** Mint a session for a Better Auth user. Call only after every sign-in check has passed. */
export async function createSession(ctx: Ctx, authUserId: string, device: string | null): Promise<string> {
  const c = await (await ctx.auth()).$context;
  const session = await c.internalAdapter.createSession(authUserId, false, device ? { userAgent: device } : undefined);
  return session.token;
}

export async function endSession(ctx: Ctx, token: string): Promise<void> {
  const c = await (await ctx.auth()).$context;
  await c.internalAdapter.deleteSession(token);
}

async function authIdOf(ctx: Ctx, appUserId: number): Promise<string | null> {
  const row = await ctx.store.one<{ email: string }>("SELECT email FROM users WHERE id = ?", [appUserId]);
  if (!row) return null;
  const c = await (await ctx.auth()).$context;
  return (await c.internalAdapter.findUserByEmail(row.email.toLowerCase()))?.user.id ?? null;
}

/** Sign a person out everywhere, or everywhere except the session in `keep`. */
export async function revokeSessions(ctx: Ctx, appUserId: number, keep?: string | null): Promise<void> {
  const id = await authIdOf(ctx, appUserId);
  if (!id) return;
  const c = await (await ctx.auth()).$context;
  if (!keep) { await c.internalAdapter.deleteUserSessions(id); return; }
  const others = (await c.internalAdapter.listSessions(id)).filter((s) => s.token !== keep).map((s) => s.token);
  if (others.length) await c.internalAdapter.deleteSessions(others);
}

export async function listSessions(ctx: Ctx, appUserId: number) {
  const id = await authIdOf(ctx, appUserId);
  if (!id) return [];
  const c = await (await ctx.auth()).$context;
  return (await c.internalAdapter.listSessions(id)).map((s) => ({
    token: s.token, device: s.userAgent ?? null,
    createdAt: new Date(s.createdAt).getTime(), expiresAt: new Date(s.expiresAt).getTime(),
    lastUsedAt: new Date(s.updatedAt).getTime(),
  })).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

/** The demo's read-only fallback: no cookie, no data. Never a silent admin. */
export const ANONYMOUS: SessionUser = {
  id: 0, name: "Not signed in", email: "", role: "none", roleLabel: "Not signed in",
  permissions: [], scope: { companies: [], regions: [], locations: [], customers: [] }, via: null,
};
