/** The FIFO walk, including the cases Al Amoudi's own ledger throws at it. */
import test from "node:test";
import assert from "node:assert/strict";

import { ageOnHand } from "./ageing.ts";

const ASOF = "2026-10-31";
const FROM = "2026-01-01";

const total = (r: ReturnType<typeof ageOnHand>) => r.buckets.reduce((a, b) => a + b.units, 0);
const unitsIn = (r: ReturnType<typeof ageOnHand>, bucket: string) =>
  r.buckets.find((b) => b.bucket === bucket)?.units ?? 0;

test("the buckets always add up to the shelf balance", () => {
  const r = ageOnHand({
    onHand: 40, asOf: ASOF, knownFrom: FROM,
    movements: [
      { date: "2026-10-20", qty: 10 },   // 11 days
      { date: "2026-08-01", qty: 15 },   // 91 days
      { date: "2026-02-10", qty: 50 },   // 263 days
      { date: "2026-09-05", qty: -30 },  // a sale: not an arrival
    ],
  });
  assert.equal(total(r), 40);
});

test("what is left on the shelf is the newest stock, not the oldest", () => {
  const r = ageOnHand({
    onHand: 25, asOf: ASOF, knownFrom: FROM,
    movements: [
      { date: "2026-10-20", qty: 10 },
      { date: "2026-08-01", qty: 15 },
      { date: "2026-02-10", qty: 50 },
    ],
  });
  assert.equal(unitsIn(r, "0-30"), 10);
  assert.equal(unitsIn(r, "91-180"), 15);
  assert.equal(unitsIn(r, "181-365"), 0, "the February lot sold long ago");
  assert.equal(r.basis, "fifo");
  assert.equal(r.beforeReceipts, 0);
});

test("a part lot is split when the balance falls inside it", () => {
  const r = ageOnHand({
    onHand: 12, asOf: ASOF, knownFrom: FROM,
    movements: [{ date: "2026-10-20", qty: 10 }, { date: "2026-08-01", qty: 15 }],
  });
  assert.equal(unitsIn(r, "0-30"), 10);
  assert.equal(unitsIn(r, "91-180"), 2);
  assert.equal(total(r), 12);
});

test("opening stock the receipts cannot reach is aged at a floor, and marked estimate", () => {
  /* Al Amoudi's ledger states opening stock as a balance with no arrival
     behind it, so 30 of these 40 units have no receipt to date them. */
  const r = ageOnHand({
    onHand: 40, asOf: ASOF, knownFrom: FROM,
    movements: [{ date: "2026-10-20", qty: 10 }, { date: "2026-03-02", qty: -5 }],
  });
  assert.equal(r.fromReceipts, 10);
  assert.equal(r.beforeReceipts, 30);
  assert.equal(r.basis, "estimate");
  assert.equal(r.beforeDate, "2026-03-02", "the earliest day we can prove it was there");
  assert.equal(unitsIn(r, "181-365"), 30);   // 243 days before the as-of
  assert.equal(total(r), 40);
});

test("a part with no movement at all falls back to the location's first day", () => {
  const r = ageOnHand({ onHand: 7, asOf: ASOF, knownFrom: FROM, movements: [] });
  assert.equal(r.basis, "estimate");
  assert.equal(r.beforeDate, FROM);
  assert.equal(unitsIn(r, "181-365"), 7);    // 303 days
  assert.equal(total(r), 7);
});

test("an empty or negative shelf ages to nothing rather than to a guess", () => {
  for (const onHand of [0, -6]) {
    const r = ageOnHand({
      onHand, asOf: ASOF, knownFrom: FROM,
      movements: [{ date: "2026-10-20", qty: 10 }],
    });
    assert.deepEqual(r.buckets, []);
    assert.equal(r.fromReceipts, 0);
    assert.equal(r.beforeReceipts, 0);
  }
});

test("a receipt dated after the as-of day is new stock, never negative age", () => {
  const r = ageOnHand({
    onHand: 5, asOf: ASOF, knownFrom: FROM,
    movements: [{ date: "2026-12-01", qty: 5 }],
  });
  assert.equal(unitsIn(r, "0-30"), 5);
});

test("the bucket edges fall where the page says they do", () => {
  const one = (date: string) =>
    ageOnHand({ onHand: 1, asOf: ASOF, knownFrom: FROM, movements: [{ date, qty: 1 }] }).buckets[0].bucket;
  assert.equal(one("2026-10-01"), "0-30");     // 30 days
  assert.equal(one("2026-09-30"), "31-90");    // 31
  assert.equal(one("2026-08-02"), "31-90");    // 90
  assert.equal(one("2026-08-01"), "91-180");   // 91
  assert.equal(one("2026-05-04"), "91-180");   // 180
  assert.equal(one("2026-05-03"), "181-365");  // 181
  assert.equal(one("2025-10-31"), "181-365");  // 365
  assert.equal(one("2025-10-30"), "365+");     // 366
});
