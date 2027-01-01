/** §14 — unit tests for every formula in §9, including the "cannot be
 *  measured" and "needs data" branches. Hard rule 1 is what most of these
 *  exist to protect: unknown is null, never 0. */
import test from "node:test";
import assert from "node:assert/strict";

import { forecast, croston, seasonality, isIntermittent, cleanHistory, backTest, type History } from "./forecast.ts";
import { leadTime, orderPlan, fillToTargetCover, fitToBudget, modeAdvice, depotSend, SERVICE_BY_CLASS } from "./replenish.ts";
import {
  fillRate, firstPickRate, weeksOfStock, daysOfCover, stockStatus, movementClass,
  movementVerdict, provision, estimatedLostSales, expectedReorder, qualityScore, bucketFor,
} from "./metrics.ts";
import { walkForward, walkBackward, fullChain, findLoops, poolAlongChain, type ChainPart } from "./supersession.ts";
import { mean, sum, stdev, zFromServiceLevel, isAvailable } from "./types.ts";

const months = (n: number) => Array.from({ length: n }, (_, i) =>
  `2025-${String((i % 12) + 1).padStart(2, "0")}`);

/* ================================================================ helpers */

test("mean and sum return null rather than 0 when there is nothing to average", () => {
  assert.equal(mean([]), null);
  assert.equal(mean([null, undefined]), null);
  assert.equal(sum([]), null);
  assert.equal(mean([2, null, 4]), 3);
  assert.equal(sum([2, null, 4]), 6);
});

test("stdev needs two points", () => {
  assert.equal(stdev([5]), null);
  assert.ok((stdev([2, 4, 4, 4, 5, 5, 7, 9]) ?? 0) > 2);
});

test("a service level becomes a sensible z-score", () => {
  assert.ok(Math.abs(zFromServiceLevel(0.95) - 1.645) < 0.01);
  assert.ok(Math.abs(zFromServiceLevel(0.98) - 2.054) < 0.01);
  assert.ok(zFromServiceLevel(0.98) > zFromServiceLevel(0.9));
});

/* =============================================================== forecast */

test("forecast refuses rather than guesses when history is thin", () => {
  const r = forecast([{ month: "2025-01", units: 4 }]);
  assert.equal(r.available, false);
  if (!r.available) assert.match(r.reason, /only 1 month/);
});

test("forecast reads steady demand", () => {
  const h: History[] = months(12).map((m) => ({ month: m, units: 10 }));
  const r = forecast(h);
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.ok(Math.abs(r.monthly - 10) < 1.5);
    assert.equal(r.intermittent, false);
    assert.ok(r.steps.length > 3, "it must be able to explain itself");
    assert.match(r.summary, /units a month/);
  }
});

test("stop-start demand is recognised and Croston is the default for it", () => {
  const h: History[] = months(18).map((m, i) => ({ month: m, units: i % 5 === 0 ? 3 : 0 }));
  assert.equal(isIntermittent(h), true);
  const r = forecast(h);
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.equal(r.intermittent, true);
    assert.ok(r.monthly > 0 && r.monthly < 3);
  }
});

test("croston returns null when there are too few demands to fit", () => {
  assert.equal(croston([{ month: "2025-01", units: 0 }, { month: "2025-02", units: 0 }]), null);
  const c = croston(months(12).map((m, i) => ({ month: m, units: i % 3 === 0 ? 6 : 0 })));
  assert.ok(c && c.rate > 0 && c.interval >= 1);
});

test("a stock-out month is lifted rather than read as low demand", () => {
  const h: History[] = months(6).map((m, i) => ({ month: m, units: i === 3 ? 0 : 10 }));
  const cleaned = cleanHistory(h, { stockoutMonths: new Set([h[3].month]) });
  assert.ok((cleaned[3].units ?? 0) > 5, "an empty bin is not low demand");
});

test("a spike is capped so it does not distort the fit", () => {
  const h: History[] = [...months(11).map((m) => ({ month: m, units: 10 })), { month: "2025-12", units: 900 }];
  const cleaned = cleanHistory(h);
  assert.ok((cleaned[11].units ?? 0) < 900);
});

test("seasonality falls back to the group pattern when history is thin", () => {
  const group = Array.from({ length: 12 }, (_, i) => (i >= 4 && i <= 7 ? 1.6 : 0.8));
  const s = seasonality(months(4).map((m) => ({ month: m, units: 5 })), group);
  assert.deepEqual(s, group);
  assert.equal(seasonality([{ month: "2025-01", units: 1 }], null), null);
});

test("the honest score is measured against what actually sold", () => {
  const h: History[] = months(12).map((m, i) => ({ month: m, units: 10 + i }));
  const err = backTest(h, (past) => mean(past.slice(-3).map((x) => x.units)));
  assert.ok(err !== null && err >= 0);
});

/* ============================================================== lead time */

test("lead time: the first rule that applies wins, and says which", () => {
  const base = {
    mode: "sea" as const, standardProductionDays: 45, standardTransitDays: 20, modeTransitDays: 20,
  };
  assert.equal(leadTime({ ...base }).source, "standard");
  assert.equal(leadTime({ ...base, supplierProductionDays: 30 }).source, "supplier");
  assert.equal(leadTime({ ...base, supplierProductionDays: 30, groupProductionDays: 25 }).source, "group");
  assert.equal(leadTime({ ...base, groupProductionDays: 25, partProductionDays: 15 }).source, "part+mode");
  assert.equal(leadTime({ ...base, partTotalDays: 40 }).source, "part");

  const observed = leadTime({ ...base, useObserved: true, observedDays: [60, 62, 58, 61, 64] });
  assert.equal(observed.source, "observed");
  assert.equal(observed.days, 61);
});

test("lead time explains itself", () => {
  const l = leadTime({ mode: "air", standardProductionDays: 45, standardTransitDays: 20, modeTransitDays: 5 });
  assert.equal(l.days, 50);
  assert.ok(l.steps.length >= 2);
  assert.match(l.sourceLabel, /standard/);
});

/* ============================================================ order plan */

test("order plan refuses when there is no demand or no tracked balance", () => {
  const r1 = orderPlan({
    dailyDemand: null, leadDays: 60, reviewDays: 7, movementClass: "B", onHand: 10, onOrder: 0,
  });
  assert.equal(r1.available, false);
  if (!r1.available) assert.match(r1.reason, /no demand on record/i);

  const r2 = orderPlan({
    dailyDemand: 1, leadDays: 60, reviewDays: 7, movementClass: "B", onHand: null, onOrder: 0,
  });
  assert.equal(r2.available, false);
  if (!r2.available) assert.match(r2.reason, /not tracked/i);
});

test("order plan covers the window plus a buffer, and explains every step", () => {
  const r = orderPlan({
    dailyDemand: 2, demandStdev: 0.5, leadDays: 60, leadDaysStdev: 8,
    reviewDays: 7, movementClass: "A", onHand: 40, onOrder: 0, packSize: 12,
  });
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.ok(r.expectedDemand > 130 && r.expectedDemand < 140, "2 a day over 67 days");
    assert.ok(r.safetyUnits > 0);
    assert.equal(r.suggestedQty % 12, 0, "rounded to a whole pack");
    assert.ok(r.steps.some((s) => /pack/i.test(s.label)));
    assert.ok(r.steps.some((s) => /Service target/i.test(s.label)));
    assert.match(r.reason, /stock lasts/);
    assert.equal(r.serviceLevel, SERVICE_BY_CLASS.A);
  }
});

test("a class A part is held to a higher service level than a class D part", () => {
  const make = (cls: "A" | "D") => orderPlan({
    dailyDemand: 2, demandStdev: 1, leadDays: 60, reviewDays: 7,
    movementClass: cls, onHand: 0, onOrder: 0,
  });
  const a = make("A"), d = make("D");
  assert.ok(isAvailable(a) && isAvailable(d));
  if (isAvailable(a) && isAvailable(d)) assert.ok(a.safetyUnits > d.safetyUnits);
});

test("with no measured variation the buffer is explained, not invented", () => {
  const r = orderPlan({
    dailyDemand: 2, leadDays: 60, reviewDays: 7, movementClass: "B", onHand: 0, onOrder: 0,
  });
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.ok(r.steps.some((s) => /too little history/i.test(s.note ?? "")));
  }
});

test("a same-day re-plan keeps the earlier figure when it barely moved", () => {
  const args = {
    dailyDemand: 2, demandStdev: 0.4, leadDays: 60, reviewDays: 7,
    movementClass: "B" as const, onHand: 40, onOrder: 0, packSize: 12,
  };
  const first = orderPlan(args);
  assert.ok(isAvailable(first));
  if (!isAvailable(first)) return;
  const again = orderPlan({ ...args, onHand: 41, previousQty: first.suggestedQty });
  assert.ok(isAvailable(again));
  if (isAvailable(again)) assert.equal(again.suggestedQty, first.suggestedQty);
});

test("fill to target cover returns null rather than 0 when it cannot be worked out", () => {
  assert.equal(fillToTargetCover({ dailyDemand: null, leadDays: 60, targetCoverDays: 90, onHand: 10, onOrder: 0 }), null);
  assert.equal(fillToTargetCover({ dailyDemand: 1, leadDays: 60, targetCoverDays: 90, onHand: null, onOrder: 0 }), null);
  const q = fillToTargetCover({ dailyDemand: 1, leadDays: 60, targetCoverDays: 90, onHand: 10, onOrder: 0, packSize: 10 });
  assert.equal(q, 140);
});

/* ========================================================== fit to budget */

test("fit to budget fills the most urgent first and reports what it could not price", () => {
  const lines = [
    { key: "a", suggestedQty: 100, coverDays: 5, leadDays: 60, packSize: 10, unitCost: 2 },
    { key: "b", suggestedQty: 100, coverDays: 200, leadDays: 60, packSize: 10, unitCost: 2 },
    { key: "c", suggestedQty: 50, coverDays: 1, leadDays: 60, packSize: 10, unitCost: null },
  ];
  const units = fitToBudget(lines, 120, "units");
  assert.equal(units.usedUnits, 120);
  /* c is the most urgent (one day of cover against a 60-day lead), so it is
     filled whole first; a takes what is left. b, with 200 days of cover, gets
     nothing. */
  assert.equal(units.lines.find((l) => l.key === "c")!.qty, 50);
  assert.equal(units.lines.find((l) => l.key === "a")!.qty, 70);
  assert.equal(units.lines.find((l) => l.key === "b")!.qty, 0);

  const money = fitToBudget(lines, 200, "money");
  assert.deepEqual(money.unknownCost, ["c"]);
  assert.match(money.summary, /no cost on record/);
  assert.equal(money.fullNeedValue, null, "a full need cannot be valued when a cost is missing");
});

/* ============================================================ mode advice */

test("mode advice takes the cheapest that arrives in time, else the fastest", () => {
  const options = [
    { mode: "sea" as const, leadDays: 65, freightPerKg: 0.9 },
    { mode: "air" as const, leadDays: 50, freightPerKg: 4.5 },
  ];
  const inTime = modeAdvice({ today: "2026-01-01", runsOutOn: "2026-04-01", options, preference: ["sea", "air"] });
  assert.ok(isAvailable(inTime));
  if (isAvailable(inTime)) {
    assert.equal(inTime.mode, "sea");
    assert.match(inTime.reason, /before stock runs out/);
  }

  const tooLate = modeAdvice({ today: "2026-01-01", runsOutOn: "2026-01-20", options, preference: ["sea", "air"] });
  assert.ok(isAvailable(tooLate));
  if (isAvailable(tooLate)) {
    assert.equal(tooLate.mode, "air", "nothing arrives in time, so take the fastest");
    assert.equal(tooLate.inTime, false);
  }

  const none = modeAdvice({ today: "2026-01-01", runsOutOn: null, options: [], preference: [] });
  assert.equal(none.available, false);
});

/* ======================================================== CDC to depot */

test("depot send chooses VOR when branch fill rate is below target", () => {
  const base = {
    dailyDemand: 2, depotStock: 500, roadDays: 3, airDays: 1,
    targetCoverDays: 90, fillRateTarget: 85, today: "2026-01-01",
  };
  const road = depotSend({ ...base, branchFillRate: 0.95 });
  assert.ok(isAvailable(road));
  if (isAvailable(road)) assert.equal(road.mode, "road");

  const vor = depotSend({ ...base, branchFillRate: 0.6 });
  assert.ok(isAvailable(vor));
  if (isAvailable(vor)) {
    assert.equal(vor.mode, "vor");
    assert.match(vor.reason, /below the 85% target/);
  }

  const outSoon = depotSend({ ...base, depotStock: 2, branchFillRate: 0.99 });
  assert.ok(isAvailable(outSoon));
  if (isAvailable(outSoon)) assert.equal(outSoon.mode, "vor");

  const untracked = depotSend({ ...base, depotStock: null, branchFillRate: 0.9 });
  assert.equal(untracked.available, false);
  if (!untracked.available) assert.match(untracked.reason, /not tracked/);
});

/* ============================================================= fill rate */

test("fill rate counts only locations that carry the part", () => {
  const r = fillRate([
    { locationCode: "A", carries: true, onHand: 5, reported: true },
    { locationCode: "B", carries: true, onHand: 0, reported: true },
    { locationCode: "C", carries: false, onHand: 0, reported: true },
  ]);
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.equal(r.carrying, 2);
    assert.equal(r.rate, 0.5);
  }
});

test("a location that did not report is listed, never counted as empty", () => {
  const r = fillRate([
    { locationCode: "A", carries: true, onHand: 5, reported: true },
    { locationCode: "B", carries: true, onHand: null, reported: false },
  ]);
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.equal(r.rate, 1, "the quiet branch must not drag the rate down");
    assert.deepEqual(r.notReported, ["B"]);
  }
});

test("a negative balance counts as empty, and is flagged", () => {
  const r = fillRate([
    { locationCode: "A", carries: true, onHand: -3, reported: true },
    { locationCode: "B", carries: true, onHand: 4, reported: true },
  ]);
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.equal(r.rate, 0.5);
    assert.deepEqual(r.negative, ["A"]);
  }
});

test("fill rate refuses when nothing carries the part or nothing reported", () => {
  const none = fillRate([{ locationCode: "A", carries: false, onHand: 1, reported: true }]);
  assert.equal(none.available, false);
  const quiet = fillRate([{ locationCode: "A", carries: true, onHand: null, reported: false }]);
  assert.equal(quiet.available, false);
  if (!quiet.available) assert.match(quiet.reason, /listed rather than counted as empty/);
});

test("first pick needs recorded lost sales to mean anything", () => {
  const no = firstPickRate({ linesRequested: 100, linesFilled: 90, recordedLostSales: null });
  assert.equal(no.available, false);
  if (!no.available) assert.match(no.reason, /logged at the counter/);

  const yes = firstPickRate({ linesRequested: 100, linesFilled: 85, recordedLostSales: 15 });
  assert.ok(isAvailable(yes));
  if (isAvailable(yes)) assert.equal(yes.rate, 0.85);
});

/* ======================================================= stock and cover */

test("weeks of stock is null without demand, and never negative", () => {
  assert.equal(weeksOfStock(100, [null, null, null]), null);
  assert.equal(weeksOfStock(null, [10, 10, 10]), null);
  assert.equal(weeksOfStock(100, [0, 0, 0]), null);
  const w = weeksOfStock(100, [40, 40, 40]);
  assert.ok(w !== null && Math.abs(w - 10.86) < 0.1);
  assert.equal(weeksOfStock(-5, [40, 40, 40]), 0);
});

test("days of cover refuses a divide by nothing", () => {
  assert.equal(daysOfCover(100, 0), null);
  assert.equal(daysOfCover(100, null), null);
  assert.equal(daysOfCover(null, 2), null);
  assert.equal(daysOfCover(100, 2), 50);
});

test("stock status reads unknown rather than out when the balance is not held", () => {
  assert.equal(stockStatus(null, null), "unknown");
  assert.equal(stockStatus(-2, 1), "negative");
  assert.equal(stockStatus(0, 0), "out");
  assert.equal(stockStatus(10, 1), "critical");
  assert.equal(stockStatus(10, 3), "low");
  assert.equal(stockStatus(10, 10), "ok");
  assert.equal(stockStatus(10, 40), "over");
  assert.equal(stockStatus(10, null), "unknown");
});

/* ======================================================== movement class */

test("movement class counts demands, not units", () => {
  assert.equal(movementClass({ hitsPerYear: 20, hitRankPct: 0.2 }).cls, "A");
  assert.equal(movementClass({ hitsPerYear: 20, hitRankPct: 0.9 }).cls, "B", "busy but not in the busiest half");
  assert.equal(movementClass({ hitsPerYear: 7 }).cls, "B");
  assert.equal(movementClass({ hitsPerYear: 3 }).cls, "C");
  assert.equal(movementClass({ hitsPerYear: 1 }).cls, "D");
  assert.equal(movementClass({ hitsPerYear: 0 }).cls, "N");
  assert.equal(movementClass({ hitsPerYear: null }).cls, "N");
  assert.match(movementClass({ hitsPerYear: null }).why, /No demand on record/);
});

/* ============================================================ ageing/E&O */

test("a movement verdict says 'can't tell' rather than guessing", () => {
  assert.equal(movementVerdict({ onHand: null, monthlyDemand: 5 }).verdict, "unknown");
  assert.equal(movementVerdict({ onHand: 50, monthlyDemand: null }).verdict, "unknown");
  assert.match(movementVerdict({ onHand: 50, monthlyDemand: null }).why, /cannot say/);
  assert.equal(movementVerdict({ onHand: 50, monthlyDemand: 0 }).verdict, "dead");
  assert.equal(movementVerdict({ onHand: 10, monthlyDemand: 5 }).verdict, "normal");
  assert.equal(movementVerdict({ onHand: 40, monthlyDemand: 5 }).verdict, "slow");
  assert.equal(movementVerdict({ onHand: 100, monthlyDemand: 5 }).verdict, "excess");
});

test("age buckets", () => {
  assert.equal(bucketFor(10), "0-30");
  assert.equal(bucketFor(60), "31-90");
  assert.equal(bucketFor(150), "91-180");
  assert.equal(bucketFor(300), "181-365");
  assert.equal(bucketFor(400), "365+");
});

test("a provision cannot be valued without a cost, and says so", () => {
  const no = provision({ buckets: { "365+": 10 }, unitCost: null });
  assert.equal(no.available, false);
  if (!no.available) assert.match(no.reason, /do not hold a cost/);

  const yes = provision({ buckets: { "0-30": 100, "181-365": 10, "365+": 10 }, unitCost: 2 });
  assert.ok(isAvailable(yes));
  if (isAvailable(yes)) {
    assert.equal(yes.value, 10 * 2 * 0.25 + 10 * 2 * 0.5);
    assert.equal(yes.byBucket.find((b) => b.bucket === "0-30")!.pct, 0, "fresh stock carries no provision");
  }

  const nla = provision({ buckets: { "0-30": 10 }, unitCost: 3, status: "nla" });
  assert.ok(isAvailable(nla));
  if (isAvailable(nla)) assert.equal(nla.value, 30, "an NLA part is written down in full");
});

/* ============================================================ lost sales */

test("estimated lost sales reads 'cannot be measured' below two comparables", () => {
  const r = estimatedLostSales({
    comparables: [{ locationCode: "B", partDemand: 10, totalDemand: 100 }],
    thisLocationTotalDemand: 100, actualDemand: 0, wasOutOfStock: true,
  });
  assert.equal(r.available, false);
  if (!r.available) assert.match(r.reason, /Cannot be measured/);
});

test("estimated lost sales uses the part's share of comparable demand", () => {
  const r = estimatedLostSales({
    comparables: [
      { locationCode: "B", partDemand: 10, totalDemand: 100 },
      { locationCode: "C", partDemand: 20, totalDemand: 100 },
    ],
    thisLocationTotalDemand: 100, actualDemand: 4, wasOutOfStock: true,
  });
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.ok(Math.abs(r.share - 0.15) < 1e-9);
    assert.ok(Math.abs(r.expected - 15) < 1e-9);
    assert.ok(Math.abs(r.lost - 11) < 1e-9);
  }
});

test("nothing is lost where the part was on the shelf", () => {
  const r = estimatedLostSales({
    comparables: [
      { locationCode: "B", partDemand: 10, totalDemand: 100 },
      { locationCode: "C", partDemand: 20, totalDemand: 100 },
    ],
    thisLocationTotalDemand: 100, actualDemand: 4, wasOutOfStock: false,
  });
  assert.equal(r.available, false);
  if (!r.available) assert.match(r.reason, /on the shelf throughout/);
});

/* ======================================================= expected reorder */

test("expected reorder refuses under three months of history", () => {
  const r = expectedReorder({ monthlyHistory: [10, 12], today: "2026-01-01" });
  assert.equal(r.available, false);
  if (!r.available) assert.match(r.reason, /at least three months/);
});

test("expected reorder clamps the trend and states its confidence", () => {
  const rising = expectedReorder({ monthlyHistory: [1, 1, 1, 100, 100, 100], today: "2026-01-01" });
  assert.ok(isAvailable(rising));
  if (isAvailable(rising)) {
    assert.equal(rising.trend, 1.5, "a wild rise is held to one and a half");
    assert.equal(rising.confidence, "medium");
    assert.equal(rising.expectedUnits, null, "we do not hold their stock, so we cannot size the order");
    assert.match(rising.why, /we cannot size the order/);
  }

  const withStock = expectedReorder({
    monthlyHistory: Array.from({ length: 12 }, () => 30), customerStock: 20, today: "2026-01-01",
  });
  assert.ok(isAvailable(withStock));
  if (isAvailable(withStock)) {
    assert.equal(withStock.confidence, "high");
    assert.equal(withStock.expectedUnits, 40, "two months of cover minus what they hold");
    assert.ok(withStock.likelyDate);
  }
});

/* ========================================================= quality score */

test("a money check reads 'not collected' and leaves the score alone", () => {
  const base = {
    what: "", why: "", howToFix: "", who: "",
  };
  const s = qualityScore([
    { key: "a", area: "stock", label: "A", bad: 0, total: 100, ...base },
    { key: "b", area: "prices", label: "B", bad: null, total: null, notCollected: true, ...base },
  ], { stock: 15, prices: 10 });
  assert.equal(s.score, 100, "the not-collected check must not pull the score down");
  assert.equal(s.byArea.find((a) => a.area === "prices")!.score, null);
});

test("the quality score weights its areas", () => {
  const base = { what: "", why: "", howToFix: "", who: "" };
  const s = qualityScore([
    { key: "a", area: "stock", label: "A", bad: 20, total: 100, ...base },
    { key: "b", area: "sales", label: "B", bad: 0, total: 100, ...base },
  ], { stock: 50, sales: 50 });
  assert.equal(s.score, 50, "one area at nought, one at a hundred, evenly weighted");
  assert.equal(s.worst[0].key, "a");
});

/* =========================================================== supersession */

test("a chain is walked forward to the part to sell today", () => {
  const by = new Map<string, ChainPart>([
    ["A", { partNo: "A", status: "superseded", supersededBy: "B" }],
    ["B", { partNo: "B", status: "superseded", supersededBy: "C" }],
    ["C", { partNo: "C", status: "current", supersededBy: null }],
  ]);
  const c = walkForward("A", by);
  assert.deepEqual(c.parts, ["A", "B", "C"]);
  assert.equal(c.head, "C");
  assert.equal(c.looped, false);
});

test("a loop is caught rather than followed forever", () => {
  const by = new Map<string, ChainPart>([
    ["A", { partNo: "A", status: "superseded", supersededBy: "B" }],
    ["B", { partNo: "B", status: "superseded", supersededBy: "A" }],
  ]);
  const c = walkForward("A", by);
  assert.equal(c.looped, true);
  assert.equal(c.loopAt, "A");
  assert.equal(c.head, null);

  const loops = findLoops([
    { partNo: "A", status: "superseded", supersededBy: "B" },
    { partNo: "B", status: "superseded", supersededBy: "A" },
    { partNo: "X", status: "current", supersededBy: null },
  ]);
  assert.equal(loops.length, 1);
});

test("a chain is walked backward and whole", () => {
  const by = new Map<string, ChainPart>([
    ["A", { partNo: "A", status: "superseded", supersededBy: "B" }],
    ["B", { partNo: "B", status: "current", supersededBy: null }],
  ]);
  const replaces = new Map([["B", ["A"]]]);
  assert.deepEqual(walkBackward("B", replaces), ["A"]);
  assert.deepEqual(fullChain("B", by, replaces).parts, ["A", "B"]);
});

test("pooling along a chain is ALWAYS labelled, never silent", () => {
  const pooled = poolAlongChain(["A", "B", "C"], (p) => ({ A: 5, B: 10, C: 20 } as Record<string, number>)[p] ?? null, { noun: "stock" });
  assert.equal(pooled.value, 35);
  assert.equal(pooled.pooled, true);
  assert.match(pooled.label ?? "", /Includes superseded stock from 2 earlier parts/);

  const off = poolAlongChain(["A", "B"], () => 5, { enabled: false });
  assert.equal(off.pooled, false);
  assert.equal(off.label, null);
  assert.equal(off.value, 5, "with pooling off you see only the part itself");

  const single = poolAlongChain(["A"], () => 5);
  assert.equal(single.label, null);
});

test("pooling returns null rather than 0 when nothing is known", () => {
  const pooled = poolAlongChain(["A", "B"], () => null, { noun: "demand" });
  assert.equal(pooled.value, null);
});

/* ------------------------- regressions found by looking at the real pages */

test("a negative balance counts as empty when sizing an order, not as minus stock", () => {
  const args = {
    dailyDemand: 0.08, leadDays: 60, reviewDays: 7,
    movementClass: "A" as const, onOrder: 0, packSize: 12,
  };
  const negative = orderPlan({ ...args, onHand: -6 });
  const empty = orderPlan({ ...args, onHand: 0 });
  assert.ok(isAvailable(negative) && isAvailable(empty));
  if (isAvailable(negative) && isAvailable(empty)) {
    assert.equal(negative.suggestedQty, empty.suggestedQty,
      "minus six on the books must not order six more than an empty shelf");
    assert.ok(negative.steps.some((s) => /counting error/i.test(s.note ?? "")),
      "and it must say why the figure it used differs from the books");
  }
});

test("a part that has already run out does not claim a future run-out date", () => {
  const r = modeAdvice({
    today: "2026-12-07",
    runsOutOn: "2026-10-01",
    options: [{ mode: "sea", leadDays: 65, freightPerKg: 0.9 }, { mode: "road", leadDays: 60, freightPerKg: 1.4 }],
    preference: ["sea", "road"],
  });
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    assert.match(r.reason, /already run out/);
    assert.equal(r.inTime, false);
  }
});

test("quantities read as English, not as a template", () => {
  const r = orderPlan({
    dailyDemand: 1, leadDays: 1, reviewDays: 0, movementClass: "D",
    onHand: 0, onOrder: 0,
  });
  assert.ok(isAvailable(r));
  if (isAvailable(r)) {
    const wrong = r.steps.filter((s) => /\b1 (units|days)\b/.test(s.value) || /\b1 (units|days)\b/.test(s.note ?? ""));
    assert.deepEqual(wrong.map((s) => s.value), [], "one of something is singular");
  }
});

test("filling to target cover also treats a negative shelf as empty", () => {
  const a = fillToTargetCover({ dailyDemand: 1, leadDays: 60, targetCoverDays: 90, onHand: -10, onOrder: 0, packSize: 10 });
  const b = fillToTargetCover({ dailyDemand: 1, leadDays: 60, targetCoverDays: 90, onHand: 0, onOrder: 0, packSize: 10 });
  assert.equal(a, b);
});

/* ============================================== stop-start demand, ranges */

import { adida, backTestDetail, demandRange, imapa, tsb } from "./forecast.ts";
import { orderPlan as planOrder } from "./replenish.ts";

const series = (vals: Array<number | null>): History[] => vals.map((units, i) => ({ month: `20${24 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`, units }));

test("TSB lets a dying part fade; Croston holds its old rate", () => {
  /* sold every third month for a year, then nothing for a year */
  const dying = series([6, 0, 0, 6, 0, 0, 6, 0, 0, 6, 0, 0, ...Array(12).fill(0)]);
  const c = croston(dying)!.rate, t = tsb(dying)!;
  assert.ok(c > 1.5, `Croston still says ${c}`);
  assert.ok(t < c / 2, `TSB has faded to ${t}`);
  assert.equal(tsb(series([0, 0, 0, 0])), null, "nothing to go on");
});

test("ADIDA and IMAPA recover the true rate of a regular stop-start part", () => {
  const h = series(Array.from({ length: 24 }, (_, i) => (i % 4 === 3 ? 8 : 0)));   // 8 every fourth month: 2 a month
  for (const [name, v] of [["adida", adida(h)], ["imapa", imapa(h)]] as const) {
    assert.ok(v !== null && Math.abs(v - 2) < 0.6, `${name} gives ${v}`);
  }
});

test("the back-test reports which way a method leans", () => {
  const h = series(Array(12).fill(10));
  const high = backTestDetail(h, () => 13)!, low = backTestDetail(h, () => 8)!;
  assert.ok(Math.abs(high.bias - 0.3) < 1e-9 && Math.abs(low.bias + 0.2) < 1e-9);
  assert.ok(Math.abs(high.error - 0.3) < 1e-9);
});

test("a range read off the part's own months: mostly nothing, now and then a large order", () => {
  const lumpy = series([0, 0, 12, 0, 0, 0, 0, 12, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0]);
  const r = demandRange(lumpy)!;
  assert.deepEqual([r.p50, r.p95], [0, 12]);
  assert.equal(demandRange(series([1, 2, 3])), null, "too short to read a range off");
  /* over three months in a row the large order is usually inside the window */
  assert.ok(demandRange(lumpy, 3)!.p80 >= 12);
});

test("a stop-start part's buffer covers its large order; a bell curve around the average does not", () => {
  const months = [0, 0, 12, 0, 0, 0, 0, 12, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0];
  const base = { dailyDemand: 2 / 30.44, leadDays: 23, reviewDays: 7, movementClass: "A" as const, onHand: 0, onOrder: 0, forecastErrorPct: 0.5 };
  const bell = planOrder(base), own = planOrder({ ...base, stopStartHistory: months });
  assert.ok(bell.available && own.available);
  if (bell.available && own.available) {
    assert.ok(own.safetyUnits + 2 >= 11.9, `with its own history the target reaches the 12-unit order (${own.safetyUnits})`);
    assert.ok(bell.safetyUnits < 8, `the bell curve holds ${bell.safetyUnits}`);
    assert.ok(own.steps.some((s) => /fits and starts/.test(s.note ?? "")));
  }
});

test("forecast: stop-start methods are tried only on stop-start demand, and the result carries its bias and range", () => {
  const steady = forecast(series(Array(18).fill(10)));
  const lumpy = forecast(series([0, 0, 12, 0, 0, 0, 0, 12, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0]));
  assert.ok(steady.available && lumpy.available);
  if (steady.available && lumpy.available) {
    assert.ok(!["tsb", "adida", "imapa", "croston"].includes(steady.method));
    assert.equal(lumpy.intermittent, true);
    assert.ok(lumpy.range && lumpy.range.p95 === 12 && lumpy.biasPct !== null);
    assert.ok(lumpy.steps.some((s) => s.label === "A month's demand, as a range"));
  }
  const unserved = forecast(series(Array(12).fill(5)), { unservedUnits: 9 });
  assert.ok(unserved.available && unserved.steps.some((s) => /9 units added back/.test(s.value)));
});
