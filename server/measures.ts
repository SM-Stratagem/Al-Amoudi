/**
 * One definition for every figure that more than one page shows.
 *
 * The audit found the same label carrying four different numbers: customers
 * over their credit limit read 16 on Today, 5 on Accounts and 26 on Priority
 * lists; fill rate 55.0% on Today and 56.4% on the board; counter sales this
 * month 246.6k on Today and 260.5k on the Sales summary; reorder now 89 on
 * Today and at risk 117 on Replenishment. Each was defensible on its own and
 * together they made every number on the screen doubtful. So each of those
 * figures is worked out here, once, and every route that shows it calls in.
 * The glossary (server/modules/glossary.ts) says the same thing in words.
 *
 * Plain functions over the store and the scope helpers, not a module with
 * routes: a module may not import another, but anything may import these.
 */
import type { AsOfFeed, LocationScope, Req, StoreApi, Util } from "./types.ts";
import { fillRate } from "../lib/domain/metrics.ts";

/* ================================================================ stores */

/**
 * The stores that sell to customers: the main store ('store') and the
 * branch ('branch'). Internal holds — damage, cores, packing — never sell,
 * and availability or sales figures that leave a main store out drop half
 * of the business (MARS has nothing but a main store).
 */
export const SELLING_KINDS = ["store", "branch"] as const;
export type SellingKind = (typeof SELLING_KINDS)[number];

/** The words the business uses. locations.kind keeps its stored values. */
export const KIND_LABEL: Record<string, string> = {
  store: "Main store",
  branch: "Branch",
  internal: "Store room",
};

export function kindLabel(kind: string | null | undefined): string {
  return KIND_LABEL[kind ?? ""] ?? "Store";
}

/** The kinds a ?stores=main|branch filter leaves, for SQL that names kinds
 *  directly rather than through the location scope. */
export function sellingKinds(stores: string | null | undefined): SellingKind[] {
  if (stores === "main") return ["store"];
  if (stores === "branch") return ["branch"];
  return [...SELLING_KINDS];
}

const inList = (n: number) => Array.from({ length: n }, () => "?").join(",");

/* ===================================================== over credit limit */

/**
 * OVER THEIR CREDIT LIMIT: an open account (not closed) that has a credit
 * limit on record and a balance on record, where the balance is above the
 * limit. An account with no limit on record is left out, never treated as a
 * limit of zero; a closed account owes nothing we can still act on.
 *
 * `c` is the alias the customers table goes by in the caller's SQL.
 */
export function overCreditLimitSql(c = "c"): string {
  return `${c}.status <> 'closed' AND ${c}.credit_limit IS NOT NULL AND ${c}.credit_used IS NOT NULL`
    + ` AND ${c}.credit_used > ${c}.credit_limit`;
}

/** The same test for a row already in hand. */
export function isOverCreditLimit(r: {
  status?: string | null; creditLimit: number | null; creditUsed: number | null;
}): boolean | null {
  if (r.creditLimit === null || r.creditUsed === null) return null;
  if (r.status === "closed") return false;
  return r.creditUsed > r.creditLimit;
}

/**
 * How many accounts in this customer scope are over their limit. null — not
 * 0 — when no open account in view carries a limit at all: nobody can be
 * over a limit that does not exist, and "0 over" would read as good news.
 */
export async function overCreditLimitCount(
  store: StoreApi, cs: LocationScope,
): Promise<{ value: number | null; withLimit: number; reason: string | null }> {
  const r = await store.one<{ over: number | null; with_limit: number | null }>(
    `SELECT SUM(CASE WHEN ${overCreditLimitSql("c")} THEN 1 ELSE 0 END) AS over,
            SUM(CASE WHEN c.status <> 'closed' AND c.credit_limit IS NOT NULL THEN 1 ELSE 0 END) AS with_limit
       FROM customers c WHERE 1 = 1${cs.clause("c.code")}`, cs.params);
  const withLimit = Number(r?.with_limit ?? 0);
  return withLimit === 0
    ? { value: null, withLimit, reason: "No account in view has a credit limit on record, so none can be over one." }
    : { value: Number(r?.over ?? 0), withLimit, reason: null };
}

/* ============================================================= fill rate */

/**
 * FILL RATE: of the selling stores (main stores and branches) that carry a
 * part — held or sold it in the last `stock.carriesMonths` months — the share
 * that have it on the shelf today. A store that does not track its balance,
 * or has stopped reporting, is listed and never counted as empty. A negative
 * balance counts as empty. The maths is lib/domain/metrics.ts `fillRate`.
 */
export async function fillRateFor(
  store: StoreApi, scope: LocationScope,
  opts: { kinds?: readonly string[]; carriesMonths?: number } = {},
) {
  const kinds = opts.kinds ?? SELLING_KINDS;
  const carriesMonths = opts.carriesMonths ?? Number((await store.settings())["stock.carriesMonths"] ?? 6);
  const rows = await store.query<{
    location_code: string; kind: string; on_hand: number | null; carries: number;
    tracked: number; stopped: string | null;
  }>(
    `SELECT sl.location_code, l.kind, sl.on_hand, sl.carries, l.tracked_balance AS tracked,
            l.stopped_reporting_on AS stopped
       FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
      WHERE l.active = 1 AND sl.carries = 1 AND l.kind IN (${inList(kinds.length)})${scope.clause("sl.location_code")}`,
    [...kinds, ...scope.params],
  );
  const toCarry = (x: typeof rows[number]) => ({
    locationCode: x.location_code,
    carries: Number(x.carries) === 1,
    onHand: Number(x.tracked) === 1 ? (x.on_hand === null ? null : Number(x.on_hand)) : null,
    reported: Number(x.tracked) === 1 && !x.stopped,
  });
  return {
    all: fillRate(rows.map(toCarry), carriesMonths),
    main: fillRate(rows.filter((r) => r.kind === "store").map(toCarry), carriesMonths),
    branch: fillRate(rows.filter((r) => r.kind === "branch").map(toCarry), carriesMonths),
    carriesMonths,
  };
}

/* ================================================================ sales */

/**
 * SALES: the net value of what left the shelf to a customer — sale and issue
 * lines, less returns — read from the movement lines, so any day range can
 * be asked for and every page adds up the same lines. Only selling stores.
 *
 * MARGIN: sales less what those lines cost, over the lines that carry a cost.
 * null when none does. Callers strip it for anyone without cost.view.
 */
export const SALE_KINDS_SQL = "('sale','issue','return')";
const MARGIN_SQL =
  /* A return's value AND cost are both negative (Wisdom sends a credit note's
     cost "with the same sign as qty"; the ledger loader stores it the same
     way), so one subtraction is right for every line. Adding a return's cost
     double-counted it on Wisdom's lines. */
  "SUM(CASE WHEN m.cost_value IS NULL THEN NULL ELSE COALESCE(m.value,0) - m.cost_value END)";

export interface SalesCell { location_code: string; lines: number; sales: number | null; margin: number | null }

/** Sales per store between two days, inclusive. A store with no lines in the
 *  window has no row: absent means no data, never a sale of nothing. */
export async function salesByStore(
  store: StoreApi, scope: LocationScope, from: string, to: string,
): Promise<SalesCell[]> {
  const rows = await store.query<{ location_code: string; lines: number; sales: number | null; margin: number | null }>(
    `SELECT m.location_code, COUNT(*) AS lines, SUM(COALESCE(m.value,0)) AS sales, ${MARGIN_SQL} AS margin
       FROM movements m JOIN locations l ON l.code = m.location_code
      WHERE m.kind IN ${SALE_KINDS_SQL} AND m.date >= ? AND m.date <= ?
        AND l.kind IN (${inList(SELLING_KINDS.length)})${scope.clause("m.location_code")}
      GROUP BY m.location_code`,
    [from, to, ...SELLING_KINDS, ...scope.params],
  );
  return rows.map((r) => ({
    location_code: r.location_code,
    lines: Number(r.lines),
    sales: r.sales === null ? null : Number(r.sales),
    margin: r.margin === null ? null : Number(r.margin),
  }));
}

/** Total sales between two days, inclusive; null when no line exists. */
export async function salesTotal(
  store: StoreApi, scope: LocationScope, from: string, to: string,
  kinds: readonly string[] = SELLING_KINDS,
): Promise<number | null> {
  const r = await store.one<{ v: number | null; n: number }>(
    `SELECT SUM(COALESCE(m.value,0)) AS v, COUNT(*) AS n
       FROM movements m JOIN locations l ON l.code = m.location_code
      WHERE m.kind IN ${SALE_KINDS_SQL} AND m.date >= ? AND m.date <= ?
        AND l.kind IN (${inList(kinds.length)})${scope.clause("m.location_code")}`,
    [from, to, ...kinds, ...scope.params]);
  return Number(r?.n ?? 0) === 0 ? null : Number(r?.v ?? 0);
}

/** The last day any sale line exists in this scope, or null. */
export async function latestSaleDay(store: StoreApi, scope: LocationScope): Promise<string | null> {
  const r = await store.one<{ d: string | null }>(
    `SELECT MAX(m.date) AS d FROM movements m
      WHERE m.kind IN ${SALE_KINDS_SQL}${scope.clause("m.location_code")}`, scope.params);
  return r?.d ? String(r.d).slice(0, 10) : null;
}

/** The window of the same length that ends the day before `from`. */
export function previousPeriod(u: Pick<Util, "addDays" | "daysBetween">, from: string, to: string) {
  const days = u.daysBetween(from, to) + 1;
  const prevTo = u.addDays(from, -1);
  return { prevFrom: u.addDays(prevTo, -(days - 1)), prevTo };
}

/**
 * SALES THIS MONTH: sales from the 1st of the month to the latest day that
 * has sales on record — not to the calendar day, which the ERP has not
 * posted yet. Compared with the same days of last month, so a part-run
 * month is never set beside a whole one. Narrow to main stores or branches
 * with `kinds`. `value` is null when nothing has been recorded this month.
 */
export async function salesThisMonth(
  store: StoreApi, u: Util, scope: LocationScope, today: string,
  opts: { kinds?: readonly string[] } = {},
) {
  const kinds = opts.kinds ?? SELLING_KINDS;
  const month = today.slice(0, 7);
  const latest = await latestSaleDay(store, scope);
  const to = latest && latest.slice(0, 7) === month ? latest : null;
  const day = to ? Number(to.slice(8, 10)) : Number(today.slice(8, 10));
  const prevMonth = u.addDays(`${month}-01`, -1).slice(0, 7);
  const prevLast = Number(u.addDays(`${month}-01`, -1).slice(8, 10));
  const prevTo = `${prevMonth}-${String(Math.min(day, prevLast)).padStart(2, "0")}`;

  const sumOf = (from: string, until: string) => salesTotal(store, scope, from, until, kinds);

  return {
    from: `${month}-01`,
    to,
    days: day,
    value: to ? await sumOf(`${month}-01`, to) : null,
    previous: await sumOf(`${prevMonth}-01`, prevTo),
    prevFrom: `${prevMonth}-01`,
    prevTo,
    reason: to ? null
      : latest ? `Nothing has been recorded this month yet. The last sale on record is ${latest}.`
        : "No sales have been loaded yet.",
  };
}

/* ======================================================= reordering */

/**
 * REORDER NOW: a plan line that suggests ordering something (suggested
 * quantity above nought). AT RISK: one of those that will run out before a
 * normal order could arrive (urgency critical or high), whose balance is
 * known and which is not already a VOR (vehicle off road) emergency. So at
 * risk is always part of reorder now, never a bigger number beside it.
 *
 * `pl` is the alias plan_lines goes by in the caller's SQL.
 */
export function reorderNowSql(pl = "pl"): string {
  return `${pl}.suggested_qty > 0`;
}
export function atRiskSql(pl = "pl"): string {
  return `${pl}.suggested_qty > 0 AND ${pl}.on_hand IS NOT NULL AND COALESCE(${pl}.mode,'') <> 'vor'`
    + ` AND ${pl}.urgency IN ('critical','high')`;
}

/** Both counts for a scope; null when the plan has no lines at all. */
export async function reorderCounts(store: StoreApi, scope: LocationScope) {
  const r = await store.one<{ n: number; now: number | null; risk: number | null }>(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN ${reorderNowSql("pl")} THEN 1 ELSE 0 END) AS now,
            SUM(CASE WHEN ${atRiskSql("pl")} THEN 1 ELSE 0 END) AS risk
       FROM plan_lines pl WHERE 1 = 1${scope.clause("pl.location_code")}`, scope.params);
  const none = Number(r?.n ?? 0) === 0;
  return {
    reorderNow: none ? null : Number(r?.now ?? 0),
    atRisk: none ? null : Number(r?.risk ?? 0),
    reason: none ? "The reorder plan has no lines yet. It runs once stock and sales are loaded." : null,
  };
}

/* ======================================================= has data at all */

/** Whether anything at all has been loaded into the given feeds for this
 *  reader. Pages use it to tell "no data yet" from "all clear". */
export async function hasAnyData(u: Util, req: Req, ...feeds: AsOfFeed[]): Promise<boolean> {
  if (feeds.length === 0) return false;
  return (await u.asOf(req, ...(feeds as [AsOfFeed, ...AsOfFeed[]]))) !== null;
}
