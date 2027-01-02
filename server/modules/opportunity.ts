/** §6 Opportunities — move stock, range gaps, E&O, returns, main store excess.
 *  Route keys still say "depot" so existing links keep working; the words
 *  on the page say "main store". */
import type { Ctx, ModuleDef } from "../types.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  return {
    action: "opportunity",
    routes: {
      "GET opportunities/summary": async (req) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const months = await u.demandMonths(3);
        const counts = {
          rangeGaps: Number((await store.one<{ n: number }>(
            `SELECT COUNT(DISTINCT COALESCE(part_no, free_text)) AS n FROM lost_sales
              WHERE month >= ? AND reason IN ('not_stocked','no_fitment_match')${scope.clause("location_code")}`,
            [months[0], ...scope.params]))?.n ?? 0),
          eo: Number((await store.one<{ n: number }>(
            `SELECT COUNT(*) AS n FROM stock_age sa JOIN locations l ON l.code = sa.location_code
              WHERE sa.bucket IN ('181-365','365+') AND l.active = 1${scope.clause("sa.location_code")}`,
            scope.params))?.n ?? 0),
          transfers: Number((await store.one<{ n: number }>(
            "SELECT COUNT(*) AS n FROM transfers WHERE stage IN ('agreed','picked','sent')"))?.n ?? 0),
          returns: Number((await store.one<{ n: number }>(
            `SELECT COUNT(*) AS n FROM movements WHERE kind = 'return' AND month >= ?${scope.clause("location_code")}`,
            [months[0], ...scope.params]))?.n ?? 0),
          depotExcess: Number((await store.one<{ n: number }>(
            `SELECT COUNT(*) AS n FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
              WHERE l.kind = 'store' AND COALESCE(sl.on_hand,0) > 0${scope.clause("sl.location_code")}`,
            scope.params))?.n ?? 0),
        };
        return { counts, asOf: await u.asOf(req, "lost_sales", "movements", "stock_lines"), source: "computed" };
      },

      "GET opportunities/depot-excess": async (req, _res, q) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const { months, divisor } = await u.demandSpan(3);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT sl.part_no, p.name, sl.location_code, l.name AS depot_name, sl.on_hand,
                  (SELECT SUM(f.units) FROM fact_month f
                    WHERE f.part_no = sl.part_no AND f.location_code = sl.location_code AND f.month >= ?) AS depot_demand,
                  (SELECT SUM(f2.units) FROM fact_month f2 JOIN locations l2 ON l2.code = f2.location_code
                    WHERE f2.part_no = sl.part_no AND l2.kind = 'branch'
                      AND l2.company_code = l.company_code AND f2.month >= ?) AS branch_demand
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
             JOIN parts p ON p.part_no = sl.part_no
            WHERE l.kind = 'store' AND l.tracked_balance = 1 AND COALESCE(sl.on_hand,0) > 0${scope.clause("sl.location_code")}
            LIMIT 3000`, [months[0], months[0], ...scope.params],
        );
        const out = rows.map((r) => {
          const depotMonthly = Number(r.depot_demand ?? 0) / divisor;
          const branchMonthly = Number(r.branch_demand ?? 0) / divisor;
          const need = (depotMonthly + branchMonthly) * 3;
          const excess = Number(r.on_hand) - need;
          if (excess <= 0) return null;
          return {
            partNo: r.part_no, name: r.name,
            depotCode: r.location_code, depotName: r.depot_name,
            onHand: Number(r.on_hand),
            monthlyDemand: depotMonthly + branchMonthly,
            need: Math.round(need),
            excess: Math.round(excess),
            why: branchMonthly > 0
              ? `Its branch sells about ${branchMonthly.toFixed(1)} a month; three months of that plus the main store's own is ${Math.round(need)} units.`
              : depotMonthly > 0
                ? `It sells about ${depotMonthly.toFixed(1)} a month here; three months of that is ${Math.round(need)} units.`
                : "Nothing has sold from here or its branch over the window, so all of it is excess.",
            link: u.link("part", String(r.part_no), String(r.part_no)),
          };
        }).filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => b.excess - a.excess);
        const asOf = await u.asOf(req, "stock_lines", "fact_month");
        return { rows: out.slice(offset, offset + limit), total: out.length, hasData: asOf !== null, asOf, source: "erp" };
      },

      "GET opportunities/returns-reduction": async (req, _res, q) => {
        u.need(req, "sales.view");
        const { limit, offset } = u.page(q);
        const months = u.monthsBack(6);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT m.part_no, p.name, p.part_group,
                  SUM(CASE WHEN m.kind = 'return' THEN m.qty ELSE 0 END) AS returned,
                  SUM(CASE WHEN m.kind IN ('sale','issue') THEN -m.qty ELSE 0 END) AS sold,
                  (SELECT COUNT(*) FROM fitment f WHERE f.part_no = m.part_no) AS fits
             FROM movements m JOIN parts p ON p.part_no = m.part_no
            WHERE m.month >= ? GROUP BY m.part_no, p.name, p.part_group
           HAVING SUM(CASE WHEN m.kind = 'return' THEN m.qty ELSE 0 END) > 2
            ORDER BY 4 DESC LIMIT 200`, [months[0]],
        );
        const out = rows.map((r) => {
          const rate = Number(r.sold) > 0 ? (Number(r.returned) / Number(r.sold)) * 100 : null;
          return {
            partNo: r.part_no, name: r.name, group: r.part_group,
            returned: Number(r.returned), sold: Number(r.sold), ratePct: rate,
            fitmentRows: Number(r.fits ?? 0),
            likelyCause: Number(r.fits ?? 0) === 0
              ? "This part has no fitment rows, so counter staff are guessing which vehicles it suits. That is the usual cause of a wrong-part return."
              : rate !== null && rate > 25
                ? "A quarter or more of what we sell comes back. Check the vehicles this part is listed against."
                : "Worth a look, but nothing obvious in the data.",
            link: u.link("part", String(r.part_no), String(r.part_no)),
          };
        });
        return { rows: out.slice(offset, offset + limit), total: out.length, asOf: await u.asOf(req, "movements"), source: "erp" };
      },
    },
  };
};
