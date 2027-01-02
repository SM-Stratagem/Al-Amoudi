/** Budgets typed in by hand, and running costs: who may see them, what one save touches, and how the year is added up. */
import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const { getCtx } = await import("./ctx.ts");
const { handle } = await import("./gateway.ts");
const { userToSession } = await import("./session.ts");

const ctx = await getCtx();
type Row = { id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number };
const owner = await userToSession(ctx, (await ctx.store.one<Row>(
  "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = 'owner@essaygroup.ae'"))!);
const limited = (scope: Partial<typeof owner.scope>) => ({ ...owner, scope: { ...owner.scope, ...scope } });
const shop = (await ctx.store.one<{ code: string }>("SELECT code FROM locations WHERE company_code = 'RDS' ORDER BY code LIMIT 1"))!.code;
const USERS = {
  owner, oneCompany: limited({ companies: ["ALA"] }), oneShop: limited({ locations: [shop] }),
  noEdit: { ...owner, permissions: owner.permissions.filter((p) => p !== "budgets.edit") },
};
const call = async <T = Record<string, never>>(who: keyof typeof USERS, method: string, path: string, body?: unknown, query: Record<string, string> = {}) => {
  const r = await handle({ method, path, query, body, user: USERS[who], headers: {} });
  return { status: r.status, body: r.body as T };
};
const now = ctx.todayIso().slice(0, 7);
const plus = (n: number) => { const d = new Date(`${now}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
type List = { rows: Array<{ key: string; cells: Array<{ month: string; budgetValue: number | null }>; ahead: Array<{ month: string; value: number | null }> }> };
type Costs = { companies: Array<{ code: string }>; spent: number | null; rows: Array<{ kind: string; budget: number | null; spent: number | null; note: string | null; monthBudget: number | null; monthSpent: number | null; over: number; yearBudget: number | null; yearSpent: number | null }> };

test("a sales budget is typed in for several months, shown, and cleared", async () => {
  const base = { dimension: "company", key: "ALA" };
  assert.equal((await call("owner", "POST", "budgets", { ...base, month: now, through: plus(2), value: 50_000 })).status, 200);
  const ala = async () => (await call<List>("owner", "GET", "budgets/list", undefined, { dimension: "company" })).body.rows.find((r) => r.key === "ALA")!;
  assert.equal((await ala()).cells.at(-1)!.budgetValue, 50_000);
  assert.deepEqual((await ala()).ahead.map((a) => [a.month, a.value]), [[plus(1), 50_000], [plus(2), 50_000]]);
  assert.equal((await call("owner", "POST", "budgets", { ...base, month: plus(2) })).status, 400, "nothing entered is not a clear");
  assert.equal((await call("owner", "POST", "budgets", { ...base, month: plus(2), clear: true })).status, 200);
  assert.deepEqual((await ala()).ahead.map((a) => a.month), [plus(1)]);

  assert.equal((await call("owner", "POST", "budgets", { ...base, key: "NOBODY", month: now, value: 1 })).status, 400);
  assert.equal((await call("owner", "POST", "budgets", { ...base, month: now, through: plus(-1), value: 1 })).status, 400);
  assert.equal((await call("owner", "POST", "budgets", { ...base, month: now, through: plus(30), value: 1 })).status, 400);
  assert.equal((await call("oneCompany", "POST", "budgets", { ...base, key: "RDS", month: now, value: 1 })).status, 403);
  const choices = (await call<{ rows: Array<{ key: string }> }>("oneCompany", "GET", "budgets/choices", undefined, { dimension: "company" })).body.rows;
  assert.deepEqual(choices.map((c) => c.key), ["ALA"]);
});

test("running costs: a repeated budget keeps each month's own spend, and the year is like for like", async () => {
  const rent = { company: "ALA", kind: "Rent" };
  const year = now.slice(0, 4), jan = `${year}-01`, feb = `${year}-02`, mar = `${year}-03`;
  const read = async (month: string, of = "ALA") => (await call<Costs>("owner", "GET", "budgets/costs", undefined, { month, of })).body;
  const row = async (month: string, company = "ALA") => (await read(month, company)).rows.find((r) => r.kind === "Rent")!;
  const post = (b: object) => call("owner", "POST", "budgets/costs", b);
  assert.equal((await post({ ...rent, month: feb, spent: 900, note: "paid late" })).status, 200);
  assert.equal((await post({ ...rent, month: jan, through: mar, budget: 1000, spent: 1200 })).status, 200);
  assert.deepEqual(await row(feb), { kind: "Rent", budget: 1000, spent: 900, note: "paid late", monthBudget: 1000, monthSpent: 900, yearBudget: 2000, yearSpent: 2100, over: 0 });
  assert.deepEqual(await row(mar), { kind: "Rent", budget: 1000, spent: null, note: null, monthBudget: null, monthSpent: null, yearBudget: 2000, yearSpent: 2100, over: 0 }, "March has no spend, so it is not a saving");

  assert.equal((await post({ company: "RDS", kind: "Rent", month: feb, budget: 10, spent: 5 })).status, 200);
  assert.deepEqual([(await row(feb, "")).budget, (await row(feb, "")).spent], [1010, 905], "all together");
  assert.equal((await post({ company: "RDS", kind: "Rent", month: mar, budget: 10, spent: 15 })).status, 200);
  const all = await row(mar, "");
  assert.deepEqual([all.budget, all.monthBudget, all.monthSpent, all.over], [1010, 10, 15, 1], "ALA has not entered March, so only RDS is compared");
  assert.equal((await post({ ...rent, kind: "Made up", month: feb, budget: 1 })).status, 400);
  assert.equal((await post({ ...rent, month: feb, budget: -1 })).status, 400);
  assert.equal((await post({ ...rent, month: feb })).status, 200);
  assert.equal(Number((await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM running_costs WHERE company_code = 'ALA' AND month = ?", [feb]))!.n), 0, "an emptied row goes");
});

test("running costs are for people who set budgets, and only their own whole company", async () => {
  const month = `${now.slice(0, 4)}-02`;
  for (const [m, body] of [["GET", undefined], ["POST", { company: "ALA", kind: "Rent", month, budget: 1 }]] as const) {
    assert.equal((await call("noEdit", m, "budgets/costs", body)).status, 403);
  }
  assert.deepEqual((await call<Costs>("oneCompany", "GET", "budgets/costs", undefined, { month })).body.companies.map((c) => c.code), ["ALA"]);
  const other = (await call<Costs & { company: string }>("oneCompany", "GET", "budgets/costs", undefined, { month, of: "RDS" })).body;
  assert.deepEqual([other.company, other.companies.map((c) => c.code)], ["ALA", ["ALA"]], "a company off the list is let go, not shown");
  const top = (await call<Costs & { company: string }>("owner", "GET", "budgets/costs", undefined, { month, company: "RDS" })).body;
  assert.deepEqual([top.company, top.companies.map((c) => c.code)], ["RDS", ["RDS"]], "the top bar narrows it");
  assert.equal((await call("oneCompany", "POST", "budgets/costs", { company: "RDS", kind: "Rent", month, budget: 1 })).status, 404);
  assert.deepEqual((await call<Costs>("oneShop", "GET", "budgets/costs", undefined, { month })).body.companies, [], "one shop is not the company");
  const files = (await call<{ rows: Array<{ key: string }> }>("noEdit", "GET", "export/datasets")).body.rows.map((r) => r.key);
  assert.ok(!files.includes("running_costs"));
  assert.equal((await call("noEdit", "GET", "data/export", undefined, { dataset: "running_costs" })).status, 403);
  const shopFile = (await call<{ rows: unknown[] }>("oneShop", "GET", "data/export", undefined, { dataset: "running_costs" })).body.rows;
  assert.deepEqual(shopFile, [], "nor by download");
});

test("the activity log says a running cost changed, never how much", async () => {
  assert.equal((await call("owner", "POST", "budgets/costs", { company: "ALA", kind: "Salaries", month: now, budget: 7654321, spent: 1234567, note: "raise" })).status, 200);
  const logged = (await ctx.store.query<{ detail: string }>("SELECT detail FROM audit WHERE detail LIKE '%Salaries%'")).map((r) => r.detail);
  assert.ok(logged.length > 0);
  assert.ok(!/7654321|1234567|raise/.test(logged.join()), logged.join());
});

test("a customer budget is only for customers this person may see", async () => {
  const [a, b] = (await ctx.store.query<{ code: string }>("SELECT code FROM customers ORDER BY code LIMIT 2")).map((c) => c.code);
  const user = limited({ customers: [a] });
  const go = (method: string, path: string, body?: unknown, query = {}) => handle({ method, path, query, body, user, headers: {} });
  const seen = (await go("GET", "budgets/choices", undefined, { dimension: "customer" })).body as { rows: Array<{ key: string }> };
  assert.deepEqual(seen.rows.map((r) => r.key), [a]);
  assert.equal((await go("POST", "budgets", { dimension: "customer", key: b, month: now, value: 1 })).status, 403);
  assert.equal((await go("POST", "budgets", { dimension: "customer", key: a, month: now, value: 5 })).status, 200);
  assert.equal((await call("owner", "POST", "budgets", { dimension: "customer", key: b, month: now, value: 9 })).status, 200);
  const held = async (key: string) => ((await go("GET", "budgets/held", undefined, { dimension: "customer", key })).body as { rows: unknown[] }).rows;
  assert.deepEqual([(await held(a)).length, (await held(b)).length], [1, 0]);
});

test("the Budgets switch starts where Ordering stood, once", async () => {
  const { ensureStructure } = await import("./structure.ts");
  const put = (v: string) => ctx.store.run("INSERT INTO settings (key, value) VALUES ('feature.ordering', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [v]);
  const read = async () => (await ctx.store.one<{ value: string }>("SELECT value FROM settings WHERE key = 'feature.budgets'"))?.value;
  await ctx.store.run("DELETE FROM settings WHERE key = 'feature.budgets'");
  await put("0"); await ensureStructure(ctx.store, { force: true });
  assert.equal(await read(), "0");
  await put("1"); await ensureStructure(ctx.store, { force: true });
  assert.equal(await read(), "0", "its own from then on");
  await ctx.store.run("DELETE FROM settings WHERE key IN ('feature.budgets', 'feature.ordering')");
});
