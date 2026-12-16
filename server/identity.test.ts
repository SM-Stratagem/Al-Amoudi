/**
 * Usernames and phone numbers: the rules, the lookup, and the boot step that
 * brings an older database up to them (email made optional, a username for
 * everybody). Every database here is a scratch one in memory.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openStore, type Store } from "./db.ts";
import {
  backfillUsernames, findUserByLogin, formatPhone, makeEmailOptional, migrateIdentity,
  normalizeEmail, normalizePhone, normalizeUsername, usernameFromEmail,
} from "./identity.ts";

const here = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(here, "schema.sql"), "utf8");

/** schema.sql as it was before usernames: email NOT NULL, none of stream H. */
const OLD_SCHEMA = (() => {
  const cut = schema.indexOf("-- ===== stream H");
  assert.ok(cut > 0, "schema.sql should mark where stream H starts");
  const old = schema.slice(0, cut).replace("email TEXT UNIQUE,", "email TEXT NOT NULL UNIQUE,");
  assert.notEqual(old, schema.slice(0, cut), "the users table should declare email TEXT UNIQUE");
  return old;
})();

const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: Error & { status?: number }) => e.status === 400 && re.test(e.message));

/* =================================================================== rules */

test("a username is 3 to 40 letters, numbers, dots, dashes or underscores, in lower case", () => {
  assert.equal(normalizeUsername("  Ahmed.K "), "ahmed.k");
  assert.equal(normalizeUsername("staff_1"), "staff_1");
  assert.equal(normalizeUsername("9lives"), "9lives");
  assert.equal(normalizeUsername("a".repeat(40)), "a".repeat(40));
  throwsWith(() => normalizeUsername(""), /Enter a username/);
  throwsWith(() => normalizeUsername(undefined), /Enter a username/);
  throwsWith(() => normalizeUsername("ab"), /at least 3/);
  throwsWith(() => normalizeUsername("a".repeat(41)), /40 characters at most/);
  throwsWith(() => normalizeUsername("ahmed k"), /spaces/);
  throwsWith(() => normalizeUsername("ahmed@x.ae"), /not an email address/);
  throwsWith(() => normalizeUsername("ahmed!"), /letters, numbers, dots, dashes and underscores/);
  throwsWith(() => normalizeUsername(".ahmed"), /starts with a letter or a number/);
  throwsWith(() => normalizeUsername("_ahmed"), /starts with a letter or a number/);
});

test("a phone number is stored in international form, assuming the UAE when it has no country code", () => {
  for (const written of ["+971 50 123 4567", "00971501234567", "0501234567", "050-123-4567", "(050) 123 4567", "501234567", "971501234567"]) {
    assert.equal(normalizePhone(written), "+971501234567", written);
  }
  assert.equal(normalizePhone("+44 20 7946 0958"), "+442079460958");
  assert.equal(normalizePhone("0044 20 7946 0958"), "+442079460958");
  assert.equal(normalizePhone(""), null);
  assert.equal(normalizePhone("   "), null);
  assert.equal(normalizePhone(null), null);
  assert.equal(normalizePhone(undefined), null);
  throwsWith(() => normalizePhone("call me"), /only have numbers/);
  throwsWith(() => normalizePhone("+1 23"), /not one we can read/);
  throwsWith(() => normalizePhone("+1234567890123456"), /not one we can read/);
  throwsWith(() => normalizePhone("050 123"), /9 digits after the 0/);
  assert.equal(formatPhone("+971501234567"), "+971 50 123 4567");
  assert.equal(formatPhone("+442079460958"), "+442079460958");
  assert.equal(formatPhone(null), null);
});

test("an email address is optional, and one that cannot work is refused", () => {
  assert.equal(normalizeEmail(" Someone@Example.COM "), "someone@example.com");
  assert.equal(normalizeEmail(""), null);
  assert.equal(normalizeEmail(null), null);
  throwsWith(() => normalizeEmail("not an address"), /not one that works/);
});

test("a username made from an email address keeps the part before the @", () => {
  assert.equal(usernameFromEmail("owner@essaygroup.ae"), "owner");
  assert.equal(usernameFromEmail("s.owner1@essaygroup.ae"), "s.owner1");
  assert.equal(usernameFromEmail("hr@essaygroup.ae"), "hr");
  assert.equal(usernameFromEmail("Staff1@EssayGroup.ae"), "staff1");
  assert.equal(usernameFromEmail("j.smith+tag@x.com"), "j.smithtag");
  assert.equal(usernameFromEmail("_x_@x.com"), "user");
  assert.equal(usernameFromEmail(null), "user");
});

/* ============================================================ the database */

async function oldDatabase(): Promise<Store> {
  const store = await openStore({ file: ":memory:", fresh: true });
  await migrate(store, OLD_SCHEMA);
  const add = (email: string, employee: string | null = null) => store.run(
    "INSERT INTO users (email, name, role, active, created_at, employee_code) VALUES (?, ?, 'ops', 1, 0, ?)",
    [email, email.split("@")[0], employee]);
  for (const e of ["owner@essaygroup.ae", "s.owner1@essaygroup.ae", "hr@essaygroup.ae", "staff1@essaygroup.ae",
    "developer@sm-stratagem.com", "owner@another.example", "gone@essaygroup.ae"]) {
    await add(e, e.startsWith("staff1") ? "E-001" : null);
  }
  /* A gap in the ids, so the copy has to keep them rather than renumber. */
  await store.run("DELETE FROM users WHERE email = 'gone@essaygroup.ae'");
  return store;
}

const notNull = async (store: Store) =>
  (await store.query<{ name: string; notnull: number }>("PRAGMA table_info(users)")).find((c) => c.name === "email")?.notnull;
const indexNames = async (store: Store) =>
  (await store.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'users' ORDER BY name"))
    .map((r) => r.name);

test("an older SQLite database gets an optional email, every row and id kept, every index back", async () => {
  const store = await oldDatabase();
  try {
    assert.equal(Number(await notNull(store)), 1, "the old table holds email NOT NULL");
    const before = await store.query<{ id: number; email: string; employee_code: string | null }>(
      "SELECT id, email, employee_code FROM users ORDER BY id");
    const seqBefore = Number((await store.one<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'users'"))?.seq);
    assert.equal(seqBefore, 7);

    /* What a deploy of this release does on its first start. */
    await migrate(store, schema);

    assert.equal(Number(await notNull(store)), 0, "email is optional now");
    const after = await store.query<{ id: number; email: string; employee_code: string | null }>(
      "SELECT id, email, employee_code FROM users ORDER BY id");
    assert.deepEqual(after.map((r) => ({ ...r })), before.map((r) => ({ ...r })), "every row, with its own id");
    const ix = await indexNames(store);
    for (const name of ["ux_users_employee_active", "ux_users_username", "ux_users_phone"]) {
      assert.ok(ix.includes(name), `${name} is back`);
    }
    assert.ok(ix.some((n) => n.startsWith("sqlite_autoindex_users")), "and email is still unique");
    await assert.rejects(store.run("INSERT INTO users (email, name, role, created_at) VALUES ('owner@essaygroup.ae', 'x', 'ops', 0)"), /UNIQUE/);

    /* The next new sign-in does not reuse a deleted one's id. */
    const fresh = await store.run("INSERT INTO users (email, username, name, role, created_at) VALUES (NULL, 'no.email', 'No Email', 'ops', 0)");
    assert.equal(fresh.lastId, 8, "ids carry on from where they were");

    /* The live demo sign-ins end up with their usernames. */
    const names = Object.fromEntries((await store.query<{ email: string; username: string }>(
      "SELECT email, username FROM users WHERE email IS NOT NULL")).map((r) => [r.email, r.username]));
    assert.deepEqual(names, {
      "owner@essaygroup.ae": "owner", "s.owner1@essaygroup.ae": "s.owner1", "hr@essaygroup.ae": "hr",
      "staff1@essaygroup.ae": "staff1", "developer@sm-stratagem.com": "developer", "owner@another.example": "owner2",
    });

    /* A second start changes nothing. */
    const shape = await store.query("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'users' ORDER BY name");
    await migrate(store, schema);
    assert.deepEqual(await migrateIdentity(store), { emailOptional: false, named: 0 });
    assert.equal(await makeEmailOptional(store), false);
    assert.deepEqual(await store.query("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'users' ORDER BY name"), shape);
    assert.equal(Number((await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM users"))?.n), 7);
  } finally {
    await store.close();
  }
});

test("a new database is made with an optional email, and the boot step has nothing to do", async () => {
  const store = await openStore({ file: ":memory:", fresh: true });
  try {
    await migrate(store, schema);
    assert.equal(Number(await notNull(store)), 0);
    assert.deepEqual(await migrateIdentity(store), { emailOptional: false, named: 0 });
  } finally {
    await store.close();
  }
});

test("usernames are given once, made unique with a number, and the lookup finds a sign-in three ways", async () => {
  const store = await openStore({ file: ":memory:", fresh: true });
  try {
    await migrate(store, schema);
    const add = (email: string | null, username: string | null = null, phone: string | null = null) => store.run(
      "INSERT INTO users (email, username, phone, name, role, active, created_at) VALUES (?, ?, ?, 'x', 'ops', 1, 0)",
      [email, username, phone]);
    await add("ops1@essaygroup.ae", "ops1");                // already has one
    await add("ops1@other.example");                        // wants "ops1"
    await add("ops1@third.example");                        // wants "ops1", then "ops12"
    await add("Mixed.Case@x.example");
    assert.equal(await backfillUsernames(store), 3);
    assert.equal(await backfillUsernames(store), 0, "a second run names nobody");
    const rows = await store.query<{ email: string; username: string }>("SELECT email, username FROM users ORDER BY id");
    assert.deepEqual(rows.map((r) => r.username), ["ops1", "ops12", "ops13", "mixed.case"]);

    await add(null, "no.email", "+971501234567");
    await assert.rejects(add(null, "NO.EMAIL"), /UNIQUE/, "a username is one person's whatever the case");
    await assert.rejects(add(null, "someone.else", "+971501234567"), /UNIQUE/, "and so is a phone number");

    assert.equal((await findUserByLogin(store, "No.Email"))?.username, "no.email");
    assert.equal((await findUserByLogin(store, "  OPS1  "))?.email, "ops1@essaygroup.ae");
    assert.equal((await findUserByLogin(store, "MIXED.CASE@X.EXAMPLE"))?.username, "mixed.case");
    assert.equal((await findUserByLogin(store, "050 123 4567"))?.username, "no.email");
    assert.equal((await findUserByLogin(store, "+971501234567"))?.username, "no.email");
    assert.equal(await findUserByLogin(store, "nobody"), undefined);
    assert.equal(await findUserByLogin(store, "0509999999"), undefined);
    assert.equal(await findUserByLogin(store, ""), undefined);
  } finally {
    await store.close();
  }
});
