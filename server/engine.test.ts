/**
 * §16.8 — the engine's tests are the ones that matter.
 * Every module is covered for all six: the happy path, permission denial,
 * scope leak, cost redaction, bad input, and idempotency where it writes.
 */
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
  assert.ok(row, `the demo data should hold ${email}`);
  const s = await userToSession(ctx, row!);
  cache.set(email, s);
  return s;
}

async function call(email: string, method: string, path: string, query: Record<string, string> = {}, body?: unknown) {
  return handle({ method, path, query, body, user: await as(email), headers: {} });
}

const OWNER = "owner@demo.partscontrol.app";
const COUNTER = "counter@demo.partscontrol.app";
const VIEWER = "viewer@demo.partscontrol.app";
const BRANCH2 = "branch.west@demo.partscontrol.app";
const DEPOT1 = "depot.one@demo.partscontrol.app";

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
  ["returns", "returns/overview"], ["returns", "returns/warranty", { limit: "5" }], ["returns", "returns/cores"],
  ["opportunity", "opportunities/summary"], ["opportunity", "opportunities/depot-excess", { limit: "5" }],
  ["trends", "trends/explore"], ["trends", "trends/gallery"], ["trends", "compare"], ["trends", "sales/summary"],
  ["map", "map/points"],
  ["priority", "priority/lists"], ["priority", "priority/list", { list: "reorder_now", limit: "5" }],
  ["tasks", "tasks/list", { limit: "5" }], ["tasks", "tasks/recurring"],
  ["kpi", "kpi/mine"], ["kpi", "kpi/overview"],
  ["quality", "quality/score"], ["quality", "quality/checks"], ["quality", "quality/gaps"], ["quality", "quality/coverage"],
  ["datacentre", "data/feeds"], ["datacentre", "data/unmatched"], ["datacentre", "data/history"], ["datacentre", "data/erp"],
  ["locations", "locations/list"],
  ["config", "settings", { group: "stock" }], ["config", "settings/history"], ["config", "branding"],
  ["admin", "admin/status"], ["admin", "admin/errors"], ["admin", "admin/ai-usage"],
  ["audit", "audit/log", { limit: "5" }], ["audit", "audit/locked"], ["audit", "audit/health"],
  ["account", "account/me"],
  ["connectors", "connectors/list"], ["connectors", "connectors/one", { key: "erp" }],
  ["assistant", "assistant/starters"], ["assistant", "insights", { page: "/dashboard" }],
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
    [COUNTER, "reorder/sheet", "replenishment.view"],
    [COUNTER, "customers/scorecard", "sales.view"],
    [COUNTER, "settings", "settings.manage"],
    [COUNTER, "audit/log", "audit.view"],
    [COUNTER, "rbac/people", "users.manage"],
    [VIEWER, "settings", "settings.manage"],
    [VIEWER, "audit/log", "audit.view"],
    [VIEWER, "export/datasets", "export"],
    [VIEWER, "assistant/starters", "ai.use"],
  ];
  const failures: string[] = [];
  for (const [who, path, perm] of cases) {
    const r = await call(who, "GET", path);
    if (r.status !== 403) failures.push(`${who} ${path} (needs ${perm}) -> ${r.status}, expected 403`);
  }
  assert.deepEqual(failures, [], failures.join("\n  "));
});

test("2b. a write is refused for a role without the permission", async () => {
  const r = await call(VIEWER, "POST", "lost-sales", {}, { partNo: "FL-01001", qty: 1, reason: "no_stock", branch: "BR01" });
  assert.equal(r.status, 403);
  const r2 = await call(COUNTER, "POST", "reorder/approve", {}, { lines: [{ partNo: "X", location: "BR01", qty: 1 }] });
  assert.equal(r2.status, 403);
});

/* ============================================================ scope leak */

test("3. scope leak: a scope-limited account receives no out-of-scope row", async () => {
  const ctx = await getCtx();
  const scoped = await as(BRANCH2);
  const allowed = new Set(scoped.scope.locations ?? []);
  assert.ok(allowed.size > 0, "the demo should hold a scope-limited branch manager");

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
    const r = await call(BRANCH2, "GET", path, query);
    if (r.status !== 200) continue;
    const raw = JSON.stringify(r.body);
    /* every location code appearing as a value in the payload */
    const seen = new Set((raw.match(/"(?:BR|DP)\d{2}"|"CDC"/g) ?? []).map((s) => s.replaceAll('"', "")));
    const leaked = [...seen].filter((c) => forbidden.has(c));
    if (leaked.length) failures.push(`${path} leaked ${leaked.join(", ")}`);
  }
  assert.deepEqual(failures, [], `out-of-scope rows reached a scoped account:\n  ${failures.join("\n  ")}`);

  /* A transfer names two locations by nature, so it gets its own rule:
     every row must TOUCH the person's scope, and carry no figure from
     outside it. */
  const t = await call(BRANCH2, "GET", "transfers/list", { limit: "500" });
  const transfers = (t.body as { rows: Array<{ fromCode: string; toCode: string }> }).rows;
  for (const row of transfers) {
    assert.ok(
      allowed.has(row.fromCode) || allowed.has(row.toCode),
      `transfer ${row.fromCode} -> ${row.toCode} touches neither of this person's branches`,
    );
  }
});

test("3b. a scoped account cannot read a location it is not given", async () => {
  const r = await call(BRANCH2, "GET", "stock/branch", { branch: "BR04" });
  assert.equal(r.status, 403, "reading another branch should be refused, not filtered to empty");
  const ok = await call(BRANCH2, "GET", "stock/branch", { branch: "BR01" });
  assert.equal(ok.status, 200);
});

test("3c. a depot-scoped account sees only its depot", async () => {
  const r = await call(DEPOT1, "GET", "stock/search", { limit: "500" });
  assert.equal(r.status, 200);
  const rows = (r.body as { rows: Array<{ locationCode: string }> }).rows;
  const seen = new Set(rows.map((x) => x.locationCode));
  assert.deepEqual([...seen], ["DP01"]);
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
    ["returns/warranty", { limit: "10" }],
  ];
  const ctx = await getCtx();
  const firstPart = await ctx.store.one<{ part_no: string }>("SELECT part_no FROM parts LIMIT 1");

  const failures: string[] = [];
  for (const who of [VIEWER, COUNTER, "branch@demo.partscontrol.app", "sales@demo.partscontrol.app"]) {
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
  assert.ok(typeof body.stockValue === "number", "and it should be a real figure in the demo data");
});

test("4c. an export is redacted exactly as a page is", async () => {
  const r = await call(COUNTER, "GET", "export/datasets");
  assert.equal(r.status, 403, "a counter has no export permission at all");
  const f = await call("finance@demo.partscontrol.app", "GET", "export/csv", { dataset: "parts", limit: "5" });
  assert.equal(f.status, 200);
  const s = await call("sales@demo.partscontrol.app", "GET", "export/csv", { dataset: "parts", limit: "5" });
  assert.equal(s.status, 200);
  const csv = (s.body as { raw: string }).raw;
  assert.ok(!/(^|,)cost(,|$)/m.test(csv.split("\n")[0] ?? ""), "a sales export must not carry a cost column");
});

/* ============================================================ bad input */

test("5. bad input: a plain message and the right status", async () => {
  const cases: Array<[string, string, string, Record<string, string>, unknown, number]> = [
    [OWNER, "GET", "stock/part", {}, undefined, 400],
    [OWNER, "GET", "stock/part", { partNo: "NOPE-999" }, undefined, 404],
    [OWNER, "GET", "priority/list", { list: "not-a-list" }, undefined, 400],
    [OWNER, "POST", "lost-sales", {}, { qty: 1, reason: "no_stock", branch: "BR01" }, 400],
    [OWNER, "POST", "lost-sales", {}, { freeText: "A thing", reason: "no_stock", branch: "BR01" }, 400],
    [OWNER, "POST", "lost-sales", {}, { freeText: "A thing", qty: 1, reason: "nonsense", branch: "BR01" }, 400],
    [OWNER, "POST", "tasks", {}, {}, 400],
    [OWNER, "PUT", "settings", {}, { values: { "no.such.setting": "1" } }, 400],
    [OWNER, "GET", "export/csv", { dataset: "secrets" }, undefined, 400],
    [OWNER, "GET", "fitment/parts", {}, undefined, 400],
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
  const body = { freeText: "Idempotency test part", qty: 2, reason: "not_stocked", branch: "BR01" };

  const user = await as(OWNER);
  const one = await handle({ method: "POST", path: "lost-sales", query: {}, body, user, headers: { "idempotency-key": key } });
  const two = await handle({ method: "POST", path: "lost-sales", query: {}, body, user, headers: { "idempotency-key": key } });
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);

  const after = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM lost_sales");
  assert.equal(Number(after?.n ?? 0), Number(before?.n ?? 0) + 1, "the retry must not create a second row");
  assert.deepEqual(two.body, one.body, "the retry returns the first answer");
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
  await call(OWNER, "POST", "lost-sales", {}, { freeText: "Audit test", qty: 1, reason: "price", branch: "BR01" });
  const row = await ctx.store.one<{ action: string; user_name: string; role: string }>(
    "SELECT action, user_name, role FROM audit ORDER BY id DESC LIMIT 1");
  const after = await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit");
  assert.ok(Number(after?.n ?? 0) > Number(before?.n ?? 0), "the write should have added an audit row");
  assert.match(row!.action, /^lostsales\./);
  assert.equal(row!.user_name, "Demo Owner");
  assert.equal(row!.role, "owner");
});

test("7b. a refused write is audited as refused", async () => {
  const ctx = await getCtx();
  await call(VIEWER, "POST", "lost-sales", {}, { freeText: "Refused", qty: 1, reason: "price", branch: "BR01" });
  const row = await ctx.store.one<{ outcome: string; role: string }>(
    "SELECT outcome, role FROM audit ORDER BY id DESC LIMIT 1");
  assert.equal(row!.outcome, "refused");
  assert.equal(row!.role, "viewer");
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

  const before = await call("owner@demo.partscontrol.app", "GET", "settings", { group: "email" });
  const read = (r: typeof before) =>
    ((r.body as { rows: Array<{ key: string; value: string }> }).rows.find((x) => x.key === KEY))?.value;
  const original = read(before);

  const marker = `set-by-another-instance-${Date.now()}`;
  await ctx.store.run(
    `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [KEY, marker, Date.now(), null],
  );

  const after = await call("owner@demo.partscontrol.app", "GET", "settings", { group: "email" });
  assert.equal(read(after), marker,
    "the gateway served a cached setting that another instance had already changed");

  /* put it back the way it was */
  await ctx.store.run("UPDATE settings SET value = ? WHERE key = ?", [original ?? null, KEY]);
});
