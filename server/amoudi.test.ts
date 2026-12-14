/** The Al Amoudi readers, on made-up cells shaped like the ERP's exports. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { crystalDate, readLedger, readSalesReport } from "./amoudi.ts";
import type { CellValue, Sheet } from "./sheets.ts";

/** Write an Excel day number the way Crystal does: one byte late. */
function shifted(serial: number): number {
  const real = new DataView(new ArrayBuffer(8));
  real.setFloat64(0, serial);
  const out = new DataView(new ArrayBuffer(8));
  for (let i = 0; i < 7; i++) out.setUint8(i, real.getUint8(i + 1));
  return out.getFloat64(0);
}
const sheet = (rows: CellValue[][]): Sheet => ({ name: "Sheet1", rows, formulas: new Map() });

test("a Crystal date is put back to the exact day", () => {
  assert.equal(crystalDate(shifted(46023)), "2026-01-01");
  assert.equal(crystalDate(shifted(46203)), "2026-06-30");
  assert.ok(Math.abs(shifted(46023)) > 1e100, "the shifted value is the nonsense every reader shows");
  assert.equal(crystalDate(12.5), null, "a value that is not a shifted whole day is refused");
});

test("the ledger reads parts, dates and its own balance check", () => {
  const rows: CellValue[][] = [
    ["Date From 01/01/2026 To 30/06/2026"],
    ["Doc.Date", "Type", "Doc.No.", null, "Reference", null, null, "Cost", "In-Qty", "Out-Qty", "Balance"],
    ["P1 ", null, "OIL FILTER", null, null, "ABC-1", null, null, "BRAND"],
    [shifted(46023), "OPEN", null, null, null, "OPENING STOCK", null, 0, 3, null, 3],
    [shifted(46030), "SALE/LOC", "SH", "CS", "12", "CASH ON HAND", null, 10, -2, 2, 1],
  ];
  const l = readLedger(sheet(rows));
  assert.equal(l.parts.length, 1);
  assert.deepEqual(l.span, ["2026-01-01", "2026-01-08"]);
  assert.equal(l.parts[0].moves[1].location, "ALA-01");

  const wrong = rows.map((r) => [...r]);
  wrong[4][10] = 5;
  assert.throws(() => readLedger(sheet(wrong)), /do not add up/);

  const outside = rows.map((r) => [...r]);
  outside[4][0] = shifted(46300);
  assert.throws(() => readLedger(sheet(outside)), /cannot read as a day between/);
});

test("the sales report reads divisions and salesmen and keeps the printed total", () => {
  const line = (code: string | null, name: string | null, qty: number, sales: number, cost: number): CellValue[] =>
    [code, name, null, null, null, null, null, null, qty, null, sales, cost];
  const r = readSalesReport(sheet([
    [null, null, null, "Group by ... ", "Division,SalesMan, ,*InvoiceDate Between*:01/01/2026 and 30/06/2026"],
    [null, "SH  ", null, null, "SHOP"],
    line("014 ", "KHALID", 10, 1000, 800),
    line(null, null, 10, 1000, 800),
    line("BR  ", "BRANCH", 5, 500, 400),
    line("21  ", "SAKIL", 5, 501, 400),
    line(null, null, 5, 500, 400),
    line(null, "Print Date", 15, 1500, 1200),
  ]));
  assert.equal(r.from, "2026-01-01");
  assert.deepEqual(r.lines.map((l) => [l.name, l.location]), [["KHALID", "ALA-01"], ["SAKIL", "ALA-BR"]]);
  assert.equal(r.total.sales, 1500, "the total is the report's, as printed");
  assert.match(r.mismatch ?? "", /1,501/);
});
