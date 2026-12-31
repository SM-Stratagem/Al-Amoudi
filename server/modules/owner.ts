/** §6 The owner's board.
 *
 *  This is the group's own daily sheet, read from the ERP instead of typed
 *  in. The shape is theirs: one row per salesman, grouped by shop, with the
 *  shop's subtotal and the division's grand total underneath, and the same
 *  eleven columns they keep by hand — day sales, month to date, last month,
 *  the percentage between them, the individual target and how much of it is
 *  achieved, today's purchases, purchases month to date, and purchases as a
 *  share of sales.
 *
 *  Three things that sheet does which most dashboards do not, and which are
 *  kept here because they are the reason it gets opened:
 *
 *    - purchases sit beside sales on the same row, with a cap on the ratio;
 *    - last month is a WHOLE month, so the comparison is also given on the
 *      same days, because the two answer different questions;
 *    - stock is held "as on" the previous day, not this morning, because
 *      that is when the ERP closes.
 */
import type { Ctx, ModuleDef } from "../types.ts";
import { kindLabel, latestSaleDay } from "../measures.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  const round1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

  return {
    action: "owner",
    routes: {
      "GET owner/board": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        /* Every row of this board is a sales figure, so it needs sales
           access as well as the dashboard: HR opens the dashboard and must
           not read the group's takings off it. */
        u.need(req, "sales.view");
        /* The board crosses companies by design. The switcher still works
           for an owner who wants one division, but left alone it answers
           for everything the person may see. */
        const scope = await u.locationScope(req);
        const canCost = u.can(req, "cost.view");
        const asked = u.str(q.date);
        if (asked !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(asked) || Number.isNaN(Date.parse(`${asked}T00:00:00Z`)))) {
          ctx.bad("Give the day as YYYY-MM-DD.");
        }
        /* Left alone, the board opens on the last day that has sales, not on
           the calendar day: the ERP posts a day after it closes, so "today"
           every morning was a row of zeros under "Sales today". */
        const latestDay = await latestSaleDay(store, scope);
        const hasData = latestDay !== null;
        const today = asked ?? latestDay ?? ctx.todayIso();
        const stockAsOf = u.addDays(today, -1);
        const month = today.slice(0, 7);
        const dayOfMonth = Number(today.slice(8, 10));
        const months = u.monthsBack(14);
        /* the month before the BOARD's month, not the calendar's: on the 1st the board still shows yesterday */
        const lastMonth = u.addDays(`${month}-01`, -1).slice(0, 7);

        const daysIn = (m: string) =>
          new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
        const sameDays = (m: string) =>
          [`${m}-01`, `${m}-${String(Math.min(dayOfMonth, daysIn(m))).padStart(2, "0")}`];

        /* ------------------------------------------------- the people */
        const people = await store.query<{
          code: string; name: string; company_code: string; location_code: string | null;
          monthly_target: number | null; status: string;
        }>(`SELECT code, name, company_code, location_code, monthly_target, status
              FROM employees WHERE is_salesman = 1 AND status <> 'left' ORDER BY name`);

        const sites = await store.query<{
          code: string; name: string; short: string | null; kind: string;
          company_code: string; company_name: string | null; brand: string | null;
          supplies_from: string | null; sort_order: number | null;
        }>(`SELECT l.code, l.name, l.name AS short, l.kind, l.company_code,
                   c.short_name AS company_name, c.brand, l.supplies_from, c.sort_order
              FROM locations l LEFT JOIN companies c ON c.code = l.company_code
             WHERE l.active = 1 AND l.kind IN ('store','branch')${scope.clause("l.code")}
             ORDER BY c.sort_order, l.kind DESC, l.code`, scope.params);

        /* --------------------------------- sales and purchases, in one read */
        const [mtdFrom, mtdTo] = sameDays(month);
        const [lastFrom, lastSame] = sameDays(lastMonth);
        const lastEnd = `${lastMonth}-${String(daysIn(lastMonth)).padStart(2, "0")}`;

        /** One grouped read per window beats four per salesman. */
        const window = async (from: string, to: string) =>
          store.query<{
            location_code: string; salesman_code: string | null;
            sales: number | null; purchases: number | null; lines: number | null;
          }>(
            `SELECT m.location_code, m.salesman_code,
                    SUM(CASE WHEN m.kind IN ('sale','issue','return') THEN COALESCE(m.value,0) ELSE 0 END) AS sales,
                    SUM(CASE WHEN m.kind = 'receipt' THEN COALESCE(m.cost_value,0) ELSE 0 END) AS purchases,
                    SUM(CASE WHEN m.kind IN ('sale','issue') THEN 1 ELSE 0 END) AS lines
               FROM movements m
              WHERE m.date >= ? AND m.date <= ?${scope.clause("m.location_code")}
              GROUP BY m.location_code, m.salesman_code`, [from, to, ...scope.params]);

        const dayRows = await window(today, today);
        const mtdRows = await window(mtdFrom, mtdTo);
        const lastFullRows = await window(lastFrom, lastEnd);
        const lastSameRows = await window(lastFrom, lastSame);

        const pickRow = (
          rows: Awaited<ReturnType<typeof window>>,
          loc: string, person: string | null,
        ) => rows.find((r) => r.location_code === loc && r.salesman_code === person);

        const sumAt = (rows: Awaited<ReturnType<typeof window>>, loc: string, field: "sales" | "purchases" | "lines") =>
          rows.filter((r) => r.location_code === loc).reduce((a, r) => a + Number(r[field] ?? 0), 0);

        /* ------------------------------------------------------ the table */
        interface Line {
          kind: "person" | "shop" | "company" | "group";
          locationCode: string | null; locationName: string;
          companyCode: string | null; companyName: string | null; brand: string | null;
          salesmanCode: string | null; salesmanName: string | null;
          daySales: number | null; dayPurchases: number | null;
          mtd: number | null; purchasesMtd: number | null;
          lastMonth: number | null; lastMonthSameDays: number | null;
          pctVsLastMonth: number | null; pctVsSameDays: number | null;
          target: number | null; pctOfTarget: number | null; pctOfTargetProRata: number | null;
          purchasePct: number | null; overCap: boolean;
          reason: string | null;
        }

        const cap = await u.num("purchase.capPctOfSales", 80);
        const rows: Line[] = [];

        const line = (
          partial: Partial<Line> & Pick<Line, "kind" | "locationName">,
          day: { sales: number; purchases: number },
          mtd: { sales: number; purchases: number },
          lastFull: number, lastSame: number, target: number | null,
        ): Line => {
          /* With nothing loaded, every cell is unknown rather than nought:
             78 cells of "AED 0.00" read as a group that sold nothing. */
          if (!hasData) {
            return {
              locationCode: null, companyCode: null, companyName: null, brand: null,
              salesmanCode: null, salesmanName: null, reason: null,
              ...partial,
              daySales: null, dayPurchases: null, mtd: null, purchasesMtd: null,
              lastMonth: null, lastMonthSameDays: null, pctVsLastMonth: null, pctVsSameDays: null,
              target, pctOfTarget: null, pctOfTargetProRata: null, purchasePct: null, overCap: false,
            };
          }
          const pctLast = lastFull > 0 ? (mtd.sales / lastFull) * 100 : null;
          const pctSame = lastSame > 0 ? (mtd.sales / lastSame) * 100 : null;
          const purchasePct = mtd.sales > 0 ? (mtd.purchases / mtd.sales) * 100 : null;
          return {
            locationCode: null, companyCode: null, companyName: null, brand: null,
            salesmanCode: null, salesmanName: null, reason: null,
            ...partial,
            daySales: day.sales, dayPurchases: canCost ? day.purchases : null,
            mtd: mtd.sales, purchasesMtd: canCost ? mtd.purchases : null,
            lastMonth: lastFull, lastMonthSameDays: lastSame,
            pctVsLastMonth: round1(pctLast), pctVsSameDays: round1(pctSame),
            target,
            pctOfTarget: target && target > 0 ? round1((mtd.sales / target) * 100) : null,
            pctOfTargetProRata: target && target > 0
              ? round1((mtd.sales / (target * (dayOfMonth / daysIn(month)))) * 100) : null,
            purchasePct: canCost ? round1(purchasePct) : null,
            overCap: canCost && purchasePct !== null && purchasePct > cap,
          };
        };

        const companyTotals = new Map<string, { day: number; dayP: number; mtd: number; mtdP: number; last: number; lastS: number; target: number }>();

        for (const site of sites) {
          const here = people.filter((p) => p.location_code === site.code);
          for (const p of here) {
            const d = pickRow(dayRows, site.code, p.code);
            const m = pickRow(mtdRows, site.code, p.code);
            const lf = pickRow(lastFullRows, site.code, p.code);
            const ls = pickRow(lastSameRows, site.code, p.code);
            rows.push(line(
              {
                kind: "person", locationCode: site.code, locationName: site.name,
                companyCode: site.company_code, companyName: site.company_name, brand: site.brand,
                salesmanCode: p.code, salesmanName: p.name,
              },
              { sales: Number(d?.sales ?? 0), purchases: Number(d?.purchases ?? 0) },
              { sales: Number(m?.sales ?? 0), purchases: Number(m?.purchases ?? 0) },
              Number(lf?.sales ?? 0), Number(ls?.sales ?? 0),
              p.monthly_target === null ? null : Number(p.monthly_target),
            ));
          }

          /* The shop's own subtotal counts everything posted there, including
             anything with no salesman on it — otherwise the rows add up to
             less than the shop and nobody can see why. */
          const shopTarget = here.reduce((a, p) => a + Number(p.monthly_target ?? 0), 0);
          const unattributed = sumAt(mtdRows, site.code, "sales")
            - here.reduce((a, p) => a + Number(pickRow(mtdRows, site.code, p.code)?.sales ?? 0), 0);
          rows.push(line(
            {
              kind: "shop", locationCode: site.code,
              locationName: `${site.name} total`,
              companyCode: site.company_code, companyName: site.company_name, brand: site.brand,
              reason: here.length === 0
                ? "Nobody on the employee list sells from here, so this shop has no salesman rows."
                : Math.round(unattributed) !== 0
                  ? `${Math.round(unattributed).toLocaleString("en-GB")} of this month is posted without a salesman on it.`
                  : null,
            },
            { sales: sumAt(dayRows, site.code, "sales"), purchases: sumAt(dayRows, site.code, "purchases") },
            { sales: sumAt(mtdRows, site.code, "sales"), purchases: sumAt(mtdRows, site.code, "purchases") },
            sumAt(lastFullRows, site.code, "sales"), sumAt(lastSameRows, site.code, "sales"),
            shopTarget > 0 ? shopTarget : null,
          ));

          const t = companyTotals.get(site.company_code) ?? { day: 0, dayP: 0, mtd: 0, mtdP: 0, last: 0, lastS: 0, target: 0 };
          t.day += sumAt(dayRows, site.code, "sales");
          t.dayP += sumAt(dayRows, site.code, "purchases");
          t.mtd += sumAt(mtdRows, site.code, "sales");
          t.mtdP += sumAt(mtdRows, site.code, "purchases");
          t.last += sumAt(lastFullRows, site.code, "sales");
          t.lastS += sumAt(lastSameRows, site.code, "sales");
          t.target += shopTarget;
          companyTotals.set(site.company_code, t);
        }

        /* company grand totals, in the order the shops came out */
        const ordered = [...new Set(sites.map((s) => s.company_code))];
        const withCompanies: Line[] = [];
        for (const code of ordered) {
          const mine = rows.filter((r) => r.companyCode === code);
          withCompanies.push(...mine);
          const t = companyTotals.get(code);
          const site = sites.find((s) => s.company_code === code);
          if (!t || !site) continue;
          /* A company with one shop would otherwise print the same figures
             twice under two headings. */
          if (sites.filter((s) => s.company_code === code).length > 1) {
            withCompanies.push(line(
              {
                kind: "company", locationName: `${site.company_name ?? code} grand total`,
                companyCode: code, companyName: site.company_name, brand: site.brand,
              },
              { sales: t.day, purchases: t.dayP }, { sales: t.mtd, purchases: t.mtdP },
              t.last, t.lastS, t.target > 0 ? t.target : null,
            ));
          }
        }

        const grand = [...companyTotals.values()].reduce(
          (a, t) => ({
            day: a.day + t.day, dayP: a.dayP + t.dayP, mtd: a.mtd + t.mtd,
            mtdP: a.mtdP + t.mtdP, last: a.last + t.last, lastS: a.lastS + t.lastS,
            target: a.target + t.target,
          }),
          { day: 0, dayP: 0, mtd: 0, mtdP: 0, last: 0, lastS: 0, target: 0 });

        withCompanies.push(line(
          { kind: "group", locationName: "Grand total" },
          { sales: grand.day, purchases: grand.dayP },
          { sales: grand.mtd, purchases: grand.mtdP },
          grand.last, grand.lastS, grand.target > 0 ? grand.target : null,
        ));

        /* ----------------------------------------- who is behind, and by how much */
        const shortfall = rows
          .filter((r) => r.kind === "person")
          .map((r) => ({
            salesmanCode: r.salesmanCode, name: r.salesmanName ?? r.salesmanCode,
            locationName: r.locationCode ? sites.find((s) => s.code === r.locationCode)?.name ?? "" : "",
            /* against the same days, so a part-run month is not a shortfall
               by arithmetic alone */
            amount: Math.round((r.lastMonthSameDays ?? 0) - (r.mtd ?? 0)),
            mtd: r.mtd, lastMonthSameDays: r.lastMonthSameDays,
          }))
          .filter((r) => r.amount > 0)
          .sort((a, b) => b.amount - a.amount)
          .slice(0, 12);

        /* ------------------------------------------------- stock in trade */
        const stockRows = await store.query<{
          location_code: string; name: string; kind: string; company_code: string;
          units: number | null; value: number | null; tracked: number; as_of: string | null;
        }>(`SELECT sl.location_code, l.name, l.kind, l.company_code,
                   SUM(COALESCE(sl.on_hand,0)) AS units,
                   SUM(COALESCE(sl.on_hand,0) * COALESCE(p.cost,0)) AS value,
                   l.tracked_balance AS tracked, MAX(sl.as_of) AS as_of
              FROM stock_lines sl
              JOIN locations l ON l.code = sl.location_code
              LEFT JOIN parts p ON p.part_no = sl.part_no
             WHERE l.active = 1 AND l.kind IN ('store','branch')${scope.clause("sl.location_code")}
             GROUP BY sl.location_code, l.name, l.kind, l.company_code, l.tracked_balance`,
          scope.params);

        const stock = sites.map((s) => {
          const r = stockRows.find((x) => x.location_code === s.code);
          const tracked = r ? Number(r.tracked) === 1 : false;
          const salesHere = sumAt(mtdRows, s.code, "sales");
          /* no stock line at all is "not loaded", not a shelf worth zero */
          const value = tracked && canCost && r ? Number(r.value ?? 0) : null;
          return {
            locationCode: s.code, name: s.name, kind: s.kind, kindLabel: kindLabel(s.kind),
            companyCode: s.company_code, companyName: s.company_name,
            units: tracked && r ? Number(r.units ?? 0) : null,
            value,
            /* their "Stock vs Sales (Times)": how many months of selling the
               shelf represents at this month's rate */
            timesSales: value !== null && salesHere > 0
              ? round1(value / (salesHere / (dayOfMonth / daysIn(month)))) : null,
            reason: !tracked ? "This location's balance is not tracked in the ERP."
              : r ? null : "No stock has been loaded for this store yet.",
            asOf: r?.as_of ?? null,
          };
        });

        const stockTotal = canCost && stock.some((s) => s.value !== null)
          ? stock.reduce((a, s) => a + (s.value ?? 0), 0)
          : null;

        /* ----------------------------------------------------- the summary */
        const summary = sites.map((s) => ({
          locationCode: s.code, name: s.name, kind: s.kind, kindLabel: kindLabel(s.kind),
          companyCode: s.company_code, companyName: s.company_name, brand: s.brand,
          salesMtd: hasData ? sumAt(mtdRows, s.code, "sales") : null,
          purchasesMtd: canCost && hasData ? sumAt(mtdRows, s.code, "purchases") : null,
          stockValue: stock.find((x) => x.locationCode === s.code)?.value ?? null,
          salesLastMonth: hasData ? sumAt(lastFullRows, s.code, "sales") : null,
          salesLastMonthSameDays: hasData ? sumAt(lastSameRows, s.code, "sales") : null,
        }));

        /* ------------------------------------------------ is the feed alive? */
        /* A shop whose ERP export stops shows AED 0.00 for today and for the
           month, which reads as "we sold nothing" when it means "nobody has
           sent us anything since October". The figure is the same; the story
           is the opposite. So the board carries the last day it actually has,
           and the page says that instead of a zero. */
        const lastRow = await store.query<{ last: string | null }>(
          `SELECT MAX(m.date) AS last FROM movements m
            WHERE 1 = 1${scope.clause("m.location_code")}`, scope.params);
        const lastMovementOn = lastRow[0]?.last ?? null;
        const daysBehind = lastMovementOn ? u.daysBetween(lastMovementOn, today) : null;
        /* Two days covers a weekend. Beyond that the silence is the news.
           Nothing loaded at all reads the same way: no figure is a zero. */
        const stale = !hasData || (daysBehind !== null && daysBehind > 2);

        /* --------------------------------------------- the headline sentence */
        const moved = grand.mtd - grand.lastS;
        const purchasePct = grand.mtd > 0 ? (grand.mtdP / grand.mtd) * 100 : null;

        return u.redact(req, {
          asOf: today,
          /* the last day with sales in view, and whether there is any at all */
          latestDay,
          hasData,
          /* the day the stock is as of, only when some stock is on record */
          stockAsOf: stock.some((s) => s.units !== null) ? stockAsOf : null,
          month, lastMonth, dayOfMonth, daysInMonth: daysIn(month),
          source: "erp",
          rows: withCompanies,
          shortfall,
          stock,
          stockTotal,
          /* their "Stock vs Sales (Times)" for the whole division */
          stockTimesSales: stockTotal !== null && grand.mtd > 0 && !stale
            ? round1(stockTotal / (grand.mtd / (dayOfMonth / daysIn(month)))) : null,
          summary,
          feed: {
            lastMovementOn,
            daysBehind,
            stale,
            reason: !hasData
              ? "No sales have been loaded yet. The sheet fills in once the ERP figures are uploaded in the Data Centre, or once Wisdom is connected."
              : stale
                ? `Nothing has been recorded since ${lastMovementOn}, ${u.count(daysBehind!, "day", "days")} ago. `
                  + "Today and this month read as nothing because the figures stop there, not because nothing was sold."
                : null,
          },
          headline: {
            /* No sales on either side is not a gain of nothing. */
            movedBy: stale ? null : Math.round(moved),
            direction: stale ? null : moved >= 0 ? "gained" : "dropped",
            pct: !stale && grand.lastS > 0 ? round1((moved / grand.lastS) * 100) : null,
            againstWhat: `the same ${dayOfMonth} days of last month`,
          },
          purchases: {
            /* Zero is a figure. "We have nothing for that period" is not the
               same figure, and the rule in this product is that an unknown
               is null and never a nought dressed up as one. */
            mtd: canCost && !stale ? Math.round(grand.mtdP) : null,
            today: canCost && !stale ? Math.round(grand.dayP) : null,
            pctOfSales: canCost && !stale ? round1(purchasePct) : null,
            cap,
            overCap: canCost && !stale && purchasePct !== null && purchasePct > cap,
            note: `Purchases are goods received, valued at cost. The cap is a setting: ${cap}% of sales.`,
          },
          totals: {
            daySales: stale ? null : Math.round(grand.day),
            mtd: stale ? null : Math.round(grand.mtd),
            lastMonth: stale ? null : Math.round(grand.last),
            lastMonthSameDays: stale ? null : Math.round(grand.lastS),
            target: grand.target > 0 ? grand.target : null,
          },
          note: "Laid out the way the group's own daily sheet is laid out: one row per salesman, the shop under them, the division under that. Last month is given both whole and over the same days, because the two answer different questions.",
        });
      },
    },
  };
};
