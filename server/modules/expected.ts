/** §6 Expected reorders — who is likely to order next, what, and roughly when. */
import type { Ctx, ModuleDef } from "../types.ts";
import { expectedReorder } from "../../lib/domain/metrics.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  return {
    action: "expected",
    routes: {
      "GET expected/customers": async (req, _res, q) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        const { limit, offset } = u.page(q);
        /* Finished months for the rate: a part-month read as a whole one
           looks like a customer ordering less. This month still dates orders. */
        const all = u.monthsBack(13);
        const months = all.slice(0, 12);
        const today = ctx.todayIso();

        const sales = await store.query<{ customer_code: string; month: string; units: number; value: number }>(
          `SELECT customer_code, month, SUM(-qty) AS units, SUM(COALESCE(value,0)) AS value
             FROM movements
            WHERE kind IN ('sale','issue') AND customer_code IS NOT NULL AND month >= ?${cs.clause("customer_code")}
            GROUP BY customer_code, month`, [months[0], ...cs.params],
        );
        const byCustomer = new Map<string, Map<string, number>>();
        for (const s of sales) {
          const m = byCustomer.get(s.customer_code) ?? new Map<string, number>();
          m.set(s.month, Number(s.units));
          byCustomer.set(s.customer_code, m);
        }

        const customers = await store.query<Record<string, unknown>>(
          `SELECT code, name, type, tier, region, consignment, last_order_on
             FROM customers WHERE status <> 'closed'${cs.clause("code")}`, cs.params,
        );

        const out = customers.map((c) => {
          const hist = byCustomer.get(String(c.code));
          const history = months.map((m) => (hist?.has(m) ? (hist.get(m) as number) : null));
          const intervals: number[] = [];
          const ordered = all.filter((m) => (hist?.get(m) ?? 0) > 0);
          for (let i = 1; i < ordered.length; i++) {
            intervals.push(u.daysBetween(`${ordered[i - 1]}-15`, `${ordered[i]}-15`));
          }
          const typical = intervals.length ? intervals.reduce((a, b) => a + b, 0) / intervals.length : null;

          const r = expectedReorder({
            monthlyHistory: history,
            customerStock: Number(c.consignment) === 1 ? 0 : null,
            today,
            lastOrderOn: c.last_order_on === null ? null : String(c.last_order_on),
            typicalIntervalDays: typical,
          });

          return {
            code: c.code, name: c.name, type: c.type, tier: c.tier, region: c.region,
            consignment: Number(c.consignment) === 1,
            lastOrderOn: c.last_order_on,
            nextMonthDemand: r.available ? r.nextMonthDemand : null,
            expectedUnits: r.available ? r.expectedUnits : null,
            likelyDate: r.available ? r.likelyDate : null,
            trend: r.available ? r.trend : null,
            confidence: r.available ? r.confidence : null,
            why: r.available ? r.why : r.reason,
            dueNow: r.available && r.likelyDate !== null && r.likelyDate <= today,
            link: u.link("customer", String(c.code), String(c.name)),
          };
        }).sort((a, b) => {
          if (a.likelyDate && b.likelyDate) return a.likelyDate.localeCompare(b.likelyDate);
          return (b.nextMonthDemand ?? -1) - (a.nextMonthDemand ?? -1);
        });

        const withFigures = out.filter((o) => o.nextMonthDemand !== null);
        return {
          rows: out.slice(offset, offset + limit),
          total: out.length,
          figures: {
            expectedOrders: withFigures.length,
            dueNow: out.filter((o) => o.dueNow).length,
            demandNextMonth: withFigures.length === 0 ? null : withFigures.reduce((a, o) => a + (o.nextMonthDemand ?? 0), 0),
            cannotProject: out.length - withFigures.length,
          },
          method: "Next month's demand is this customer's recent monthly average, nudged by whether they are ordering more or less than before (held between half and one and a half). Where they hold stock on consignment we also work out what they need to top it up. Confidence comes from how many months of their own history we have.",
          asOf: await u.asOf(req, "movements"), source: "computed",
        };
      },

      "GET expected/parts": async (req, _res, q) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        const { limit, offset } = u.page(q);
        const { months, divisor } = await u.demandSpan(6);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT m.part_no, p.name, p.part_group, COUNT(DISTINCT m.customer_code) AS customers,
                  SUM(-m.qty) AS units, COUNT(*) AS lines
             FROM movements m JOIN parts p ON p.part_no = m.part_no
            WHERE m.kind IN ('sale','issue') AND m.month >= ? AND m.customer_code IS NOT NULL${cs.clause("m.customer_code")}
            GROUP BY m.part_no, p.name, p.part_group ORDER BY 5 DESC, m.part_no LIMIT ? OFFSET ?`,
          [months[0], ...cs.params, limit, offset],
        );
        /* On hand, and the order quantity worked out from it, are this
           reader's shelf. Unscoped they were the group's, so a depot with
           none of a part was told it had plenty and had nothing to order. */
        const ls = await u.locationScope(req);
        const stock = await store.query<{ part_no: string; units: number }>(
          `SELECT part_no, SUM(COALESCE(on_hand,0)) AS units FROM stock_lines
            WHERE 1 = 1${ls.clause("location_code")} GROUP BY part_no`, ls.params);
        const stockBy = new Map(stock.map((s) => [s.part_no, Number(s.units)]));

        return {
          rows: rows.map((r) => {
            const monthly = Number(r.units) / divisor;
            const held = stockBy.get(String(r.part_no)) ?? null;
            return {
              partNo: r.part_no, name: r.name, group: r.part_group,
              customers: Number(r.customers), lines: Number(r.lines),
              unitsLast6Months: Number(r.units),
              expectedNextMonth: monthly,
              onHand: held,
              toOrder: held === null ? null : Math.max(0, Math.round(monthly * 2 - held)),
              link: u.link("part", String(r.part_no), String(r.part_no)),
            };
          }),
          total: rows.length,
          asOf: await u.asOf(req, "movements", "stock_lines"), source: "computed",
        };
      },
    },
  };
};
