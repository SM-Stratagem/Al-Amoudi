/**
 * The Wisdom pipeline, end to end, on a database of its own.
 *
 * This file never touches .local/demo or DATABASE_URL: it points the engine
 * at a fresh SQLite file in the system's temp folder before anything opens
 * a store, builds the little structure it needs by hand, and checks:
 *
 *   - the contract refuses what it should, with a reason;
 *   - the same batch twice changes nothing, and so do the same rows in a
 *     new batch;
 *   - a void removes the row it names;
 *   - an unknown store is held in quarantine with a reason a person can act
 *     on, and goes through once the store's ERP code is set;
 *   - fact_month equals a sum done by hand;
 *   - a table upload publishes through the same pipeline and its undo takes
 *     every row back out;
 *   - the export keeps to the reader's scope and strips cost for a role
 *     without cost.view, and HR cannot download sales at all.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pf-ingest-"));
process.env.PF_DB_FILE = join(dir, "ingest.db");
process.env.PF_PRELOAD = "off";
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;

const { getCtx } = await import("./ctx.ts");
const { handle } = await import("./gateway.ts");
const { userToSession, sessionFromApiKey } = await import("./session.ts");
const { checkRow, rebuildFactMonth, purgeStaged } = await import("./ingest.ts");
type SessionUser = import("./types.ts").SessionUser;

const ctx = await getCtx();
const store = ctx.store;
test.after(async () => { await store.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }); });

/* ------------------------------------------------------------ structure */

/* The boot already wrote the group's structure (server/structure.ts): the
   companies and their main stores and branches. Only the ERP codes and a
   test role are this file's own. */
await store.exec(`
  UPDATE locations SET erp_code = '01' WHERE code = 'RDS-01';
  UPDATE locations SET erp_code = '01' WHERE code = 'MZY-01';
  INSERT INTO roles (key, label, built_in, permissions) VALUES
    ('viewer', 'Sales viewer', 0, 'dashboard.view,sales.view,stock.view,export');
`);

async function person(email: string, role: string, companies: string[] = []): Promise<SessionUser> {
  await store.run(
    `INSERT INTO users (email, name, role, password_hash, password_salt, active, two_factor_enabled, created_at)
     VALUES (?, ?, ?, 'x', 'x', 1, 0, ?)`, [email, email.split("@")[0], role, Date.now()]);
  const row = await store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [email]);
  for (const c of companies) await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, 'company', ?)", [row!.id, c]);
  return userToSession(ctx, row!);
}

const OWNER = await person("owner@test", "owner");
const HR = await person("hr@test", "hr");
const VIEWER_RDS = await person("viewer@test", "viewer", ["RDS"]);

const call = (user: SessionUser, method: string, path: string, body?: unknown, query: Record<string, string> = {}, headers: Record<string, string> = {}) =>
  handle({ method, path, query, body, user, headers });

/* The reader's key, made the way the Wisdom panel makes it. */
const made = await call(OWNER, "POST", "ingest/key", { name: "Wisdom reader (test)" });
assert.equal(made.status, 200, JSON.stringify(made.body));
const TOKEN = (made.body as { token: string }).token;
const keySession = await sessionFromApiKey(ctx, TOKEN);
assert.ok(keySession, "the ingest key resolves");
const READER = keySession!.user;

let seq = 0;
const push = (kind: string, rows: unknown[], extra: Record<string, unknown> = {}) =>
  call(READER, "POST", "ingest/batch", { kind, batchId: `t-${kind}-${++seq}`, sentAt: "2026-12-15T06:00:00+04:00", rows, ...extra });

const ITEMS = [
  { company: "RDS", itemCode: "OF-100", name: "Oil filter", cost: 10, listPrice: 25 },
  { company: "RDS", itemCode: "BP-200", name: "Brake pads", cost: 40, listPrice: 90 },
];
const SALES = [
  { company: "RDS", docType: "invoice", docNo: "INV-1", lineNo: "1", date: "2026-11-03", storeCode: "01", itemCode: "OF-100", qty: 4, netValue: 100, cost: 40, customerCode: "C9" },
  { company: "RDS", docType: "invoice", docNo: "INV-1", lineNo: "2", date: "2026-11-03", storeCode: "01", itemCode: "BP-200", qty: 1, netValue: 90, cost: 40 },
  { company: "RDS", docType: "invoice", docNo: "INV-2", lineNo: "1", date: "2026-12-01", storeCode: "RDS-BR", itemCode: "OF-100", qty: 2, netValue: 50, cost: 20 },
  { company: "RDS", docType: "credit", docNo: "CRN-1", lineNo: "1", date: "2026-11-20", storeCode: "01", itemCode: "OF-100", qty: -1, netValue: -25, cost: -10 },
];

async function counts() {
  const mv = await store.one<{ n: number; v: number | null }>("SELECT COUNT(*) AS n, SUM(value) AS v FROM movements");
  const fm = await store.one<{ n: number; v: number | null }>("SELECT COUNT(*) AS n, SUM(value) AS v FROM fact_month");
  return { movements: Number(mv?.n), value: Number(mv?.v ?? 0), facts: Number(fm?.n), factValue: Number(fm?.v ?? 0) };
}

/* ================================================================ tests */

test("the contract refuses bad rows with a reason, and accepts good ones", () => {
  assert.equal(checkRow("sales", SALES[0]).ok, true);
  const missing = checkRow("sales", { ...SALES[0], docNo: undefined });
  assert.equal(missing.ok, false);
  assert.match((missing as { reason: string }).reason, /docNo is missing/);
  assert.match((checkRow("sales", { ...SALES[0], date: "03/11/2026" }) as { reason: string }).reason, /YYYY-MM-DD/);
  assert.match((checkRow("sales", { ...SALES[0], qty: "1,000" }) as { reason: string }).reason, /not a number/);
  assert.match((checkRow("sales", { ...SALES[3], qty: 1 }) as { reason: string }).reason, /credit note line must have a negative qty/);
  assert.match((checkRow("sales", { ...SALES[0], netValue: -100 }) as { reason: string }).reason, /opposite sign/);
  assert.match((checkRow("stock", { company: "RDS", storeCode: "01", itemCode: "X", onHand: 3, snapshotAt: "2026-12-15T06:00:00" }) as { reason: string }).reason,
    /timezone/, "a timestamp without a zone is refused");
  assert.equal(checkRow("stock", { company: "RDS", storeCode: "01", itemCode: "X", onHand: "3.5", snapshotAt: "2026-12-15T06:00:00+04:00" }).ok, true,
    "a decimal written as a string is a number");
  assert.equal(checkRow("sales", { company: "RDS", docType: "invoice", docNo: "INV-1", lineNo: "1", void: true }).ok, true,
    "a void needs only what identifies the row");
  assert.match((checkRow("attendance", { company: "RDS", employeeCode: "E1", date: "2026-12-01", status: "here" }) as { reason: string }).reason, /status must be one of/);
});

test("the batch door: a key is needed, the envelope is checked, limits give 413", async () => {
  const anon = await handle({ method: "POST", path: "ingest/batch", query: {}, body: {}, headers: {},
    user: { id: 0, name: "x", email: null, username: null, phone: null, mustChangePassword: false, role: "none", roleLabel: "", permissions: [], scope: { companies: [], regions: [], locations: [], customers: [] }, via: null } });
  assert.equal(anon.status, 401);
  assert.equal((await call(OWNER, "POST", "ingest/batch", { kind: "items", batchId: "x", rows: [] })).status, 403,
    "a person, even the owner, does not push batches");
  assert.equal((await call(READER, "POST", "ingest/batch", { kind: "nope", batchId: "x", rows: [] })).status, 400);
  assert.equal((await call(READER, "POST", "ingest/batch", { kind: "items", rows: [] })).status, 400, "batchId is required");
  const big = await call(READER, "POST", "ingest/batch", { kind: "items", batchId: "big", rows: Array.from({ length: 5001 }, () => ({})) });
  assert.equal(big.status, 413);
  const heavy = await call(READER, "POST", "ingest/batch", { kind: "items", batchId: "heavy", rows: [] }, {}, { "content-length": String(5 * 1024 * 1024) });
  assert.equal(heavy.status, 413);
  /* The key reaches nothing else. */
  assert.equal((await call(READER, "GET", "ingest/status")).status, 403);
  assert.equal((await call(READER, "GET", "data/history")).status, 403);
});

test("items publish, then sales; the same batch twice changes nothing", async () => {
  const items = await push("items", ITEMS);
  assert.equal(items.status, 200, JSON.stringify(items.body));
  assert.equal((items.body as { rows: { published: number } }).rows.published, 2);

  const body = { kind: "sales", batchId: "sales-once", sentAt: "2026-12-15T06:00:00+04:00", rows: SALES, cursor: "wm-1" };
  const first = await call(READER, "POST", "ingest/batch", structuredClone(body));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const r1 = first.body as { rows: { published: number; quarantined: number }; replayed: boolean; months: string[] };
  assert.equal(r1.rows.published, 4);
  assert.equal(r1.rows.quarantined, 0);
  assert.deepEqual(r1.months, ["2026-11", "2026-12"]);
  const after1 = await counts();

  const again = await call(READER, "POST", "ingest/batch", structuredClone(body));
  assert.equal(again.status, 200);
  assert.equal((again.body as { replayed: boolean }).replayed, true, "the stored answer comes back");
  assert.deepEqual(await counts(), after1, "nothing changed");

  const reused = await call(READER, "POST", "ingest/batch", { ...structuredClone(body), rows: SALES.slice(0, 1) });
  assert.equal(reused.status, 409, "the same batchId with different rows is refused");

  const cursors = await call(READER, "GET", "ingest/cursors");
  const sales = (cursors.body as { rows: Array<{ kind: string; cursor: string | null }> }).rows.find((r) => r.kind === "sales");
  assert.equal(sales?.cursor, "wm-1", "the watermark moves once the batch publishes");
});

test("the same rows in a new batch change nothing", async () => {
  const before = await counts();
  const res = await push("sales", SALES);
  assert.equal(res.status, 200);
  const r = res.body as { outcome: string; rows: { published: number; unchanged: number } };
  assert.equal(r.rows.published, 0);
  assert.equal(r.rows.unchanged, 4);
  assert.equal(r.outcome, "unchanged");
  assert.deepEqual(await counts(), before);
});

test("one part sent for two companies is one catalogue line, not a row held for review", async () => {
  const res = await push("items", [
    { company: "RDS", itemCode: "SP-300", name: "Spark plug", cost: 5, listPrice: 12 },
    { company: "MZY", itemCode: "SP-300", name: "Spark plug", cost: 5, listPrice: 12 },
    { company: "RDS", itemCode: "SP-300", name: "Spark plug (again)", cost: 6, listPrice: 13 },
  ]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const r = (res.body as { rows: { published: number; unchanged: number; quarantined: number } }).rows;
  assert.equal(r.published, 1);
  assert.equal(r.unchanged, 1, "the other company's copy of the same part");
  assert.equal(r.quarantined, 1, "the same part twice for ONE company is still a mistake to look at");
  const part = await store.one<{ name: string }>("SELECT name FROM parts WHERE part_no = 'SP-300'");
  assert.equal(part?.name, "Spark plug", "the first row stands");
});

test("fact_month equals a sum done by hand", async () => {
  const f = async (month: string, loc: string, part: string) => store.one<Record<string, number>>(
    "SELECT hits, units, value, cost_value, returns_units FROM fact_month WHERE month = ? AND location_code = ? AND part_no = ?",
    [month, loc, part]);
  /* RDS-01 in November, the oil filter: one invoice line of 4 for 100 at
     a cost of 40, and a credit note returning 1. */
  const nov = await f("2026-11", "RDS-01", "OF-100");
  assert.equal(Number(nov?.hits), 1);
  assert.equal(Number(nov?.units), 4);
  /* value and cost are net of the credit note: 100 - 25, and 40 - 10 */
  assert.equal(Number(nov?.value), 75);
  assert.equal(Number(nov?.cost_value), 30);
  assert.equal(Number(nov?.returns_units), 1);
  const dec = await f("2026-12", "RDS-BR", "OF-100");
  assert.equal(Number(dec?.units), 2);
  assert.equal(Number(dec?.value), 50);
  /* And the whole table against the invoice lines, summed here. */
  const hand = SALES.reduce((a, s) => a + s.netValue, 0);
  const all = await store.one<{ v: number }>("SELECT SUM(value) AS v FROM fact_month");
  assert.equal(Number(all?.v), hand);
  /* Rebuilding again from the movements gives the same table. */
  await rebuildFactMonth(store, { companies: ["RDS"], months: ["2026-11", "2026-12"] });
  assert.equal(Number((await store.one<{ v: number }>("SELECT SUM(value) AS v FROM fact_month"))?.v), hand);
});

test("a void removes the row and fact_month follows", async () => {
  const res = await push("sales", [{ company: "RDS", docType: "invoice", docNo: "INV-2", lineNo: "1", void: true }]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((res.body as { rows: { voided: number } }).rows.voided, 1);
  const gone = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM movements WHERE ref = 'INV-2'");
  assert.equal(Number(gone?.n), 0);
  const dec = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM fact_month WHERE month = '2026-12' AND location_code = 'RDS-BR'");
  assert.equal(Number(dec?.n), 0, "the month's fact went with it");
  /* Voiding it again is not an error and changes nothing. */
  const twice = await push("sales", [{ company: "RDS", docType: "invoice", docNo: "INV-2", lineNo: "1", void: true }]);
  assert.equal((twice.body as { rows: { unchanged: number } }).rows.unchanged, 1);
});

test("an unknown store is quarantined with a reason, and goes through once mapped", async () => {
  const res = await push("sales", [
    { company: "RDS", docType: "invoice", docNo: "INV-9", lineNo: "1", date: "2026-12-02", storeCode: "BR7", itemCode: "OF-100", qty: 1, netValue: 25 },
    { company: "XYZ", docType: "invoice", docNo: "INV-9", lineNo: "2", date: "2026-12-02", storeCode: "01", itemCode: "OF-100", qty: 1, netValue: 25 },
    { company: "RDS", docType: "invoice", docNo: "INV-9", lineNo: "3", date: "2026-12-02", storeCode: "01", itemCode: "NOPE-1", qty: 1, netValue: 25 },
  ]);
  assert.equal(res.status, 200);
  const r = res.body as { outcome: string; quarantine: Array<{ row: number; reason: string }> };
  assert.equal(r.outcome, "quarantined");
  assert.equal(r.quarantine[0].reason, "unknown store code BR7 — set its ERP code in Settings → Locations");
  assert.match(r.quarantine[1].reason, /unknown company "XYZ"/);
  assert.match(r.quarantine[2].reason, /unknown item NOPE-1/);
  const unmatched = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched_items WHERE external_code = 'NOPE-1'");
  assert.equal(Number(unmatched?.n), 1, "the unknown item waits on the Unmatched list");

  const list = await call(OWNER, "GET", "ingest/quarantine", undefined, { connector: "wisdom" });
  assert.equal(list.status, 200);
  assert.ok((list.body as { rows: Array<{ reason: string }> }).rows.some((x) => /BR7/.test(x.reason)));
  assert.equal((await call(HR, "GET", "ingest/quarantine")).status, 403);

  const mapped = await call(OWNER, "PUT", "ingest/store-code", { code: "RDS-BR", erpCode: "BR7" });
  assert.equal(mapped.status, 200, JSON.stringify(mapped.body));
  const clash = await call(OWNER, "PUT", "ingest/store-code", { code: "RDS-01", erpCode: "BR7" });
  assert.equal(clash.status, 409, "two stores of one company cannot share a Wisdom code");
  const retried = await call(OWNER, "POST", "ingest/retry", { kind: "sales", connector: "wisdom" });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal((retried.body as { published: number; stillHeld: number }).published, 1);
  assert.equal((retried.body as { stillHeld: number }).stillHeld, 2);
  const landed = await store.one<{ location_code: string }>("SELECT location_code FROM movements WHERE ref = 'INV-9'");
  assert.equal(landed?.location_code, "RDS-BR");
});

test("stock: a snapshot publishes, an older one cannot overwrite it, a final batch zeroes what it left out", async () => {
  const at = "2026-12-15T06:00:00+04:00";
  const res = await push("stock", [
    { company: "RDS", storeCode: "01", itemCode: "OF-100", onHand: 12, snapshotAt: at },
    { company: "RDS", storeCode: "01", itemCode: "BP-200", onHand: 3, snapshotAt: at },
  ]);
  assert.equal((res.body as { rows: { published: number } }).rows.published, 2);
  const older = await push("stock", [{ company: "RDS", storeCode: "01", itemCode: "OF-100", onHand: 99, snapshotAt: "2026-12-14T06:00:00+04:00" }]);
  assert.equal((older.body as { rows: { unchanged: number } }).rows.unchanged, 1);
  const line = await store.one<{ on_hand: number; as_of: string }>("SELECT on_hand, as_of FROM stock_lines WHERE part_no = 'OF-100' AND location_code = 'RDS-01'");
  assert.equal(Number(line?.on_hand), 12);
  assert.equal(line?.as_of, "2026-12-15");

  const next = await push("stock", [{ company: "RDS", storeCode: "01", itemCode: "OF-100", onHand: 11, snapshotAt: "2026-12-16T06:00:00+04:00" }], { final: true });
  assert.equal((next.body as { rows: { zeroed: number } }).rows.zeroed, 1, "the brake pads were not in the new snapshot");
  const bp = await store.one<{ on_hand: number }>("SELECT on_hand FROM stock_lines WHERE part_no = 'BP-200' AND location_code = 'RDS-01'");
  assert.equal(Number(bp?.on_hand), 0);
});

test("a key held to one company cannot write another's rows", async () => {
  const scopedOwner = await person("mzy-manager@test", "owner", ["MZY"]);
  const k = await call(scopedOwner, "POST", "ingest/key", { name: "MZY reader" });
  assert.equal(k.status, 200);
  const s = await sessionFromApiKey(ctx, (k.body as { token: string }).token);
  const res = await call(s!.user, "POST", "ingest/batch", { kind: "sales", batchId: "mzy-1", rows: [
    { ...SALES[0], docNo: "INV-77" },
    { ...SALES[0], company: "MZY", docNo: "INV-78" },
  ] });
  assert.equal(res.status, 200);
  const r = res.body as { rows: { published: number; quarantined: number }; quarantine: Array<{ reason: string }> };
  assert.equal(r.rows.published, 1, "its own company's row goes in");
  assert.match(r.quarantine[0].reason, /outside what this key may write to/);
});

test("a table upload publishes through the pipeline, and undo takes it all back out", async () => {
  const before = await counts();
  const rows = [
    { Date: "05/10/2026", Branch: "RDS-01", "Part No": "OF-100", Qty: "3", Value: "75", Cost: "30" },
    { Date: "06/10/2026", Branch: "RDS-01", "Part No": "BP-200", Qty: "2", Value: "1,180.00", Cost: "80" },
    { Date: "07/10/2026", Branch: "NOWHERE", "Part No": "OF-100", Qty: "1", Value: "25", Cost: "10" },
  ];
  const preview = await call(OWNER, "POST", "data/import", { kind: "sales", filename: "oct.csv", rows, dateFormat: "DD/MM/YYYY" });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const p = preview.body as { preview: boolean; wouldPublish: number; wouldReject: number; unknownLocations: string[] };
  assert.equal(p.wouldPublish, 2);
  assert.equal(p.wouldReject, 1);
  assert.deepEqual(p.unknownLocations, ["NOWHERE"]);
  assert.deepEqual(await counts(), before, "a preview writes nothing");

  const applied = await call(OWNER, "POST", "data/import", { kind: "sales", filename: "oct.csv", rows, dateFormat: "DD/MM/YYYY", apply: true });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  const a = applied.body as { importId: number; published: number };
  assert.equal(a.published, 2);
  const oct = await store.one<{ v: number }>("SELECT SUM(value) AS v FROM fact_month WHERE month = '2026-10'");
  assert.equal(Number(oct?.v), 1255);

  const again = await call(OWNER, "POST", "data/import", { kind: "sales", filename: "oct.csv", rows, dateFormat: "DD/MM/YYYY", apply: true });
  assert.equal((again.body as { alreadyImported: boolean }).alreadyImported, true);

  const undo = await call(OWNER, "PUT", "data/history", { id: a.importId, action: "undo" });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal((undo.body as { rowsRemoved: number }).rowsRemoved, 2);
  assert.deepEqual(await counts(), before, "every row it published is gone, and fact_month with them");
  const octAfter = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM fact_month WHERE month = '2026-10'");
  assert.equal(Number(octAfter?.n), 0);

  const unsupported = await call(OWNER, "POST", "data/import", { kind: "fitment", rows: [{ a: "1" }] });
  assert.equal(unsupported.status, 400, "a kind with no publisher says so rather than reporting rows taken");
});

test("undo puts back a row a file changed, and leaves one Wisdom has rewritten since", async () => {
  const rows = [{ "Part No": "OF-100", Name: "Oil filter (file name)", Cost: "11" }];
  const applied = await call(OWNER, "POST", "data/import", { kind: "parts", filename: "parts.csv", rows, dateFormat: "none", apply: true });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal((await store.one<{ name: string }>("SELECT name FROM parts WHERE part_no = 'OF-100'"))?.name, "Oil filter (file name)");
  await call(OWNER, "PUT", "data/history", { id: (applied.body as { importId: number }).importId, action: "undo" });
  const back = await store.one<{ name: string; cost: number }>("SELECT name, cost FROM parts WHERE part_no = 'OF-100'");
  assert.equal(back?.name, "Oil filter");
  assert.equal(Number(back?.cost), 10);

  const second = await call(OWNER, "POST", "data/import", { kind: "parts", filename: "parts2.csv", rows: [{ "Part No": "BP-200", Name: "Brake pads (file)", Cost: "41" }], dateFormat: "none", apply: true });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  await push("items", [{ company: "RDS", itemCode: "BP-200", name: "Brake pads (Wisdom)", cost: 42, listPrice: 95 }]);
  const undo = await call(OWNER, "PUT", "data/history", { id: (second.body as { importId: number }).importId, action: "undo" });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  const kept = await store.one<{ name: string }>("SELECT name FROM parts WHERE part_no = 'BP-200'");
  assert.equal(kept?.name, "Brake pads (Wisdom)", "Wisdom's later word stands");
});

test("export keeps to the reader's scope and strips cost without cost.view", async () => {
  /* Something at Mazaya, which the RDS-only viewer must not see. */
  await store.run(
    "INSERT INTO movements (date, month, part_no, location_code, kind, qty, value, cost_value, source) VALUES ('2026-12-01','2026-12','OF-100','MZY-01','sale',-1,25,10,'erp')");
  const res = await call(VIEWER_RDS, "GET", "data/export", undefined, { dataset: "movements", limit: "500" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const rows = (res.body as { rows: Array<Record<string, unknown>> }).rows;
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => String(r.location_code).startsWith("RDS")), "only Road Stars' stores");
  assert.ok(rows.every((r) => !("cost_value" in r)), "cost_value is stripped, snake_case and all");
  const parts = (await call(VIEWER_RDS, "GET", "data/export", undefined, { dataset: "parts" })).body as { rows: Array<Record<string, unknown>> };
  assert.ok(parts.rows.every((r) => !("cost" in r)));
  const own = (await call(OWNER, "GET", "data/export", undefined, { dataset: "movements", limit: "500" })).body as { rows: Array<Record<string, unknown>> };
  assert.ok(own.rows.some((r) => "cost_value" in r), "the owner keeps cost");
  assert.ok(own.rows.some((r) => r.location_code === "MZY-01"));

  assert.equal((await call(HR, "GET", "data/export", undefined, { dataset: "movements" })).status, 403, "HR cannot download sales");
  assert.equal((await call(HR, "GET", "data/export", undefined, { dataset: "customers" })).status, 403, "nor customer credit");
  assert.equal((await call(HR, "GET", "export/csv", undefined, { dataset: "movements" })).status, 403);
  const csv = await call(VIEWER_RDS, "GET", "export/csv", undefined, { dataset: "parts" });
  assert.equal(csv.status, 200);
  assert.ok(!String((csv.body as { raw: string }).raw).split("\n")[0].split(",").includes("cost"), "the CSV has no cost column");
});

test("the Wisdom panel and the freshness chip report the last sync", async () => {
  const status = await call(OWNER, "GET", "ingest/status");
  assert.equal(status.status, 200, JSON.stringify(status.body));
  const s = status.body as { connector: { key: string }; kinds: Array<{ kind: string; lastSuccessAt: number | null }>; stores: Array<{ code: string; erpCode: string | null; lastSyncAt: number | null }> };
  assert.equal(s.connector.key, "wisdom");
  assert.ok(s.kinds.find((k) => k.kind === "sales")?.lastSuccessAt);
  assert.equal(s.stores.find((x) => x.code === "RDS-BR")?.erpCode, "BR7");
  const fresh = await call(VIEWER_RDS, "GET", "ingest/freshness");
  assert.equal(fresh.status, 200);
  const f = fresh.body as { connected: boolean; lastSyncAt: number | null; stale: boolean };
  assert.equal(f.connected, true);
  assert.ok(f.lastSyncAt);
  assert.equal(f.stale, false);
  const connectors = await call(OWNER, "GET", "connectors/list");
  const keys = (connectors.body as { rows: Array<{ key: string }> }).rows.map((r) => r.key);
  assert.ok(keys.includes("wisdom") && !keys.includes("wisdom-crm") && !keys.includes("erp"));
});

test("the schema applies again over staged lines that repeat, so the server still starts", async () => {
  const { migrate } = await import("./db.ts");
  const { readFile } = await import("node:fs/promises");
  for (let i = 0; i < 2; i++) {
    await store.run(
      "INSERT INTO staged_rows (connector, kind, run_id, external_id, period, payload, published) VALUES ('wisdom', 'sales', ?, 'SAME-LINE', '2026-12', '{}', 0)",
      [9000 + i]);
  }
  await migrate(store as never, await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
});

test("retry does not put a held row over a newer version of the same record", async () => {
  const line = { company: "RDS", docType: "invoice", docNo: "INV-OLD", lineNo: "1", date: "2026-11-05", itemCode: "OF-100", netValue: 10 };
  await push("sales", [{ ...line, storeCode: "ZZ9", qty: 5 }]);
  await push("sales", [{ ...line, storeCode: "01", qty: 7 }]);
  /* past the fortnight the clean-up must still keep the proof of the newer one */
  await store.run("UPDATE staged_rows SET received_at = 0 WHERE state = 'published' AND connector = 'wisdom'");
  await purgeStaged(store);
  await call(OWNER, "PUT", "ingest/store-code", { code: "MZY-01", erpCode: "01" });
  await store.run("UPDATE locations SET erp_code = 'ZZ9' WHERE code = 'RDS-BR'");
  const res = await call(OWNER, "POST", "ingest/retry", { kind: "sales", connector: "wisdom" });
  await store.run("UPDATE locations SET erp_code = 'BR7' WHERE code = 'RDS-BR'");
  const body = res.body as { superseded: number; message: string };
  const got = await store.query<{ qty: number; location_code: string }>("SELECT qty, location_code FROM movements WHERE ref = 'INV-OLD'");
  assert.deepEqual(got.map((m) => [m.location_code, Number(m.qty)]), [["RDS-01", -7]]);
  assert.equal(body.superseded, 1);
  assert.match(body.message, /not applied, because a newer version/);
});

test("retry leaves one of two copies sent in the same batch for a person to settle", async () => {
  const line = { company: "RDS", storeCode: "01", docType: "invoice", lineNo: "1", date: "2026-11-06", itemCode: "OF-100", netValue: 10 };
  const sold = async (ref: string) => (await store.query<{ qty: number }>("SELECT qty FROM movements WHERE ref = ?", [ref])).map((m) => Number(m.qty));
  const heldIds = async (ref: string) => (await store.query<{ id: number }>(
    "SELECT id FROM staged_rows WHERE state = 'quarantined' AND payload LIKE ? ORDER BY id", [`%${ref}%`])).map((r) => Number(r.id));
  const retry = (ids?: number[]) => call(OWNER, "POST", "ingest/retry", { kind: "sales", connector: "wisdom", ids });

  /* the first went in when they arrived; still so once the clean-up has run */
  await push("sales", [{ ...line, docNo: "INV-TWIN", qty: 5 }, { ...line, docNo: "INV-TWIN", qty: 9 }]);
  await retry();
  await purgeStaged(store, -1);
  await retry();
  assert.deepEqual(await sold("INV-TWIN"), [-5]);
  assert.equal((await heldIds("INV-TWIN")).length, 1, "still held");

  /* both held: the first in the batch goes in, together or one at a time */
  for (const [ref, oneByOne] of [["INV-TWO", false], ["INV-ONE", true]] as const) {
    await push("sales", [5, 9].map((qty) => ({ ...line, docNo: ref, qty, storeCode: "ZZ8" })));
    const ids = await heldIds(ref);
    assert.equal(ids.length, 2);
    await store.run("UPDATE locations SET erp_code = 'ZZ8' WHERE code = 'RDS-BR'");
    for (const pick of oneByOne ? ids.map((id) => [id]) : [ids]) await retry(pick);
    await store.run("UPDATE locations SET erp_code = 'BR7' WHERE code = 'RDS-BR'");
    assert.deepEqual(await sold(ref), [-5], ref);
    assert.deepEqual(await heldIds(ref), [ids[1]], ref);
  }
});

test("stock: a held row does not zero its part's shelf in a full snapshot", async () => {
  const shelf = async (part: string) => Number((await store.one<{ on_hand: number }>(
    "SELECT on_hand FROM stock_lines WHERE part_no = ? AND location_code = 'RDS-01'", [part]))?.on_hand);
  const row = (itemCode: string, onHand: unknown, snapshotAt: string) => ({ company: "RDS", storeCode: "01", itemCode, onHand, snapshotAt });
  const before = "2026-12-20T06:00:00+04:00", now = "2026-12-21T06:00:00+04:00";
  for (const held of ["earlier batch", "final batch"]) {
    await push("stock", [row("OF-100", 8, before), row("BP-200", 6, before)]);
    await store.run("UPDATE stock_lines SET snapshot_at = ?, as_of = '2026-12-20' WHERE location_code = 'RDS-01'", [new Date(before).toISOString()]);
    const bad = row("BP-200", "six", now);
    if (held === "earlier batch") await push("stock", [bad]);
    await push("stock", held === "final batch" ? [row("OF-100", 9, now), bad] : [row("OF-100", 9, now)], { final: true });
    assert.equal(await shelf("BP-200"), 6, `held in the ${held}`);
    await store.run("DELETE FROM staged_rows WHERE kind = 'stock' AND state = 'quarantined'");
    await store.run("DELETE FROM stock_lines WHERE location_code = 'RDS-01'");
  }
});

test("a month only part run does not count as a whole month in recent demand", async () => {
  const today = ctx.todayIso();
  const months = ctx.u.monthsBack(25); // 24 finished months, then this one
  await store.run(
    `INSERT INTO stock_lines (part_no, location_code, on_hand, carries) VALUES ('OF-100', 'MZY-01', 60, 1)
     ON CONFLICT (part_no, location_code) DO UPDATE SET on_hand = 60`);
  for (const [i, m] of months.entries()) {
    const running = i === 24;
    const units = running ? 1 : 30;
    await store.run(
      "INSERT INTO movements (date, month, part_no, location_code, kind, qty, source) VALUES (?, ?, 'OF-100', 'MZY-01', 'sale', ?, 'erp')",
      [running ? `${m}-01` : `${m}-28`, m, -units]);
    await store.run(
      `INSERT INTO fact_month (month, part_no, location_code, hits, units) VALUES (?, 'OF-100', 'MZY-01', 1, ?)
       ON CONFLICT (month, part_no, location_code) DO UPDATE SET units = excluded.units`, [m, units]);
  }
  await store.run("DELETE FROM movements WHERE date > ?", [today]);

  await ctx.runPlan();
  const plan = await store.one<{ monthly_demand: number }>(
    "SELECT monthly_demand FROM plan_lines WHERE part_no = 'OF-100' AND location_code = 'MZY-01'");
  assert.ok(Math.abs(Number(plan?.monthly_demand) - 30) < 0.5, `plan forecast ${plan?.monthly_demand}`);
  const why = await call(OWNER, "GET", "reorder/why", undefined, { partNo: "OF-100", location: "MZY-01" });
  const w = why.body as { forecast: { monthly: number }; history: Array<{ month: string; units: number }> };
  assert.ok(Math.abs(w.forecast.monthly - 30) < 0.5, `why forecast ${w.forecast.monthly}`);
  assert.equal(w.history.at(-1)?.units, 1, "the chart still shows this month so far");
  const span = await ctx.u.demandSpan(3);
  assert.ok(Math.abs((60 + 1) / span.divisor - 30) < 1, `recent monthly rate ${61 / span.divisor}`);
});

test("demand data that stopped part way through an older month counts that share of it", async () => {
  const { makeUtil } = await import("./util.ts");
  const stub = (last: string) => ({ one: async (sql: string) => (sql.includes("fact_month") ? { m: "2026-06" } : { d: last }) });
  const at = (last: string) => makeUtil(stub(last) as never, () => "2027-01-02").demandSpan(3);
  assert.deepEqual([(await at("2026-06-15")).divisor, (await at("2026-06-15")).partial], [2.5, "2026-06"]);
  assert.deepEqual([(await at("2026-06-28")).divisor, (await at("2026-06-28")).partial], [3, null]);
});
