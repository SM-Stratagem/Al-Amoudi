/** Sessions, sign-in and the SessionUser the gateway hands to every module. */
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import type { Ctx, SessionUser } from "./types.ts";
import { ROLE_PERMISSIONS, ROLES } from "../lib/sx/constants.ts";

const ROLE_LABEL = Object.fromEntries(ROLES.map((r) => [r.key, r.label]));

/* scrypt at N=2^15, r=8, p=3: one of OWASP's settings, 32 MB and about
   140 ms a sign-in. The salt says which cost made the hash: "v2$<hex>" is
   this one; a bare hex salt is the old default (N=2^14, p=1) and is rehashed
   at the next good sign-in (needsRehash).
   ponytail: scryptSync blocks the process for each sign-in; move to the
   async scrypt if sign-ins ever queue behind each other. */
const COST = { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const V2 = "v2$";
const derive = (password: string, salt: string) =>
  salt.startsWith(V2) ? scryptSync(password, salt.slice(V2.length), 64, COST) : scryptSync(password, salt, 64);

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = V2 + randomBytes(16).toString("hex");
  return { hash: derive(password, salt).toString("hex"), salt };
}

/** Whether a stored hash was made at an older cost and should be made again. */
export function needsRehash(salt: string | null): boolean {
  return !!salt && !salt.startsWith(V2);
}

export function verifyPassword(password: string, hash: string | null, salt: string | null): boolean {
  /* A sign-in made by invitation has no password until the link is used,
     and scrypt throws on a missing salt: that was a 500 on the sign-in page. */
  if (!hash || !salt || typeof password !== "string" || password.length > 1_000) {
    derive("not-a-password", V2 + "not-a-salt");   // same time either way
    return false;
  }
  const a = Buffer.from(derive(password, salt).toString("hex"));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function newToken(): string { return randomBytes(32).toString("base64url"); }
export function tokenHash(t: string): string { return createHash("sha256").update(t).digest("hex"); }

interface UserRow {
  id: number; email: string | null; name: string; role: string;
  active: number; two_factor_enabled: number;
  username?: string | null; phone?: string | null; must_change_password?: number | null;
}

/** The columns a session is made from. */
export const SESSION_COLUMNS = "id, email, username, phone, must_change_password, name, role, active, two_factor_enabled";

export async function userToSession(ctx: Ctx, user: UserRow, via: string | null = null): Promise<SessionUser> {
  const roleRow = await ctx.store.one<{ permissions: string; label: string }>(
    "SELECT permissions, label FROM roles WHERE key = ?", [user.role],
  );
  /* A role the database has never heard of falls back to its definition in
     the code. Without this, deploying a release that adds a role signs that
     person in with no permissions at all until the next re-seed, which reads
     as a broken account rather than a pending migration. A role that is in
     neither place still gets nothing, which is the right answer. */
  const permissions = roleRow
    /* A role emptied on purpose stays empty: falling back to the code's
       definition whenever the list was blank handed a built-in role its
       full set back the moment an administrator took the last one away. */
    ? (roleRow.permissions ?? "").split(",").filter(Boolean)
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
    email: user.email ?? null,
    username: user.username ?? null,
    phone: user.phone ?? null,
    mustChangePassword: Number(user.must_change_password ?? 0) === 1,
    role: user.role,
    /* A role made on Team & access has its name in the database only. */
    roleLabel: roleRow?.label ?? ROLE_LABEL[user.role] ?? user.role,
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
  if (token.length > 200) return null;
  const hashed = tokenHash(token);
  const row = await ctx.store.one<{ user_id: number; expires_at: number; last_used_at: number | null }>(
    "SELECT user_id, expires_at, last_used_at FROM sessions WHERE token = ?", [hashed],
  );
  if (!row || Number(row.expires_at) < Date.now()) return null;
  const user = await ctx.store.one<UserRow>(
    `SELECT ${SESSION_COLUMNS} FROM users WHERE id = ?`, [row.user_id],
  );
  if (!user || !user.active) return null;
  /* "Last seen" to the minute is plenty, and a write on every single read
     was a database write per panel on every page. Once a minute will do. */
  if (!row.last_used_at || Date.now() - Number(row.last_used_at) > 60_000) {
    await ctx.store.run("UPDATE sessions SET last_used_at = ? WHERE token = ?", [Date.now(), hashed]);
  }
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
    `SELECT ${SESSION_COLUMNS} FROM users WHERE id = ?`, [row.user_id],
  );
  if (!user || !user.active) return null;

  const session = await userToSession(ctx, user, `key "${row.name}"`);
  /* An ingest key is the Wisdom reader's, not a person's: it may push
     batches (ingest.push) and nothing else — not even read what the person
     who made it can read. It keeps their company scope, so a key made by
     somebody held to one company can only write that company's rows, and it
     stops working the day its maker loses data.manage. */
  if (row.scopes === "ingest") {
    if (!session.permissions.includes("data.manage")) return null;
    return { user: { ...session, permissions: ["ingest.push"] }, keyId: row.id, scopes: "ingest" };
  }
  return {
    user: session,
    keyId: row.id,
    scopes: row.scopes || "read",
  };
}

/** Requests one API key may make a minute. A key is a password in an
 *  agent's config file; a runaway or stolen one should not be able to read
 *  the whole database in a loop. */
export const KEY_PER_MINUTE = 120;
const keyWindows = new Map<number, { start: number; n: number }>();

/** Seconds until this key may be used again; 0 when it may be used now.
 *  ponytail: per process, so the limit is per instance. Move to a table if
 *  the app ever runs more than one web instance. */
export function keyRateLimited(keyId: number, now = Date.now()): number {
  const w = keyWindows.get(keyId);
  if (!w || now - w.start >= 60_000) {
    keyWindows.set(keyId, { start: now, n: 1 });
    return 0;
  }
  if (w.n >= KEY_PER_MINUTE) return Math.ceil((w.start + 60_000 - now) / 1000);
  w.n++;
  return 0;
}

/** Record that a key was used, without making the caller wait for the write. */
export async function noteKeyUse(ctx: Ctx, keyId: number, route: string): Promise<void> {
  await ctx.store.run(
    "UPDATE api_keys SET last_used_at = ?, last_used_route = ?, uses = uses + 1 WHERE id = ?",
    [Date.now(), route.slice(0, 200), keyId],
  ).catch(() => {});
}

export async function createSession(ctx: Ctx, userId: number, device: string | null, ip: string | null = null): Promise<string> {
  const hours = Number(await ctx.store.setting("security.sessionHours", "12")) || 12;
  const token = newToken();
  await ctx.store.run(
    "INSERT INTO sessions (token, user_id, created_at, expires_at, device, last_used_at, ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [tokenHash(token), userId, Date.now(), Date.now() + hours * 3600_000, device?.slice(0, 200) ?? null, Date.now(), ip],
  );
  return token;
}

export async function endSession(ctx: Ctx, token: string): Promise<void> {
  await ctx.store.run("DELETE FROM sessions WHERE token = ?", [tokenHash(token)]);
}

/** The demo's read-only fallback: no cookie, no data. Never a silent admin. */
export const ANONYMOUS: SessionUser = {
  id: 0, name: "Not signed in", email: null, username: null, phone: null, mustChangePassword: false, role: "none", roleLabel: "Not signed in",
  permissions: [], scope: { companies: [], regions: [], locations: [], customers: [] }, via: null,
};
