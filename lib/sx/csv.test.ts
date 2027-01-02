import { test } from "node:test";
import assert from "node:assert/strict";
import { csvCell, csvLines } from "./csv.ts";

test("formulas are neutralised, figures are not, commas are quoted", () => {
  for (const s of ["=1+1", "+cmd|x", "-2+3", "@SUM(A1)", "\t=1"]) assert.ok(csvCell(s).startsWith("'"), s);
  for (const s of ["-12", "+5.4%", "-1,234.00"]) assert.equal(csvCell(s).replace(/"/g, ""), s);
  assert.equal(csvCell(-5), "-5");
  assert.equal(csvLines([["a,b", 'say "x"', null]]), '"a,b","say ""x""",');
});
