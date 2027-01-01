/** The owner's figures (server/modules/figures.ts): they must add up to what the other pages say. */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";

const { getCtx } = await import("./ctx.ts");
const { handle } = await import("./gateway.ts");
const { userToSession } = await import("./session.ts");
const ctx = await getCtx();
const s = ctx.store;

async function as(role: string) {
  const row = await s.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE role = ? AND active = 1 ORDER BY id LIMIT 1", [role]);
  return userToSession(ctx, row!);
}
const get = async (role: string, path: string, query: Record<string, string> = {}) =>
  handle({ method: "GET", path, query, body: undefined, user: await as(role), headers: {} });
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 0.05, `${what}: ${a} vs ${b}`);

test("sales by brand, customer, part, salesman and shop each add up to the sales page's total for the same days", async () => {
  const store_ = (await get("owner", "sales/by-store")).body as { from: string; to: string; group: { sales: number | null; margin: number | null } };
  const q = { from: store_.from, to: store_.to };
  for (const by of ["brand", "group", "part", "customer", "salesman", "shop"]) {
    const r = await get("owner", "sales/breakdown", { ...q, by, limit: "500" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const b = r.body as { totals: { sales: number; margin: number | null }; rows: Array<{ sales: number; share: number | null; margin: number | null }>; total: number };
    near(b.totals.sales, Number(store_.group.sales ?? 0), `by ${by}`);
    if (b.total <= 500) near(b.rows.reduce((a, x) => a + x.sales, 0), b.totals.sales, `rows of ${by}`);
    if (store_.group.margin !== null && b.totals.margin !== null) near(b.totals.margin, store_.group.margin, `margin by ${by}`);
  }
  assert.equal((await get("owner", "sales/breakdown", { from: "2026-13-40" })).status, 400);
  assert.equal((await get("owner", "sales/breakdown", { from: "2026-06-02", to: "2026-06-01" })).status, 400);
  const csv = await get("owner", "sales/breakdown", { ...q, format: "csv" });
  assert.match(String((csv.body as { raw: string }).raw).slice(1, 40), /^Brand,Code,Sales,Share/);
});

test("someone without cost.view gets sales but no cost or margin, on screen or in the file", async () => {
  const roles = await s.query<{ key: string; permissions: string }>("SELECT key, permissions FROM roles");
  const role = roles.find((r) => r.permissions.split(",").includes("sales.view") && !r.permissions.split(",").includes("cost.view"));
  if (!role) {
    await s.run("INSERT INTO roles (key, label, built_in, permissions) VALUES ('nocost', 'No cost', 0, 'dashboard.view,sales.view,stock.view')");
    await s.run("INSERT INTO users (email, name, role, password_hash, password_salt, active, created_at) VALUES ('nocost@test.invalid', 'No Cost', 'nocost', 'x', 'x', 1, ?)", [Date.now()]);
  }
  const who = role?.key ?? "nocost";
  if (!(await s.one("SELECT id FROM users WHERE role = ? AND active = 1", [who]))) {
    await s.run("INSERT INTO users (email, name, role, password_hash, password_salt, active, created_at) VALUES (?, 'No Cost', ?, 'x', 'x', 1, ?)", [`${who}@nocost.invalid`, who, Date.now()]);
  }
  const b = (await get(who, "sales/breakdown")).body as { rows: Array<Record<string, unknown>>; totals: Record<string, unknown> };
  assert.ok(b.rows.length > 0);
  assert.ok(b.rows.every((r) => !("margin" in r) && !("cost" in r) && !("marginPct" in r)), JSON.stringify(b.rows[0]));
  assert.ok(!("margin" in b.totals));
  const csv = String(((await get(who, "sales/breakdown", { format: "csv" })).body as { raw: string }).raw);
  assert.ok(!/Margin|Cost/.test(csv.split("\n")[0]), csv.split("\n")[0]);
  const v = (await get(who, "stock/value")).body as Record<string, unknown> & { rows: Array<Record<string, unknown>> };
  assert.ok(!("stockValue" in v) && v.rows.every((r) => !("stockValue" in r) && !("cost" in r)));
});

test("stock value is one sum, and the unsold list is part of it", async () => {
  const v = (await get("owner", "stock/value", { months: "6" })).body as { stockValue: number; shops: Array<{ stockValue: number }>; notSold: { stockValue: number; lines: number; share: number | null }; rows: Array<{ stockValue: number }> };
  const hand = Number((await s.one<{ v: number }>(
    `SELECT SUM(sl.on_hand * COALESCE(p.cost, 0)) AS v FROM stock_lines sl JOIN locations l ON l.code = sl.location_code JOIN parts p ON p.part_no = sl.part_no
      WHERE l.active = 1 AND l.tracked_balance = 1 AND COALESCE(sl.on_hand, 0) > 0`))?.v ?? 0);
  near(v.stockValue, hand, "stock value");
  near(v.shops.reduce((a, x) => a + x.stockValue, 0), v.stockValue, "shops add up");
  assert.ok(v.notSold.stockValue <= v.stockValue + 0.01);
  for (let i = 1; i < v.rows.length; i++) assert.ok(v.rows[i - 1].stockValue >= v.rows[i].stockValue, "the most valuable first");
});

test("a customer is late by their own rhythm: weekly buyers after a fortnight, quarterly buyers not", async () => {
  const anchor = String((await s.one<{ d: string }>("SELECT MAX(date) AS d FROM movements WHERE kind IN ('sale','issue','return')"))!.d).slice(0, 10);
  const part = (await s.one<{ part_no: string }>("SELECT part_no FROM parts LIMIT 1"))!.part_no;
  const loc = (await s.one<{ code: string }>("SELECT code FROM locations WHERE kind = 'store' AND active = 1 LIMIT 1"))!.code;
  const add = async (code: string, daysAgo: number[]) => {
    await s.run("INSERT INTO customers (code, name, type, status, created_at) VALUES (?, ?, 'garage', 'active', ?)", [code, `Test ${code}`, Date.now()]);
    for (const [i, d] of daysAgo.entries()) {
      const date = ctx.u.addDays(anchor, -d);
      await s.run("INSERT INTO movements (date, month, part_no, location_code, kind, qty, value, cost_value, customer_code, source, ext_ref) VALUES (?, ?, ?, ?, 'sale', -1, 100, 60, ?, 'test', ?)",
        [date, date.slice(0, 7), part, loc, code, `${code}-${i}`]);
    }
  };
  await add("RH-WEEKLY", [70, 63, 56, 49, 42, 35]);        // every 7 days, quiet for 35
  await add("RH-QUARTER", [330, 240, 150, 60]);            // every 90 days, quiet for 60
  await add("RH-NEW", [40, 30]);                           // too few orders to have a rhythm
  const r = (await get("owner", "customers/lapsed")).body as { rows: Array<{ code: string; usualGapDays: number; daysQuiet: number }>; rule: string };
  const weekly = r.rows.find((x) => x.code === "RH-WEEKLY");
  assert.deepEqual([weekly?.usualGapDays, weekly?.daysQuiet], [7, 35]);
  assert.ok(!r.rows.some((x) => x.code === "RH-QUARTER"), "inside their own rhythm");
  assert.ok(!r.rows.some((x) => x.code === "RH-NEW"), "no rhythm yet");
});
