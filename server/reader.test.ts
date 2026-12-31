/**
 * The Wisdom reader end to end (reader/wisdom-reader.mjs, reader/simulate.mjs):
 * simulated ERP exports → the reader → POST ingest/batch → the figures.
 * Nothing leaves the process: the reader's fetch is the gateway.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pf-reader-"));
process.env.PF_DB_FILE = join(dir, "reader.db");
process.env.PF_PRELOAD = "off";
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;

const { getCtx } = await import("./ctx.ts");
const { handle } = await import("./gateway.ts");
const { userToSession, sessionFromApiKey } = await import("./session.ts");
const { shiftIso } = await import("./ingest.ts");
// @ts-expect-error a plain .mjs program, typed by use
const reader = await import("../reader/wisdom-reader.mjs");
// @ts-expect-error a plain .mjs program, typed by use
const sim = await import("../reader/simulate.mjs");
const { readFileSync } = await import("node:fs");

const ctx = await getCtx();
const store = ctx.store;
test.after(async () => { await store.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }); });

for (const [k, ours] of Object.entries(sim.STORE_MAP as Record<string, string>)) {
  await store.run("UPDATE locations SET erp_code = ? WHERE code = ?", [k.split("|")[1], ours]);
}
await store.run(
  `INSERT INTO users (email, name, role, password_hash, password_salt, active, two_factor_enabled, created_at) VALUES ('owner@reader.test', 'owner', 'owner', 'x', 'x', 1, 0, ?)`, [Date.now()]);
const ownerRow = await store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
  "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = 'owner@reader.test'");
const OWNER = await userToSession(ctx, ownerRow!);
const made = await handle({ method: "POST", path: "ingest/key", query: {}, body: { name: "reader test" }, user: OWNER, headers: {} });
const READER = (await sessionFromApiKey(ctx, (made.body as { token: string }).token))!.user;

/* The reader's network: every POST goes to the gateway as the key's session. */
const fetchImpl = async (url: string, init: { body: string }) => {
  const path = new URL(url).pathname.replace(/^\/api\/data\//, "");
  const out = await handle({ method: "POST", path, query: {}, body: JSON.parse(init.body), user: READER, headers: {} });
  return { status: out.status, ok: out.status === 200, json: async () => out.body };
};

const exports_ = sim.simulate({ months: 3, items: 80, seed: 11, end: "2026-11" });
const cfg = JSON.parse(readFileSync(new URL("../reader/reader.sim.json", import.meta.url), "utf8"));
cfg.server = "http://reader.test"; cfg.key = "in-process"; cfg.stateFile = join(dir, "state.json"); cfg.retryWaitsMs = [];
const source = {
  label: "the simulated exports",
  async read(kind: string) { const f = exports_.files[`${kind}.csv`]; return f ? reader.parseCsv(f) : null; },
  async close() {},
};
const quiet = { log: () => {} };
const sum = async (sql: string, p: unknown[] = []) => Number((await store.one<{ v: number }>(sql, p as never))?.v ?? 0);

test("csv: quoted commas, doubled quotes and line breaks inside a cell", () => {
  assert.deepEqual(reader.parseCsv('A,B\r\n"x, y","say ""hi"""\n"two\nlines",3\n'), [{ A: "x, y", B: 'say "hi"' }, { A: "two\nlines", B: "3" }]);
});

test("a map translates Wisdom's codes, dates and blanks, and a bad row is named before it is sent", () => {
  const map = cfg.kinds.sales.map;
  const row = reader.mapRow("sales", { CompanyId: "RDS", DocType: "CRN", DocNo: "C1", LineNo: "1", DocDate: "05/11/2026", StoreCode: "01", ItemCode: "X", Qty: "-1", NetAmount: "-1,250.50", CostAmount: "0", CustomerCode: "" }, map,
    { dateFormat: "dmy", zeroIsUnknown: ["cost"] });
  assert.deepEqual(row, { company: "RDS", docType: "credit", docNo: "C1", lineNo: "1", date: "2026-11-05", storeCode: "01", itemCode: "X", qty: -1, netValue: -1250.5 });
  assert.equal(reader.checkRow("sales", row), null);
  assert.match(reader.checkRow("sales", { ...row, docType: "XX" }), /must be invoice or credit/);
  assert.match(reader.checkRow("sales", { ...row, date: undefined }), /missing date/);
  assert.equal(reader.toTimestamp("2026-12-15 06:00:00"), "2026-12-15T06:00:00+04:00");
});

test("a timestamp moved back keeps its offset", () => {
  assert.equal(shiftIso("2026-12-15T06:00:00+04:00", -2 * 3_600_000), "2026-12-15T04:00:00+04:00");
  assert.equal(shiftIso("2026-12-15T01:00:00.000Z", -2 * 3_600_000), "2026-12-14T23:00:00.000Z");
});

test("the first load: every kind in order, the totals agree with the ERP's, and the one unknown item is held", async () => {
  /* Months already loaded from a file for one shop: Wisdom must replace them, not add to them. */
  await store.run(`INSERT INTO parts (part_no, name, part_group, status, created_at) VALUES ('OLD-1', 'Old line', 'General', 'current', ?)`, [Date.now()]);
  await store.run(
    `INSERT INTO movements (date, month, part_no, location_code, kind, qty, value, cost_value, source, ext_ref)
     VALUES ('2026-10-15', '2026-10', 'OLD-1', 'RDS-01', 'sale', -3, 999, 500, 'file', 'old-file-1'),
            ('2026-08-15', '2026-08', 'OLD-1', 'RDS-01', 'sale', -1, 111, 50, 'file', 'old-file-0')`);

  const dry = await reader.run(cfg, { source, dryRun: true, ...quiet });
  assert.equal(dry.kinds.reduce((a: number, k: { refusedHere: number }) => a + k.refusedHere, 0), 0, "every simulated row is sendable");
  assert.equal(Number((await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM movements WHERE source = 'wisdom'"))!.n), 0, "a dry run sends nothing");

  const r = await reader.run(cfg, { source, fetchImpl, ...quiet });
  const by = Object.fromEntries(r.kinds.map((k: { kind: string }) => [k.kind, k]));
  assert.deepEqual(r.kinds.map((k: { kind: string }) => k.kind), ["stores", "suppliers", "items", "customers", "employees", "sales", "movements", "stock"]);
  assert.equal(by.sales.quarantined, 1, "the line for an item the master never listed");
  assert.equal(by.sales.published, exports_.counts.salesLines - 1);
  assert.equal(by.stock.published, exports_.counts.stockLines);

  /* our sums against the simulator's own, shop by shop and month by month */
  for (const t of exports_.totals as Array<{ company: string; storeCode: string; month: string; lines: number; netValue: number }>) {
    const loc = (sim.STORE_MAP as Record<string, string>)[`${t.company}|${t.storeCode}`];
    const v = await sum("SELECT SUM(value) AS v FROM movements WHERE source = 'wisdom' AND kind IN ('sale','return') AND location_code = ? AND month = ?", [loc, t.month]);
    assert.ok(Math.abs(v - t.netValue) < 0.01, `${loc} ${t.month}: ${v} vs ${t.netValue}`);
    const f = await sum("SELECT SUM(value) AS v FROM fact_month WHERE location_code = ? AND month = ?", [loc, t.month]);
    assert.ok(Math.abs(f - t.netValue) < 0.01, `fact_month ${loc} ${t.month}: ${f} vs ${t.netValue}`);
  }

  /* one source per shop: the file's October sale went, its August one (before Wisdom's first day) stayed */
  assert.equal(await sum("SELECT COUNT(*) AS v FROM movements WHERE ext_ref = 'old-file-1'"), 0, "the file's line inside Wisdom's days is gone");
  assert.equal(await sum("SELECT COUNT(*) AS v FROM movements WHERE ext_ref = 'old-file-0'"), 1, "the line before Wisdom's first day stays");

  /* the reader's control totals arrived, and every shop and month agrees */
  const rec = await handle({ method: "GET", path: "ingest/reconcile", query: {}, body: undefined, user: OWNER, headers: {} });
  const shops = (rec.body as { shops: Array<{ code: string; months: Array<{ matches: boolean; difference: number }>; unmatched: number; held: number }> }).shops;
  const rds = shops.find((s) => s.code === "RDS-01")!;
  assert.equal(rds.months.length, 3);
  /* ...except the month holding the one line in quarantine: the reconciliation shows exactly that line missing */
  const off = shops.flatMap((s) => s.months.filter((m) => !m.matches).map((m) => ({ shop: s.code, ...m })));
  assert.equal(off.length, 1, JSON.stringify(off));
  assert.deepEqual([off[0].shop, off[0].difference], ["RDS-01", -50]);
});

test("the same run again writes nothing, and a file for Wisdom's days is refused line by line", async () => {
  const before = await sum("SELECT COUNT(*) AS v FROM movements");
  const r = await reader.run(cfg, { source, fetchImpl, ...quiet });
  const sales = r.kinds.find((k: { kind: string }) => k.kind === "sales");
  assert.equal(sales.published, 0);
  assert.equal(await sum("SELECT COUNT(*) AS v FROM movements"), before);

  const imp = await handle({ method: "POST", path: "data/import", query: {}, user: OWNER, headers: {}, body: {
    kind: "sales", filename: "late.csv", dateFormat: "YYYY-MM-DD", apply: true,
    rows: [{ store: "RDS-01", date: "2026-11-10", item: "OLD-1", qty: "2", value: "80", invoice: "F-1" }],
  } });
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  assert.equal(await sum("SELECT COUNT(*) AS v FROM movements WHERE source = 'file' AND date = '2026-11-10'"), 0, "not loaded");
});

test("a whole stock snapshot zeroes what it no longer lists, but not a line from its own earlier batch", async () => {
  const at = "2027-06-20T06:00:00+04:00";
  const push = (rows: unknown[], extra: Record<string, unknown>, id: string) =>
    handle({ method: "POST", path: "ingest/batch", query: {}, user: READER, headers: {}, body: { kind: "stock", batchId: id, rows, ...extra } });
  const two = await store.query<{ part_no: string }>("SELECT part_no FROM stock_lines WHERE location_code = 'RDS-01' AND on_hand <> 0 ORDER BY part_no LIMIT 2");
  const [a, b] = two.map((x) => x.part_no);
  /* the snapshot's first batch, then its last a few minutes later */
  assert.equal((await push([{ company: "RDS", storeCode: "01", itemCode: a, onHand: 7, snapshotAt: at }], {}, "snap-1")).status, 200);
  assert.equal((await push([{ company: "RDS", storeCode: "01", itemCode: b, onHand: 9, snapshotAt: "2027-06-20T06:04:00+04:00" }], { final: true }, "snap-2")).status, 200);
  const left = await store.query<{ part_no: string; on_hand: number }>("SELECT part_no, on_hand FROM stock_lines WHERE location_code = 'RDS-01' AND on_hand <> 0 ORDER BY part_no");
  assert.deepEqual(left.map((l) => [l.part_no, Number(l.on_hand)]).sort(), [[a, 7], [b, 9]].sort(), "only the two lines the snapshot listed are on the shelf");
});

test("a quiet shop is reported once a day to the people who manage data", async () => {
  const { runJob } = await import("./jobs.ts");
  await store.run("UPDATE ingest_store_sync SET last_at = ? WHERE connector = 'wisdom' AND kind = 'sales' AND location_code = 'MRS-01'", [Date.now() - 5 * 86_400_000]);
  const first = await runJob(ctx, "feed.watch", "console");
  assert.match(String(first.detail ?? ""), /MARS/);
  const note = await store.one<{ title: string }>("SELECT title FROM notifications WHERE kind = 'data' AND user_id = ? ORDER BY id DESC LIMIT 1", [OWNER.id]);
  assert.equal(note?.title, "A shop's figures have stopped arriving");
  assert.match(String((await runJob(ctx, "feed.watch", "console")).detail ?? ""), /Already reported today/);
});
