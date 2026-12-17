/**
 * §6 The credit book — who is over their limit, by how much, how much of it
 * is overdue, and where the group's exposure sits.
 *
 * Every read here is customer-scoped. Terms and balances are the most
 * sensitive records in the product: one company reading another's would be a
 * breach of the trade, not a wrong figure. `server/engine.test.ts` 13 sweeps
 * for exactly that.
 *
 * The honesty that matters on this page: a customer with NO credit limit on
 * record is not a customer with a limit of zero, and an overdue value of null
 * means nobody told us rather than nothing owed. Both are left out of the
 * maths and counted aloud instead.
 */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { isOverCreditLimit } from "../measures.ts";

/* The ERP sends one overdue figure per account and no invoice behind it, so
   the money cannot be split into 30/60/90 days anywhere in this product. */
const NO_AGEING =
  "The feed sends one overdue figure for the whole account and no invoices behind it, "
  + "so the money cannot be split into 30, 60 and 90 days. An open-items or statement "
  + "export from the ERP, one row per invoice with its due date, would give you that.";

/* What a company whose feed carries no receivables at all should read.
   docs/AMOUDI-DATA.md, "What a better export would give them", item 4. */
const NO_BOOK =
  "Nobody in view carries a credit limit, so there is no book to show. This is what the "
  + "ERP export holds, not what the customers owe: the in-out ledger carries movements and "
  + "the profit report carries margin, and neither names an account balance or a limit. "
  + "A customer accounts export — one row per customer with the limit, the balance, the "
  + "overdue value and the terms — would fill this page. It is the fourth thing a better "
  + "export would unlock, after the whole ledger, the salesman on each sale line and a "
  + "selling price on each line.";

interface Row {
  code: string; name: string; type: string; tier: string | null; region: string | null;
  status: string; terms: string | null;
  credit_limit: number | null; credit_used: number | null; overdue_value: number | null;
  last_order_on: string | null; owner_name: string | null; consignment: number;
}

type Band = "over" | "tight" | "watch" | "comfortable";

const BAND_LABELS: Record<Band, string> = {
  over: "Past the limit",
  tight: "Within a tenth of it",
  watch: "More than two-thirds used",
  comfortable: "Well inside the limit",
};

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

  /** The day the figures in view actually run to, not today's date. A
   *  company whose feed stopped in October should not be told its book is
   *  as of December. The walk itself lives in u.asOf, which every other
   *  page's stamp comes out of; the months and the day counts below need a
   *  date rather than a null, so today stands in when nothing has arrived. */
  async function asOfOf(req: Req): Promise<string> {
    return (await u.asOf(req, "movements")) ?? ctx.todayIso();
  }

  /** Twelve months ending on the last month of figures we hold, NOT on this
   *  month. u.monthsBack() counts back from today, and Al Amoudi's ledger
   *  stops on 31 October: counting back from December would hang two empty
   *  months on the end of every chart and read as a customer who stopped
   *  buying, when it is the feed that stopped sending. */
  function monthsTo(asOf: string, howMany: number): string[] {
    const end = new Date(`${asOf.slice(0, 7)}-01T00:00:00Z`);
    const out: string[] = [];
    for (let i = howMany - 1; i >= 0; i--) {
      out.push(new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
    }
    return out;
  }

  /** Every account the reader may see. One query; the sums are done in JS so
   *  the same code runs on node:sqlite and on Neon. */
  async function accounts(req: Req): Promise<Row[]> {
    const cs = await u.customerScope(req);
    return store.query<Row>(
      `SELECT c.code, c.name, c.type, c.tier, c.region, c.status, c.terms, c.consignment,
              c.credit_limit, c.credit_used, c.overdue_value, c.last_order_on,
              usr.name AS owner_name
         FROM customers c LEFT JOIN users usr ON usr.id = c.owner_user
        WHERE c.status <> 'closed'${cs.clause("c.code")}
        ORDER BY c.name`, cs.params);
  }

  function bandOf(limit: number | null, used: number | null): Band | null {
    if (limit === null || used === null || limit <= 0) return null;
    const pct = (used / limit) * 100;
    if (pct > 100) return "over";
    if (pct >= 90) return "tight";
    if (pct >= 67) return "watch";
    return "comfortable";
  }

  function shape(r: Row, asOf: string) {
    const limit = n(r.credit_limit);
    const overdue = n(r.overdue_value);
    /* An account the receivables feed has never reached carries no limit, no
       terms and no overdue figure. Al Amoudi's import still writes a number
       into the balance column, but it is the value of everything that
       customer has BOUGHT, worked out from the ledger — not what they owe.
       Printing it under "Exposure" would be the worst lie this page could
       tell, so it comes back as the trade it is and the balance reads null. */
    const onCreditTerms = limit !== null || r.terms !== null || overdue !== null;
    const used = onCreditTerms ? n(r.credit_used) : null;
    const tradedValue = onCreditTerms ? null : n(r.credit_used);
    const headroom = limit === null || used === null ? null : limit - used;
    const overBy = limit === null || used === null ? null : Math.max(0, used - limit);
    return {
      code: r.code, name: r.name, type: r.type, tier: r.tier, region: r.region,
      status: r.status, terms: r.terms,
      consignment: Number(r.consignment) === 1,
      ownerName: r.owner_name,
      creditLimit: limit,
      creditUsed: used,
      /* What this account has bought, where no receivables feed reaches it.
         Kept apart from the balance on purpose: it is trade, not debt. */
      tradedValue,
      onCreditTerms,
      headroom,
      overBy,
      /* the one definition (server/measures.ts): Today, Accounts and the
         priority list count the same accounts */
      overLimit: isOverCreditLimit({ status: r.status, creditLimit: limit, creditUsed: used }),
      usedPct: limit === null || used === null || limit <= 0 ? null : (used / limit) * 100,
      band: bandOf(limit, used),
      overdueValue: overdue,
      overdueShare: overdue === null || used === null || used <= 0 ? null : (overdue / used) * 100,
      limitReason: limit === null
        ? "No credit limit on record. This account is left out of the exposure figures rather than counted as a limit of zero."
        : null,
      balanceReason: used !== null
        ? null
        : tradedValue !== null
          ? "No account balance on record. The figure on file for this customer is the value of what they have bought, worked out from the stock ledger, not what they still owe."
          : "No balance on record. Nobody has told us what this account owes.",
      overdueReason: overdue === null
        ? "Nobody has told us what is overdue on this account. It is not a nil balance."
        : null,
      lastOrderOn: r.last_order_on,
      daysSinceLastOrder: r.last_order_on ? u.daysBetween(r.last_order_on, asOf) : null,
      link: u.link("customer", r.code, r.name),
    };
  }

  type Shaped = ReturnType<typeof shape>;

  /** Group a set of accounts by one of their own fields, for the charts.
   *  A group nobody has sent a balance for comes back with a null exposure,
   *  not a nought: a bar of zero height on "Exposure by tier" reads as "this
   *  tier owes us nothing", when it means nobody sent the figures. Same for
   *  overdue. */
  function groupBy(rows: Shaped[], key: (r: Shaped) => string | null, notSet: string) {
    interface Cell {
      label: string; accounts: number; exposure: number | null; balanceKnown: number;
      overLimit: number; overdue: number | null; overdueKnown: number;
    }
    const by = new Map<string, Cell>();
    for (const r of rows) {
      const label = key(r) ?? notSet;
      const cell = by.get(label)
        ?? { label, accounts: 0, exposure: null, balanceKnown: 0, overLimit: 0, overdue: null, overdueKnown: 0 };
      cell.accounts += 1;
      if (r.creditUsed !== null) { cell.exposure = (cell.exposure ?? 0) + r.creditUsed; cell.balanceKnown += 1; }
      if (r.overLimit) cell.overLimit += 1;
      if (r.overdueValue !== null) { cell.overdue = (cell.overdue ?? 0) + r.overdueValue; cell.overdueKnown += 1; }
      by.set(label, cell);
    }
    /* Groups we can price come first, biggest first; the ones nobody has sent
       a balance for sit at the end rather than among the small numbers. */
    return [...by.values()].sort((a, b) => (b.exposure ?? -1) - (a.exposure ?? -1));
  }

  return {
    action: "credit",
    routes: {
      /** The book at a glance: exposure, how much is past the limit, how much
       *  is overdue, and what had to be left out to say so honestly. */
      "GET credit/overview": async (req) => {
        u.need(req, "sales.view");
        const asOf = await asOfOf(req);
        const all = (await accounts(req)).map((r) => shape(r, asOf));

        const withLimit = all.filter((r) => r.creditLimit !== null);
        const noLimit = all.filter((r) => r.creditLimit === null);
        const noBalance = all.filter((r) => r.creditUsed === null);
        const noOverdue = all.filter((r) => r.overdueValue === null);
        const overdueKnown = all.filter((r) => r.overdueValue !== null);
        const priced = withLimit.filter((r) => r.creditUsed !== null);

        const counted = {
          total: all.length,
          withLimit: withLimit.length,
          withBalance: priced.length,
          withoutLimit: noLimit.length,
          withoutBalance: noBalance.length,
          withoutOverdue: noOverdue.length,
        };

        if (withLimit.length === 0) {
          return u.redact(req, {
            available: false as const,
            reason: NO_BOOK,
            accounts: counted,
            asOf, source: "erp",
          });
        }

        /* Limits on record and not one balance behind them. Everything this
           page exists to say — exposure, headroom, who is over and by how
           much — needs a balance, so there is nothing to draw. Drawn anyway
           it would read "nobody is over their limit" and "nothing is past
           it", which is the opposite of what we know. */
        if (priced.length === 0) {
          return u.redact(req, {
            available: false as const,
            reason: `${u.count(withLimit.length, "account")} in view carry a credit limit, but nobody has sent a `
              + "balance to set against it. Without a balance there is no exposure, no headroom and no way "
              + "to tell who is over — and a nil balance is not what we have been told, it is what we have "
              + "not been told. A customer accounts export, one row per customer with the limit, the balance, "
              + "the overdue value and the terms, would fill this page.",
            accounts: counted,
            asOf, source: "erp",
          });
        }

        const exposure = priced.reduce((a, r) => a + (r.creditUsed ?? 0), 0);
        const limitTotal = withLimit.reduce((a, r) => a + (r.creditLimit ?? 0), 0);
        /* Headroom and the share used have to measure like against like. The
           exposure is only the accounts we hold a balance for, so the limit it
           is set against must be those same accounts' limits — subtracting it
           from every limit granted would invent headroom out of the accounts
           nobody has sent a balance for. */
        const unpriced = withLimit.length - priced.length;
        const limitCounted = priced.reduce((a, r) => a + (r.creditLimit ?? 0), 0);
        const over = priced.filter((r) => r.overLimit);
        const pastLimit = over.reduce((a, r) => a + (r.overBy ?? 0), 0);
        const overdue = overdueKnown.reduce((a, r) => a + (r.overdueValue ?? 0), 0);

        const bands = (["over", "tight", "watch", "comfortable"] as Band[]).map((b) => ({
          band: b,
          label: BAND_LABELS[b],
          accounts: priced.filter((r) => r.band === b).length,
          exposure: priced.filter((r) => r.band === b).reduce((a, r) => a + (r.creditUsed ?? 0), 0),
        }));

        return u.redact(req, {
          available: true as const,
          reason: null,
          accounts: {
            ...counted,
            excludedNote: [
              noLimit.length === 0
                ? null
                : `${u.count(noLimit.length, "account")} carry no credit limit on record, so ${noLimit.length === 1 ? "it is" : "they are"} left out of the exposure, the headroom and who is over. A missing limit is not a limit of zero. Where one of them has an overdue figure on record it still counts towards the overdue total, because that is money owed whether or not a limit was ever set.`,
              unpriced === 0
                ? null
                : `A further ${u.count(unpriced, "account has", "accounts have")} a limit but no balance behind it, so ${unpriced === 1 ? "it is" : "they are"} left out of the exposure and out of who is over.`,
            ].filter(Boolean).join(" ") || null,
          },
          exposure: { value: exposure, reason: null },
          limitTotal: { value: limitTotal, reason: null },
          /* The limits belonging to the accounts the exposure is counted over.
             The same as limitTotal when every account with a limit has a
             balance, and the only honest denominator when they do not. */
          limitCounted: { value: limitCounted, reason: null },
          headroom: { value: limitCounted - exposure, reason: null },
          usedPct: limitCounted <= 0
            ? { value: null, reason: "The limits on the accounts we hold a balance for add up to nothing, so a share of them cannot be worked out." }
            : { value: (exposure / limitCounted) * 100, reason: null },
          pastLimit: { value: pastLimit, reason: null },
          overLimitAccounts: { value: over.length, reason: null },
          overdue: overdueKnown.length === 0
            ? { value: null, reason: "Nobody has sent an overdue figure for any account in view." }
            : {
                value: overdue,
                reason: noOverdue.length === 0
                  ? null
                  : `Counted over ${u.count(overdueKnown.length, "account")}. ${u.count(noOverdue.length, "account has", "accounts have")} no overdue figure on record and ${noOverdue.length === 1 ? "is" : "are"} left out.`,
              },
          bands,
          byTier: groupBy(withLimit, (r) => r.tier, "No tier set"),
          byTerms: groupBy(withLimit, (r) => r.terms, "No terms on record"),
          byType: groupBy(withLimit, (r) => r.type.replace(/_/g, " "), "No type set"),
          /* Worst first: the accounts somebody should ring today. */
          worst: [...priced].filter((r) => r.overLimit)
            .sort((a, b) => (b.overBy ?? 0) - (a.overBy ?? 0)).slice(0, 10),
          ageing: { available: false as const, reason: NO_AGEING },
          asOf, source: "erp",
        });
      },

      /** The book itself, one row per account, sortable and filterable. */
      "GET credit/list": async (req, _res, q) => {
        u.need(req, "sales.view");
        const asOf = await asOfOf(req);
        const { limit, offset } = u.page(q);
        const all = (await accounts(req)).map((r) => shape(r, asOf));

        /* Accounts with no limit are off the book by default: they cannot be
           over anything, and leaving them in the list reads as a limit of
           zero. The filter is there for whoever wants to chase the gap. */
        const show = u.str(q.show) ?? "with-limit";
        let rows = show === "no-limit"
          ? all.filter((r) => r.creditLimit === null)
          : show === "all" ? all : all.filter((r) => r.creditLimit !== null);

        if (q.over === "1") rows = rows.filter((r) => r.overLimit === true);
        if (q.overdue === "1") rows = rows.filter((r) => (r.overdueValue ?? 0) > 0);
        const band = u.str(q.band);
        if (band) rows = rows.filter((r) => r.band === band);
        for (const [key, pick] of [
          ["tier", (r: Shaped) => r.tier],
          ["terms", (r: Shaped) => r.terms],
          ["type", (r: Shaped) => r.type],
          ["region", (r: Shaped) => r.region],
          ["status", (r: Shaped) => r.status],
        ] as const) {
          const v = u.str(q[key]);
          if (v) rows = rows.filter((r) => pick(r) === v);
        }
        const search = u.str(q.q);
        if (search) {
          const s = search.toLowerCase();
          rows = rows.filter((r) => r.name.toLowerCase().includes(s) || r.code.toLowerCase().includes(s));
        }

        /* Sorted in JS: a null sorts last whichever way the column runs, and
           NULLS LAST is not portable between the two databases. */
        const sort = u.str(q.sort) ?? "overBy";
        const dir = u.str(q.dir) === "asc" ? 1 : -1;
        const keyOf: Record<string, (r: Shaped) => number | string | null> = {
          overBy: (r) => r.overBy,
          exposure: (r) => r.creditUsed,
          limit: (r) => r.creditLimit,
          headroom: (r) => r.headroom,
          usedPct: (r) => r.usedPct,
          overdue: (r) => r.overdueValue,
          traded: (r) => r.tradedValue,
          days: (r) => r.daysSinceLastOrder,
          name: (r) => r.name.toLowerCase(),
        };
        const pick = keyOf[sort] ?? keyOf.overBy;
        rows = [...rows].sort((a, b) => {
          const x = pick(a); const y = pick(b);
          if (x === null && y === null) return a.name.localeCompare(b.name);
          if (x === null) return 1;                       /* unknown always last */
          if (y === null) return -1;
          if (typeof x === "string" || typeof y === "string") {
            return String(x).localeCompare(String(y)) * dir;
          }
          return (x - y) * dir;
        });

        return u.redact(req, {
          rows: rows.slice(offset, offset + limit),
          total: rows.length,
          counts: {
            withLimit: all.filter((r) => r.creditLimit !== null).length,
            withoutLimit: all.filter((r) => r.creditLimit === null).length,
            overLimit: all.filter((r) => r.overLimit === true).length,
            overdue: all.filter((r) => (r.overdueValue ?? 0) > 0).length,
          },
          filters: {
            tiers: [...new Set(all.map((r) => r.tier).filter(Boolean))].sort() as string[],
            terms: [...new Set(all.map((r) => r.terms).filter(Boolean))].sort() as string[],
            types: [...new Set(all.map((r) => r.type))].sort(),
            regions: [...new Set(all.map((r) => r.region).filter(Boolean))].sort() as string[],
          },
          asOf, source: "erp",
        });
      },

      /** One account's credit, with the trade behind it. */
      "GET credit/customer": async (req, _res, q) => {
        u.need(req, "sales.view");
        const code = u.str(q.code);
        if (!code) bad("Choose a customer first.");
        if (!(await u.customerVisible(req, code))) bad("You do not have access to that customer.", 403);

        const asOf = await asOfOf(req);
        const found = (await accounts(req)).find((r) => r.code === code);
        if (!found) bad("We could not find that customer, or the account is closed.", 404);
        const account = shape(found, asOf);

        /* What they have actually bought, scoped by location as well: a
           reader held to one company sees that company's trade with them. */
        const scope = await u.locationScope(req);
        const months = monthsTo(asOf, 12);
        /* `priced` counts the lines that carry a selling price. A month of
           sales where no line does is NOT a month of nothing sold: Al
           Amoudi's ledger carries a price only where it carries a cost, and
           a bar of zero on "What they have bought" would say they bought
           nothing in a month they traded all the way through. */
        const sales = await store.query<{ month: string; value: number | null; lines: number | null; priced: number | null }>(
          `SELECT month, SUM(COALESCE(value,0)) AS value, COUNT(*) AS lines, COUNT(value) AS priced
             FROM movements
            WHERE customer_code = ? AND kind IN ('sale','issue') AND month >= ?${scope.clause("location_code")}
            GROUP BY month ORDER BY month`, [code, months[0], ...scope.params]);
        const byMonth = new Map(sales.map((s) => [s.month, s]));

        /* Cores are held at a branch, so they are location-scoped like every
           other movement figure: a customer who buys from two of the group's
           companies must not show one company the other's core debt. */
        const cores = await store.one<{ n: number | null; due: number | null; value: number | null; charged: number | null }>(
          `SELECT COUNT(*) AS n, SUM(due_qty - returned_qty) AS due,
                  SUM((due_qty - returned_qty) * COALESCE(core_charge,0)) AS value,
                  COUNT(core_charge) AS charged
             FROM cores
            WHERE customer_code = ? AND due_qty > returned_qty${scope.clause("location_code")}`,
          [code, ...scope.params]);
        const coreRows = Number(cores?.n ?? 0);

        const pricedMonths = sales.filter((s) => Number(s.priced ?? 0) > 0);
        const invoiced = pricedMonths.reduce((a, s) => a + Number(s.value ?? 0), 0);
        const monthsTraded = pricedMonths.filter((s) => Number(s.value ?? 0) > 0).length;

        return u.redact(req, {
          account,
          months,
          sales: months.map((m) => {
            const s = byMonth.get(m);
            const priced = s ? Number(s.priced ?? 0) : 0;
            return {
              month: m,
              /* No line at all is a true nought — they bought nothing that
                 month. Lines with no price on them is a figure we do not
                 hold, and it comes back null with the count to say so. */
              value: !s ? 0 : priced > 0 ? Number(s.value ?? 0) : null,
              lines: s ? Number(s.lines ?? 0) : 0,
              unpricedLines: s ? Number(s.lines ?? 0) - priced : 0,
            };
          }),
          /* How long the exposure would take them to work off at the rate
             they actually buy. Meaningless without both halves, so it is
             null with the reason rather than a confident zero. */
          monthsOfTrade: account.creditUsed === null
            ? { value: null, reason: "No balance on record for this account." }
            : monthsTraded === 0
              ? {
                  value: null,
                  reason: sales.length === 0
                    ? "They have bought nothing in twelve months, so there is no rate to measure the balance against."
                    : `They have traded in ${u.count(sales.length, "month")} of the twelve to ${asOf.slice(0, 7)}, but not one line carries a selling price, so there is no rate to measure the balance against.`,
                }
              : { value: account.creditUsed / (invoiced / monthsTraded), reason: null },
          coresOutstanding: {
            /* No row at all means they owe us no cores — a true nought. A row
               with no sum behind it would be a figure we do not hold. */
            units: coreRows === 0 ? 0 : cores?.due === null || cores?.due === undefined ? null : Number(cores.due),
            value: coreRows === 0
              ? 0
              : Number(cores?.charged ?? 0) === 0
                ? null
                : cores?.value === null || cores?.value === undefined ? null : Number(cores.value),
            valueReason: coreRows > 0 && Number(cores?.charged ?? 0) === 0
              ? "No core charge is on record against any of these, so what they are worth cannot be worked out."
              : null,
          },
          ageing: { available: false as const, reason: NO_AGEING },
          asOf, source: "erp",
        });
      },
    },
  };
};
