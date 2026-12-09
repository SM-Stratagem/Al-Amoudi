/** Sessions, sign-in and the SessionUser the gateway hands to every module. */
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import type { Ctx, SessionUser } from "./types.ts";
import { ROLES } from "../lib/sx/constants.ts";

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
  const permissions = (roleRow?.permissions ?? "").split(",").filter(Boolean);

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

export async function sessionFromToken(ctx: Ctx, token: string | null): Promise<SessionUser | null> {
  if (!token) return null;
  const row = await ctx.store.one<{ user_id: number; expires_at: number }>(
    "SELECT user_id, expires_at FROM sessions WHERE token = ?", [tokenHash(token)],
  );
  if (!row || row.expires_at < Date.now()) return null;
  const user = await ctx.store.one<UserRow>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE id = ?", [row.user_id],
  );
  if (!user || !user.active) return null;
  await ctx.store.run("UPDATE sessions SET last_used_at = ? WHERE token = ?", [Date.now(), tokenHash(token)]);
  return userToSession(ctx, user);
}

export async function createSession(ctx: Ctx, userId: number, device: string | null): Promise<string> {
  const hours = Number(await ctx.store.setting("security.sessionHours", "12")) || 12;
  const token = newToken();
  await ctx.store.run(
    "INSERT INTO sessions (token, user_id, created_at, expires_at, device, last_used_at) VALUES (?, ?, ?, ?, ?, ?)",
    [tokenHash(token), userId, Date.now(), Date.now() + hours * 3600_000, device, Date.now()],
  );
  return token;
}

export async function endSession(ctx: Ctx, token: string): Promise<void> {
  await ctx.store.run("DELETE FROM sessions WHERE token = ?", [tokenHash(token)]);
}

/** The demo's read-only fallback: no cookie, no data. Never a silent admin. */
export const ANONYMOUS: SessionUser = {
  id: 0, name: "Not signed in", email: "", role: "none", roleLabel: "Not signed in",
  permissions: [], scope: { companies: [], regions: [], locations: [], customers: [] }, via: null,
};
