import test from "node:test";
import assert from "node:assert/strict";
import { gratuity, leaveOwed } from "./gratuity.ts";

const g = (startedOn: string, endedOn: string, unpaidDays = 0, monthlyBasic = 3000) => gratuity({ startedOn, endedOn, monthlyBasic, unpaidDays });

test("under a year of service earns nothing", () => {
  assert.equal(g("2025-01-01", "2025-12-30").amount, 0);
});

test("exactly one year is 21 days' basic pay, leap year or not", () => {
  for (const [a, b] of [["2025-01-01", "2025-12-31"], ["2024-01-01", "2024-12-31"]]) {
    assert.deepEqual([g(a, b).years, g(a, b).amount], [1, 2100]);
  }
});

test("exactly five years is 105 days; after that a year is 30", () => {
  assert.equal(g("2020-03-15", "2025-03-14").amount, 10_500);
  assert.equal(g("2020-03-15", "2027-03-14").amount, 16_500);
});

test("part years are pro rata", () => {
  assert.equal(g("2025-01-01", "2026-07-02").gratuityDays, 21 * (1 + 183 / 365));
});

test("capped at two years' pay", () => {
  const r = g("1990-01-01", "2025-12-31");
  assert.deepEqual([r.amount, r.capped], [72_000, true]);
});

test("unpaid days are not service", () => {
  assert.equal(g("2025-01-01", "2025-12-31", 1).amount, 0);
  assert.equal(g("2025-01-01", "2026-01-10", 10).amount, 2100);
  assert.equal(g("2025-01-01", "2025-01-31", 400).years, 0);
});

test("unused leave is what was earned by the last day, not the whole year's allowance", () => {
  const o = { yearFrom: "2026-01-01", perYear: 30, carried: 0, taken: 0 };
  assert.equal(leaveOwed({ ...o, endedOn: "2026-01-31" }), 2.5);
  assert.equal(leaveOwed({ ...o, endedOn: "2026-12-31" }), 30);
  assert.equal(leaveOwed({ ...o, endedOn: "2026-12-31", carried: 5, taken: 12 }), 23);
  assert.equal(leaveOwed({ ...o, endedOn: "2027-01-31" }), 32.5, "notice that runs into the next leave year");
  assert.equal(leaveOwed({ ...o, endedOn: "2026-01-31", taken: 10 }), 0, "never owed back");
});
