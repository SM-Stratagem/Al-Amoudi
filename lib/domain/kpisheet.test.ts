/** The three things a hand-kept KPI sheet does wrong, and the proof that each
 *  check finds them by measuring rather than by being told. Every name here is
 *  made up: no real person belongs in a test. */
import test from "node:test";
import assert from "node:assert/strict";

import { contradictions, basisBreak, statusRule, spanMonths, type TrackerMonth, type TrackerPeriod } from "./kpisheet.ts";

const month = (m: string, over: Partial<TrackerMonth> = {}): TrackerMonth => ({
  employee: "A. Storeman", store: "Depot", month: m,
  targetPct: 120, gate: "Pass", marginPct: 20,
  costOfSales: 100_000, purchases: 90_000, status: "Eligible", note: null,
  ...over,
});

const period = (over: Partial<TrackerPeriod> = {}): TrackerPeriod => ({
  employee: "A. Storeman", periodType: "Year", start: "2026-01-01", end: "2026-12-01",
  observed: 12, eligible: 4, review: 8, recentStatus: "Eligible", answer: "NO",
  ...over,
});

const MONEY = [
  { key: "costOfSales", label: "cost of sales" },
  { key: "purchases", label: "purchases" },
] as const;
const SANITY = { key: "targetPct", label: "sales target achieved" } as const;

test("months are counted inclusively at both ends", () => {
  assert.equal(spanMonths("2026-01-01", "2026-12-01"), 12);
  assert.equal(spanMonths("2026-07-01", "2026-12-01"), 6);
});

/* ------------------------------------------------------------ contradiction */

test("two rows with the same figures and opposite answers are caught", () => {
  const found = contradictions([period({ periodType: "Quarter", answer: "YES" }), period()]);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, "contradiction");
  assert.match(found[0].detail, /two labels are describing one period/);
});

test("rows that differ in a figure are not a contradiction", () => {
  const found = contradictions([
    period({ periodType: "6M", start: "2026-07-01", observed: 6, eligible: 4, review: 2, answer: "YES" }),
    period(),
  ]);
  assert.deepEqual(found, []);
});

test("the labels are never looked at — rows that share one disagree just as loudly", () => {
  const found = contradictions([period({ answer: "YES" }), period()]);
  assert.equal(found.length, 1, "same label, same figures, opposite answers");
});

/* -------------------------------------------------------------- basis break */

test("a step far outside the series is found, and the month named", () => {
  const rows = [
    month("2026-01", { costOfSales: 1_000_000, purchases: 1_100_000 }),
    month("2026-02", { costOfSales: 960_000, purchases: 1_150_000 }),
    month("2026-03", { costOfSales: 870_000, purchases: 1_150_000 }),
    month("2026-04", { costOfSales: 117_000, purchases: 116_000 }),
    month("2026-05", { costOfSales: 149_000, purchases: 171_000 }),
    month("2026-06", { costOfSales: 135_000, purchases: 142_000 }),
  ];
  const found = basisBreak(rows, [...MONEY], SANITY);
  assert.equal(found.length, 1);
  assert.equal(found[0].month, "2026-04");
  assert.match(found[0].subject, /cost of sales and purchases/);
  assert.match(found[0].detail, /the measurement changed/);
});

test("a series that only wobbles is left alone", () => {
  const rows = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"].map((m, i) =>
    month(m, { costOfSales: 100_000 + i * 9_000, purchases: 90_000 - i * 5_000 }));
  assert.deepEqual(basisBreak(rows, [...MONEY], SANITY), []);
});

test("when sales step with the money, it is reported as possibly real trade", () => {
  const rows = [
    month("2026-01", { costOfSales: 900_000, purchases: 900_000, targetPct: 120 }),
    month("2026-02", { costOfSales: 880_000, purchases: 890_000, targetPct: 118 }),
    month("2026-03", { costOfSales: 870_000, purchases: 880_000, targetPct: 121 }),
    month("2026-04", { costOfSales: 100_000, purchases: 100_000, targetPct: 14 }),
    month("2026-05", { costOfSales: 110_000, purchases: 105_000, targetPct: 15 }),
  ];
  const found = basisBreak(rows, [...MONEY], SANITY);
  assert.equal(found.length, 1);
  assert.match(found[0].detail, /may be real trade/);
});

/* -------------------------------------------------------------- status rule */

const dominancePair = () => [
  month("2026-08", { targetPct: 138.86, marginPct: 17.34, costOfSales: 172_608, purchases: 204_451, status: "Review" }),
  month("2026-09", { targetPct: 113.85, marginPct: 15.64, costOfSales: 144_077, purchases: 128_528, status: "Eligible" }),
];

test("a month better on every column and marked worse proves no rule on them exists", () => {
  const { finding, defects } = statusRule(dominancePair());
  assert.deepEqual(finding.dominance, [{ worse: "2026-08", better: "2026-09" }]);
  assert.equal(defects[0].kind, "status_rule");
  assert.match(defects[0].detail, /No threshold on those three columns can produce that/);
});

test("the rule that does reproduce the column is named, and so is the column it never used", () => {
  const rows = [
    month("2026-01", { gate: "Fail", costOfSales: 1_022_966, purchases: 1_163_429, status: "Review" }),
    /* the gate is the only thing wrong with this one: it spent less than it
       sold, so the purchases term cannot explain it */
    month("2026-04", { gate: "Fail", costOfSales: 117_383, purchases: 116_395, status: "Review" }),
    ...dominancePair(),
    month("2026-10", { costOfSales: 116_635, purchases: 38_750, status: "Eligible" }),
  ];
  const { finding } = statusRule(rows);
  assert.equal(finding.reproduces, true);
  assert.deepEqual(finding.terms.map((t) => t.column).sort(),
    ["discipline gate", "purchases against cost of sales"]);
  assert.ok(finding.idle.includes("sales target achieved"), "no bar on target % was ever needed");
  assert.ok(finding.idle.includes("rolling 3-month margin"));
});

test("a Review month nothing explains is reported as unexplained, not fitted", () => {
  const rows = [
    month("2026-01", { status: "Review" }),            // identical to the Eligible one below
    month("2026-02", { status: "Eligible" }),
  ];
  const { finding, defects } = statusRule(rows);
  assert.equal(finding.reproduces, false);
  assert.deepEqual(finding.uncovered, ["2026-01"]);
  assert.match(defects.at(-1)!.headline, /No rule on these columns reproduces/);
});

test("a term that would also catch an Eligible month is refused", () => {
  /* purchases > cost of sales is true of the Eligible month too, so it may
     not be used to explain the Review one. */
  const rows = [
    month("2026-01", { costOfSales: 100, purchases: 200, status: "Review" }),
    month("2026-02", { costOfSales: 100, purchases: 200, status: "Eligible" }),
  ];
  const { finding } = statusRule(rows);
  assert.equal(finding.terms.length, 0);
  assert.deepEqual(finding.uncovered, ["2026-01"]);
});
