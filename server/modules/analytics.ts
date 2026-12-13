/** Today, the freshness strip, the key figures and the panels. */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { fillRate } from "../../lib/domain/metrics.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  /** Branch fill rate across the whole scope, from the carries definition. */
  async function networkFillRate(req: Req, kinds = ["branch"]) {
    const scope = await u.locationScope(req);
    const cfg = await store.settings();
    const carriesMonths = Number(cfg["stock.carriesMonths"] ?? 6);
    const since = u.monthsBack(carriesMonths)[0];

    const rows = await store.query<{
      location_code: string; on_hand: number | null; carries: number;
      tracked: number; stopped: string | null; as_of: string | null;
    }>(
      `SELECT sl.location_code, sl.on_hand, sl.carries, l.tracked_balance AS tracked,
              l.stopped_reporting_on AS stopped, sl.as_of
         FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
        WHERE l.active = 1 AND l.kind IN (${kinds.map(() => "?").join(",")})${scope.clause("sl.location_code")}`,
      [...kinds, ...scope.params],
    );
    void since;

    const r = fillRate(rows.map((x) => ({
      locationCode: x.location_code,
      carries: Number(x.carries) === 1,
      onHand: Number(x.tracked) === 1 ? (x.on_hand === null ? null : Number(x.on_hand)) : null,
      reported: Number(x.tracked) === 1 && !x.stopped,
    })), carriesMonths);
    return r;
  }

  /* Scoped to whatever the reader is looking at. An unscoped MAX() tells
     someone filtered to one company that the ERP feed is up to date because
     a sister company reported this morning — the one lie this strip exists
     to prevent. */
  async function freshness(req: Req) {
    const scope = await u.locationScope(req);
    const asOfStock = await store.one<{ d: string | null }>(
      `SELECT MAX(as_of) AS d FROM stock_lines WHERE 1 = 1${scope.clause("location_code")}`, scope.params);
    const lastMovement = await store.one<{ d: string | null }>(
      `SELECT MAX(date) AS d FROM movements WHERE 1 = 1${scope.clause("location_code")}`, scope.params);
    const lastLost = await store.one<{ d: string | null }>(
      `SELECT MAX(date) AS d FROM lost_sales WHERE 1 = 1${scope.clause("location_code")}`, scope.params);
    const lastShip = await store.one<{ d: number | null }>(
      `SELECT MAX(created_at) AS d FROM shipments WHERE 1 = 1${scope.clause("destination")}`, scope.params);
    const plan = await ctx.getPlan();
    const crm = await store.one<{ last_run_at: number | null; status: string }>(
      "SELECT last_run_at, status FROM connectors WHERE key = ?", ["einvoice"],
    );
    /* The company's day, not UTC's — a plan that ran at 1am Dubai time is
       today's plan, and toISOString() would date it yesterday. */
    const iso = (ms: number | null | undefined) => (ms ? ctx.todayIso(new Date(Number(ms))) : null);
    return [
      { key: "erp", label: "ERP", asOf: asOfStock?.d ?? lastMovement?.d ?? null, cadence: "daily", source: "erp" },
      /* Wisdom 9's module list is Financial Accounting, Inventory Control,
         HR/Payroll, Fixed Assets and PDC Management. There is no CRM, so
         this chip used to name a product that does not exist. */
      { key: "einvoice", label: "E-invoicing", asOf: iso(crm?.last_run_at), cadence: "daily", source: "einvoice",
        note: crm?.status === "unconfigured" ? "Not connected yet — no Accredited Service Provider appointed." : null },
      { key: "counter", label: "Counter sales", asOf: lastLost?.d ?? null, cadence: "daily", source: "counter" },
      { key: "plan", label: "Reorder plan", asOf: iso(plan.at), cadence: "daily", source: "plan" },
      { key: "shipments", label: "Shipments", asOf: iso(lastShip?.d), cadence: "file", source: "shipments" },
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
        for (const s of sales) {
          const target = s.kind === "branch" ? counterByMonth : tradeByMonth;
          target.set(s.month, (target.get(s.month) ?? 0) + Number(s.value));
        }
        /* Month to date against the SAME days of last month. A part-run
           month set beside a whole one reads as a collapse that never
           happened, and this is the first figure anybody sees. */
        const dayOfMonth = Number(ctx.todayIso().slice(8, 10));
        const sameDays = (month: string) => {
          const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
          return [`${month}-01`, `${month}-${String(Math.min(dayOfMonth, last)).padStart(2, "0")}`];
        };
        const mf = locFilter("m.location_code");
        const mtdOf = async (month: string, kinds: string[]) => {
          const [from, to] = sameDays(month);
          const r = await store.one<{ v: number | null }>(
            `SELECT SUM(COALESCE(m.value,0)) AS v
               FROM movements m JOIN locations l ON l.code = m.location_code
              WHERE m.kind IN ('sale','issue','return') AND m.date >= ? AND m.date <= ?
                AND l.kind IN (${kinds.map(() => "?").join(",")})${regionJoin}${mf.sql}`,
            [from, to, ...kinds, ...regionParams, ...mf.params]);
          return r?.v === null || r?.v === undefined ? null : Number(r.v);
        };
        const counterNow = await mtdOf(thisMonth, ["branch"]);
        const counterPrev = await mtdOf(lastMonth, ["branch"]);
        const tradeNow = await mtdOf(thisMonth, ["store"]);
        const tradePrev = await mtdOf(lastMonth, ["store"]);

        /* ---- availability ---- */
        const branchFill = await networkFillRate(req, ["branch"]);
        const depotFill = await networkFillRate(req, ["store"]);

        const linesLostToday = await store.one<{ n: number; units: number }>(
          `SELECT COUNT(*) AS n, SUM(qty) AS units FROM lost_sales
            WHERE date = ?${scope.clause("location_code")}`, [ctx.todayIso(), ...scope.params],
        );
        const linesLostMonth = await store.one<{ n: number; units: number }>(
          `SELECT COUNT(*) AS n, SUM(qty) AS units FROM lost_sales
            WHERE month = ?${scope.clause("location_code")}`, [thisMonth, ...scope.params],
        );

        const belowMin = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND sl.min_shelf IS NOT NULL AND sl.on_hand IS NOT NULL
              AND sl.on_hand < sl.min_shelf${scope.clause("sl.location_code")}`, scope.params,
        );

        /* ---- reordering ---- */
        const plan = await store.one<{ now: number; risk: number }>(
          `SELECT SUM(CASE WHEN suggested_qty > 0 THEN 1 ELSE 0 END) AS now,
                  SUM(CASE WHEN urgency IN ('critical','high') THEN 1 ELSE 0 END) AS risk
             FROM plan_lines WHERE 1 = 1${scope.clause("location_code")}`, scope.params,
        );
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
        const overCredit = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM customers
            WHERE credit_limit IS NOT NULL AND credit_used IS NOT NULL AND credit_used > credit_limit${custClause}`,
          custScope.params,
        );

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
        const dateOf = (source: string) =>
          strip.find((r) => r.source === source)?.asOf ?? today;

        return {
          asOf: today,
          freshness: strip,
          figures: {
            fill_rate: branchFill.available
              ? { value: branchFill.rate * 100, unit: "%", asOf: dateOf("erp"), source: "erp",
                  detail: `${branchFill.inStock} of ${branchFill.carrying} branches that carry a part have it on the shelf.`,
                  notReported: branchFill.notReported.length }
              : { value: null, reason: branchFill.reason },
            depot_fill_rate: depotFill.available
              ? { value: depotFill.rate * 100, unit: "%", asOf: dateOf("erp"), source: "erp" }
              : { value: null, reason: depotFill.reason },
            counter_sales: { value: n(counterNow), previous: n(counterPrev), unit: "money", asOf: dateOf("erp"), source: "erp",
              detail: `The first ${dayOfMonth} days of this month, against the same days of last month.`,
              /* complete months only: a sparkline ending on a half-run
                 month draws a cliff that is the calendar, not the trade */
              sparkline: months.slice(-13, -1).map((m) => counterByMonth.get(m) ?? null) },
            trade_sales: { value: n(tradeNow), previous: n(tradePrev), unit: "money", asOf: dateOf("erp"), source: "erp",
              detail: `The first ${dayOfMonth} days of this month, against the same days of last month.` },
            lines_lost: { value: n(linesLostToday?.n), month: n(linesLostMonth?.n), unitsLost: n(linesLostMonth?.units), unit: "count", asOf: dateOf("counter"), source: "counter" },
            parts_below_min: { value: n(belowMin?.n), unit: "count", asOf: dateOf("erp"), source: "erp" },
            reorder_now: { value: n(plan?.now), unit: "count", asOf: dateOf("plan"), source: "plan" },
            parts_at_risk: { value: n(plan?.risk), unit: "count", asOf: dateOf("plan"), source: "plan" },
            orders_vor: { value: n(vor?.n), unit: "count", asOf: dateOf("plan"), source: "plan" },
            late_shipments: { value: n(ships?.late), unit: "count", asOf: dateOf("shipments"), source: "shipments" },
            arriving_week: { value: n(ships?.soon), unit: "count", asOf: dateOf("shipments"), source: "shipments" },
            units_to_receive: { value: n(toReceive?.units), unit: "count", asOf: dateOf("shipments"), source: "shipments" },
            customers_no_order: { value: n(noOrder?.n), unit: "count", asOf: dateOf("erp"), source: "erp" },
            customers_attention: { value: n(attention?.n), unit: "count", asOf: today, source: "crm" },
            over_credit: { value: n(overCredit?.n), unit: "count", asOf: dateOf("erp"), source: "erp" },
            cores_outstanding: { value: n(cores?.n), units: n(cores?.units), unit: "count", asOf: dateOf("erp"), source: "erp" },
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
            reason: Number(r.tracked) === 1 ? null : "This depot's balance is not tracked in the ERP.",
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
          const rows = await store.query<{ code: string; name: string; carried: number; held: number; tracked: number; stopped: string | null }>(
            `SELECT l.code, l.name, COUNT(*) AS carried,
                    SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS held,
                    l.tracked_balance AS tracked, l.stopped_reporting_on AS stopped
               FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
              WHERE l.kind = 'branch' AND l.active = 1 AND sl.carries = 1${scopeL.clause("sl.location_code")}
              GROUP BY l.code, l.name, l.tracked_balance, l.stopped_reporting_on ORDER BY l.code`, scopeL.params,
          );
          out.fillRateByBranch = rows.map((r) => ({
            code: r.code, name: r.name,
            rate: r.stopped || Number(r.tracked) !== 1 || Number(r.carried) === 0
              ? null
              : (Number(r.held) / Number(r.carried)) * 100,
            carried: Number(r.carried),
            reason: r.stopped ? `This branch stopped reporting on ${r.stopped}, so it is listed rather than counted as empty.` : null,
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
