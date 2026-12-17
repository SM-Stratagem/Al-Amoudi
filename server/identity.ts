/**
 * Who a sign-in is: a username, a phone number and, if they have one, an
 * email address.
 *
 * Email does not reach most of the group's staff, so people sign in with a
 * username, and every sign-in carries a phone number that codes will be sent
 * to. This file holds the rules for both, the one lookup sign-in uses, and
 * the boot step that brings an older database up to them.
 */
import type { Querier, Store } from "./db.ts";
import { HttpError } from "./types.ts";

/* --------------------------------------------------------------- usernames */

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 40;

/**
 * A username as it is stored: lower case, 3 to 40 characters of letters,
 * numbers, dots, dashes and underscores, starting with a letter or a number.
 * Throws a 400 with a sentence the person can act on.
 */
export function normalizeUsername(raw: unknown): string {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!v) throw new HttpError("Enter a username.", 400);
  if (/\s/.test(v)) throw new HttpError("A username cannot have spaces in it. Use a dot or a dash instead.", 400);
  if (v.length < USERNAME_MIN) throw new HttpError(`A username needs at least ${USERNAME_MIN} characters.`, 400);
  if (v.length > USERNAME_MAX) throw new HttpError(`A username can be ${USERNAME_MAX} characters at most.`, 400);
  if (v.includes("@")) throw new HttpError("A username is not an email address. Leave out the @ and what follows it.", 400);
  if (!/^[a-z0-9._-]+$/.test(v)) throw new HttpError("A username can only use letters, numbers, dots, dashes and underscores.", 400);
  if (!/^[a-z0-9]/.test(v)) throw new HttpError("A username starts with a letter or a number.", 400);
  return v;
}

/* ------------------------------------------------------------ phone numbers */

/** The country code assumed for a number written without one. */
export const HOME_COUNTRY_CODE = "971";

/**
 * A phone number in E.164 form (+971501234567), or null when none was given.
 * Accepts the ways people write one: "+971 50 123 4567", "00971501234567",
 * "050-123-4567", "(050) 123 4567". A number with no country code is taken
 * to be in the UAE. Throws a 400 when it cannot be a phone number.
 */
export function normalizePhone(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string" && typeof raw !== "number") throw new HttpError("That phone number is not one we can read.", 400);
  const v = String(raw).trim();
  if (!v) return null;
  if (!/^\+?[\d\s().-]+$/.test(v)) {
    throw new HttpError("A phone number can only have numbers in it, with a + at the start for the country code.", 400);
  }
  const plus = v.startsWith("+");
  let digits = v.replace(/\D/g, "");
  if (plus) {
    /* already international */
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.startsWith("0")) {
    digits = HOME_COUNTRY_CODE + digits.slice(1);
  } else if (!(digits.startsWith(HOME_COUNTRY_CODE) && digits.length >= 11)) {
    digits = HOME_COUNTRY_CODE + digits;
  }
  if (!/^[1-9]\d{7,14}$/.test(digits)) {
    throw new HttpError("That phone number is not one we can read. Write it with the country code, like +971 50 123 4567.", 400);
  }
  /* A UAE number is 8 or 9 digits after +971. Elsewhere, E.164's own limits. */
  if (digits.startsWith(HOME_COUNTRY_CODE) && !/^971\d{8,9}$/.test(digits)) {
    throw new HttpError("A UAE number has 9 digits after the 0, like 050 123 4567.", 400);
  }
  return `+${digits}`;
}

/** A phone number shown to a person: +971 50 123 4567. */
export function formatPhone(e164: string | null | undefined): string | null {
  if (!e164) return null;
  const m = /^\+971(\d{2})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+971 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

/* -------------------------------------------------------------- the lookup */

export interface LoginUser {
  id: number;
  email: string | null;
  username: string | null;
  phone: string | null;
  name: string;
  role: string;
  password_hash: string | null;
  password_salt: string | null;
  active: number;
  two_factor_enabled: number;
  two_factor_secret: string | null;
  failed_attempts: number;
  locked_until: number | null;
  last_totp_step: number | null;
  must_change_password: number;
}

/**
 * The sign-in a person means by what they typed: their username (any letter
 * case), their email address, or their phone number written any way
 * normalizePhone accepts. Undefined when nothing matches.
 */
export async function findUserByLogin(store: Querier, login: string): Promise<LoginUser | undefined> {
  const v = login.trim().toLowerCase().slice(0, 320);
  if (!v) return undefined;
  if (v.includes("@")) {
    return store.one<LoginUser>("SELECT * FROM users WHERE LOWER(email) = ?", [v]);
  }
  const byName = await store.one<LoginUser>("SELECT * FROM users WHERE LOWER(username) = ?", [v]);
  if (byName) return byName;
  if (/^\+?[\d\s().-]{6,}$/.test(v)) {
    let phone: string | null = null;
    try { phone = normalizePhone(v); } catch { phone = null; }
    if (phone) return store.one<LoginUser>("SELECT * FROM users WHERE phone = ?", [phone]);
  }
  return undefined;
}

/** What a person is called in a log line or a sentence: username, else email. */
export function loginName(u: { username?: string | null; email?: string | null; name?: string | null }): string {
  return u.username || u.email || u.name || "this sign-in";
}

/**
 * Refuse a username, phone number or email address somebody else already
 * has, with a sentence that says which. `exceptId` is the person being
 * edited, who may keep their own.
 */
export async function assertIdentityFree(
  q: Querier,
  ids: { username?: string | null; phone?: string | null; email?: string | null },
  exceptId: number | null = null,
): Promise<void> {
  const other = (sql: string, v: string) =>
    q.one<{ id: number }>(sql + (exceptId ? " AND id <> ?" : ""), exceptId ? [v, exceptId] : [v]);
  if (ids.username && await other("SELECT id FROM users WHERE LOWER(username) = ?", ids.username.toLowerCase())) {
    throw new HttpError(`Somebody already has the username ${ids.username}. Choose another.`, 409);
  }
  if (ids.phone && await other("SELECT id FROM users WHERE phone = ?", ids.phone)) {
    throw new HttpError("Somebody already signs in with that phone number.", 409);
  }
  if (ids.email && await other("SELECT id FROM users WHERE LOWER(email) = ?", ids.email.toLowerCase())) {
    throw new HttpError("Somebody already uses that email address.", 409);
  }
}

/** The 409 for a unique index that refused a write the checks above let through (two at once). */
export function identityConflict(e: unknown): HttpError | null {
  const m = String((e as { message?: string })?.message ?? "");
  const code = String((e as { code?: string })?.code ?? "");
  if (code !== "23505" && !/UNIQUE constraint failed|duplicate key value/i.test(m)) return null;
  if (/username/i.test(m)) return new HttpError("Somebody already has that username. Choose another.", 409);
  if (/phone/i.test(m)) return new HttpError("Somebody already signs in with that phone number.", 409);
  if (/employee/i.test(m)) return new HttpError("That employee already has a sign-in. Find them in the list instead.", 409);
  if (/email/i.test(m)) return new HttpError("Somebody already uses that email address.", 409);
  return new HttpError("Somebody already has that username, phone number or email address.", 409);
}

/** An email address, lower case, or null for none. Throws a 400 for one that cannot work. */
export function normalizeEmail(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") throw new HttpError("That email address is not one we can read.", 400);
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (v.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new HttpError("That email address is not one that works. Leave it empty if they have none.", 400);
  return v;
}

/* ------------------------------------------------------------ the boot step */

/**
 * A username made from an email address: the part before the @, lower case,
 * with anything a username cannot hold taken out. "S.Owner1@x" → "s.owner1".
 * Short ones (hr@) are kept as they are; only one that ends up empty or a
 * single character falls back to "user".
 */
export function usernameFromEmail(email: string | null | undefined): string {
  const local = String(email ?? "").split("@")[0].toLowerCase();
  let v = local.replace(/[^a-z0-9._-]/g, "").replace(/^[^a-z0-9]+/, "").slice(0, USERNAME_MAX - 4);
  v = v.replace(/[._-]+$/, "");
  return v.length >= 2 ? v : "user";
}

async function columns(store: Store, table: string): Promise<Array<{ name: string; notnull: boolean }>> {
  if (store.dialect === "sqlite") {
    const rows = await store.query<{ name: string; notnull: number }>(`PRAGMA table_info(${table})`);
    return rows.map((r) => ({ name: r.name, notnull: Number(r.notnull) === 1 }));
  }
  const rows = await store.query<{ column_name: string; is_nullable: string }>(
    `SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_name = ? AND table_schema = current_schema()`, [table]);
  return rows.map((r) => ({ name: r.column_name, notnull: r.is_nullable === "NO" }));
}

/**
 * users.email was NOT NULL. A sign-in without an email address needs it to
 * be optional, and CREATE TABLE IF NOT EXISTS does not change a table that
 * is already there. Postgres drops the constraint in place. SQLite cannot,
 * so the table is rebuilt from its own definition with the NOT NULL taken
 * out: every row and every id is copied, every index made again, all in one
 * transaction. Either way it runs only while the column is still NOT NULL,
 * so every later boot is one read. Returns whether it changed anything.
 */
export async function makeEmailOptional(store: Store): Promise<boolean> {
  const cols = await columns(store, "users");
  const email = cols.find((c) => c.name === "email");
  if (!email || !email.notnull) return false;

  if (store.dialect === "postgres") {
    await store.exec("ALTER TABLE users ALTER COLUMN email DROP NOT NULL");
    return true;
  }

  return store.tx(async (t) => {
    const table = await t.one<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'");
    if (!table?.sql) return false;
    const relaxed = table.sql.replace(/(["`[]?email["`\]]?\s+TEXT)\s+NOT\s+NULL/i, "$1");
    if (relaxed === table.sql) throw new Error("users.email is NOT NULL but its definition could not be read");
    const renamed = relaxed.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?users["`\]]?/i, "CREATE TABLE users__rebuild");
    if (renamed === relaxed) throw new Error("the users table's definition did not start as expected");

    /* The indexes the table carries (not the automatic ones a UNIQUE column
       makes: the new definition makes those itself). */
    const indexes = await t.query<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'users' AND sql IS NOT NULL");
    const seq = await t.one<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'users'").catch(() => undefined);
    const before = Number((await t.one<{ n: number }>("SELECT COUNT(*) AS n FROM users"))?.n ?? 0);

    await t.exec("DROP TABLE IF EXISTS users__rebuild");
    await t.exec(renamed);
    await t.exec("INSERT INTO users__rebuild SELECT * FROM users");
    const after = Number((await t.one<{ n: number }>("SELECT COUNT(*) AS n FROM users__rebuild"))?.n ?? 0);
    if (after !== before) throw new Error(`rebuilding users copied ${after} of ${before} rows`);
    await t.exec("DROP TABLE users");
    await t.exec("ALTER TABLE users__rebuild RENAME TO users");
    for (const ix of indexes) await t.exec(ix.sql);
    if (seq) {
      await t.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'users'", [Number(seq.seq)]);
    }
    return true;
  });
}

/**
 * Every sign-in without a username gets one from its email address, made
 * unique with a number: owner@… becomes "owner", a second owner@ elsewhere
 * "owner2". Safe to run on every boot and from two instances at once: a row
 * is only written while it still has no username, and a name another
 * instance took a moment ago is skipped. Returns how many it named.
 */
export async function backfillUsernames(store: Querier): Promise<number> {
  const missing = await store.query<{ id: number; email: string | null }>(
    "SELECT id, email FROM users WHERE username IS NULL ORDER BY id");
  if (missing.length === 0) return 0;
  const taken = new Set((await store.query<{ u: string }>(
    "SELECT LOWER(username) AS u FROM users WHERE username IS NOT NULL")).map((r) => r.u));
  let named = 0;
  for (const row of missing) {
    const base = usernameFromEmail(row.email);
    for (let n = 1; n < 10_000; n++) {
      const candidate = n === 1 ? base : `${base}${n}`;
      if (taken.has(candidate)) continue;
      try {
        const r = await store.run("UPDATE users SET username = ? WHERE id = ? AND username IS NULL", [candidate, row.id]);
        taken.add(candidate);
        named += r.changes;
        break;
      } catch (e) {
        if (!/UNIQUE constraint failed|duplicate key value/i.test(String((e as Error)?.message ?? ""))) throw e;
        taken.add(candidate);
      }
    }
  }
  return named;
}

/**
 * The boot step: email optional, then a username for everybody. Run after
 * schema.sql on every start. A database without a users table (a test's
 * scratch schema) is left alone.
 */
export async function migrateIdentity(store: Store): Promise<{ emailOptional: boolean; named: number }> {
  const cols = await columns(store, "users");
  if (!cols.some((c) => c.name === "username")) return { emailOptional: false, named: 0 };
  const emailOptional = await makeEmailOptional(store);
  const named = await backfillUsernames(store);
  return { emailOptional, named };
}
