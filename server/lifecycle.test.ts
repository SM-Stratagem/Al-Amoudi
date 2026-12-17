/**
 * The database's life: the structure a new one starts with, clearing a used
 * one, and the first owner of an empty one. Runs on its own throwaway
 * fixture (server/test-db.ts), which it is free to empty.
 */
/* First: points the engine at a throwaway fixture database, never a real one. */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "./gateway.ts";
import { getCtx } from "./ctx.ts";
import { ANONYMOUS, userToSession } from "./session.ts";
import { migrate, openStore } from "./db.ts";
import { COMPANIES, SITES, ensureStructure } from "./structure.ts";
import { JOB_DEFS } from "./jobs.ts";
import { ROLES } from "../lib/sx/constants.ts";
import { BUSINESS_TABLES, LOG_TABLES, STRUCTURE_TABLES, TABLE_CLASS, tablesInSchema, unclassifiedTables } from "./wipe.ts";
import { WIPE_PHRASE } from "./modules/lifecycle.ts";
import { TEST_PASSWORD } from "./test-db.ts";
import type { SessionUser } from "./types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(here, "schema.sql"), "utf8");

/* ================================================================ guards */

test("every table in schema.sql is classified as structure, business or log, once", () => {
  assert.deepEqual(unclassifiedTables(schema), [],
    "a table was added without a class in server/wipe.ts: decide whether a clear keeps it or empties it");
  const all = [...BUSINESS_TABLES, ...STRUCTURE_TABLES, ...LOG_TABLES];
  assert.equal(new Set(all).size, all.length, "a table is in two classes");
  const inSchema = new Set(tablesInSchema(schema));
  assert.deepEqual(Object.keys(TABLE_CLASS).filter((t) => !inSchema.has(t)), [],
    "server/wipe.ts names a table schema.sql no longer creates");
});

test("every test that reaches the database builds its own fixture first", () => {
  const offenders: string[] = [];
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".test.ts") ? [join(dir, e.name)] : []);
  for (const file of [...walk(here), ...walk(join(here, "..", "lib"))]) {
    const src = readFileSync(file, "utf8");
    /* Static or dynamic: `await import("./ctx.ts")` reaches it just the same. */
    const reaches = /(from\s+|import\(\s*)["'][./]+(server\/)?(gateway|ctx|db)\.ts["']/.test(src);
    if (!reaches) continue;
    const firstImport = src.match(/^import\s[^;]*;/m)?.[0] ?? "";
    const fixture = /["']\.\/test-db\.ts["']/.test(firstImport);
    /* A file may build its own database instead, in a fresh temp folder. */
    const ownTemp = /mkdtempSync\(/.test(src) && /process\.env\.PF_DB_FILE\s*=\s*join\(/.test(src);
    /* Or open only stores it names itself (a scratch Postgres, :memory:),
       never the engine's default one. */
    const ownStore = /openStore\(\s*\{/.test(src) && !/["'][./]+(server\/)?(gateway|ctx)\.ts["']/.test(src);
    if (!fixture && !ownTemp && !ownStore) offenders.push(file.slice(here.length - 6));
  }
  assert.deepEqual(offenders, [], `these must start with import "./test-db.ts":\n  ${offenders.join("\n  ")}`);
});

/* ============================================================ structure */

test("an empty database gets the structure and nothing else, and a second run changes nothing", async () => {
  const store = await openStore({ file: ":memory:", fresh: true });
  try {
    await migrate(store, schema);
    const first = await ensureStructure(store);
    assert.equal(first.ran, true);
    const n = async (sql: string) => Number((await store.one<{ n: number }>(sql))?.n ?? 0);
    assert.equal(await n("SELECT COUNT(*) AS n FROM companies"), 5);
    assert.equal(await n("SELECT COUNT(*) AS n FROM locations"), 7);
    assert.equal(await n("SELECT COUNT(*) AS n FROM locations WHERE kind = 'store'"), 4, "one main store per company");
    assert.equal(await n("SELECT COUNT(*) AS n FROM roles"), ROLES.length);
    assert.equal(await n("SELECT COUNT(*) AS n FROM connectors"), 3);
    assert.equal(await n("SELECT COUNT(*) AS n FROM jobs"), JOB_DEFS.length);
    for (const t of ["users", "parts", "movements", "employees", "customers"]) {
      assert.equal(await n(`SELECT COUNT(*) AS n FROM ${t}`), 0, `${t} must start empty`);
    }
    assert.ok(!SITES.some((s) => s.code.startsWith("SBK")) && !COMPANIES.some((c) => c.code === "SBK"));

    /* One read on the next start. */
    assert.equal((await ensureStructure(store)).ran, false);

    /* Whatever an administrator changed is not put back. */
    await store.run("UPDATE companies SET name = 'Road Stars (renamed)' WHERE code = 'RDS'");
    await store.run("UPDATE locations SET name = 'Main shop' WHERE code = 'RDS-01'");
    const again = await ensureStructure(store, { force: true });
    assert.deepEqual(again.added, { companies: 0, locations: 0, connectors: 0, jobs: 0, roles: 0 });
    assert.equal((await store.one<{ name: string }>("SELECT name FROM companies WHERE code = 'RDS'"))?.name, "Road Stars (renamed)");
    assert.equal((await store.one<{ name: string }>("SELECT name FROM locations WHERE code = 'RDS-01'"))?.name, "Main shop");
  } finally {
    await store.close();
  }
});

test("a company that left the group goes once nothing is recorded against it, without widening anybody's access", async () => {
  const store = await openStore({ file: ":memory:", fresh: true });
  try {
    await migrate(store, schema);
    await ensureStructure(store);
    await store.run("INSERT INTO companies (code, name, kind) VALUES ('OLD', 'Old company', 'company')");
    await store.run("INSERT INTO locations (code, company_code, name, kind) VALUES ('OLD-01', 'OLD', 'Old shop', 'store')");
    const add = async (email: string) => (await store.run(
      "INSERT INTO users (email, name, role, active, created_at) VALUES (?, ?, 'ops', 1, 0)", [email, email])).lastId!;
    const onlyOld = await add("only-old@example.invalid");
    const both = await add("both@example.invalid");
    await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, 'company', 'OLD')", [onlyOld]);
    await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, 'company', 'OLD'), (?, 'company', 'RDS')", [both, both]);

    /* With a sale on record it stays. */
    await store.run("INSERT INTO movements (date, month, part_no, location_code, kind, qty) VALUES ('2026-01-02', '2026-01', 'P1', 'OLD-01', 'sale', -1)");
    await ensureStructure(store, { force: true });
    assert.ok(await store.one("SELECT code FROM companies WHERE code = 'OLD'"), "its history is not thrown away by a deploy");

    await store.run("DELETE FROM movements");
    const out = await ensureStructure(store, { force: true });
    assert.deepEqual(out.removed, { companies: 1, locations: 1 });
    assert.equal(await store.one("SELECT code FROM companies WHERE code = 'OLD'"), undefined);
    const who = await store.query<{ id: number; active: number }>("SELECT id, active FROM users ORDER BY id");
    assert.equal(who.find((w) => w.id === onlyOld)?.active, 0, "somebody who saw only that company is switched off, not given the group");
    assert.ok(await store.one("SELECT 1 AS x FROM user_scope WHERE user_id = ? AND value = 'OLD'", [onlyOld]),
      "and keeps a scope that names nothing, so switching them back on shows nothing");
    assert.equal(who.find((w) => w.id === both)?.active, 1);
    const left = await store.query<{ value: string }>("SELECT value FROM user_scope WHERE user_id = ?", [both]);
    assert.deepEqual(left.map((r) => r.value), ["RDS"]);
  } finally {
    await store.close();
  }
});

/* ======================================================= clear and setup */

async function session(email: string): Promise<SessionUser> {
  const ctx = await getCtx();
  const row = await ctx.store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [email]);
  assert.ok(row, `the fixture should hold ${email}`);
  return userToSession(ctx, row);
}
const call = (user: SessionUser, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  handle({ method, path, query: {}, body, user, headers });

const DEV = "developer@sm-stratagem.com";

test("a company has one main store, a store carries its ERP code, and an import names the company", async () => {
  const ctx = await getCtx();
  const owner = await session("owner@essaygroup.ae");

  const list = await call(owner, "GET", "locations/list");
  const rows = (list.body as { rows: Array<{ code: string; kind: string; kindLabel: string }> }).rows;
  assert.equal(rows.find((r) => r.code === "RDS-01")?.kindLabel, "Main store");
  assert.equal(rows.find((r) => r.code === "RDS-BR")?.kindLabel, "Branch");

  const second = await call(owner, "PUT", "locations/one", { code: "RDS-BR", kind: "store" });
  assert.equal(second.status, 409, "a second main store for Road Stars is refused");
  const added = await call(owner, "POST", "locations/one", { code: "RDS-X1", name: "Another", companyCode: "RDS", kind: "store" });
  assert.equal(added.status, 409, "and so is a new one");

  const erp = await call(owner, "PUT", "locations/one", { code: "RDS-BR", erpCode: "BR02" });
  assert.equal(erp.status, 200);
  assert.equal((await ctx.store.one<{ erp_code: string }>("SELECT erp_code FROM locations WHERE code = 'RDS-BR'"))?.erp_code, "BR02");
  const twice = await call(owner, "PUT", "locations/one", { code: "RDS-01", erpCode: "BR02" });
  assert.equal(twice.status, 409, "two stores of one company cannot share an ERP code");
  assert.equal((await call(owner, "PUT", "locations/one", { code: "RDS-01", lat: 400 })).status, 400);
  assert.equal((await call(owner, "PUT", "locations/one", { code: "RDS-01", openedOn: "last spring" })).status, 400);

  const noCompany = await call(owner, "POST", "locations/import", { rows: [{ code: "MRS-BR", name: "MARS branch" }] });
  assert.equal(noCompany.status, 400, "a row without a company is refused, not a database error");
  const unknown = await call(owner, "POST", "locations/import", { rows: [{ code: "MRS-BR", name: "MARS branch", companyCode: "ZZZ" }] });
  assert.equal(unknown.status, 400);
  const ok = await call(owner, "POST", "locations/import",
    { rows: [{ code: "MRS-BR", name: "MARS branch", companyCode: "MRS", kind: "branch", erpCode: "M-2" }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const made = await ctx.store.one<{ company_code: string; kind: string; erp_code: string }>(
    "SELECT company_code, kind, erp_code FROM locations WHERE code = 'MRS-BR'");
  assert.deepEqual({ ...made }, { company_code: "MRS", kind: "branch", erp_code: "M-2" });
});

test("clearing business data keeps the structure, the sign-in and the audit trail, in one go", async () => {
  const ctx = await getCtx();
  const { store } = ctx;
  const dev = await session(DEV);
  const owner = await session("owner@essaygroup.ae");

  const refused = await call(owner, "GET", "lifecycle/wipe");
  assert.equal(refused.status, 403, "the owner is not the platform administrator");

  const before = await call(dev, "GET", "lifecycle/wipe");
  assert.equal(before.status, 200);
  const preview = before.body as { tables: Array<{ table: string; rows: number }>; totalRows: number; keepsStructure: string[] };
  assert.ok(preview.totalRows > 1000, "the fixture holds plenty to clear");
  assert.ok(preview.tables.some((t) => t.table === "movements" && t.rows > 0));
  assert.ok(preview.keepsStructure.includes("companies") && preview.keepsStructure.includes("audit"));

  const wrongPhrase = await call(dev, "POST", "lifecycle/wipe", { confirm: "clear all business data", password: TEST_PASSWORD, removeOtherLogins: false });
  assert.equal(wrongPhrase.status, 400, "the phrase is exact");
  const wrongPassword = await call(dev, "POST", "lifecycle/wipe", { confirm: WIPE_PHRASE, password: "not-the-password", removeOtherLogins: false });
  assert.equal(wrongPassword.status, 403);
  const n = async (t: string) => Number((await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))?.n ?? 0);
  assert.ok(await n("movements") > 0, "a refused clear clears nothing");

  const usersBefore = await n("users");
  const key = { "idempotency-key": "wipe-test-1" };
  const done = await call(dev, "POST", "lifecycle/wipe", { confirm: WIPE_PHRASE, password: TEST_PASSWORD, removeOtherLogins: false }, key);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const result = done.body as { cleared: Array<{ table: string; rows: number }>; totalRows: number; at: number };
  assert.equal(result.totalRows, preview.totalRows, "it cleared what the preview said it would");
  assert.equal(typeof result.at, "number");

  for (const t of ["movements", "parts", "stock_lines", "fact_month", "employees", "customers", "imports",
    "attendance", "leave_requests", "notifications", "kpi_snapshots", "sales_reports"]) {
    assert.equal(await n(t), 0, `${t} should be empty`);
  }
  assert.equal(await n("companies"), 5);
  assert.equal(await n("locations WHERE kind = 'internal'"), 0, "the made-up internal holds go");
  assert.deepEqual((await store.query<{ code: string }>("SELECT code FROM locations ORDER BY code")).map((r) => r.code),
    [...SITES.map((s) => s.code), "MRS-BR"].sort(), "the seven stores stay, and so does a branch added on screen");
  assert.equal(await n("users"), usersBefore, "sign-ins stay unless asked");
  assert.equal(await n("users WHERE employee_code IS NOT NULL"), 0, "no sign-in points at an employee who is gone");
  assert.equal(await store.one("SELECT key FROM settings WHERE key = '_preload.amoudi'"), undefined);
  assert.ok(await store.one("SELECT id FROM audit WHERE action = 'lifecycle.wipe.cleared'"), "the clear is on the record");
  assert.ok(await store.one("SELECT id FROM audit WHERE action = 'lifecycle.wipe.requested'"));

  const after = await call(dev, "GET", "lifecycle/wipe");
  assert.equal((after.body as { totalRows: number }).totalRows, 0);

  /* The same key again is the same answer, not a second clear. */
  const retry = await call(dev, "POST", "lifecycle/wipe", { confirm: WIPE_PHRASE, password: TEST_PASSWORD, removeOtherLogins: false }, key);
  assert.equal(retry.status, 200);
  assert.equal((retry.body as { totalRows: number }).totalRows, preview.totalRows);

  /* An empty database still answers its pages. */
  for (const path of ["today", "companies/list", "locations/list", "stock/overview", "hr/people"]) {
    const r = await call(owner, "GET", path);
    assert.ok(r.status === 200, `${path} on an empty database: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  /* Then every other sign-in, on request. */
  const alone = await call(dev, "POST", "lifecycle/wipe", { confirm: WIPE_PHRASE, password: TEST_PASSWORD, removeOtherLogins: true });
  assert.equal(alone.status, 200);
  const left = await store.query<{ email: string }>("SELECT email FROM users");
  assert.deepEqual(left.map((r) => r.email), [DEV]);
  assert.equal(await n("user_scope"), 0);
});

test("setup makes the first owner only with the server's token, only while nobody can sign in, and only once", async () => {
  const ctx = await getCtx();
  const { store } = ctx;
  const saved = process.env.PF_SETUP_TOKEN;
  try {
    delete process.env.PF_SETUP_TOKEN;
    const busy = await call(ANONYMOUS, "GET", "lifecycle/setup");
    assert.equal(busy.status, 200);
    assert.equal((busy.body as { open: boolean }).open, false, "closed while somebody can sign in");

    await store.run("UPDATE users SET active = 0");
    const noToken = await call(ANONYMOUS, "GET", "lifecycle/setup");
    assert.deepEqual([(noToken.body as { open: boolean }).open, (noToken.body as { reason: string }).reason], [false, "no-token"]);

    process.env.PF_SETUP_TOKEN = "a-long-random-setup-token-for-the-test";
    assert.equal(((await call(ANONYMOUS, "GET", "lifecycle/setup")).body as { open: boolean }).open, true);

    const body = { token: "a-long-random-setup-token-for-the-test", name: "First Owner", username: "First.Owner", phone: "050 123 4567", email: "First.Owner@Example.invalid", password: "a-good-long-password" };
    assert.equal((await call(ANONYMOUS, "POST", "lifecycle/setup", { ...body, token: "wrong" })).status, 403);
    assert.equal((await call(ANONYMOUS, "POST", "lifecycle/setup", { ...body, password: "short" })).status, 400);
    assert.equal((await call(ANONYMOUS, "POST", "lifecycle/setup", { ...body, email: "not an address" })).status, 400);
    assert.equal((await call(ANONYMOUS, "POST", "lifecycle/setup", { ...body, username: "" })).status, 400, "a username is needed");
    assert.equal((await call(ANONYMOUS, "POST", "lifecycle/setup", { ...body, phone: "call me" })).status, 400);
    assert.equal((await call(ANONYMOUS, "POST", "lifecycle/setup", { ...body, role: "super_owner" })).status, 400,
      "setup makes an owner or the platform administrator, nothing else");
    assert.equal(await store.one("SELECT id FROM users WHERE active = 1"), undefined, "a refused setup makes nobody");

    const made = await call(ANONYMOUS, "POST", "lifecycle/setup", body);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const owner = await store.one<{ role: string; active: number; username: string; phone: string }>(
      "SELECT role, active, username, phone FROM users WHERE email = 'first.owner@example.invalid'");
    assert.deepEqual({ ...owner }, { role: "owner", active: 1, username: "first.owner", phone: "+971501234567" });
    const scope = await store.query("SELECT 1 FROM user_scope WHERE user_id = (SELECT id FROM users WHERE email = 'first.owner@example.invalid')");
    assert.equal(scope.length, 0, "the first owner sees the whole group");

    const signIn = await call(ANONYMOUS, "POST", "auth/sign-in", { login: "first.owner", password: body.password });
    assert.equal(signIn.status, 200, "the new owner can sign in by username");

    const twice = await call(ANONYMOUS, "POST", "lifecycle/setup", { ...body, username: "second", email: "second@example.invalid" });
    assert.equal(twice.status, 409, "setup runs once");
    await store.run("UPDATE users SET active = 0");
    assert.equal(((await call(ANONYMOUS, "GET", "lifecycle/setup")).body as { open: boolean }).open, false,
      "and stays shut even if every account is later switched off");
  } finally {
    if (saved === undefined) delete process.env.PF_SETUP_TOKEN; else process.env.PF_SETUP_TOKEN = saved;
  }
});

test("setup can make the platform administrator, who can reach the maintenance console", async () => {
  const { store } = await getCtx();
  const saved = await store.query<{ id: number }>("SELECT id FROM users WHERE active = 1");
  await store.run("UPDATE users SET active = 0");
  await store.run("DELETE FROM settings WHERE key = '_setup.done'");
  const before = process.env.PF_SETUP_TOKEN;
  process.env.PF_SETUP_TOKEN = "another-long-random-setup-token";
  try {
    const made = await call(ANONYMOUS, "POST", "lifecycle/setup", {
      token: "another-long-random-setup-token", name: "Platform Admin", username: "platform", email: "platform@example.invalid",
      password: "a-good-long-password", role: "developer" });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const row = await store.one<{ role: string }>("SELECT role FROM users WHERE email = 'platform@example.invalid'");
    assert.equal(row?.role, "developer");
    const admin = await session("platform@example.invalid");
    assert.ok(admin.permissions.includes("platform.admin"), "the console opens for them");
    assert.ok(admin.permissions.includes("users.manage"), "and they can invite the owner");
  } finally {
    if (before === undefined) delete process.env.PF_SETUP_TOKEN; else process.env.PF_SETUP_TOKEN = before;
    await store.run("DELETE FROM users WHERE email = 'platform@example.invalid'");
    for (const r of saved) await store.run("UPDATE users SET active = 1 WHERE id = ?", [r.id]);
  }
});
