/**
 * §9 — how old is the stock that is actually on the shelf?
 *
 * The shelf balance is one number. The movements carry dates. Stock turns
 * over first in, first out, so what is left on the shelf is the NEWEST
 * arrivals: walk the receipts backwards from the balance and each unit lands
 * on the day it came in.
 *
 * Where the receipts run out before the balance does, the rest was on the
 * shelf before anything we hold — opening stock, in Al Amoudi's case, which
 * their ledger states as a balance and never as a dated arrival. That part is
 * aged at the earliest day we can prove it was there, which is a FLOOR: the
 * stock is at least that old and may be far older. Those units are marked
 * `estimate` so the page can say so, rather than printing a confident day.
 *
 * Nothing here invents a distribution. Every unit is either dated from a
 * receipt or declared a floor.
 */
import { AGE_BUCKETS, bucketFor, type AgeBucket } from "./metrics.ts";

export interface AgeingMovement {
  /** ISO date, YYYY-MM-DD. */
  date: string;
  /** Signed. Anything above zero put units on the shelf. */
  qty: number;
}

export interface AgeingInput {
  /** The shelf balance this ageing has to add up to. */
  onHand: number;
  /** Every movement on record for this part at this location, any order. */
  movements: AgeingMovement[];
  /** The day the balance is true for — ages are measured against this. */
  asOf: string;
  /** The first day anything at all is on record for this location. */
  knownFrom: string;
}

export interface AgeingResult {
  buckets: Array<{ bucket: AgeBucket; units: number }>;
  /** `fifo` when every unit was dated from a receipt, `estimate` when not. */
  basis: "fifo" | "estimate";
  /** Units a receipt accounted for. */
  fromReceipts: number;
  /** Units the receipts did not reach — aged at a floor, not a date. */
  beforeReceipts: number;
  /** The day those units are known to predate. Null when there are none. */
  beforeDate: string | null;
}

const EMPTY: AgeingResult = {
  buckets: [], basis: "fifo", fromReceipts: 0, beforeReceipts: 0, beforeDate: null,
};

function daysApart(from: string, to: string): number {
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * Age one part at one location. The buckets always add up to `onHand`, so a
 * caller can reconcile the two and catch ageing that has gone stale.
 *
 * A balance of zero or below ages to nothing: there is no stock to be old,
 * and a negative line is a counting error, not stock of unknown age.
 */
export function ageOnHand(input: AgeingInput): AgeingResult {
  const onHand = Number(input.onHand);
  if (!Number.isFinite(onHand) || onHand <= 0) return EMPTY;

  const arrivals = input.movements
    .filter((m) => Number(m.qty) > 0 && typeof m.date === "string" && m.date !== "")
    .sort((a, b) => b.date.localeCompare(a.date));   // newest first: FIFO leaves the newest

  const units = new Map<AgeBucket, number>();
  const add = (bucket: AgeBucket, qty: number) => units.set(bucket, (units.get(bucket) ?? 0) + qty);

  let left = onHand;
  for (const lot of arrivals) {
    if (left <= 0) break;
    const take = Math.min(left, Number(lot.qty));
    add(bucketFor(daysApart(lot.date, input.asOf)), take);
    left -= take;
  }

  /* What the receipts did not reach was already there. The earliest movement
     of ANY kind for this part proves it was on the shelf by then; where the
     part has no movement at all, the location's own first day is as far back
     as we can honestly go. */
  let beforeDate: string | null = null;
  if (left > 0) {
    const dated = input.movements.map((m) => m.date).filter((d) => typeof d === "string" && d !== "");
    beforeDate = dated.length > 0 ? dated.reduce((a, b) => (a < b ? a : b)) : input.knownFrom;
    add(bucketFor(daysApart(beforeDate, input.asOf)), left);
  }

  return {
    buckets: AGE_BUCKETS.map((bucket) => ({ bucket, units: units.get(bucket) ?? 0 }))
      .filter((b) => b.units > 0),
    basis: left > 0 ? "estimate" : "fifo",
    fromReceipts: onHand - left,
    beforeReceipts: left,
    beforeDate,
  };
}
