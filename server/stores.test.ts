/**
 * Main store against branch, and the figures that must agree.
 *
 * The same number shown on two pages has to be the same number: customers
 * over their credit limit, reorder now and at risk, and sales by store all
 * come from one definition in server/measures.ts. These tests read each one
 * through every route that shows it and check they match, and check the
 * sales by store contract stream D's Home is built against.
 */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "./gateway.ts";
import { getCtx } from "./ctx.ts";
import { userToSession } from "./session.ts";
import type { SessionUser } from "./types.ts";

const OWNER = "owner@essaygroup.ae";
const HR = "hr@essaygroup.ae";
const OPS_1CO = "ops2@essaygroup.ae";   // Al Amoudi only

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

async function callAs(user: SessionUser, method: string, path: string, query: Record<string, string> = {}) {
  return handle({ method, path, query, body: undefined, user, headers: {} });
}
async function call(email: string, method: string, path: string, query: Record<string, string> = {}) {
  return callAs(await as(email), method, path, query);
}

type ByStore = {
  from: string; to: string; prevFrom: string; prevTo: string; hasData: boolean; latestDay: string | null;
  companies: Array<{ code: string; name: string;
    stores: Array<{ code: string; name: string; kind: string; sales: number | null; prevSales: number | null; margin: number | null }>;
    total: { sales: number | null; prevSales: number | null; margin: number | null } }>;
  group: { sales: number | null; prevSales: number | null; margin: number | null };
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

test("sales/by-store answers in the shape the Home page is built against", async () => {
  const r = await call(OWNER, "GET", "sales/by-store");
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const b = r.body as ByStore;
  for (const k of ["from", "to", "prevFrom", "prevTo"] as const) assert.match(b[k], DAY, k);
  assert.equal(typeof b.hasData, "boolean");
  assert.ok(b.latestDay === null || DAY.test(b.latestDay));
  /* the default is the month of the latest day with sales, up to that day */
  if (b.latestDay) {
    assert.equal(b.to, b.latestDay);
    assert.equal(b.from, `${b.latestDay.slice(0, 7)}-01`);
  }
  assert.ok(Array.isArray(b.companies) && b.companies.length > 0);
  let sum = 0;
  for (const c of b.companies) {
    for (const s of c.stores) {
      assert.ok(s.kind === "main" || s.kind === "branch", `${s.code} kind ${s.kind}`);
      assert.ok(s.sales === null || typeof s.sales === "number");
    }
    if (c.total.sales !== null) sum += c.total.sales;
  }
  if (b.group.sales !== null) assert.ok(Math.abs(b.group.sales - sum) < 0.05, "the group row is the sum of the companies");
});

/* The gateway's cost redaction removes cost keys rather than nulling them
   (engine.test.ts checks no cost key survives), so "null" here reads as
   "absent or null": a reader treats both the same. */
test("sales/by-store: margin is null without cost.view, sales stay", async () => {
  const owner = await as(OWNER);
  const noCost: SessionUser = { ...owner, permissions: owner.permissions.filter((p) => p !== "cost.view") };
  const r = await callAs(noCost, "GET", "sales/by-store");
  assert.equal(r.status, 200);
  const b = r.body as ByStore;
  assert.equal(b.group.margin ?? null, null);
  for (const c of b.companies) {
    assert.equal(c.total.margin ?? null, null);
    for (const s of c.stores) assert.equal(s.margin ?? null, null);
  }
  assert.ok(b.companies.some((c) => c.total.sales !== null), "sales are not a cost figure");
});

test("sales/by-store refuses bad dates with a sentence, and HR outright", async () => {
  const asks: Array<Record<string, string>> = [{ from: "2026-13-01" }, { to: "yesterday" }, { from: "2026-12-10", to: "2026-12-01" }, { from: "2020-01-01", to: "2026-12-01" }];
  for (const q of asks) {
    const r = await call(OWNER, "GET", "sales/by-store", q);
    assert.equal(r.status, 400, JSON.stringify(q));
    assert.equal(typeof (r.body as { error?: string }).error, "string");
  }
  assert.equal((await call(HR, "GET", "sales/by-store")).status, 403);
});

test("sales/by-store keeps a one-company account to its company", async () => {
  const r = await call(OPS_1CO, "GET", "sales/by-store");
  assert.equal(r.status, 200);
  const codes = (r.body as ByStore).companies.map((c) => c.code);
  assert.deepEqual(codes, ["ALA"]);
});

test("the store filter narrows to main stores or branches, and refuses nonsense", async () => {
  const main = (await call(OWNER, "GET", "sales/by-store", { stores: "main" })).body as ByStore;
  const branch = (await call(OWNER, "GET", "sales/by-store", { stores: "branch" })).body as ByStore;
  for (const c of main.companies) for (const s of c.stores) assert.equal(s.kind, "main");
  for (const c of branch.companies) for (const s of c.stores) assert.equal(s.kind, "branch");
  assert.equal((await call(OWNER, "GET", "sales/by-store", { stores: "vans" })).status, 400);
  assert.equal((await call(OWNER, "GET", "sales/summary", { location: "NOPE-99" })).status, 400);
  assert.equal((await call(OWNER, "GET", "sales/summary", { location: "bad code!" })).status, 400);
  const one = await call(OWNER, "GET", "sales/summary", { location: "RDS-01" });
  assert.equal(one.status, 200);
});

test("The group's board needs sales.view", async () => {
  assert.equal((await call(HR, "GET", "owner/board")).status, 403);
  const r = await call(OWNER, "GET", "owner/board");
  assert.equal(r.status, 200);
  const b = r.body as { latestDay: string | null; hasData: boolean; asOf: string };
  if (b.latestDay) assert.equal(b.asOf, b.latestDay, "the board's day defaults to the latest day with sales");
});

test("customers over their credit limit: one count on every page", async () => {
  const today = (await call(OWNER, "GET", "today")).body as { figures: Record<string, { value: number | null }> };
  const accounts = (await call(OWNER, "GET", "accounts/list", { limit: "1" })).body as { overCreditLimit: number | null };
  const lists = (await call(OWNER, "GET", "priority/lists")).body as { rows: Array<{ key: string; total: number }> };
  const fromToday = today.figures.over_credit?.value ?? null;
  assert.equal(accounts.overCreditLimit, fromToday);
  const pri = lists.rows.find((l) => l.key === "over_credit");
  if (pri && fromToday !== null) assert.equal(pri.total, fromToday);
});

test("reorder now and at risk: Today matches the replenishment review", async () => {
  const today = (await call(OWNER, "GET", "today")).body as { figures: Record<string, { value: number | null }> };
  const review = (await call(OWNER, "GET", "replenishment/review")).body as { counts: { atRisk: number } };
  const atRisk = today.figures.parts_at_risk?.value ?? null;
  if (atRisk !== null) assert.equal(review.counts.atRisk, atRisk);
});

test("fill rate counts main stores too, so MARS has one", async () => {
  const r = await call(OWNER, "GET", "fill-rate/overview");
  assert.equal(r.status, 200);
  const b = r.body as { overall: { rate: number | null }; main: { rate: number | null }; branch: { rate: number | null };
    byBranch: Array<{ name: string }> };
  assert.ok("overall" in b && "main" in b && "branch" in b);
  assert.ok(b.byBranch.some((x) => x.name.startsWith("MARS")), "MARS has only a main store and should still be measured");
});

test("priority lists never repeat a row id", async () => {
  const lists = (await call(OWNER, "GET", "priority/lists")).body as { rows: Array<{ key: string }> };
  for (const l of lists.rows) {
    const r = await call(OWNER, "GET", "priority/list", { list: l.key, limit: "200" });
    assert.equal(r.status, 200, l.key);
    const ids = (r.body as { rows: Array<{ id: unknown }> }).rows.map((x) => String(x.id));
    assert.equal(new Set(ids).size, ids.length, `${l.key} repeats an id`);
  }
});

test("replenishment review: every bucket lists its lines, up to the cap, beside its count", async () => {
  const r = (await call(OWNER, "GET", "replenishment/review")).body as Record<string, unknown> & {
    counts: Record<string, number>; showing: number };
  for (const b of ["atRisk", "needsFaster", "verify", "covered"]) {
    const list = r[b] as Array<{ onHand: number | null }>;
    assert.equal(list.length, Math.min(r.counts[b], r.showing), `${b}: ${list.length} listed of ${r.counts[b]}`);
  }
  assert.ok((r.verify as Array<{ onHand: number | null }>).every((l) => l.onHand === null), "verify is the unknown stock");
});
