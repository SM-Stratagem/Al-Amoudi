/**
 * §16.8 — the engine's tests are the ones that matter.
 * Every module is covered for all six: the happy path, permission denial,
 * scope leak, cost redaction, bad input, and idempotency where it writes.
 */
/* First: points the engine at a throwaway fixture database, never a real one. */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "./gateway.ts";
import { getCtx } from "./ctx.ts";
import { userToSession } from "./session.ts";
import { COST_FIELDS } from "./util.ts";
import type { SessionUser } from "./types.ts";

const cache = new Map<string, SessionUser>();

async function as(email: string): Promise<SessionUser> {
  const hit = cache.get(email);
  if (hit) return hit;
  const ctx = await getCtx();
  const row = await ctx.store.one<{
    id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number;
  }>("SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [email]);
  assert.ok(row, `the fixture should hold ${email}`);
  const s = await userToSession(ctx, row!);
  cache.set(email, s);
  return s;
}

async function call(email: string, method: string, path: string, query: Record<string, string> = {}, body?: unknown) {
  return handle({ method, path, query, body, user: await as(email), headers: {} });
}


/** These four tests describe the REAL Al Amoudi import (a feed that stopped in
 *  October, no credit limits). On the synthetic seed Al Amoudi trades up to
 *  today, so they prove nothing there; say so instead of failing. */
async function realAmoudiLoaded(): Promise<boolean> {
  const ctx = await getCtx();
  const row = await ctx.store.one<{ last: string | null }>(
    `SELECT MAX(m.date) AS last FROM movements m JOIN locations l ON l.code = m.location_code
      WHERE l.company_code = 'ALA'`);
  if (!row?.last) return false;
  return Date.parse(row.last) < Date.now() - 30 * 86_400_000;
}
const SKIP = "needs Al Amoudi's real exports in data/ (never committed); the synthetic seed has no stale feed";

/* ESSAY Group's eight. HR is the sharpest test of permission denial in the
   new set: an HR administrator has no stock, sales or cost access at all. */
const OWNER = "owner@essaygroup.ae";
const HR = "hr@essaygroup.ae";
const ACCOUNTS = "accounts1@essaygroup.ae";
/* the two scope-limited accounts */
const ACCOUNTS_2CO = "accounts2@essaygroup.ae";   // Road Stars and Mazaya only
const OPS_1CO = "ops2@essaygroup.ae";             // Al Amoudi only

/** Walks a payload and reports any cost-ish key found anywhere in it. */
function costKeysIn(value: unknown, path = "", found: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.slice(0, 40).forEach((v, i) => costKeysIn(v, `${path}[${i}]`, found));
    return found;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (COST_FIELDS.has(k)) found.push(`${path}.${k}`);
      costKeysIn(v, `${path}.${k}`, found);
    }
  }
  return found;
}

/* ============================================================ happy path */

const READS: Array<[string, string, Record<string, string>?]> = [
  ["rbac", "me"], ["analytics", "today"], ["analytics", "today/panels"],
  ["stock", "stock/search", { limit: "5" }], ["stock", "stock/overview"],
  ["parts", "parts/list", { limit: "5" }], ["parts", "parts/filters"],
  ["fillrate", "fill-rate/overview"], ["fillrate", "fill-rate/first-pick"],
  ["fitment", "fitment/makes"], ["fitment", "fitment/gaps", { limit: "5" }],
  ["lostsales", "lost-sales/summary"], ["lostsales", "lost-sales/recorded", { limit: "5" }],
  ["lostsales", "lost-sales/estimated", { limit: "5" }], ["lostsales", "lost-sales/range-gaps", { limit: "5" }],
  ["ageing", "ageing/overview"], ["ageing", "ageing/cover", { limit: "5" }], ["ageing", "ageing/eo", { limit: "5" }],
  ["msl", "msl/rules"], ["msl", "msl/below", { limit: "5" }],
  ["transfer", "transfers/list"], ["transfer", "transfers/suggested", { limit: "5" }],
  ["shipments", "shipments/list", { limit: "5" }], ["tracker", "tracker/orders"], ["tracker", "tracker/lead-times"],
  ["pipeline", "pipeline/modes"], ["pipeline", "pipeline/cdc-depot", { limit: "5" }],
  ["pipeline", "pipeline/buffer", { limit: "5" }], ["pipeline", "pipeline/locations"],
  ["supply", "suppliers/list", { limit: "5" }],
  ["reorder", "reorder/suppliers"], ["reorder", "reorder/sheet", { limit: "5" }],
  ["reorder", "replenishment/review"],
  ["crm", "accounts/list", { limit: "5" }], ["crm", "customers/scorecard", { limit: "5" }],
  ["expected", "expected/customers", { limit: "5" }], ["expected", "expected/parts", { limit: "5" }],
  ["pricing", "prices/list", { limit: "5" }], ["pricing", "prices/matrix"], ["pricing", "prices/deductions"],
  ["budgets", "budgets/list"],
  ["returns", "returns/overview"], ["returns", "returns/cores"],
  ["opportunity", "opportunities/summary"], ["opportunity", "opportunities/depot-excess", { limit: "5" }],
  ["trends", "trends/explore"], ["trends", "trends/gallery"], ["trends", "compare"], ["trends", "sales/summary"],
  ["map", "map/points"],
  ["boardroom", "insights/board"],
  ["owner", "owner/board"],
  ["skus", "skus/lists"], ["skus", "skus/track", { parts: "FL-01001" }],
  ["hr", "hr/trends"],
  ["priority", "priority/lists"], ["priority", "priority/list", { list: "reorder_now", limit: "5" }],
  ["tasks", "tasks/list", { limit: "5" }], ["tasks", "tasks/recurring"],
  ["kpi", "kpi/mine"], ["kpi", "kpi/overview"],
  ["quality", "quality/score"], ["quality", "quality/checks"], ["quality", "quality/gaps"], ["quality", "quality/coverage"],
  ["datacentre", "data/feeds"], ["datacentre", "data/unmatched"], ["datacentre", "data/history"], ["datacentre", "data/erp"],
  ["locations", "locations/list"],
  ["config", "settings", { group: "stock" }], ["config", "settings/history"], ["config", "branding"],
  ["admin", "admin/status"], /* admin/errors needs platform.admin (C14) */ ["admin", "admin/ai-usage"],
  ["audit", "audit/log", { limit: "5" }], ["audit", "audit/locked"], ["audit", "audit/health"],
  ["account", "account/me"],
  ["connectors", "connectors/list"], ["connectors", "connectors/one", { key: "erp" }],
  ["assistant", "assistant/starters"], ["assistant", "insights", { page: "/dashboard" }],
  ["platform", "keys/list"], ["platform", "agent/manifest"], ["platform", "platform/routes"],
  ["exporter", "export/datasets"],
  ["glossary", "glossary"],
  ["notifications", "notifications"],
  ["supersession", "supersession/loops"],
];

test("1. happy path: every read route answers for the owner", async () => {
  const failures: string[] = [];
  for (const [mod, path, query] of READS) {
    const r = await call(OWNER, "GET", path, query ?? {});
    if (r.status !== 200) failures.push(`${mod} ${path} -> ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  }
  assert.deepEqual(failures, [], `routes that did not answer:\n  ${failures.join("\n  ")}`);
});

/* ======================================================= permission denial */

test("2. permission denial: a role without the permission is refused", async () => {
  const cases: Array<[string, string, string]> = [
    [HR, "reorder/sheet", "replenishment.view"],
    [HR, "customers/scorecard", "sales.view"],
    [HR, "settings", "settings.manage"],
    [HR, "audit/log", "audit.view"],
    [HR, "rbac/people", "users.manage"],
    [HR, "stock/overview", "stock.view"],
    [HR, "ageing/overview", "cost.view"],
    [HR, "assistant/starters", "ai.use"],
  ];
  const failures: string[] = [];
  for (const [who, path, perm] of cases) {
    const r = await call(who, "GET", path);
    if (r.status !== 403) failures.push(`${who} ${path} (needs ${perm}) -> ${r.status}, expected 403`);
  }
  assert.deepEqual(failures, [], failures.join("\n  "));
});

test("2b. a write is refused for a role without the permission", async () => {
  const r = await call(HR, "POST", "lost-sales", {}, { partNo: "FL-01001", qty: 1, reason: "no_stock", branch: "RDS-01" });
  assert.equal(r.status, 403);
  const r2 = await call(HR, "POST", "reorder/approve", {}, { lines: [{ partNo: "X", location: "BR01", qty: 1 }] });
  assert.equal(r2.status, 403);
});

/* ============================================================ scope leak */

test("3. scope leak: a scope-limited account receives no out-of-scope row", async () => {
  const ctx = await getCtx();
  const scoped = await as(ACCOUNTS_2CO);
  /* This account is limited by company, not by location, so its locations
     are whatever those companies own — which is the point of the test. */
  const companies = scoped.scope.companies ?? [];
  assert.ok(companies.length > 0, "the fixture should hold an account limited to some companies");
  const allowedRows = await ctx.store.query<{ code: string }>(
    `SELECT code FROM locations WHERE company_code IN (${companies.map(() => "?").join(",")})`,
    companies,
  );
  const allowed = new Set(allowedRows.map((r) => r.code));
  assert.ok(allowed.size > 0, "those companies should own some locations");

  const everyLocation = (await ctx.store.query<{ code: string }>("SELECT code FROM locations")).map((r) => r.code);
  const forbidden = new Set(everyLocation.filter((c) => !allowed.has(c)));

  const paths: Array<[string, Record<string, string>]> = [
    ["stock/search", { limit: "500" }],
    ["stock/overview", {}],
    ["fill-rate/overview", {}],
    ["lost-sales/recorded", { limit: "500" }],
    ["lost-sales/summary", {}],
    ["ageing/cover", { limit: "500" }],
    ["ageing/eo", { limit: "500" }],
    ["msl/below", { limit: "500" }],
    ["priority/list", { list: "branch_stockout", limit: "500" }],
    ["priority/list", { list: "lost_sales", limit: "500" }],
    ["map/points", {}],
    ["pipeline/buffer", { limit: "500" }],
    ["today", {}],
    ["today/panels", {}],
  ];

  const failures: string[] = [];
  for (const [path, query] of paths) {
    const r = await call(ACCOUNTS_2CO, "GET", path, query);
    if (r.status !== 200) continue;
    const raw = JSON.stringify(r.body);
    /* every location code appearing as a value in the payload */
    const seen = new Set((raw.match(/"[A-Z]{3}-(?:01|BR)"/g) ?? []).map((s) => s.replaceAll('"', "")));
    const leaked = [...seen].filter((c) => forbidden.has(c));
    if (leaked.length) failures.push(`${path} leaked ${leaked.join(", ")}`);
  }
  assert.deepEqual(failures, [], `out-of-scope rows reached a scoped account:\n  ${failures.join("\n  ")}`);

  /* A transfer names two locations by nature, so it gets its own rule:
     every row must TOUCH the person's scope, and carry no figure from
     outside it. */
  const t = await call(ACCOUNTS_2CO, "GET", "transfers/list", { limit: "500" });
  const transfers = (t.body as { rows: Array<{ fromCode: string; toCode: string }> }).rows;
  for (const row of transfers) {
    assert.ok(
      allowed.has(row.fromCode) || allowed.has(row.toCode),
      `transfer ${row.fromCode} -> ${row.toCode} touches neither of this person's companies`,
    );
  }
});

test("3b. a scoped account cannot read a location belonging to another company", async () => {
  /* accounts2 keeps Road Stars and Mazaya, so Al Amoudi is somebody else's */
  const r = await call(ACCOUNTS_2CO, "GET", "stock/branch", { branch: "ALA-01" });
  assert.equal(r.status, 403, "another company's shop should be refused, not filtered to empty");
  const ok = await call(ACCOUNTS_2CO, "GET", "stock/branch", { branch: "RDS-01" });
  assert.equal(ok.status, 200);
});

test("3c. an account limited to one company sees only that company", async () => {
  const r = await call(OPS_1CO, "GET", "stock/search", { limit: "500" });
  assert.equal(r.status, 200);
  const rows = (r.body as { rows: Array<{ locationCode: string }> }).rows;
  const seen = [...new Set(rows.map((x) => x.locationCode))].sort();
  /* ops2 holds Al Amoudi only. Asserted as a property rather than a fixed
     list, so opening another Amoudi shop does not look like a scope leak. */
  assert.ok(seen.length > 0, "the scoped account saw nothing at all");
  const strays = seen.filter((c) => !c.startsWith("ALA"));
  assert.deepEqual(strays, [], `saw locations outside Al Amoudi: ${strays.join(", ")}`);
});

/* ======================================================= cost redaction */

test("4. cost redaction: the payload itself carries no cost for a role without cost.view", async () => {
  const paths: Array<[string, Record<string, string>]> = [
    ["stock/overview", {}],
    ["parts/list", { limit: "20" }],
    ["parts/one", { partNo: "" }],
    ["ageing/overview", {}],
    ["ageing/eo", { limit: "20" }],
    ["reorder/sheet", { limit: "20" }],
    ["prices/list", { limit: "20" }],
    ["today", {}],
    ["shipments/list", { limit: "10" }],
  ];
  const ctx = await getCtx();
  const firstPart = await ctx.store.one<{ part_no: string }>("SELECT part_no FROM parts LIMIT 1");

  const failures: string[] = [];
  /* HR is the only role in this group without cost.view. */
  for (const who of [HR]) {
    for (const [path, query] of paths) {
      const q = path === "parts/one" ? { partNo: firstPart!.part_no } : query;
      const r = await call(who, "GET", path, q);
      if (r.status !== 200) continue;
      const leaked = costKeysIn(r.body);
      if (leaked.length) failures.push(`${who} ${path} leaked ${leaked.slice(0, 4).join(", ")}`);
    }
  }
  assert.deepEqual(failures, [], `cost fields reached a role without cost.view:\n  ${failures.join("\n  ")}`);
});

test("4b. a role WITH cost.view still receives the cost fields", async () => {
  const r = await call(OWNER, "GET", "stock/overview");
  assert.equal(r.status, 200);
  const body = r.body as { stockValue: number | null };
  assert.ok("stockValue" in body, "the owner should receive stockValue");
  assert.ok(typeof body.stockValue === "number", "and it should be a real figure in the fixture");
});

test("4c. an export is redacted exactly as a page is", async () => {
  /* Accounts hold cost.view, so their export carries cost. */
  const withCost = await call(ACCOUNTS, "GET", "export/csv", { dataset: "parts", limit: "5" });
  assert.equal(withCost.status, 200);
  const head = ((withCost.body as { raw: string }).raw.split("\n")[0] ?? "");
  assert.ok(/(^|,)cost(,|$)/m.test(head), "an accounts export should carry a cost column");

  /* HR holds export but not cost.view, so the same file comes back without
     it — the redaction follows the person, not the route. */
  const noCost = await call(HR, "GET", "export/csv", { dataset: "parts", limit: "5" });
  assert.equal(noCost.status, 200);
  const hrHead = ((noCost.body as { raw: string }).raw.split("\n")[0] ?? "");
  assert.ok(!/(^|,)cost(,|$)/m.test(hrHead), "an HR export must not carry a cost column");
});

/* ============================================================ bad input */

test("5. bad input: a plain message and the right status", async () => {
  const cases: Array<[string, string, string, Record<string, string>, unknown, number]> = [
    [OWNER, "GET", "stock/part", {}, undefined, 400],
    [OWNER, "GET", "stock/part", { partNo: "NOPE-999" }, undefined, 404],
    [OWNER, "GET", "priority/list", { list: "not-a-list" }, undefined, 400],
    [OWNER, "POST", "lost-sales", {}, { qty: 1, reason: "no_stock", branch: "RDS-01" }, 400],
    [OWNER, "POST", "lost-sales", {}, { freeText: "A thing", reason: "no_stock", branch: "RDS-01" }, 400],
    [OWNER, "POST", "lost-sales", {}, { freeText: "A thing", qty: 1, reason: "nonsense", branch: "RDS-01" }, 400],
    [OWNER, "POST", "tasks", {}, {}, 400],
    [OWNER, "PUT", "settings", {}, { values: { "no.such.setting": "1" } }, 400],
    [OWNER, "GET", "export/csv", { dataset: "secrets" }, undefined, 400],
    [OWNER, "GET", "fitment/parts", {}, undefined, 400],
    /* Cost of sales is read, not driven: a target on it would drive nothing
       and print beside help that says neither end of it is the good end. */
    [OWNER, "POST", "kpi/assign", {}, { userId: 1, key: "cost_of_sales", target: 50000 }, 400],
  ];
  const failures: string[] = [];
  for (const [who, method, path, query, body, want] of cases) {
    const r = await call(who, method, path, query, body);
    if (r.status !== want) {
      failures.push(`${method} ${path} -> ${r.status}, expected ${want}`);
      continue;
    }
    const msg = (r.body as { error?: string }).error ?? "";
    if (!/^[A-Z]/.test(msg) || !/[.?]$/.test(msg)) {
      failures.push(`${method} ${path} message is not a plain sentence: "${msg}"`);
    }
    if (/\b(SQL|undefined|null|TypeError|exception)\b/i.test(msg)) {
      failures.push(`${method} ${path} message leaks machinery: "${msg}"`);
    }
  }
  assert.deepEqual(failures, [], failures.join("\n  "));
});

/* ========================================================== idempotency */

test("6. idempotency: a retried create does not make a second record", async () => {
  const ctx = await getCtx();
  const before = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM lost_sales");
  const key = `test-idem-${Date.now()}`;
  const body = { freeText: "Idempotency test part", qty: 2, reason: "not_stocked", branch: "RDS-01" };

  const user = await as(OWNER);
  const one = await handle({ method: "POST", path: "lost-sales", query: {}, body, user, headers: { "idempotency-key": key } });
  const two = await handle({ method: "POST", path: "lost-sales", query: {}, body, user, headers: { "idempotency-key": key } });
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);

  const after = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM lost_sales");
  assert.equal(Number(after?.n ?? 0), Number(before?.n ?? 0) + 1, "the retry must not create a second row");
  assert.deepEqual(two.body, one.body, "the retry returns the first answer");
});

test("6c. a key shown once is not kept in the idempotency record", async () => {
  const ctx = await getCtx();
  const user = await as(OWNER);
  const key = `test-idem-secret-${Date.now()}`;
  const one = await handle({ method: "POST", path: "keys/create", query: {}, body: { name: "idem secret test", scopes: "read" }, user, headers: { "idempotency-key": key } });
  assert.equal(one.status, 200);
  const token = (one.body as { token: string }).token;
  assert.ok(token?.startsWith("pf_live_"), "the caller still gets the key");
  const rows = await ctx.store.query<{ response: string | null }>("SELECT response FROM idempotency WHERE route = 'POST keys/create'");
  assert.ok(rows.length > 0, "the answer was recorded");
  for (const r of rows) assert.ok(!(r.response ?? "").includes(token), "the raw key must not be stored");
});

/**
 * Undoing an import used to say "the figures it brought in no longer count"
 * and leave every code it had queued on the unmatched list, because nothing
 * tied a queued row to its import. Upload the right file afterwards and the
 * same codes queued again: "units not counted" roughly doubled while still
 * reading as one honest total.
 */
test("6d. undoing an import takes its own queued codes off, and only those", async () => {
  const ctx = await getCtx();
  const stamp = Date.now();
  const A = `ZZ-UNDO-${stamp}-A`;
  const B = `ZZ-UNDO-${stamp}-B`;
  /* The same code twice in one file: 6 + 1 units on B, one row on the list. */
  /* A sales file, since an upload now publishes through the same pipeline
     as Wisdom and a kind with no publisher is refused. */
  const line = (partNo: string, qty: string) => ({ partNo, qty, branch: "RDS-01", date: "2026-01-05", value: "10" });
  const rows = [line(A, "4"), line(B, "6"), line(B, "1")];
  const file = { kind: "sales", filename: `undo-${stamp}.csv`, rows, dateFormat: "YYYY-MM-DD", apply: true };

  const queued = async () => {
    const r = await ctx.store.one<{ n: number; units: number | null }>(
      "SELECT COUNT(*) AS n, SUM(units) AS units FROM unmatched_items WHERE matched_part IS NULL");
    return { n: Number(r?.n ?? 0), units: Number(r?.units ?? 0) };
  };
  const base = await queued();

  const first = await call(OWNER, "POST", "data/import", {}, file);
  const firstId = (first.body as { importId: number }).importId;
  const afterUpload = await queued();
  assert.equal(afterUpload.n, base.n + 2, "two codes, not three — one row per code per import");
  assert.equal(afterUpload.units, base.units + 11, "and B carries both its rows' units");

  const undo = await call(OWNER, "PUT", "data/history", {}, { id: firstId, action: "undo" });
  assert.equal(undo.status, 200);
  const u1 = undo.body as { unmatchedRemoved: number; unmatchedUnitsRemoved: number | null; message: string };
  assert.equal(u1.unmatchedRemoved, 2);
  assert.equal(u1.unmatchedUnitsRemoved, 11);
  assert.deepEqual(await queued(), base, "the queue is back where it started");
  assert.match(u1.message, /taken off/, "and the message says what actually happened");

  /* The whole point: the right file, uploaded after the wrong one was undone,
     must leave the same total rather than twice it. */
  const second = await call(OWNER, "POST", "data/import", {}, file);
  const secondId = (second.body as { importId: number }).importId;
  assert.deepEqual(await queued(), afterUpload, "a re-upload must not count the same codes twice");

  /* A row somebody has already matched by hand is their work, not the
     import's, so the undo leaves it and says so. */
  const part = await ctx.store.one<{ part_no: string }>("SELECT part_no FROM parts LIMIT 1");
  const row = await ctx.store.one<{ id: number }>(
    "SELECT id FROM unmatched_items WHERE import_id = ? AND external_code = ?", [secondId, A]);
  await call(OWNER, "POST", "data/unmatched", {}, { ids: [row!.id], partNo: part!.part_no });

  const u2 = (await call(OWNER, "PUT", "data/history", {}, { id: secondId, action: "undo" })).body as
    { unmatchedRemoved: number; unmatchedKept: number; message: string };
  assert.equal(u2.unmatchedRemoved, 1);
  assert.equal(u2.unmatchedKept, 1);
  assert.match(u2.message, /by hand/, "the message says the matched code was kept");
  assert.deepEqual(await queued(), base, "nothing else on the list was touched");
  const kept = await ctx.store.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM unmatched_items WHERE import_id = ?", [secondId]);
  assert.equal(Number(kept?.n ?? 0), 1, "the matched row survives its import being undone");

  await ctx.store.run("DELETE FROM unmatched_items WHERE external_code IN (?, ?)", [A, B]);
  await ctx.store.run("DELETE FROM imports WHERE id IN (?, ?)", [firstId, secondId]);
});

test("6b. approving the same reorder line twice is impossible", async () => {
  const ctx = await getCtx();
  const line = await ctx.store.one<{ part_no: string; location_code: string; suggested_qty: number }>(
    "SELECT part_no, location_code, suggested_qty FROM plan_lines WHERE suggested_qty > 0 LIMIT 1");
  if (!line) return;
  await ctx.store.run("DELETE FROM approvals WHERE kind = 'reorder' AND ref = ?", [`${line.part_no}|${line.location_code}`]);
  const lines = [{ partNo: line.part_no, location: line.location_code, qty: Number(line.suggested_qty) }];
  const one = await call(OWNER, "POST", "reorder/approve", {}, { lines });
  assert.equal((one.body as { approved: number }).approved, 1);
  const two = await call(OWNER, "POST", "reorder/approve", {}, { lines });
  assert.equal((two.body as { approved: number }).approved, 0, "a second approval must be refused");
});

test("6c. a quantity that differs from the plan asks for a reason", async () => {
  const ctx = await getCtx();
  const line = await ctx.store.one<{ part_no: string; location_code: string; suggested_qty: number }>(
    "SELECT part_no, location_code, suggested_qty FROM plan_lines WHERE suggested_qty > 0 LIMIT 1 OFFSET 3");
  if (!line) return;
  await ctx.store.run("DELETE FROM approvals WHERE kind = 'reorder' AND ref = ?", [`${line.part_no}|${line.location_code}`]);
  const r = await call(OWNER, "POST", "reorder/approve", {}, {
    lines: [{ partNo: line.part_no, location: line.location_code, qty: Number(line.suggested_qty) + 50 }],
  });
  const results = (r.body as { results: Array<{ ok: boolean; message?: string }> }).results;
  assert.equal(results[0].ok, false);
  assert.match(results[0].message ?? "", /reason/i);
});

/* ================================================== every write is audited */

test("7. every write is audited with who, their role and the target", async () => {
  const ctx = await getCtx();
  const before = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit");
  await call(OWNER, "POST", "lost-sales", {}, { freeText: "Audit test", qty: 1, reason: "price", branch: "RDS-01" });
  const row = await ctx.store.one<{ action: string; user_name: string; role: string }>(
    "SELECT action, user_name, role FROM audit ORDER BY id DESC LIMIT 1");
  const after = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit");
  assert.ok(Number(after?.n ?? 0) > Number(before?.n ?? 0), "the write should have added an audit row");
  assert.match(row!.action, /^lostsales\./);
  assert.equal(row!.user_name, "Group Owner");
  assert.equal(row!.role, "owner");
});

test("7b. a refused write is audited as refused", async () => {
  const ctx = await getCtx();
  await call(HR, "POST", "lost-sales", {}, { freeText: "Refused", qty: 1, reason: "price", branch: "RDS-01" });
  const row = await ctx.store.one<{ outcome: string; role: string }>(
    "SELECT outcome, role FROM audit ORDER BY id DESC LIMIT 1");
  assert.equal(row!.outcome, "refused");
  assert.equal(row!.role, "hr");
});

/* ============================== unknown is null, never a silently-made zero */

test("8. a figure that cannot be worked out comes back null with a reason", async () => {
  const r = await call(OWNER, "GET", "lost-sales/estimated", { limit: "5" });
  const body = r.body as { method: string; cannotMeasureNote: string | null; unmeasurable: number };
  assert.match(body.method, /Cannot be measured/, "the method must state the refusal, not a zero");

  const fp = await call(OWNER, "GET", "fill-rate/first-pick");
  const rows = (fp.body as { rows: Array<{ rate: number | null; reason: string | null }> }).rows;
  for (const row of rows) {
    if (row.rate === null) assert.ok(row.reason, "a null rate must carry a plain reason");
  }

  /* the untracked depot must read unknown, never zero */
  const ctx = await getCtx();
  const untracked = await ctx.store.one<{ code: string }>(
    "SELECT code FROM locations WHERE tracked_balance = 0 LIMIT 1");
  if (untracked) {
    const s = await call(OWNER, "GET", "stock/search", { location: untracked.code, limit: "20" });
    const stockRows = (s.body as { rows: Array<{ onHand: number | null; tracked: boolean }> }).rows;
    for (const row of stockRows) {
      assert.equal(row.onHand, null, "an untracked location must read null, never 0");
      assert.equal(row.tracked, false);
    }
  }
});

test("9. the engine answers the same whether or not Next.js is present", async () => {
  /* This file itself imports nothing from app/ or components/, so passing
     at all is the proof. Assert the module registry loaded standalone. */
  const { loadModules } = await import("./ctx.ts");
  const ctx = await getCtx();
  const mods = await loadModules(ctx);
  assert.ok(Object.keys(mods).length >= 35, `expected the full module set, got ${Object.keys(mods).length}`);
});

/* A save has to look like a save. Settings are cached because one request
   reads them many times, but on a serverless host there are many processes:
   if that cache outlives the request, an instance that was warm before the
   save keeps serving the old value, and the user sees their change revert.
   Measured on the deployed site before the fix: 13 of 24 reads immediately
   after a successful save came back with the old value.

   This writes straight to the table, behind the store's back, exactly as
   another instance would. The next request must see it. */
test("10. a setting saved elsewhere is visible on the very next request", async () => {
  const ctx = await getCtx();
  const KEY = "email.senderName";

  const before = await call("owner@essaygroup.ae", "GET", "settings", { group: "email" });
  const read = (r: typeof before) =>
    ((r.body as { rows: Array<{ key: string; value: string }> }).rows.find((x) => x.key === KEY))?.value;
  const original = read(before);

  const marker = `set-by-another-instance-${Date.now()}`;
  await ctx.store.run(
    `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [KEY, marker, Date.now(), null],
  );

  const after = await call("owner@essaygroup.ae", "GET", "settings", { group: "email" });
  assert.equal(read(after), marker,
    "the gateway served a cached setting that another instance had already changed");

  /* put it back the way it was */
  await ctx.store.run("UPDATE settings SET value = ? WHERE key = ?", [original ?? null, KEY]);
});

/* ====================================================== the group's audit */

test("11. an audit row says who, their role, which company, and the outcome", async () => {
  const ctx = await getCtx();
  const before = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit");

  /* A write made while looking at one company must be recorded against that
     company. In a group, "who changed what" is half an answer without it. */
  const ok = await call(OWNER, "POST", "lost-sales", { company: "MZY" }, {
    partNo: null, freeText: "A part somebody asked for", qty: 1,
    reason: "no_stock", branch: "MZY-01",
  });
  assert.ok(ok.status === 200 || ok.status === 201, `expected the write to succeed, got ${ok.status}`);

  const row = await ctx.store.one<{
    user_name: string; role: string; company_code: string | null; action: string; outcome: string;
  }>("SELECT user_name, role, company_code, action, outcome FROM audit ORDER BY id DESC LIMIT 1");

  assert.equal(row?.user_name, "Group Owner");
  assert.equal(row?.role, "owner");
  assert.equal(row?.company_code, "MZY", "the audit row should name the company the person was working in");
  assert.equal(row?.outcome, "ok");

  /* A refusal is recorded too, or the log only proves what succeeded. */
  const refused = await call(HR, "POST", "lost-sales", { company: "RDS" }, {
    freeText: "Nope", qty: 1, reason: "no_stock", branch: "RDS-01",
  });
  assert.equal(refused.status, 403);

  const refusedRow = await ctx.store.one<{ outcome: string; role: string; company_code: string | null }>(
    "SELECT outcome, role, company_code FROM audit ORDER BY id DESC LIMIT 1");
  assert.equal(refusedRow?.outcome, "refused", "a refused write must still be audited");
  assert.equal(refusedRow?.role, "hr");
  assert.equal(refusedRow?.company_code, "RDS");

  const after = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit");
  assert.ok(Number(after?.n) >= Number(before?.n) + 2, "both the write and the refusal should be logged");
});

/* =============================================== 12. keys and the agent  */

const DEVELOPER = "developer@sm-stratagem.com";

test("12. a key carries its owner's access and nothing more", async () => {
  const ctx = await getCtx();
  const { sessionFromApiKey } = await import("./session.ts");

  /* HR has no stock access, so an HR key must not open a stock route. */
  const made = await call(HR, "POST", "keys/create", {}, { name: "test key", scopes: "read" });
  assert.equal(made.status, 403, "HR may not make keys: agent.connect is the owner's");

  const owned = await call(OWNER, "POST", "keys/create", {}, { name: "engine test key", scopes: "read" });
  assert.equal(owned.status, 200);
  const token = (owned.body as { token: string }).token;
  assert.ok(token.startsWith("pf_live_"), "a key should be recognisable on sight");

  /* The key resolves to the owner, with `via` naming it, so every audit
     line says a key did this rather than a person at a keyboard. */
  const resolved = await sessionFromApiKey(ctx, token);
  assert.ok(resolved, "a fresh key should resolve");
  assert.equal(resolved!.user.email, OWNER);
  assert.match(resolved!.user.via ?? "", /engine test key/);
  assert.equal(resolved!.scopes, "read");

  /* The hash is what is stored: the key itself is nowhere in the row. */
  const row = await ctx.store.one<{ token_hash: string }>(
    "SELECT token_hash FROM api_keys WHERE id = ?", [(await ctx.store.one<{ id: number }>(
      "SELECT id FROM api_keys ORDER BY id DESC LIMIT 1"))!.id]);
  assert.notEqual(row?.token_hash, token, "a key must never be stored as it was handed out");

  /* A read through the key answers exactly as the owner's own session does. */
  const viaKey = await handle({
    method: "GET", path: "stock/overview", query: {}, body: null,
    user: resolved!.user, headers: {},
  });
  assert.equal(viaKey.status, 200);

  /* Revoked means revoked, at once. */
  const id = (await ctx.store.one<{ id: number }>("SELECT id FROM api_keys ORDER BY id DESC LIMIT 1"))!.id;
  const gone = await call(OWNER, "POST", "keys/revoke", {}, { id });
  assert.equal(gone.status, 200);
  assert.equal(await sessionFromApiKey(ctx, token), null, "a revoked key must stop resolving");
});

test("12b. a bad key resolves to nobody rather than to anybody", async () => {
  const ctx = await getCtx();
  const { sessionFromApiKey } = await import("./session.ts");
  assert.equal(await sessionFromApiKey(ctx, null), null);
  assert.equal(await sessionFromApiKey(ctx, ""), null);
  assert.equal(await sessionFromApiKey(ctx, "not-a-key"), null);
  assert.equal(await sessionFromApiKey(ctx, "pf_live_invented"), null);
});

test("12d. a key is held to a number of requests a minute, each key on its own", async () => {
  const { keyRateLimited, KEY_PER_MINUTE } = await import("./session.ts");
  const t0 = 1_000_000;
  for (let i = 0; i < KEY_PER_MINUTE; i++) assert.equal(keyRateLimited(-1, t0 + i), 0);
  assert.equal(keyRateLimited(-1, t0 + 1_000), 59, "one too many waits out the minute");
  assert.equal(keyRateLimited(-2, t0 + 1_000), 0, "another key is not held up");
  assert.equal(keyRateLimited(-1, t0 + 60_000), 0, "a new minute starts afresh");
});

test("12c. the developer console is the developer's, not the owner's", async () => {
  const forOwner = await call(OWNER, "GET", "platform/overview");
  assert.equal(forOwner.status, 403, "the owner runs the business, not the platform");

  const forDev = await call(DEVELOPER, "GET", "platform/overview");
  assert.equal(forDev.status, 200);
  const body = forDev.body as { secrets: Array<{ name: string; set: boolean }>; engine: { dialect: string } };
  assert.ok(body.engine.dialect, "the console should name the database it is talking to");
  /* Present-or-absent, never the value itself. */
  for (const s of body.secrets) {
    assert.equal(typeof s.set, "boolean");
    assert.equal(Object.prototype.hasOwnProperty.call(s, "value"), false,
      "a secret's value must never leave the server");
  }
});

test("12g. the daily salesman sheet credits each sale to the shop it was rung up in", async () => {
  const ctx = await getCtx();
  const day = "2025-03-04";
  await ctx.store.run(
    "INSERT INTO employees (code, name, company_code, location_code, role, is_salesman, status, monthly_target) VALUES ('SM-TWO', 'Two Shops', 'RDS', 'RDS-01', 'salesman', 1, 'active', 90000) ON CONFLICT (code) DO NOTHING");
  const sell = (loc: string, value: number) => ctx.store.run(
    "INSERT INTO movements (date, month, part_no, location_code, kind, qty, value, salesman_code, ref) VALUES (?, ?, 'SM-PART', ?, 'sale', -1, ?, 'SM-TWO', ?)",
    [day, day.slice(0, 7), loc, value, `INV-${loc}-${value}`]);
  await sell("RDS-01", 300);
  await sell("RDS-BR", 200);
  await sell("RDS-BR", 50);

  const r = await call(OWNER, "GET", "salesmen/daily", { date: day });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const body = r.body as { rows: Array<{ code: string; locationCode: string; value: number; monthlyTarget: number | null }>; totals: { people: number } };
  const mine = body.rows.filter((x) => x.code === "SM-TWO").sort((a, b) => a.locationCode.localeCompare(b.locationCode));
  assert.deepEqual(mine.map((x) => [x.locationCode, x.value]), [["RDS-01", 300], ["RDS-BR", 250]], "one row per shop, each with its own sales");
  assert.deepEqual(mine.map((x) => x.monthlyTarget), [90000, null], "the monthly target shows once, on the home shop");
  assert.equal(body.totals.people, new Set(body.rows.map((x) => x.code)).size, "a person in two shops is one salesman");
});

test("12f. a backup holds every table but the sign-in secrets, only a signed-in administrator takes it, and it restores", async () => {
  const { buildCtx } = await import("./ctx.ts");
  const { restoreBackup, NOT_BACKED_UP } = await import("./backup.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const ctx = await getCtx();

  assert.equal((await call(OWNER, "GET", "maintenance/backup")).status, 403, "the owner is not the platform administrator");
  const asKey = { ...(await as(DEVELOPER)), via: 'key "agent"' };
  assert.equal((await handle({ method: "GET", path: "maintenance/backup", query: {}, body: null, user: asKey, headers: {} })).status, 403, "never through a key");

  const r = await call(DEVELOPER, "GET", "maintenance/backup");
  assert.equal(r.status, 200);
  const copy = JSON.parse((r.body as { raw: string }).raw) as { tables: Record<string, unknown[]> };
  for (const t of NOT_BACKED_UP) assert.ok(!(t in copy.tables), `${t} is not in a backup`);
  for (const t of ["users", "parts", "customers", "movements", "settings", "audit"]) assert.ok(t in copy.tables, `${t} is`);
  assert.ok((await ctx.store.one("SELECT 1 AS x FROM job_marks WHERE key = 'backup.taken'")), "the copy is recorded for the reminder");

  const fresh = await buildCtx({ file: join(mkdtempSync(join(tmpdir(), "restore-")), "db.sqlite"), fresh: true });
  const counts = await restoreBackup(fresh.store, copy);
  for (const t of ["users", "parts", "movements", "audit"]) {
    const live = Number((await ctx.store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))?.n);
    const back = Number((await fresh.store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))?.n);
    assert.equal(back, counts[t], t);
    assert.ok(live >= back && back > 0, `${t}: ${back} restored of ${live}`);
  }
  await assert.rejects(restoreBackup(fresh.store, copy), /already has sign-ins/, "a database people can sign in to is refused");
  await assert.rejects(restoreBackup(fresh.store, { format: "something else" }), /not a backup this product made/);
  /* a new row after a restore takes the next id, not one already used */
  const maxPart = Number((await fresh.store.one<{ n: number }>("SELECT MAX(id) AS n FROM tasks"))?.n ?? 0);
  const made = await fresh.store.run("INSERT INTO tasks (title, created_at) VALUES ('after restore', ?)", [Date.now()]);
  assert.ok(Number(made.lastId) > maxPart);
  await fresh.store.close();
});

test("12e. the search box finds only what each person's own pages would show", async () => {
  const ctx = await getCtx();
  const cust = (await ctx.store.one<{ name: string; code: string }>("SELECT name, code FROM customers ORDER BY code LIMIT 1"))!;
  const part = (await ctx.store.one<{ part_no: string }>("SELECT part_no FROM parts ORDER BY part_no LIMIT 1"))!;
  const kinds = async (who: string, q: string) => {
    const r = await call(who, "GET", "search", { q });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body as { groups: Array<{ key: string; hits: Array<{ href: string }> }> }).groups;
  };
  const owner = await kinds(OWNER, cust.code);
  const c = owner.find((g) => g.key === "customers");
  assert.ok(c?.hits.some((h) => h.href === `/dashboard/customers/${encodeURIComponent(cust.code)}`), "the owner finds the customer");
  assert.ok((await kinds(OWNER, part.part_no)).some((g) => g.key === "parts"), "and the part");
  const hr = await kinds(HR, cust.code);
  assert.ok(!hr.some((g) => g.key === "customers" || g.key === "parts"), "HR has no sales or stock pages, so finds neither");
  assert.deepEqual(await kinds(OWNER, "x"), [], "one letter searches nothing");
  assert.equal((await call(OWNER, "GET", "search", { q: "x".repeat(81) })).status, 400);
});

test("12d. the developer sees every figure the owner sees", async () => {
  const dev = await as(DEVELOPER);
  const owner = await as(OWNER);
  for (const p of owner.permissions) {
    assert.ok(dev.permissions.includes(p), `the developer should also hold ${p}`);
  }
  assert.equal(dev.scope.companies, null, "the developer is not limited to a company");
});

/* ===================================================== the company boundary
 *
 * The one that bit us: ops2 is held to Al Amoudi, and five reads handed them
 * Road Stars', Mazaya's and MARS's records — inbound shipments with
 * the supplier and freight on them, the order tracker, the customer list, and
 * a whole-database export. Each was a query that simply forgot the clause its
 * neighbours all had, so nothing failed loudly. This sweeps every read.
 */

/** Keys whose value is prose. "Check why RDS-BR has not reported" is a
 *  sentence somebody typed, not a record of another company's stock. */
const PROSE_KEYS = new Set([
  "title", "note", "notes", "description", "reason", "message", "detail", "details",
  "label", "name", "summary", "body", "text", "help", "attribution", "sentence",
  "likelyCause", "sourceLabel", "headline", "caption", "hint", "error", "query",
]);

function foreignCodesIn(value: unknown, foreign: Map<string, string>, key = "", found = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    if (!PROSE_KEYS.has(key) && foreign.has(value)) found.add(`${value} (${foreign.get(value)})`);
    return found;
  }
  if (Array.isArray(value)) {
    for (const v of value) foreignCodesIn(v, foreign, key, found);
    return found;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      foreignCodesIn(v, foreign, k, found);
    }
  }
  return found;
}

/** Reads where another company's code belongs in the record. Add to this
 *  list only with the reason, and only when a person held to one company is
 *  entitled to see that code. */
const COUNTERPARTY_READS: Record<string, string> = {
  "transfers/list": "a transfer has two ends; the other end is the record",
  "transfers/suggested": "the same, for a move not made yet",
};

test("13. a read never names a location outside the reader's companies", async () => {
  const ctx = await getCtx();
  const locs = await ctx.store.query<{ code: string; company_code: string }>(
    "SELECT code, company_code FROM locations");
  const scoped = await as(OPS_1CO);
  const own = new Set(scoped.scope.companies ?? []);
  assert.ok(own.size > 0, "ops2 must be held to at least one company for this to prove anything");
  const foreign = new Map(
    locs.filter((l) => !own.has(l.company_code)).map((l) => [l.code, l.company_code] as const));
  assert.ok(foreign.size > 0, "the fixture must hold a company ops2 cannot see");

  const routes = await call(OWNER, "GET", "platform/routes");
  const list = (routes.body as { rows: Array<{ method: string; path: string }> }).rows
    .filter((r) => r.method === "GET" && !r.path.includes(":"));
  assert.ok(list.length > 50, "the sweep should cover every read, not a handful");

  const leaks: string[] = [];
  for (const r of list) {
    const res = await call(OPS_1CO, "GET", r.path);
    if (res.status !== 200) continue;                    /* refused: correct */
    if (COUNTERPARTY_READS[r.path]) continue;
    const hits = foreignCodesIn(res.body, foreign);
    if (hits.size) leaks.push(`${r.path} → ${[...hits].sort().join(", ")}`);
  }
  assert.deepEqual(leaks, [], `these reads cross the company boundary:\n  ${leaks.join("\n  ")}`);
});

test("13b. a figure is counted over the reader's companies, not the group's", async (t) => {
  if (!(await realAmoudiLoaded())) return t.skip(SKIP);
  /* A total carries no location code, so test 13 cannot see it. This is the
     shape the dashboard had: the same twelve months of units for everybody,
     printed under one company's name. */
  const mine = await call(OPS_1CO, "GET", "today/panels", { panel: "received" });
  const group = await call(OWNER, "GET", "today/panels", { panel: "received" });
  assert.equal(mine.status, 200);
  const rows = (b: unknown) => (b as { receivedVsSold: Array<{ sold: number }> }).receivedVsSold;
  assert.ok(rows(mine.body).length > 0, "there should be months to compare");
  assert.notDeepEqual(rows(mine.body), rows(group.body),
    "one company's received-against-sold must not be the whole group's");

  /* And the freshness strip: it said 'up to date' off a sister company's
     feed while this company had not reported for six weeks. */
  const strip = await call(OPS_1CO, "GET", "today/freshness");
  const groupStrip = await call(OWNER, "GET", "today/freshness");
  const erp = (b: unknown) => (b as { rows: Array<{ key: string; asOf: string | null }> })
    .rows.find((x) => x.key === "erp")?.asOf;
  assert.notEqual(erp(strip.body), erp(groupStrip.body),
    "a company's ERP date must be its own, not the latest anywhere in the group");
});

/* Test 13's sweep calls every GET with no query, so `parts/one` answers it
   with "Choose a part first." and is never actually read. The part page is a
   read of movements, stock, demand, returns and inbound orders all at once;
   every one of them shipped unscoped. */
test("13c. one part's page is counted over the reader's companies, not the group's", async () => {
  const ctx = await getCtx();
  const locs = await ctx.store.query<{ code: string; company_code: string }>(
    "SELECT code, company_code FROM locations");
  const own = new Set((await as(OPS_1CO)).scope.companies ?? []);
  assert.ok(own.size > 0, "ops2 must be held to at least one company for this to prove anything");
  const foreign = new Map(
    locs.filter((l) => !own.has(l.company_code)).map((l) => [l.code, l.company_code] as const));
  assert.ok(foreign.size > 0, "the fixture must hold a company ops2 cannot see");

  /* A part the other company both stocks and has on order: the sharpest
     case there is, and the one that catches an unscoped order list. */
  const codes = [...foreign.keys()];
  const ph = codes.map(() => "?").join(",");
  const subject = await ctx.store.one<{ part_no: string }>(
    `SELECT sl.part_no FROM shipment_lines sl JOIN shipments s ON s.ref = sl.shipment_ref
      WHERE s.destination IN (${ph})
        AND EXISTS (SELECT 1 FROM stock_lines k WHERE k.part_no = sl.part_no AND k.location_code IN (${ph}))
      GROUP BY sl.part_no ORDER BY COUNT(*) DESC, sl.part_no`, [...codes, ...codes]);
  assert.ok(subject, "the fixture must hold a part the other company stocks and has on order");
  const partNo = subject!.part_no;

  const mine = await call(OPS_1CO, "GET", "parts/one", { partNo });
  assert.equal(mine.status, 200, "ops2 may read the catalogue");
  const hits = foreignCodesIn(mine.body, foreign);
  assert.deepEqual([...hits], [], `the part page names locations ops2 may not see: ${[...hits].join(", ")}`);

  /* An inbound order carries its reference, not its destination, so the
     sweep above cannot see it. Look the foreign ones up and insist on their
     absence by name. */
  const foreignRefs = new Set((await ctx.store.query<{ ref: string }>(
    `SELECT DISTINCT s.ref FROM shipments s JOIN shipment_lines sl ON sl.shipment_ref = s.ref
      WHERE sl.part_no = ? AND s.destination IN (${ph})`, [partNo, ...codes])).map((r) => r.ref));
  assert.ok(foreignRefs.size > 0, "the subject part must have an order bound somewhere ops2 cannot see");
  const shownRefs = (mine.body as { orders: Array<{ ref: string }> }).orders.map((o) => o.ref);
  assert.deepEqual(shownRefs.filter((r) => foreignRefs.has(r)), [],
    "the part page lists inbound orders bound for a company ops2 may not see");

  /* And the figures themselves, which carry no location code at all. */
  const group = await call(OWNER, "GET", "parts/one", { partNo });
  const stockOf = (b: unknown) => (b as { stock: unknown[] }).stock.length;
  assert.ok(stockOf(group.body) > stockOf(mine.body),
    `the owner must see more of this part than ops2 does, not the same ${stockOf(group.body)}`);
});

/* The scope tests above catch a location code that should not be on the
   page. They cannot catch a NUMBER that carries no location code: a balance,
   a top-ten list, a date. Six routes shipped that way — the parts list's On
   hand column, the supersession chain, the Stock page's own date, the sales
   summary's top customers, the customer split on Trends, and the customer
   row on Budgets — each one the whole group's figure printed under one
   company's name and beside that company's feed date. */
test("13d. a figure that carries no location code is still the reader's own", async (t) => {
  if (!(await realAmoudiLoaded())) return t.skip(SKIP);
  const ctx = await getCtx();
  const own = [...(((await as(OPS_1CO)).scope.companies) ?? [])];
  assert.ok(own.length > 0, "ops2 must be held to at least one company for this to prove anything");

  /* A part held in quantity, but nowhere ops2 can see. Its balance is the
     sharpest case: ops2 must read nothing, never the group's pile. */
  const subject = await ctx.store.one<{ part_no: string }>(
    `SELECT sl.part_no FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
      GROUP BY sl.part_no
     HAVING SUM(CASE WHEN l.company_code IN (${own.map(() => "?").join(",")}) THEN 1 ELSE 0 END) = 0
        AND SUM(COALESCE(sl.on_hand, 0)) > 0
      ORDER BY SUM(COALESCE(sl.on_hand, 0)) DESC, sl.part_no`, own);
  assert.ok(subject, "the fixture must hold a stocked part ops2 cannot see");
  const partNo = subject!.part_no;

  /* "all": the busiest such part can be a superseded one, which the
     default tab (current parts) would rightly leave out. */
  const list = await call(OPS_1CO, "GET", "parts/list", { q: partNo, limit: "1", tab: "all" });
  assert.equal(list.status, 200);
  const listed = (list.body as { rows: Array<{ partNo: string; stock: number | null }> }).rows[0];
  assert.equal(listed?.partNo, partNo, "the catalogue is the group's, so the part is still listed");
  assert.equal(listed?.stock, null,
    "a part ops2 holds none of must read as nothing on hand, not as the group's balance");

  const chain = await call(OPS_1CO, "GET", "supersession/chain", { partNo });
  assert.equal(chain.status, 200);
  const head = (chain.body as { parts: Array<{ onHand: number | null }> }).parts[0];
  assert.equal(head?.onHand, null, "the supersession chain must count this reader's shelves only");

  /* The Stock page dated itself from the newest balance file anywhere, so a
     company whose feed stopped in October read as up to date this morning. */
  const mineStock = await call(OPS_1CO, "GET", "stock/overview");
  const groupStock = await call(OWNER, "GET", "stock/overview");
  const stockAsOf = (b: unknown) => (b as { asOf: string | null }).asOf;
  assert.notEqual(stockAsOf(mineStock.body), stockAsOf(groupStock.body),
    "the Stock page's date must be this company's feed, not the latest in the group");

  /* Three reads split by customer, every one of them counted group-wide. */
  const keysOf = (b: unknown) => JSON.stringify(b);
  for (const [path, query, pick] of [
    ["sales/summary", {}, (b: unknown) => (b as { byCustomer: Array<{ code: string }> }).byCustomer.map((c) => c.code)],
    ["trends/explore", { by: "customer", metric: "units" }, (b: unknown) => (b as { keys: string[] }).keys],
    ["budgets/list", { dimension: "customer" }, (b: unknown) => (b as { rows: Array<{ key: string }> }).rows.map((r) => r.key)],
  ] as Array<[string, Record<string, string>, (b: unknown) => unknown]>) {
    const mine = await call(OPS_1CO, "GET", path, query);
    const group = await call(OWNER, "GET", path, query);
    assert.equal(mine.status, 200, `${path} should answer ops2`);
    assert.notEqual(keysOf(pick(mine.body)), keysOf(pick(group.body)),
      `${path} split by customer gives ops2 the whole group's customers`);
  }
});

/* ===================================================== the company page
 *
 * companies/one feeds /dashboard/companies/[code] — the richest read in the
 * product, and the one most able to tell a comfortable lie. Al Amoudi's ERP
 * stops on 2026-10-31 while the clock says December, so the months after it
 * must come back null. A zero there reads as "we sold nothing" when it means
 * "nobody sent us anything".
 */
test("14. one company's page refuses a company that is not the reader's", async () => {
  const mine = await call(OPS_1CO, "GET", "companies/one", { code: "ALA" });
  assert.equal(mine.status, 200, "ops2 is held to Al Amoudi and must be able to open it");

  const theirs = await call(OPS_1CO, "GET", "companies/one", { code: "RDS" });
  assert.equal(theirs.status, 403, "a sister company must be refused, not quietly emptied");

  const none = await call(OWNER, "GET", "companies/one");
  assert.equal(none.status, 400, "with no code it should ask for one rather than guess");
});

test("14b. a month the feed never sent is null on the company page, never zero", async (t) => {
  if (!(await realAmoudiLoaded())) return t.skip(SKIP);
  const res = await call(OWNER, "GET", "companies/one", { code: "ALA" });
  assert.equal(res.status, 200);
  const body = res.body as {
    feed: { lastMovementOn: string | null; stale: boolean; reason: string | null; lastReportedMonth: string | null };
    trade: Array<{ month: string; sales: number | null }>;
    locations: Array<{ code: string }>;
  };

  const last = body.feed.lastReportedMonth;
  assert.ok(last, "Al Amoudi's feed carries months, so the last one must be named");
  assert.ok(body.feed.stale, "a feed that stopped in October is not up to date in December");
  assert.ok(body.feed.reason, "a stale feed must say so in words, not only in a flag");

  const after = body.trade.filter((m) => m.month > last!);
  assert.ok(after.length > 0, "the window should reach past the last month the feed holds");
  for (const m of after) {
    assert.equal(m.sales, null, `${m.month} is after the feed stops and must be null, not ${m.sales}`);
  }
  assert.ok(body.locations.length > 0, "the company's own shops belong on its page");
});

test("14c. the company page is counted over that company and no other", async () => {
  const ctx = await getCtx();
  const locs = await ctx.store.query<{ code: string; company_code: string }>(
    "SELECT code, company_code FROM locations");
  const foreign = new Map(
    locs.filter((l) => l.company_code !== "ALA").map((l) => [l.code, l.company_code] as const));

  const res = await call(OPS_1CO, "GET", "companies/one", { code: "ALA" });
  assert.equal(res.status, 200);
  const hits = foreignCodesIn(res.body, foreign);
  assert.deepEqual([...hits], [], "another company's shop must never appear on Al Amoudi's page");

  /* And the figures themselves: Al Amoudi's stock is its own, not the group's. */
  const group = await call(OWNER, "GET", "companies/one", { code: "RDS" });
  const units = (b: unknown) => (b as { stock: { units: number | null } }).stock.units;
  assert.notEqual(units(res.body), units(group.body),
    "two companies must not report the same stock");
});

test("14d. the company page redacts cost for a reader without cost.view", async () => {
  /* HR no longer holds the overview at all: the company page is the
     company's trading, and HR's home is People. */
  assert.equal((await call(HR, "GET", "companies/one", { code: "ALA" })).status, 403);
  /* A reader with the overview and nothing else — no sales, no cost — still
     opens it, redacted. Built from HR's sign-in with the overview added. */
  const hr = await as(HR);
  const res = await handle({ method: "GET", path: "companies/one", query: { code: "ALA" }, body: undefined,
    user: { ...hr, permissions: [...hr.permissions, "dashboard.view"] }, headers: {} });
  assert.equal(res.status, 200);
  assert.deepEqual(costKeysIn(res.body), [], "HR may see the headcount, never the stock value");
  const body = res.body as { customers: { available: boolean; reason: string } };
  assert.equal(body.customers.available, false, "HR has no sales access, so the customer panel is closed");
  assert.ok(body.customers.reason, "a closed panel says why in plain words");
});

/* Three figures on this page that were true of the SQL and false about the
   business: a subset larger than the set it is drawn from, a limit nobody
   has set reported as a limit nobody has broken, and the division answered
   as though it were a shop. */
test("14e. the company page's own figures hold together", async (t) => {
  if (!(await realAmoudiLoaded())) return t.skip(SKIP);
  const res = await call(OWNER, "GET", "companies/one", { code: "RDS" });
  assert.equal(res.status, 200);
  const b = res.body as {
    availability: { toOrder: number | null; urgent: number | null };
    receivables: { overLimit: number | null; overLimitReason: string | null };
  };
  const { toOrder, urgent } = b.availability;
  assert.ok(toOrder !== null && urgent !== null, "Road Stars has a reorder plan, so both figures exist");
  assert.ok(urgent! <= toOrder!,
    `"of those, critical or high" must be drawn from the lines to order: ${urgent} of ${toOrder}`);

  /* Al Amoudi invoices 23 accounts and not one carries a credit limit. */
  const ala = await call(OWNER, "GET", "companies/one", { code: "ALA" });
  const r = (ala.body as { receivables: { overLimit: number | null; overLimitReason: string | null } }).receivables;
  assert.equal(r.overLimit, null, "nobody can be over a limit that was never set — that is null, not zero");
  assert.ok(r.overLimitReason, "and the page has to say why in words");

  /* The group owns no shop and employs nobody. Answered as a company it came
     back with 0 sites, 0 on the register and the whole division's trade. */
  const group = await call(OWNER, "GET", "companies/one", { code: "ESSAY" });
  assert.equal(group.status, 400, "the group is not a trading company and must say so, not answer as one");
});

/* ================================================== what the write was to
 *
 * The audit row's "To what" was filled from the request's QUERY alone. Nearly
 * every write in this product names its subject in the BODY instead — PUT
 * parts/one carries partNo, PUT suppliers/one carries code, PUT transfers
 * carries ref — so the column came back null for all of them, and the search
 * on the Security page, which looks at the action and the target, matched
 * nothing. The part page's edit modal gave that a user: "who changed the
 * price on this part, and when" meant reading a JSON blob by eye.
 */
test("15. a write that names its subject in the body records it as the target", async () => {
  const ctx = await getCtx();
  /* Both writes save the value the row already holds, so this test audits a
     part and a supplier without changing what either of them says. */
  const part = await ctx.store.one<{ part_no: string; name: string | null }>(
    "SELECT part_no, name FROM parts WHERE status = 'current' ORDER BY part_no LIMIT 1");
  const supplier = await ctx.store.one<{ code: string; terms: string | null }>(
    "SELECT code, terms FROM suppliers ORDER BY code LIMIT 1");
  assert.ok(part && supplier, "the fixture should hold a part and a supplier");

  const lastTarget = async () => (await ctx.store.one<{ action: string; target: string | null }>(
    "SELECT action, target FROM audit ORDER BY id DESC LIMIT 1"))!;

  /* Four modules, four different names for the same idea. */
  const writes: Array<[string, string, unknown, string]> = [
    ["PUT", "parts/one", { partNo: part!.part_no, name: part!.name }, part!.part_no],
    ["PUT", "suppliers/one", { code: supplier!.code, terms: supplier!.terms }, supplier!.code],
    ["POST", "quality/acknowledge", { key: "audit.target.test", remove: true }, "audit.target.test"],
    ["POST", "lost-sales", { partNo: part!.part_no, qty: 1, reason: "no_stock", branch: "RDS-01" }, part!.part_no],
  ];
  for (const [method, path, body, expected] of writes) {
    const res = await call(OWNER, method, path, {}, body);
    assert.equal(res.status, 200, `${method} ${path} should have gone through: ${JSON.stringify(res.body)}`);
    const row = await lastTarget();
    assert.equal(row.target, expected,
      `${method} ${path} should be filed under ${expected}, not ${row.target}`);
  }

  /* A body that names nobody records nothing. "{}" or the whole payload in
     the column would be worse than null: it reads as a subject. */
  const prefs = await call(OWNER, "PUT", "today/prefs", {}, { panel: "cover", hidden: true });
  assert.equal(prefs.status, 200);
  assert.equal((await lastTarget()).target, null,
    "a panel preference is done to no part, supplier or person, so the column stays empty");

  /* The query still wins where it has the answer, as it always did. */
  await call(OWNER, "PUT", "parts/one", { partNo: part!.part_no }, { name: part!.name });
  assert.equal((await lastTarget()).target, part!.part_no);

  /* A refusal is filed under its subject too, or the log proves only what
     succeeded and "who tried to change this part" has no answer. */
  const refused = await call(HR, "PUT", "parts/one", {}, { partNo: part!.part_no, name: part!.name });
  assert.equal(refused.status, 403);
  assert.equal((await lastTarget()).target, part!.part_no);

  /* And the thing the column must never hold. account/* sends a one-time
     two-step code as `code` and the head of a session token as `id`; both
     are names this gateway otherwise files a write under.

     The email is deliberately one nobody has. A wrong password against a
     REAL account counts towards that account's lockout, and nothing here
     ever signs in to clear the count, so a suite run five times over would
     lock the owner out of the live app for fifteen minutes and then start
     failing on a 403 of its own making. An unknown address is refused the
     same way and counts against nobody. */
  const signin = await call(OWNER, "POST", "auth/sign-in", {},
    { email: "nobody.at.all@essaygroup.ae", password: "not-the-password", code: "123456" });
  assert.equal(signin.status, 401);
  const row = await lastTarget();
  assert.notEqual(row.target, "123456", "a two-step code must never land in the audit log");
  assert.notEqual(row.target, "not-the-password", "nor a password");

  /* And the column beside it. `detail` drops any field whose NAME looks like
     a secret, which catches `password` and walks straight past `current` and
     `next` — on POST account/password those two are the old password and the
     new one, in the clear, in a table every manager can read. */
  const off = await call(OWNER, "POST", "account/two-step", {},
    { action: "off", code: "123456", current: "old-password", next: "new-password" });
  assert.equal(off.status, 200, "two-step was already off for the owner, so this changes nothing");
  const detail = JSON.parse((await ctx.store.one<{ detail: string | null }>(
    "SELECT detail FROM audit ORDER BY id DESC LIMIT 1"))!.detail ?? "{}") as Record<string, unknown>;
  assert.equal(detail.action, "off", "whether two-step went on or off is worth keeping");
  for (const name of ["code", "current", "next"]) {
    assert.ok(!(name in detail), `an account credential must not sit in the audit detail either: ${name}`);
  }
});

/* ======================================================= budgets, scoped
 *
 * Every company sits in one region, so the region budget is the group's.
 * Read by somebody held to Al Amoudi, it was set beside Al Amoudi's sales
 * alone and reported the company at a fraction of budget. */
test("15. a budget is only compared with sales that cover the same ground", async () => {
  const region = await call(OPS_1CO, "GET", "budgets/list", { dimension: "region" });
  assert.equal(region.status, 200);
  type B = { rows: Array<{ key: string; budgetReason: string | null; onPacePct: number | null;
    cells: Array<{ budgetValue: number | null; actualValue: number | null }> }> };
  for (const r of (region.body as B).rows) {
    assert.ok(r.cells.every((c) => c.budgetValue === null),
      `${r.key}: the group's region budget must not sit beside one company's sales`);
    assert.ok(r.budgetReason, "and the page has to say why");
    assert.equal(r.onPacePct, null);
  }

  /* The owner sees the whole region, so the comparison stands for them. */
  const owner = await call(OWNER, "GET", "budgets/list", { dimension: "region" });
  assert.ok((owner.body as B).rows.some((r) => r.cells.some((c) => c.budgetValue !== null)));

  /* By company, the Al Amoudi reader sees Al Amoudi and nobody else. */
  const company = await call(OPS_1CO, "GET", "budgets/list", { dimension: "company" });
  assert.equal(company.status, 200);
  assert.deepEqual((company.body as B).rows.map((r) => r.key), ["ALA"]);
});

test("15b. a suggestion never overwrites a wider budget with part of it", async () => {
  const res = await call(OPS_1CO, "POST", "budgets/suggest", {}, { dimension: "region", basis: "demand" });
  /* ops may not hold budgets.edit; either way nothing may be written */
  if (res.status !== 200) { assert.equal(res.status, 403); return; }
  const rows = (res.body as { rows: Array<{ canSave: boolean }> }).rows;
  assert.ok(rows.every((r) => !r.canSave), "a region budget built from one company's sales must not be saved");
});

test("15c. a suggestion is grouped by the dimension asked for", async () => {
  const res = await call(OWNER, "POST", "budgets/suggest", {}, { dimension: "company", basis: "demand" });
  assert.equal(res.status, 200);
  const keys = (res.body as { rows: Array<{ key: string }> }).rows.map((r) => r.key);
  const ctx = await getCtx();
  const companies = new Set((await ctx.store.query<{ code: string }>(
    "SELECT code FROM companies WHERE kind = 'company'")).map((c) => c.code));
  assert.ok(keys.length > 0 && keys.every((k) => companies.has(k)), `company keys expected, got ${keys.join(", ")}`);
});

/* ======================================================= KPIs, measured
 *
 * The only thing that ever wrote kpi_snapshots was the seeder, with random
 * numbers, and every KPI card read them back as though they were measured. */
test("16. a KPI is measured from the reader's own figures, not read off a random row", async () => {
  const ctx = await getCtx();
  const me = await as(OPS_1CO);
  /* a seeded row with no source, the shape the old seeder wrote */
  await ctx.store.run(
    `INSERT INTO kpi_snapshots (kpi_key, user_id, date, value) VALUES ('purchases_made', ?, '2099-01-01', 12.3)
     ON CONFLICT (kpi_key, user_id, date) DO NOTHING`, [me.id]);
  await ctx.store.run("UPDATE kpi_snapshots SET measured_at = NULL WHERE user_id = ?", [me.id]);

  const res = await call(OPS_1CO, "GET", "kpi/mine");
  assert.equal(res.status, 200);
  type K = { key: string; value: number | null; asOf: string | null; source: string | null; reason: string | null };
  const rows = (res.body as { rows: K[] }).rows;
  const buys = rows.find((r) => r.key === "purchases_made");
  assert.ok(buys, "ops carries purchases made");
  assert.notEqual(buys!.value, 12.3, "a row nobody measured must never be read back as a KPI");
  assert.ok(buys!.source, "a KPI names where its figure came from");

  /* The same month's receipts at cost, over Al Amoudi's locations only. */
  const month = buys!.asOf!.slice(0, 7);
  const sum = await ctx.store.one<{ v: number }>(
    `SELECT SUM(m.cost_value) AS v FROM movements m JOIN locations l ON l.code = m.location_code
      WHERE m.kind = 'receipt' AND m.month = ? AND l.company_code = 'ALA'`, [month]);
  assert.ok(Math.abs(Number(sum?.v ?? 0) - (buys!.value ?? -1)) < 0.01,
    `purchases for ${month} must be Al Amoudi's own: ${buys!.value} vs ${sum?.v}`);

  for (const r of rows) {
    assert.ok(r.value !== null || r.reason, `${r.key}: a missing figure has to say why`);
  }
  const left = await ctx.store.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM kpi_snapshots WHERE user_id = ? AND kpi_key = 'purchases_made' AND source IS NULL", [me.id]);
  assert.equal(Number(left?.n ?? 0), 0, "a measured KPI clears the unmeasured rows beside it");
});

test("16b. a KPI's date is the day its figures describe, never a day still to come", async () => {
  const res = await call(OWNER, "GET", "kpi/mine");
  const today = (await getCtx()).todayIso();
  for (const r of (res.body as { rows: Array<{ key: string; asOf: string | null; history: Array<{ date: string }> }> }).rows) {
    if (r.asOf) assert.ok(r.asOf <= today, `${r.key} is dated ${r.asOf}, after today`);
    for (const h of r.history) assert.ok(h.date <= today, `${r.key} has a point dated ${h.date}`);
  }
});

test("16c. measuring everyone is a manager's job, and it is recorded as run", async () => {
  const refused = await call(OPS_1CO, "POST", "kpi/measure", {}, {});
  assert.equal(refused.status, 403);
  const ok = await call(OWNER, "POST", "kpi/measure", {}, {});
  assert.equal(ok.status, 200);
  const job = await (await getCtx()).store.one<{ last_run_at: number | null; outcome: string | null }>(
    "SELECT last_run_at, outcome FROM jobs WHERE key = 'kpi.snapshot'");
  assert.ok(job?.last_run_at, "the job row carries the run that actually happened");
  assert.equal(job?.outcome, "ok");
});

test("a sign-in limited to one store is limited to that store's company, not given the whole group", async () => {
  const ctx = await getCtx();
  const loc = await ctx.store.one<{ code: string; company_code: string }>(
    "SELECT code, company_code FROM locations WHERE company_code IS NOT NULL ORDER BY code LIMIT 1");
  assert.ok(loc, "the fixture has a store");
  const req = (scope: Record<string, string[] | null>) =>
    ({ user: { scope: { companies: null, regions: null, locations: null, customers: null, ...scope } }, query: {} }) as never;
  assert.equal(await ctx.u.companyScope(req({})), null, "no limit at all is the whole group");
  assert.deepEqual(await ctx.u.companyScope(req({ locations: [loc!.code] })), [loc!.company_code]);
  assert.deepEqual(await ctx.u.companyScope(req({ locations: ["NO-SUCH-STORE"] })), [], "a store that is gone reaches nothing");
});

test("two-step: a session alone can neither switch it off nor replace the working secret", async () => {
  const ctx = await getCtx();
  const { totp } = await import("./modules/account.ts");
  const id = (await ctx.store.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [OWNER]))!.id;
  const start = await call(OWNER, "POST", "account/two-step", {}, { action: "start" });
  assert.equal(start.status, 200);
  const secret = (start.body as { secret: string }).secret;
  try {
    assert.equal((await call(OWNER, "POST", "account/two-step", {}, { action: "confirm", code: totp(secret) })).status, 200);
    assert.equal((await call(OWNER, "POST", "account/two-step", {}, { action: "start" })).status, 409, "no new secret while it is on");
    assert.equal((await call(OWNER, "POST", "account/two-step", {}, { action: "off" })).status, 400, "off needs a code");
    assert.equal((await call(OWNER, "POST", "account/two-step", {}, { action: "off", code: "000000" === totp(secret) ? "111111" : "000000" })).status, 400);
    assert.equal((await call(OWNER, "POST", "account/two-step", {}, { action: "off", code: totp(secret) })).status, 200);
  } finally {
    await ctx.store.run("UPDATE users SET two_factor_enabled = 0, two_factor_secret = NULL WHERE id = ?", [id]);
    await ctx.store.run("DELETE FROM recovery_codes WHERE user_id = ?", [id]);
  }
});

test("the months run up to the business's own month, not the UTC clock's", async () => {
  const { makeUtil } = await import("./util.ts");
  const ctx = await getCtx();
  /* 1 March 02:00 in Dubai is still 28 February in UTC */
  const u = makeUtil(ctx.store as never, () => "2026-03-01");
  assert.deepEqual(u.monthsBack(3), ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(makeUtil(ctx.store as never, () => "2026-01-15").monthsBack(2), ["2025-12", "2026-01"]);
});
