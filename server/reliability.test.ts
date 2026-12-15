/**
 * Reliability, security and the maintenance console (audit stream C).
 *
 * Runs against its own copy of the demo database, so switching maintenance
 * mode on, throttling sign-ins and clearing logs here cannot disturb the
 * other test files running beside it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SOURCE = process.env.PF_DB_FILE ?? ".local/demo/company.db";
const COPY = join(tmpdir(), `pf-reliability-${process.pid}.db`);
copyFileSync(SOURCE, COPY);
process.env.PF_DB_FILE = COPY;
process.on("exit", () => { for (const f of [COPY, `${COPY}-wal`, `${COPY}-shm`]) if (existsSync(f)) rmSync(f); });

/* Imported only once the copy is in place: DB_FILE is read at load. */
const { handle } = await import("./gateway.ts");
const { getCtx } = await import("./ctx.ts");
const { userToSession, ANONYMOUS, tokenHash, createSession } = await import("./session.ts");
const { runJob, runDaily, RUNNABLE_JOBS } = await import("./jobs.ts");
const { isDbUnavailable, DbUnavailableError } = await import("./db.ts");
type SessionUser = import("./types.ts").SessionUser;

const OWNER = "owner@essaygroup.ae";
const DEV = "developer@sm-stratagem.com";

const cache = new Map<string, SessionUser>();
async function as(email: string): Promise<SessionUser> {
  const hit = cache.get(email);
  if (hit) return hit;
  const ctx = await getCtx();
  const row = await ctx.store.one<{
    id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number;
  }>("SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [email]);
  assert.ok(row, `the demo data should hold ${email}`);
  const s = await userToSession(ctx, row!);
  cache.set(email, s);
  return s;
}

async function call(who: string | SessionUser, method: string, path: string, body?: unknown,
  headers: Record<string, string> = {}, query: Record<string, string> = {}) {
  const user = typeof who === "string" ? await as(who) : who;
  return handle({ method, path, query, body, user, headers });
}

const count = async (sql: string, params: Array<string | number> = []) =>
  Number((await (await getCtx()).store.one<{ n: number }>(sql, params))?.n ?? 0);

/* ================================================================ C1, C4 */

test("C1. a database that cannot be reached is named as such", () => {
  assert.ok(isDbUnavailable(new DbUnavailableError("x")));
  assert.ok(isDbUnavailable(Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:5432"), { code: "ECONNREFUSED" })));
  assert.ok(isDbUnavailable(new Error("Connection terminated due to connection timeout")));
  assert.ok(isDbUnavailable(new Error("wrapped", { cause: new Error("fetch failed") })));
  assert.equal(isDbUnavailable(new Error("no such column: nope")), false);
  assert.equal(isDbUnavailable(new Error("UNIQUE constraint failed: tasks.dedupe_key")), false);
});

test("C4. somebody who is not signed in is told to sign in, not refused", async () => {
  const r = await call(ANONYMOUS, "GET", "stock/overview");
  assert.equal(r.status, 401);
  assert.equal((r.body as { code?: string }).code, "signin");
});

/* ==================================================================== C5 */

const lostSale = () => ({ freeText: `Reliability test ${Math.random()}`, qty: 1, reason: "not_stocked", branch: "RDS-01" });

test("C5. an idempotency key belongs to one person: the same key from two people is two changes", async () => {
  const key = `rel-shared-${Date.now()}`;
  const before = await count("SELECT COUNT(*) AS n FROM lost_sales");
  const a = await call(OWNER, "POST", "lost-sales", lostSale(), { "idempotency-key": key });
  const b = await call(DEV, "POST", "lost-sales", lostSale(), { "idempotency-key": key });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(await count("SELECT COUNT(*) AS n FROM lost_sales"), before + 2);
});

test("C5b. two copies of one action sent at once make one change", async () => {
  const key = `rel-race-${Date.now()}`;
  const body = lostSale();
  const before = await count("SELECT COUNT(*) AS n FROM lost_sales");
  const [one, two] = await Promise.all([
    call(OWNER, "POST", "lost-sales", body, { "idempotency-key": key }),
    call(OWNER, "POST", "lost-sales", body, { "idempotency-key": key }),
  ]);
  const statuses = [one.status, two.status].sort();
  assert.ok(
    (statuses[0] === 200 && statuses[1] === 200) || (statuses[0] === 200 && statuses[1] === 409),
    `expected the same answer twice or a 409, got ${statuses.join(", ")}`,
  );
  if (one.status === 200 && two.status === 200) assert.deepEqual(one.body, two.body);
  assert.equal(await count("SELECT COUNT(*) AS n FROM lost_sales"), before + 1);
});

test("C5c. a key too long to be a key is refused plainly", async () => {
  const r = await call(OWNER, "POST", "lost-sales", lostSale(), { "idempotency-key": "k".repeat(500) });
  assert.equal(r.status, 400);
});

/* ==================================================================== C8 */

test("C8. one address guessing passwords is slowed down, whoever it guesses", async () => {
  const headers = { "x-real-ip": "203.0.113.77" };
  let last = 0;
  for (let i = 0; i < 32; i++) {
    const r = await call(ANONYMOUS, "POST", "auth/sign-in", { email: `nobody${i}@example.com`, password: "wrong-password" }, headers);
    last = r.status;
    if (r.status === 429) break;
  }
  assert.equal(last, 429, "the address should be throttled after enough failures");
  /* Another address is not affected. */
  const other = await call(ANONYMOUS, "POST", "auth/sign-in", { email: "nobody@example.com", password: "wrong-password" }, { "x-real-ip": "203.0.113.78" });
  assert.notEqual(other.status, 429);
});

/* =================================================================== C10 */

test("C10. bad input to a write is a 400 with a sentence, never a 500", async () => {
  const cases: Array<[string, string, unknown]> = [
    ["POST", "prices", { partNo: "FL-01001", field: "retail", value: "lots" }],
    ["PUT", "prices/deductions", { customerCode: "X", deductions: "nope" }],
    ["POST", "transfers", { fromCode: "RDS-01", toCode: "RDS-02", lines: "everything" }],
    ["POST", "transfers", { fromCode: "RDS-01", toCode: "RDS-02", lines: [{ partNo: "FL-01001", qty: -4 }] }],
    ["POST", "shipments", { supplierCode: null, lines: [] }],
    ["POST", "shipments", { supplierCode: "S1", mode: "teleport", lines: [{ partNo: "FL-01001", qty: 1 }] }],
    ["POST", "tasks", { title: "A task", priority: "whenever" }],
    ["POST", "tasks", { title: "A task", dueOn: "not a date" }],
    ["POST", "budgets", { month: "2026-13", key: "x", dimension: "region", value: 10 }],
    ["POST", "budgets", { month: "2026-01", key: "x", dimension: "region", value: -5 }],
    ["POST", "reorder/fill-to-target", { targetCoverDays: 100_000 }],
    ["PUT", "returns/cores", { partNo: "FL-01001", customerCode: "C1", qty: "many" }],
    ["PUT", "settings", { values: { "security.sessionHours": "0" } }],
    ["PUT", "settings", { values: { "security.sessionHours": "abc" } }],
  ];
  const failures: string[] = [];
  for (const [method, path, body] of cases) {
    const r = await call(OWNER, method, path, body);
    const msg = (r.body as { error?: string }).error ?? "";
    if (r.status !== 400 && r.status !== 404) failures.push(`${method} ${path} ${JSON.stringify(body)} -> ${r.status} ${msg}`);
    else if (!/^["A-Z]/.test(msg)) failures.push(`${method} ${path} message is not a sentence: "${msg}"`);
  }
  assert.deepEqual(failures, [], failures.join("\n  "));
});

test("C10b. a settings save with one bad value saves nothing", async () => {
  const before = await (await getCtx()).store.one<{ value: string | null }>(
    "SELECT value FROM settings WHERE key = 'security.sessionHours'");
  const r = await call(OWNER, "PUT", "settings", { values: { "security.sessionHours": "24", "security.lockoutAttempts": "-1" } });
  assert.equal(r.status, 400);
  const after = await (await getCtx()).store.one<{ value: string | null }>(
    "SELECT value FROM settings WHERE key = 'security.sessionHours'");
  assert.equal(after?.value ?? null, before?.value ?? null, "the good value must not be saved on its own");
});

test("C10c. a reorder line approved in an earlier cycle can be approved again", async () => {
  const ctx = await getCtx();
  const line = await ctx.store.one<{ part_no: string; location_code: string; suggested_qty: number }>(
    "SELECT part_no, location_code, suggested_qty FROM plan_lines WHERE suggested_qty > 0 LIMIT 1 OFFSET 7");
  if (!line) return;
  const ref = `${line.part_no}|${line.location_code}`;
  await ctx.store.run("DELETE FROM approvals WHERE kind = 'reorder' AND ref = ?", [ref]);
  const lines = [{ partNo: line.part_no, location: line.location_code, qty: Number(line.suggested_qty) }];
  const one = await call(OWNER, "POST", "reorder/approve", { lines });
  assert.equal((one.body as { approved: number }).approved, 1);
  const again = await call(OWNER, "POST", "reorder/approve", { lines });
  assert.equal((again.body as { approved: number }).approved, 0, "the same cycle refuses a second approval");
  /* Forty days later the plan has moved on, and so has the cycle. */
  await ctx.store.run("UPDATE approvals SET approved_at = ? WHERE kind = 'reorder' AND ref = ?", [Date.now() - 40 * 86_400_000, ref]);
  const next = await call(OWNER, "POST", "reorder/approve", { lines });
  assert.equal((next.body as { approved: number }).approved, 1, "a new cycle may approve the line again");
  assert.equal(await count("SELECT COUNT(*) AS n FROM approvals WHERE kind = 'reorder' AND ref = ?", [ref]), 1);
});

/* =================================================================== C11 */

test("C11. the maintenance console is the platform administrator's alone", async () => {
  for (const path of ["maintenance/health", "maintenance/sessions", "maintenance/jobs", "maintenance/errors", "maintenance/audit", "maintenance/locked"]) {
    assert.equal((await call(OWNER, "GET", path)).status, 403, `${path} for the owner`);
    assert.equal((await call(DEV, "GET", path)).status, 200, `${path} for the developer`);
  }
  const h = (await call(DEV, "GET", "maintenance/health")).body as { db: { up: boolean; tables: number; dialect: string } };
  assert.equal(h.db.up, true);
  assert.ok(h.db.tables > 10);
});

test("C11b. maintenance mode holds every write but the administrator's, and lets go", async () => {
  try {
    const on = await call(DEV, "PUT", "maintenance/mode", { on: true, message: "Back at three." });
    assert.equal(on.status, 200);

    const held = await call(OWNER, "POST", "lost-sales", lostSale());
    assert.equal(held.status, 503);
    assert.equal((held.body as { code?: string }).code, "maintenance");
    assert.equal((held.body as { error?: string }).error, "Back at three.");

    assert.equal((await call(OWNER, "GET", "stock/overview")).status, 200, "reads carry on");
    assert.equal((await call(DEV, "POST", "lost-sales", lostSale())).status, 200, "the administrator can still work");
    assert.notEqual((await call(ANONYMOUS, "POST", "auth/sign-in", { email: DEV, password: "not-it" }, { "x-real-ip": "198.51.100.5" })).status, 503,
      "signing in is never held");
  } finally {
    await call(DEV, "PUT", "maintenance/mode", { on: false });
  }
  assert.equal((await call(OWNER, "POST", "lost-sales", lostSale())).status, 200);
});

test("C11c. the mode cannot be switched through the ordinary settings save", async () => {
  const r = await call(DEV, "PUT", "settings", { values: { "platform.maintenance": "{\"on\":true}" } });
  assert.equal(r.status, 400);
});

test("C11d. ending sessions keeps the administrator's own", async () => {
  const ctx = await getCtx();
  const dev = await as(DEV);
  const owner = await as(OWNER);
  const mine = await createSession(ctx, dev.id, "test browser");
  await createSession(ctx, owner.id, "owner phone");
  const headers = { "x-pf-session": mine };

  const list = (await call(dev, "GET", "maintenance/sessions", undefined, headers)).body as { rows: Array<{ id: string; current: boolean; userId: number }> };
  assert.equal(list.rows.filter((r) => r.current).length, 1);
  const theirs = list.rows.find((r) => r.userId === owner.id)!;
  const one = await call(dev, "POST", "maintenance/sessions/revoke", { id: theirs.id }, headers);
  assert.equal(one.status, 200);

  const self = list.rows.find((r) => r.current)!;
  assert.equal((await call(dev, "POST", "maintenance/sessions/revoke", { id: self.id }, headers)).status, 400);

  const all = await call(dev, "POST", "maintenance/sessions/revoke", { all: true }, headers);
  assert.equal(all.status, 200);
  assert.equal(await count("SELECT COUNT(*) AS n FROM sessions"), 1);
  assert.equal(await count("SELECT COUNT(*) AS n FROM sessions WHERE token = ?", [tokenHash(mine)]), 1);
});

test("C11e. the error log is cleared only when the request says it was confirmed", async () => {
  const ctx = await getCtx();
  await ctx.store.run("INSERT INTO errors (at, route, message, status) VALUES (?, ?, ?, ?)", [Date.now(), "GET test", "a test failure", 500]);
  assert.equal((await call(DEV, "POST", "maintenance/errors/clear", {})).status, 400);
  assert.ok(await count("SELECT COUNT(*) AS n FROM errors") > 0);
  assert.equal((await call(DEV, "POST", "maintenance/errors/clear", { confirm: true })).status, 200);
  assert.equal(await count("SELECT COUNT(*) AS n FROM errors"), 0);
});

test("C11f. a locked account is unlocked from the console", async () => {
  const ctx = await getCtx();
  const owner = await as(OWNER);
  await ctx.store.run("UPDATE users SET failed_attempts = 9, locked_until = ? WHERE id = ?", [Date.now() + 3_600_000, owner.id]);
  const locked = (await call(DEV, "GET", "maintenance/locked")).body as { rows: Array<{ id: number }> };
  assert.ok(locked.rows.some((r) => r.id === owner.id));
  assert.equal((await call(DEV, "POST", "maintenance/unlock", { userId: owner.id })).status, 200);
  assert.equal(await count("SELECT COUNT(*) AS n FROM users WHERE id = ? AND locked_until IS NULL AND failed_attempts = 0", [owner.id]), 1);
});

/* =================================================================== C13 */

test("C13. every daily job runs, records its run, and can run twice", async () => {
  const ctx = await getCtx();
  const runs = await runDaily(ctx, "console");
  assert.deepEqual(runs.map((r) => r.key).sort(), [...RUNNABLE_JOBS].sort());
  for (const r of runs) assert.equal(r.outcome, "ok", `${r.key}: ${r.detail}`);
  const again = await runJob(ctx, "people.visas", "console");
  assert.equal(again.outcome, "ok");
  const recorded = await count(`SELECT COUNT(*) AS n FROM jobs WHERE key IN (${RUNNABLE_JOBS.map(() => "?").join(",")}) AND last_run_at IS NOT NULL`, RUNNABLE_JOBS);
  assert.equal(recorded, RUNNABLE_JOBS.length);
});

test("C13b. a visa reminder is sent once per threshold, not once per run", async () => {
  const ctx = await getCtx();
  const before = await count("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'visa'");
  await runJob(ctx, "people.visas", "console");
  const once = await count("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'visa'");
  await runJob(ctx, "people.visas", "console");
  const twice = await count("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'visa'");
  assert.ok(once >= before);
  assert.equal(twice, once, "a second run the same day sends nothing new");
});

test("C13c. expired sessions and old idempotency rows are cleared", async () => {
  const ctx = await getCtx();
  const dev = await as(DEV);
  await ctx.store.run("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    [tokenHash(`expired-${Date.now()}`), dev.id, Date.now() - 10 * 86_400_000, Date.now() - 86_400_000]);
  await ctx.store.run("INSERT INTO idempotency (key, route, at, response) VALUES (?, ?, ?, ?)",
    [`old-${Date.now()}`, "POST test", Date.now() - 10 * 86_400_000, "{}"]);
  await runJob(ctx, "accounts.cleanup", "console");
  await runJob(ctx, "idempotency.cleanup", "console");
  assert.equal(await count("SELECT COUNT(*) AS n FROM sessions WHERE expires_at < ?", [Date.now()]), 0);
  assert.equal(await count("SELECT COUNT(*) AS n FROM idempotency WHERE at < ?", [Date.now() - 3 * 86_400_000]), 0);
});

/* =================================================================== C14 */

test("C14. the raw error log is the developer's, not the owner's", async () => {
  assert.equal((await call(OWNER, "GET", "admin/errors")).status, 403);
  assert.equal((await call(DEV, "GET", "admin/errors")).status, 200);
});

/* ======================================================= SQLite tx lock */

test("C1c. two transactions at once on one SQLite connection do not mix", async () => {
  const { openStore } = await import("./db.ts");
  const store = await openStore({ file: ":memory:", fresh: true });
  await store.exec("CREATE TABLE t (v INTEGER)");
  const slow = store.tx(async (t) => {
    await t.run("INSERT INTO t (v) VALUES (1)");
    await new Promise((r) => setTimeout(r, 50));
    throw new Error("roll this one back");
  }).catch(() => "rolled back");
  const fast = store.tx(async (t) => { await t.run("INSERT INTO t (v) VALUES (2)"); return "kept"; });
  const outside = store.run("INSERT INTO t (v) VALUES (3)");
  assert.deepEqual(await Promise.all([slow, fast]), ["rolled back", "kept"]);
  await outside;
  /* A tx inside a tx joins it rather than waiting for itself. */
  await store.tx(async () => store.tx(async (t) => t.run("INSERT INTO t (v) VALUES (4)")));
  const rows = await store.query<{ v: number }>("SELECT v FROM t ORDER BY v");
  assert.deepEqual(rows.map((r) => Number(r.v)), [2, 3, 4]);
  await store.close();
});
