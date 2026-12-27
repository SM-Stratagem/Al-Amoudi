/** Today, the freshness strip, the key figures and the panels. */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import {
  SELLING_KINDS, fillRateFor, hasAnyData, kindLabel, latestSaleDay, previousPeriod, salesByStore, overCreditLimitCount, reorderCounts, salesThisMonth,
} from "../measures.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** Fill rate across the whole scope — main stores and branches together
   *  unless `kinds` narrows it. One definition, in server/measures.ts. */
  async function networkFillRate(req: Req, kinds: readonly string[] = SELLING_KINDS) {
    return (await fillRateFor(store, await u.locationScope(req), { kinds })).all;
  }

  /** The reader's scope, narrowed by Today's own Region and Store filters.
   *  ?branch= is the older name for ?location=, and narrows the same way. */
  async function figureScope(req: Req, region: string | null, branch: string | null) {
    const scope = await u.locationScope(branch ? { ...req, query: { ...req.query, location: branch } } : req);
    if (!region) return scope;
    const rows = await store.query<{ code: string }>(
      `SELECT code FROM locations WHERE region = ?${scope.clause("code")}`, [region, ...scope.params]);
    const codes = rows.map((r) => r.code);
    return {
      codes,
      clause: (col: string) => codes.length === 0 ? " AND 1 = 0" : ` AND ${col} IN (${codes.map(() => "?").join(",")})`,
      params: codes,
    };
  }

  /* Scoped to whatever the reader is looking at. An unscoped MAX() tells
     someone filtered to one company that the ERP feed is up to date because
     a sister company reported this morning — the one lie this strip exists
     to prevent. */
  async function freshness(req: Req) {
    /* Every date here is u.asOf's, which is also where each page's own
       "as of" stamp comes from — so a panel and this strip can no longer
       drift apart and tell the reader two different days. */
    const crm = await store.one<{ last_run_at: number | null; status: string }>(
      "SELECT last_run_at, status FROM connectors WHERE key = ?", ["einvoice"],
    );
    /* The company's day, not UTC's — a run at 1am Dubai time is today's,
       and toISOString() would date it yesterday. */
    const iso = (ms: number | null | undefined) => (ms ? ctx.todayIso(new Date(Number(ms))) : null);
    return [
      { key: "erp", label: "ERP", asOf: await u.asOf(req, "stock_lines", "movements"), cadence: "daily", source: "erp" },
      /* Wisdom 9's module list is Financial Accounting, Inventory Control,
         HR/Payroll, Fixed Assets and PDC Management. There is no CRM, so
         this chip used to name a product that does not exist. */
      { key: "einvoice", label: "E-invoicing", asOf: iso(crm?.last_run_at), cadence: "daily", source: "einvoice",
        note: crm?.status === "unconfigured" ? "Not connected yet. Wisdom handles e-invoicing; it is read with the Wisdom feed." : null },
      { key: "counter", label: "Lost-sale log", asOf: await u.asOf(req, "lost_sales"), cadence: "daily", source: "counter" },
      { key: "plan", label: "Reorder plan", asOf: await u.asOf(req, "plan"), cadence: "daily", source: "plan" },
      { key: "shipments", label: "Shipments", asOf: await u.asOf(req, "shipments"), cadence: "file", source: "shipments" },
    ];
  }

  return {
    action: "analytics",
    routes: {
      "GET today": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        const scope = await u.locationScope(req);
        const custScope = await u.customerScope(req);
        const months = u.monthsBack(13);
        const thisMonth = months[months.length - 1];
        const lastMonth = months[months.length - 2];
        const region = u.str(q.region);
        const branch = u.str(q.branch);

        const locFilter = (col: string) => {
          const bits: string[] = [];
          const params: Array<string | number> = [];
          if (branch) { bits.push(` AND ${col} = ?`); params.push(branch); }
          return { sql: bits.join("") + scope.clause(col), params: [...params, ...scope.params] };
        };

        const lf = locFilter("f.location_code");
        const regionJoin = region ? " AND l.region = ?" : "";
        const regionParams = region ? [region] : [];

        /* ---- selling ---- */
        const sales = await store.query<{ month: string; units: number; value: number; kind: string }>(
          `SELECT f.month AS month, SUM(f.units) AS units, SUM(f.value) AS value, l.kind AS kind
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE f.month >= ?${regionJoin}${lf.sql}
            GROUP BY f.month, l.kind`,
          [months[0], ...regionParams, ...lf.params],
        );
        const counterByMonth = new Map<string, number>();
        const tradeByMonth = new Map<string, number>();
        /* Branch and main store only: an internal store room does not sell,
           and counting it as "trade" made the two halves disagree with the
           sales pages. */
        for (const s of sales) {
          const target = s.kind === "branch" ? counterByMonth : s.kind === "store" ? tradeByMonth : null;
          target?.set(s.month, (target.get(s.month) ?? 0) + Number(s.value));
        }
        /* Month to date against the SAME days of last month, ending on the
           last day that has sales rather than on the calendar day the ERP
           has not posted yet. One definition: server/measures.ts. */
        const fs = await figureScope(req, region, branch);
        const counterMtd = await salesThisMonth(store, u, fs, ctx.todayIso(), { kinds: ["branch"] });
        const tradeMtd = await salesThisMonth(store, u, fs, ctx.todayIso(), { kinds: ["store"] });
        /* Every selling store the filter leaves in: main stores and branches
           together, so "All stores" shows the whole of the month's sales. */
        const allMtd = await salesThisMonth(store, u, fs, ctx.todayIso());
        const dayOfMonth = counterMtd.days;

        /* ---- availability ---- */
        const fill = await fillRateFor(store, fs);
        const allFill = fill.all;
        const mainFill = fill.main;
        const branchOnlyFill = fill.branch;

        const linesLostToday = await store.one<{ n: number; units: number }>(
          `SELECT COUNT(*) AS n, SUM(qty) AS units FROM lost_sales
            WHERE date = ?${scope.clause("location_code")}`, [ctx.todayIso(), ...scope.params],
        );
        const linesLostMonth = await store.one<{ n: number; units: number }>(
          `SELECT COUNT(*) AS n, SUM(qty) AS units FROM lost_sales
            WHERE month = ?${scope.clause("location_code")}`, [thisMonth, ...scope.params],
        );

        const counterLogs = await hasAnyData(u, req, "lost_sales");
        const stockLoaded = await hasAnyData(u, req, "stock_lines");

        const belowMin = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND sl.min_shelf IS NOT NULL AND sl.on_hand IS NOT NULL
              AND sl.on_hand < sl.min_shelf${scope.clause("sl.location_code")}`, scope.params,
        );

        /* ---- reordering ---- */
        const plan = await reorderCounts(store, scope);
        const vor = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM plan_lines WHERE mode = 'vor' AND suggested_qty > 0${scope.clause("location_code")}`,
          scope.params,
        );

        /* ---- shipments ---- */
        const today = ctx.todayIso();
        const ships = await store.one<{ late: number; soon: number; units: number }>(
          `SELECT SUM(CASE WHEN eta IS NOT NULL AND eta < ? AND stage <> 'received' THEN 1 ELSE 0 END) AS late,
                  SUM(CASE WHEN eta IS NOT NULL AND eta >= ? AND eta <= ? AND stage <> 'received' THEN 1 ELSE 0 END) AS soon,
                  0 AS units
             FROM shipments WHERE 1 = 1${scope.clause("destination")}`,
          [today, today, u.addDays(today, 7), ...scope.params],
        );
        const toReceive = await store.one<{ units: number }>(
          `SELECT SUM(sl.qty - sl.received_qty) AS units
             FROM shipment_lines sl JOIN shipments s ON s.ref = sl.shipment_ref
            WHERE s.stage <> 'received'${scope.clause("s.destination")}`, scope.params,
        );

        /* ---- customers ---- */
        const custClause = custScope.clause("code");
        const noOrder = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM customers
            WHERE (last_order_on IS NULL OR last_order_on < ?) AND status <> 'closed'${custClause}`,
          [`${thisMonth}-01`, ...custScope.params],
        );
        const attention = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM customers WHERE status IN ('at_risk','dormant')${custClause}`, custScope.params,
        );
        const overCredit = await overCreditLimitCount(store, custScope);
        const anyCustomer = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM customers WHERE 1 = 1${custClause}`, custScope.params);
        const customersLoaded = Number(anyCustomer?.n ?? 0) > 0;
        const anyShipment = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM shipments WHERE 1 = 1${scope.clause("destination")}`, scope.params);
        const shipmentsLoaded = Number(anyShipment?.n ?? 0) > 0;
        const anyCore = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM cores WHERE 1 = 1${scope.clause("location_code")}`, scope.params);

        /* ---- cores and returns ---- */
        const cores = await store.one<{ n: number; units: number }>(
          `SELECT COUNT(*) AS n, SUM(due_qty - returned_qty) AS units FROM cores
            WHERE due_qty > returned_qty${scope.clause("location_code")}`, scope.params,
        );
        const returns = await store.one<{ returned: number; sold: number }>(
          `SELECT SUM(CASE WHEN kind = 'return' THEN qty ELSE 0 END) AS returned,
                  SUM(CASE WHEN kind IN ('sale','issue') THEN -qty ELSE 0 END) AS sold
             FROM movements WHERE month >= ?${scope.clause("location_code")}`,
          [months[months.length - 4], ...scope.params],
        );

        /* ---- tasks ---- */
        const tasks = await store.one<{ overdue: number; open: number; today: number }>(
          `SELECT SUM(CASE WHEN due_on < ? AND status NOT IN ('done','cancelled') THEN 1 ELSE 0 END) AS overdue,
                  SUM(CASE WHEN status NOT IN ('done','cancelled') THEN 1 ELSE 0 END) AS open,
                  SUM(CASE WHEN due_on = ? AND status NOT IN ('done','cancelled') THEN 1 ELSE 0 END) AS today
             FROM tasks WHERE assignee = ?`, [today, today, req.user.id],
        );

        /* ---- cost-gated ---- */
        const canCost = u.can(req, "cost.view");
        const stockValue = canCost
          ? await store.one<{ v: number; missing: number }>(
              `SELECT SUM(COALESCE(sl.on_hand,0) * p.cost) AS v,
                      SUM(CASE WHEN p.cost IS NULL THEN 1 ELSE 0 END) AS missing
                 FROM stock_lines sl
                 JOIN locations l ON l.code = sl.location_code
                 JOIN parts p ON p.part_no = sl.part_no
                WHERE l.tracked_balance = 1 AND sl.on_hand > 0${scope.clause("sl.location_code")}`, scope.params)
          : null;

        const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

        /* A figure is as fresh as the feed it was worked out from, never as
           fresh as the clock. Dating every tile "today" put "up to date"
           beside a fill rate counted off stock last reported six weeks ago,
           on the same screen as a strip that said the feed was behind. */
        const strip = await freshness(req);
        /* No fallback to today: a feed that never arrived has no date, and
           a card stamped "as of today" over no data is the lie this avoids. */
        const dateOf = (source: string) =>
          strip.find((r) => r.source === source)?.asOf ?? null;
        const none = (reason: string) => ({ value: null, reason });
        const NO_STOCK = "No stock has been loaded yet.";
        const NO_CUSTOMERS = "No customers have been loaded yet.";
        const NO_SHIPMENTS = "No shipments have been loaded yet.";

        return {
          asOf: today,
          freshness: strip,
          figures: {
            fill_rate: allFill.available
              ? { value: allFill.rate * 100, unit: "%", asOf: dateOf("erp"), source: "erp",
                  detail: `${allFill.inStock} of ${allFill.carrying} store shelves that carry a part have it, main stores and branches together.`,
                  notReported: allFill.notReported.length }
              : { value: null, reason: allFill.reason },
            main_fill_rate: mainFill.available
              ? { value: mainFill.rate * 100, unit: "%", asOf: dateOf("erp"), source: "erp" }
              : { value: null, reason: mainFill.reason },
            branch_fill_rate: branchOnlyFill.available
              ? { value: branchOnlyFill.rate * 100, unit: "%", asOf: dateOf("erp"), source: "erp" }
              : { value: null, reason: branchOnlyFill.reason },
            /* the old name for the main stores' figure, kept for any page
               still asking for it */
            depot_fill_rate: mainFill.available
              ? { value: mainFill.rate * 100, unit: "%", asOf: dateOf("erp"), source: "erp" }
              : { value: null, reason: mainFill.reason },
            sales_mtd: allMtd.value === null
              ? { value: null, reason: allMtd.reason, previous: allMtd.previous }
              : { value: allMtd.value, previous: allMtd.previous, unit: "money", asOf: allMtd.to, source: "erp",
                  detail: `Main stores and branches together, the first ${allMtd.days} days of this month against the same days of last month.`,
                  sparkline: months.slice(-13, -1).map((m) => {
                    const c = counterByMonth.get(m), t = tradeByMonth.get(m);
                    return c === undefined && t === undefined ? null : (c ?? 0) + (t ?? 0);
                  }) },
            /* counter_sales is the branches, trade_sales the main stores:
               the keys predate the Main store / Branch wording. */
            counter_sales: counterMtd.value === null
              ? { value: null, reason: counterMtd.reason, previous: counterMtd.previous }
              : { value: counterMtd.value, previous: counterMtd.previous, unit: "money", asOf: counterMtd.to, source: "erp",
                  detail: `Branch sales, the first ${dayOfMonth} days of this month against the same days of last month.`,
                  /* complete months only: a sparkline ending on a half-run
                     month draws a cliff that is the calendar, not the trade */
                  sparkline: months.slice(-13, -1).map((m) => counterByMonth.get(m) ?? null) },
            trade_sales: tradeMtd.value === null
              ? { value: null, reason: tradeMtd.reason, previous: tradeMtd.previous }
              : { value: tradeMtd.value, previous: tradeMtd.previous, unit: "money", asOf: tradeMtd.to, source: "erp",
                  detail: `Main store sales, the first ${tradeMtd.days} days of this month against the same days of last month.` },
            lines_lost: counterLogs
              ? { value: n(linesLostToday?.n), month: n(linesLostMonth?.n), unitsLost: n(linesLostMonth?.units), unit: "count", asOf: dateOf("counter"), source: "counter" }
              : none("Nobody has logged a lost sale yet, so lines lost cannot be counted."),
            parts_below_min: stockLoaded
              ? { value: n(belowMin?.n), unit: "count", asOf: dateOf("erp"), source: "erp" }
              : none(NO_STOCK),
            reorder_now: plan.reorderNow === null ? none(plan.reason ?? "") : { value: plan.reorderNow, unit: "count", asOf: dateOf("plan"), source: "plan" },
            parts_at_risk: plan.atRisk === null ? none(plan.reason ?? "") : { value: plan.atRisk, unit: "count", asOf: dateOf("plan"), source: "plan" },
            orders_vor: plan.reorderNow === null ? none(plan.reason ?? "") : { value: n(vor?.n), unit: "count", asOf: dateOf("plan"), source: "plan" },
            late_shipments: shipmentsLoaded ? { value: n(ships?.late), unit: "count", asOf: dateOf("shipments"), source: "shipments" } : none(NO_SHIPMENTS),
            arriving_week: shipmentsLoaded ? { value: n(ships?.soon), unit: "count", asOf: dateOf("shipments"), source: "shipments" } : none(NO_SHIPMENTS),
            units_to_receive: shipmentsLoaded ? { value: n(toReceive?.units), unit: "count", asOf: dateOf("shipments"), source: "shipments" } : none(NO_SHIPMENTS),
            customers_no_order: customersLoaded ? { value: n(noOrder?.n), unit: "count", asOf: dateOf("erp"), source: "erp" } : none(NO_CUSTOMERS),
            customers_attention: customersLoaded ? { value: n(attention?.n), unit: "count", asOf: dateOf("erp"), source: "crm" } : none(NO_CUSTOMERS),
            over_credit: overCredit.value === null
              ? none(customersLoaded ? overCredit.reason ?? "" : NO_CUSTOMERS)
              : { value: overCredit.value, unit: "count", asOf: dateOf("erp"), source: "erp" },
            cores_outstanding: Number(anyCore?.n ?? 0) > 0
              ? { value: n(cores?.n), units: n(cores?.units), unit: "count", asOf: dateOf("erp"), source: "erp" }
              : none("No cores have been recorded yet."),
            returns_rate: returns && Number(returns.sold) > 0
              ? { value: (Number(returns.returned) / Number(returns.sold)) * 100, unit: "%", asOf: dateOf("erp"), source: "erp" }
              : { value: null, reason: "No sales on record for the last three months, so a returns rate cannot be worked out." },
            my_open_tasks: { value: n(tasks?.open), unit: "count", asOf: today, source: "computed" },
            my_overdue_tasks: { value: n(tasks?.overdue), unit: "count", asOf: today, source: "computed" },
            tasks_due_today: { value: n(tasks?.today), unit: "count", asOf: today, source: "computed" },
            stock_value: canCost
              ? { value: n(stockValue?.v), unit: "money", asOf: dateOf("erp"), source: "erp",
                  detail: Number(stockValue?.missing ?? 0) > 0
                    ? `${stockValue?.missing} lines have no cost on record and are left out.` : null }
              : undefined,
          },
          salesByMonth: months.map((m) => ({
            month: m,
            counter: counterByMonth.get(m) ?? null,
            trade: tradeByMonth.get(m) ?? null,
          })),
        };
      },

      /**
       * Sales by store: per company, the main store against the branch and
       * the two together, for a period against the period of the same
       * length just before it. The one place main store and branch are set
       * side by side, so the owner can see each shop's takings at a glance.
       *
       * Read from the movement lines (server/measures.ts `salesByStore`), the
       * same lines the board and Today add up. A store with nothing in the
       * window reads null, never 0. Margin only for cost.view.
       */
      "GET sales/by-store": async (req, _res, q) => {
        u.need(req, "sales.view");
        const day = /^\d{4}-\d{2}-\d{2}$/;
        const valid = (v: string | null) => v === null || (day.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)));
        const fromQ = u.str(q.from);
        const toQ = u.str(q.to);
        if (!valid(fromQ) || !valid(toQ)) bad("Give the days as YYYY-MM-DD.");

        const scope = await u.locationScope(req);
        const latestDay = await latestSaleDay(store, scope);
        /* Left alone: the month of the last day with sales, up to that day.
           Not the calendar month, which reads as nothing sold every morning
           before the ERP has posted, and for months when a feed has stopped. */
        const to = toQ ?? latestDay ?? ctx.todayIso();
        const from = fromQ ?? `${to.slice(0, 7)}-01`;
        if (from > to) bad("The first day must come before the last.");
        if (u.daysBetween(from, to) > 366) bad("Ask for a year or less at a time.");
        const { prevFrom, prevTo } = previousPeriod(u, from, to);

        const canCost = u.can(req, "cost.view");
        const stores = await store.query<{
          code: string; name: string; kind: string; company_code: string;
          company_name: string | null; sort_order: number | null;
        }>(`SELECT l.code, l.name, l.kind, l.company_code,
                   COALESCE(c.short_name, c.name) AS company_name, c.sort_order
              FROM locations l LEFT JOIN companies c ON c.code = l.company_code
             WHERE l.active = 1 AND l.kind IN ('store','branch')${scope.clause("l.code")}
             ORDER BY c.sort_order, l.company_code, l.kind DESC, l.code`, scope.params);

        const now = await salesByStore(store, scope, from, to);
        const prev = await salesByStore(store, scope, prevFrom, prevTo);

        /* Nothing to add up is not the same as adding up to nothing. */
        const total = (vals: Array<number | null>) => {
          const real = vals.filter((v): v is number => v !== null);
          return real.length === 0 ? null : real.reduce((a, b) => a + b, 0);
        };
        const round2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
        type Cell = { sales: number | null; prevSales: number | null; margin: number | null };
        const sumCells = (cells: Cell[]): Cell => ({
          sales: round2(total(cells.map((c) => c.sales))),
          prevSales: round2(total(cells.map((c) => c.prevSales))),
          margin: canCost ? round2(total(cells.map((c) => c.margin))) : null,
        });

        const byCompany = new Map<string, { code: string; name: string; stores: Array<Cell & { code: string; name: string; kind: "main" | "branch" }> }>();
        for (const st of stores) {
          const a = now.find((r) => r.location_code === st.code);
          const b = prev.find((r) => r.location_code === st.code);
          const entry = byCompany.get(st.company_code)
            ?? { code: st.company_code, name: st.company_name ?? st.company_code, stores: [] };
          entry.stores.push({
            code: st.code, name: st.name,
            kind: st.kind === "store" ? "main" : "branch",
            sales: a ? round2(a.sales) : null,
            prevSales: b ? round2(b.sales) : null,
            margin: canCost && a ? round2(a.margin) : null,
          });
          byCompany.set(st.company_code, entry);
        }
        const companies = [...byCompany.values()].map((c) => ({ ...c, total: sumCells(c.stores) }));

        return {
          from, to, prevFrom, prevTo,
          hasData: latestDay !== null,
          latestDay,
          companies,
          group: sumCells(companies.map((c) => c.total)),
        };
      },

      "GET today/panels": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        const scope = await u.locationScope(req);
        const months = u.monthsBack(12);
        const panel = u.str(q.panel) ?? "all";

        const out: Record<string, unknown> = {};

        if (panel === "all" || panel === "region") {
          const rows = await store.query<{ region: string | null; units: number; value: number }>(
            `SELECT l.region AS region, SUM(f.units) AS units, SUM(f.value) AS value
               FROM fact_month f JOIN locations l ON l.code = f.location_code
              WHERE f.month >= ?${scope.clause("f.location_code")}
              GROUP BY l.region ORDER BY 3 DESC`, [months[months.length - 3], ...scope.params],
          );
          out.byRegion = rows.map((r) => ({ region: r.region ?? "Not set", units: Number(r.units), value: Number(r.value) }));
        }

        if ((panel === "all" || panel === "customers") && u.can(req, "sales.view")) {
          const cs = await u.customerScope(req);
          const rows = await store.query<{ customer_code: string; name: string; value: number; units: number }>(
            `SELECT m.customer_code, c.name, SUM(COALESCE(m.value,0)) AS value, SUM(-m.qty) AS units
               FROM movements m JOIN customers c ON c.code = m.customer_code
              WHERE m.kind IN ('sale','issue') AND m.month >= ? AND m.customer_code IS NOT NULL${cs.clause("m.customer_code")}
              GROUP BY m.customer_code, c.name ORDER BY 3 DESC LIMIT 10`,
            [months[months.length - 3], ...cs.params],
          );
          out.topCustomers = rows.map((r) => ({
            code: r.customer_code, name: r.name, value: Number(r.value), units: Number(r.units),
            link: u.link("customer", r.customer_code, r.name),
          }));
        }

        if (panel === "all" || panel === "depots") {
          const rows = await store.query<{ code: string; name: string; units: number; lines: number; out_lines: number; tracked: number }>(
            `SELECT l.code, l.name, SUM(COALESCE(sl.on_hand,0)) AS units, COUNT(*) AS lines,
                    SUM(CASE WHEN COALESCE(sl.on_hand,0) <= 0 THEN 1 ELSE 0 END) AS out_lines,
                    l.tracked_balance AS tracked
               FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
              WHERE l.kind = 'store' AND l.active = 1${scope.clause("sl.location_code")}
              GROUP BY l.code, l.name, l.tracked_balance ORDER BY l.code`, scope.params,
          );
          out.depotHealth = rows.map((r) => ({
            code: r.code, name: r.name,
            units: Number(r.tracked) === 1 ? Number(r.units) : null,
            lines: Number(r.lines),
            emptyLines: Number(r.tracked) === 1 ? Number(r.out_lines) : null,
            tracked: Number(r.tracked) === 1,
            reason: Number(r.tracked) === 1 ? null : "This main store's balance is not tracked in the ERP.",
            link: u.link("location", r.code, r.name),
          }));
        }

        if (panel === "all" || panel === "lost") {
          const rows = await store.query<{ location_code: string; name: string; n: number; units: number }>(
            `SELECT ls.location_code, l.name, COUNT(*) AS n, SUM(ls.qty) AS units
               FROM lost_sales ls JOIN locations l ON l.code = ls.location_code
              WHERE ls.date >= ?${scope.clause("ls.location_code")}
              GROUP BY ls.location_code, l.name ORDER BY 3 DESC LIMIT 10`,
            [u.addDays(ctx.todayIso(), -7), ...scope.params],
          );
          out.lostByBranch = rows.map((r) => ({
            code: r.location_code, name: r.name, lines: Number(r.n), units: Number(r.units),
            link: u.link("location", r.location_code, r.name),
          }));
        }

        if (panel === "all" || panel === "shipments") {
          const rows = await store.query<{ stage: string; n: number }>(
            `SELECT stage, COUNT(*) AS n FROM shipments
              WHERE stage <> 'received'${scope.clause("destination")} GROUP BY stage`, scope.params,
          );
          out.shipmentsByStage = rows.map((r) => ({ stage: r.stage, count: Number(r.n) }));
        }

        if (panel === "all" || panel === "received") {
          const rows = await store.query<{ month: string; received: number; sold: number }>(
            `SELECT month, SUM(receipts) AS received, SUM(units) AS sold
               FROM fact_month WHERE month >= ?${scope.clause("location_code")}
              GROUP BY month ORDER BY month`, [months[0], ...scope.params],
          );
          out.receivedVsSold = rows.map((r) => ({ month: r.month, received: Number(r.received), sold: Number(r.sold) }));
        }

        if (panel === "all" || panel === "fillrate") {
          const scopeL = await u.locationScope(req);
          const rows = await store.query<{ code: string; name: string; kind: string; carried: number; held: number; tracked: number; stopped: string | null }>(
            `SELECT l.code, l.name, l.kind, COUNT(*) AS carried,
                    SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS held,
                    l.tracked_balance AS tracked, l.stopped_reporting_on AS stopped
               FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
              WHERE l.kind IN ('store','branch') AND l.active = 1 AND sl.carries = 1${scopeL.clause("sl.location_code")}
              GROUP BY l.code, l.name, l.kind, l.tracked_balance, l.stopped_reporting_on ORDER BY l.code`, scopeL.params,
          );
          out.fillRateByBranch = rows.map((r) => ({
            code: r.code, name: r.name, kind: r.kind, kindLabel: kindLabel(r.kind),
            rate: r.stopped || Number(r.tracked) !== 1 || Number(r.carried) === 0
              ? null
              : (Number(r.held) / Number(r.carried)) * 100,
            carried: Number(r.carried),
            reason: r.stopped ? `This store stopped reporting on ${r.stopped}, so it is listed rather than counted as empty.` : null,
            link: u.link("location", r.code, r.name),
          }));
        }

        if (panel === "all" || panel === "tasks") {
          const rows = await store.query<Record<string, unknown>>(
            `SELECT id, title, priority, status, due_on, link_kind, link_ref, link_label
               FROM tasks WHERE assignee = ? AND status NOT IN ('done','cancelled')
              ORDER BY due_on LIMIT 8`, [req.user.id],
          );
          out.myTasks = rows.map((r) => ({
            id: r.id, title: r.title, priority: r.priority, status: r.status, dueOn: r.due_on,
            link: r.link_kind ? u.link(String(r.link_kind), String(r.link_ref), String(r.link_label ?? r.link_ref)) : null,
          }));
        }

        return out;
      },

      "GET today/freshness": async (req) => {
        u.need(req, "dashboard.view");
        return { rows: await freshness(req) };
      },

      "GET today/prefs": async (req) => {
        u.need(req, "dashboard.view");
        const rows = await store.query<{ panel: string; hidden: number }>(
          "SELECT panel, hidden FROM dashboard_prefs WHERE user_id = ?", [req.user.id],
        );
        return { hidden: rows.filter((r) => Number(r.hidden) === 1).map((r) => r.panel) };
      },

      "PUT today/prefs": async (req) => {
        u.need(req, "dashboard.view");
        const b = (req.body ?? {}) as { panel?: string; hidden?: boolean };
        const panel = u.str(b.panel);
        if (!panel) ctx.bad("Choose a panel first.");
        await store.run(
          `INSERT INTO dashboard_prefs (user_id, panel, hidden) VALUES (?, ?, ?)
           ON CONFLICT (user_id, panel) DO UPDATE SET hidden = excluded.hidden`,
          [req.user.id, panel, b.hidden ? 1 : 0],
        );
        return { ok: true };
      },
    },

    api: { networkFillRate, freshness },
  };
};
