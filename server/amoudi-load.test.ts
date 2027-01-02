/** Loading Al Amoudi's reports into the database. */
import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCtx } from "./ctx.ts";
import { loadLedger, loadSalesReport, type Ledger } from "./amoudi.ts";
import { rebuildFactMonth } from "./ingest.ts";

test("the sales report's markup prices the ledger's sales, and leaves a real price alone", async () => {
  const { store } = await buildCtx();
  const ledger: Ledger = {
    from: "2026-01-01", to: "2026-01-31", span: ["2026-01-05", "2026-01-05"], rows: 3, moves: 1,
    parts: [{ code: "P1", name: "OIL FILTER", partNo: "MK-1", brand: "", moves: [
      { date: "2026-01-05", type: "SALE", location: "ALA-01", docType: "CS", docNo: "1", party: "CASH ON HAND", cost: 10, qty: -1, balance: -1 },
    ] }],
  };
  const by = { filename: "t.xls", by: "test" };
  await store.run("DELETE FROM budgets WHERE dimension = 'company' AND key = 'ALA'");
  await store.run("INSERT INTO budgets (month, dimension, key, value, updated_by) VALUES ('2026-01', 'company', 'ALA', 5, NULL), ('2026-02', 'company', 'ALA', 6, 1)");
  await loadLedger(store, ledger, by);
  assert.deepEqual((await store.query<{ month: string }>("SELECT month FROM budgets WHERE dimension = 'company' AND key = 'ALA'")).map((b) => b.month),
    ["2026-02"], "a budget somebody typed in survives a file");

  /* The same part sold again that month, with its real price (a sales table, or Wisdom). */
  await store.run(
    `INSERT INTO movements (date, month, part_no, location_code, kind, qty, value, cost_value, source, ext_ref)
     VALUES ('2026-01-20', '2026-01', 'MK-1', 'ALA-01', 'sale', -1, 500, 300, 'file', 'real-1')`);
  await store.tx((t) => rebuildFactMonth(t, { months: ["2026-01"], locations: ["ALA-01"] }));

  await loadSalesReport(store, {
    from: "2026-01-01", to: "2026-01-31", mismatch: null,
    lines: [{ code: "014", name: "KHALID", location: "ALA-01", qty: 1, sales: 125, cost: 100 }],
    total: { qty: 1, sales: 125, cost: 100 },
  }, by);

  const f = await store.one<{ value: number }>(
    "SELECT value FROM fact_month WHERE month = '2026-01' AND part_no = 'MK-1' AND location_code = 'ALA-01'");
  /* The latest report held prices the ledger — the fixture's own may be later than this one. */
  const erp = await store.one<{ value: number }>("SELECT value FROM movements WHERE source = 'erp' AND part_no = 'MK-1'");
  assert.ok(Number(erp?.value) > 10, "the ledger's sale is priced above its cost of 10");
  assert.ok(Math.abs(Number(f?.value) - (Number(erp?.value) + 500)) < 0.01, "the ledger's priced sale plus the real 500");
});

test("a customer's return takes sales away, and stock sent back to a supplier is not a sale at all", async () => {
  const { store } = await buildCtx();
  const mv = (date: string, type: string, party: string, qty: number) =>
    ({ date, type, location: "ALA-01", docType: type.slice(0, 2), docNo: date.slice(8), party, cost: 10, qty, balance: 0 });
  const ledger: Ledger = {
    from: "2026-02-01", to: "2026-02-28", span: ["2026-02-02", "2026-02-20"], rows: 6, moves: 4,
    parts: [{ code: "P2", name: "BRAKE PAD", partNo: "MK-2", brand: "", moves: [
      mv("2026-02-02", "PURC", "ACME SUPPLIES", 10),
      mv("2026-02-05", "SALE", "AL NOOR GARAGE", -4),
      mv("2026-02-10", "SRET", "AL NOOR GARAGE", 1),
      mv("2026-02-20", "PRET", "ACME SUPPLIES", -2),
    ] }],
  };
  await loadLedger(store, ledger, { filename: "r.xls", by: "test" });
  const rows = await store.query<{ date: string; kind: string; value: number | null; cost_value: number }>(
    "SELECT date, kind, value, cost_value FROM movements WHERE part_no = 'MK-2' ORDER BY date");
  assert.deepEqual(rows.map((r) => r.kind), ["receipt", "sale", "return", "receipt"], "PRET is a receipt undone");
  const [, sale, ret] = rows;
  assert.ok(Number(sale.value) > 0 && Number(ret.value) < 0, `sale ${sale.value}, return ${ret.value}`);
  assert.equal(Number(ret.cost_value), -10);
  const f = await store.one<{ value: number; cost_value: number; receipts: number; returns_units: number }>(
    "SELECT value, cost_value, receipts, returns_units FROM fact_month WHERE month = '2026-02' AND part_no = 'MK-2'");
  assert.ok(Math.abs(Number(f!.value) - (Number(sale.value) + Number(ret.value))) < 0.01, "the month is net of the return");
  assert.equal(Number(f!.cost_value), 30, "4 sold less 1 returned, at 10");
  assert.equal(Number(f!.receipts), 8, "10 received less 2 sent back");
  assert.equal(Number((await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM customers WHERE name LIKE 'ACME%'"))!.n), 0, "a supplier is not made a customer");
});
