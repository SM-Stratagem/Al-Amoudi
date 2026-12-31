/** §6 The group and its companies.
 *
 *  Everything else in this product reports at one of three levels — group,
 *  company, location — and they are all the same query with a different
 *  scope. This module serves the switcher and the group's own roll-up. */
import { kindLabel, overCreditLimitSql } from "../measures.ts";
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { GROUP_CODE } from "../util.ts";

interface CompanyRow {
  code: string; name: string; short_name: string | null; parent_code: string | null;
  kind: string; brand: string | null; brand_ink: string | null; brand_deep: string | null;
  logo_url: string | null; mark_url: string | null; currency: string;
  trade_licence: string | null; vat_trn: string | null; sort_order: number;
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** The companies this person may switch between, group first. */
  const visible = async (req: Parameters<typeof u.need>[0]) => {
    const allowed = await u.companyScope(req);
    const rows = await store.query<CompanyRow>(
      "SELECT * FROM companies WHERE active = 1 ORDER BY sort_order, name");
    return rows.filter((r) => r.kind === "group" || allowed === null || allowed.includes(r.code));
  };

  const shape = (r: CompanyRow) => ({
    code: r.code,
    name: r.name,
    shortName: r.short_name ?? r.name,
    kind: r.kind,
    isGroup: r.kind === "group",
    brand: r.brand, brandInk: r.brand_ink, brandDeep: r.brand_deep,
    logoUrl: r.logo_url, markUrl: r.mark_url,
    currency: r.currency,
    tradeLicence: r.trade_licence, vatTrn: r.vat_trn,
  });

  return {
    action: "companies",
    routes: {
      /** The switcher. Everyone who can open the product can see this. */
      "GET companies/list": async (req) => {
        /* HR keeps People per company, so it switches companies too. The
           list is names and colours, no figures. */
        u.needAny(req, ["dashboard.view", "hr.view"]);
        const rows = await visible(req);
        const scope = await u.companyScope(req);
        return {
          rows: rows.map(shape),
          /* A person limited to one company has nothing to switch between,
             and the top bar should say the company rather than offer a menu. */
          canSwitch: rows.filter((r) => r.kind === "company").length > 1,
          groupCode: GROUP_CODE,
          limitedTo: scope,
        };
      },

      /** One company, in depth: who it is, what it trades, what it holds,
       *  who sells it, who buys it — and the date of the feed every one of
       *  those figures was worked out from.
       *
       *  This is the whole of /dashboard/companies/[code] in one read. */
      "GET companies/one": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        const code = u.str(q.code);
        if (!code) bad("Choose a company first.");
        const rows = await visible(req);
        const found = rows.find((r) => r.code === code);
        if (!found) bad("We could not find that company, or it is not yours to see.", 403);
        /* The group owns no shop, employs nobody and has no counter. Answered
           here it came back as a company with no sites, no register and no
           counter split, over the whole division's trade — every sentence on
           the page false. The group has its own board. */
        if (found.kind === "group") {
          bad(`${found.name} is the division rather than a trading company, so it has no shops, register or `
            + "counter of its own. The group board adds up every company instead.", 400);
        }

        /* Everything below is answered for THIS company, narrowed again by
           whatever the reader is held to. locationScope treats ?company= as
           a narrowing it can never widen, so handing it a code we have
           already proved they may see is the company filter and the scope
           check in one, with no SQL rolled by hand. */
        const scopedReq: Req = { ...req, query: { ...req.query, company: code } };
        const scope = await u.locationScope(scopedReq);
        const cs = await u.customerScope(scopedReq);
        const canCost = u.can(req, "cost.view");
        const canSales = u.can(req, "sales.view");

        const today = ctx.todayIso();
        const months = u.monthsBack(24);
        const since = months[0];
        const halfYear = months[months.length - 6];
        const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
        const sum = (vals: Array<number | null | undefined>) => {
          const real = vals.filter((v): v is number => v !== null && v !== undefined && Number.isFinite(Number(v)));
          /* Nothing to add is not the same as adding up to nothing. */
          return real.length === 0 ? null : real.reduce((a, b) => a + Number(b), 0);
        };

        /* ------------------------------------------------------ the sites */
        const sites = await store.query<{
          code: string; name: string; kind: string; city: string | null; region: string | null;
          opened_on: string | null; tracked: number; stopped: string | null;
        }>(`SELECT code, name, kind, city, region, opened_on,
                   tracked_balance AS tracked, stopped_reporting_on AS stopped
              FROM locations
             WHERE company_code = ? AND kind IN ('store','branch') AND active = 1${scope.clause("code")}
             ORDER BY kind DESC, code`, [code, ...scope.params]);
        const hasBranch = sites.some((s) => s.kind === "branch");
        const hasStore = sites.some((s) => s.kind === "store");

        /* ------------------------------------------- what the feed holds */
        const lastMove = await store.one<{ d: string | null }>(
          `SELECT MAX(date) AS d FROM movements WHERE 1 = 1${scope.clause("location_code")}`, scope.params);
        const lastStock = await store.one<{ d: string | null }>(
          `SELECT MAX(as_of) AS d FROM stock_lines WHERE 1 = 1${scope.clause("location_code")}`, scope.params);
        const lastMovementOn = lastMove?.d ?? null;
        const daysBehind = lastMovementOn ? u.daysBetween(lastMovementOn, today) : null;
        /* Two days covers a weekend. Beyond that the silence is the news. */
        const stale = daysBehind !== null && daysBehind > 2;
        /* The same strip the dashboard shows, asked for THIS company. */
        const feedRows = await (ctx.mod.analytics.freshness as unknown as
          (r: Req) => Promise<Array<{ key: string; label: string; asOf: string | null; source: string }>>
        )(scopedReq);

        /* ------------------------------------------------ trade by month */
        const factRows = await store.query<{
          month: string; kind: string; value: number | null; units: number | null;
          lines: number | null; cost: number | null;
        }>(`SELECT f.month AS month, l.kind AS kind,
                   SUM(f.value) AS value, SUM(f.units) AS units,
                   SUM(f.hits) AS lines, SUM(f.cost_value) AS cost
              FROM fact_month f JOIN locations l ON l.code = f.location_code
             WHERE f.month >= ?${scope.clause("f.location_code")}
             GROUP BY f.month, l.kind`, [since, ...scope.params]);

        const receiptRows = await store.query<{ month: string; cost: number | null; lines: number }>(
          `SELECT m.month AS month, SUM(m.cost_value) AS cost, COUNT(*) AS lines
             FROM movements m
            WHERE m.kind = 'receipt' AND m.month >= ?${scope.clause("m.location_code")}
            GROUP BY m.month`, [since, ...scope.params]);

        const pick = (month: string, kinds: string[] | null, field: "value" | "units" | "lines" | "cost") =>
          sum(factRows.filter((r) => r.month === month && (kinds === null || kinds.includes(r.kind)))
            .map((r) => r[field]));

        const trade = months.map((m) => {
          const r = receiptRows.find((x) => x.month === m);
          const value = pick(m, null, "value");
          const cost = pick(m, null, "cost");
          return {
            month: m,
            sales: value,
            /* the branch and the main store: the keys predate those words */
            counter: hasBranch ? pick(m, ["branch"], "value") : null,
            trade: hasStore ? pick(m, ["store"], "value") : null,
            units: pick(m, null, "units"),
            lines: pick(m, null, "lines"),
            purchases: canCost ? n(r?.cost) : null,
            marginPct: canCost && value !== null && cost !== null && value !== 0
              ? Math.round(((value - cost) / value) * 1000) / 10 : null,
          };
        });

        const monthsWithSales = trade.filter((t) => t.sales !== null).length;
        const lastReported = [...trade].reverse().find((t) => t.sales !== null)?.month ?? null;
        /* Whole months with nothing in them, as against a feed that is a
           weekend behind. */
        const monthsMissing = lastReported === null || lastReported < months[months.length - 1];

        /* ----------------------------------------------------- the stock */
        /* A line whose part carries no cost multiplies out to NULL, and SUM
           skips it, so a company with no costs at all gets null rather than
           a stock worth nothing. */
        const stockRow = await store.one<{
          lines: number; empty_lines: number | null; negative_lines: number | null;
          units: number | null; value: number | null; no_cost: number | null; as_of: string | null;
        }>(`SELECT COUNT(*) AS lines,
                   SUM(CASE WHEN COALESCE(sl.on_hand,0) <= 0 THEN 1 ELSE 0 END) AS empty_lines,
                   SUM(CASE WHEN COALESCE(sl.on_hand,0) < 0 THEN 1 ELSE 0 END) AS negative_lines,
                   SUM(CASE WHEN l.tracked_balance = 1 THEN sl.on_hand ELSE NULL END) AS units,
                   SUM(CASE WHEN l.tracked_balance = 1 THEN sl.on_hand * p.cost ELSE NULL END) AS value,
                   SUM(CASE WHEN p.cost IS NULL THEN 1 ELSE 0 END) AS no_cost,
                   MAX(sl.as_of) AS as_of
              FROM stock_lines sl
              JOIN locations l ON l.code = sl.location_code
              LEFT JOIN parts p ON p.part_no = sl.part_no
             WHERE l.active = 1 AND l.kind IN ('store','branch')${scope.clause("sl.location_code")}`,
          scope.params);

        const stockPerSite = await store.query<{
          code: string; lines: number; empty_lines: number | null;
          units: number | null; value: number | null; as_of: string | null;
        }>(`SELECT sl.location_code AS code, COUNT(*) AS lines,
                   SUM(CASE WHEN COALESCE(sl.on_hand,0) <= 0 THEN 1 ELSE 0 END) AS empty_lines,
                   SUM(CASE WHEN l.tracked_balance = 1 THEN sl.on_hand ELSE NULL END) AS units,
                   SUM(CASE WHEN l.tracked_balance = 1 THEN sl.on_hand * p.cost ELSE NULL END) AS value,
                   MAX(sl.as_of) AS as_of
              FROM stock_lines sl
              JOIN locations l ON l.code = sl.location_code
              LEFT JOIN parts p ON p.part_no = sl.part_no
             WHERE l.active = 1${scope.clause("sl.location_code")}
             GROUP BY sl.location_code`, scope.params);

        const salesPerSite = await store.query<{
          code: string; value: number | null; units: number | null; lines: number | null;
        }>(`SELECT f.location_code AS code, SUM(f.value) AS value,
                   SUM(f.units) AS units, SUM(f.hits) AS lines
              FROM fact_month f
             WHERE f.month >= ?${scope.clause("f.location_code")}
             GROUP BY f.location_code`, [halfYear, ...scope.params]);

        const fillPerSite = await store.query<{ code: string; carried: number; held: number | null }>(
          `SELECT sl.location_code AS code, COUNT(*) AS carried,
                  SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS held
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND sl.carries = 1 AND l.tracked_balance = 1
              AND l.stopped_reporting_on IS NULL${scope.clause("sl.location_code")}
            GROUP BY sl.location_code`, scope.params);

        /* ------------------------------------------------ ageing buckets */
        const ageRows = await store.query<{ bucket: string; basis: string; units: number | null; value: number | null }>(
          `SELECT sa.bucket AS bucket, sa.basis AS basis,
                  SUM(sa.units) AS units, SUM(sa.units * p.cost) AS value
             FROM stock_age sa
             JOIN locations l ON l.code = sa.location_code
             LEFT JOIN parts p ON p.part_no = sa.part_no
            WHERE 1 = 1${scope.clause("sa.location_code")}
            GROUP BY sa.bucket, sa.basis`, scope.params);
        const BUCKETS = ["0-30", "31-90", "91-180", "181-365", "365+"];
        const BUCKET_LABELS: Record<string, string> = {
          "0-30": "On the shelf under a month",
          "31-90": "One to three months",
          "91-180": "Three to six months",
          "181-365": "Six months to a year",
          "365+": "Over a year old",
        };
        const ageUnits = sum(ageRows.map((r) => r.units));
        const fifoUnits = sum(ageRows.filter((r) => r.basis === "fifo").map((r) => r.units));
        const estimatedUnits = sum(ageRows.filter((r) => r.basis !== "fifo").map((r) => r.units));

        /* --------------------------------------------------- the people */
        const staff = await store.query<{
          code: string; name: string; role: string; is_salesman: number; status: string;
          location_code: string | null; location_name: string | null;
          monthly_target: number | null; started_on: string | null;
        }>(`SELECT e.code, e.name, e.role, e.is_salesman, e.status, e.location_code,
                   l.name AS location_name, e.monthly_target, e.started_on
              FROM employees e LEFT JOIN locations l ON l.code = e.location_code
             WHERE e.company_code = ? AND e.status <> 'left'
             ORDER BY e.is_salesman DESC, e.name`, [code]);

        const sold = await store.query<{ code: string; value: number | null; lines: number | null; last_on: string | null }>(
          `SELECT m.salesman_code AS code,
                  SUM(CASE WHEN m.kind IN ('sale','issue','return') THEN COALESCE(m.value,0) ELSE 0 END) AS value,
                  SUM(CASE WHEN m.kind IN ('sale','issue') THEN 1 ELSE 0 END) AS lines,
                  MAX(m.date) AS last_on
             FROM movements m
            WHERE m.salesman_code IS NOT NULL AND m.month >= ?${scope.clause("m.location_code")}
            GROUP BY m.salesman_code`, [halfYear, ...scope.params]);

        /* A branch outside what this reader may see must not reach them
           through an employee record. */
        const sitesSeen = new Set(sites.map((s) => s.code));
        const people = staff.map((p) => {
          const here = p.location_code !== null && sitesSeen.has(p.location_code);
          const s = sold.find((x) => x.code === p.code);
          return {
            code: p.code, name: p.name, role: p.role,
            isSalesman: Number(p.is_salesman) === 1,
            status: p.status,
            locationCode: here ? p.location_code : null,
            locationName: here ? p.location_name : null,
            startedOn: p.started_on,
            monthlyTarget: n(p.monthly_target),
            soldSixMonths: s ? n(s.value) : null,
            linesSixMonths: s ? n(s.lines) : null,
            lastSaleOn: s?.last_on ?? null,
          };
        });

        /* Some ERPs put the salesman on every stock line and some report it
           monthly. When nothing in scope carries one, six people would each
           read "sold nothing" for every day they have worked here — true of
           the file and false about the business. Say which it is. */
        const attribution = sold.length === 0 && people.some((p) => p.isSalesman)
          ? "This company's ERP does not name the salesman on a stock line, so sales cannot be split between "
            + "them here. What each of them sells is known monthly and sits on their own record under People."
          : null;

        /* -------------------------------------------- the counterparties */
        const topCustomers = canSales
          ? (await store.query<{ code: string; name: string; value: number | null; units: number | null; lines: number }>(
              `SELECT m.customer_code AS code, c.name AS name,
                      SUM(COALESCE(m.value,0)) AS value, SUM(-m.qty) AS units, COUNT(*) AS lines
                 FROM movements m JOIN customers c ON c.code = m.customer_code
                WHERE m.kind IN ('sale','issue') AND m.month >= ?
                  AND m.customer_code IS NOT NULL${scope.clause("m.location_code")}${cs.clause("m.customer_code")}
                GROUP BY m.customer_code, c.name
                ORDER BY 3 DESC LIMIT 12`, [halfYear, ...scope.params, ...cs.params])
            ).map((r) => ({
              code: r.code, name: r.name, value: n(r.value), units: n(r.units), lines: Number(r.lines),
              link: u.link("customer", r.code, r.name),
            }))
          : null;

        /* Movements carry no supplier, so a receipt's counterparty is the
           supplier on the part it received. */
        const topSuppliers = (await store.query<{
          code: string; name: string | null; cost: number | null; units: number | null; lines: number;
        }>(`SELECT p.supplier_code AS code, s.name AS name,
                   SUM(m.cost_value) AS cost, SUM(m.qty) AS units, COUNT(*) AS lines
              FROM movements m
              JOIN parts p ON p.part_no = m.part_no
              LEFT JOIN suppliers s ON s.code = p.supplier_code
             WHERE m.kind = 'receipt' AND m.month >= ?
               AND p.supplier_code IS NOT NULL${scope.clause("m.location_code")}
             GROUP BY p.supplier_code, s.name
             ORDER BY 3 DESC NULLS LAST LIMIT 12`, [halfYear, ...scope.params])
        ).map((r) => ({
          code: r.code, name: r.name ?? r.code,
          costValue: n(r.cost), units: n(r.units), lines: Number(r.lines),
          link: u.link("supplier", r.code, r.name ?? r.code),
        }));

        /* ---------------------------------------------- what we could sell */
        const fill = await store.one<{ carried: number; held: number | null }>(
          `SELECT COUNT(*) AS carried,
                  SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS held
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND sl.carries = 1 AND l.tracked_balance = 1
              AND l.stopped_reporting_on IS NULL${scope.clause("sl.location_code")}`, scope.params);

        const lostByReason = await store.query<{ reason: string; lines: number; units: number | null }>(
          `SELECT ls.reason AS reason, COUNT(*) AS lines, SUM(ls.qty) AS units
             FROM lost_sales ls
            WHERE ls.month >= ?${scope.clause("ls.location_code")}
            GROUP BY ls.reason ORDER BY 2 DESC`, [halfYear, ...scope.params]);

        /* "0 lines below their minimum" is a boast when no minimum is set
           anywhere. Count the lines that HAVE one, and say so when none do. */
        const belowMin = await store.one<{ with_min: number | null; below: number | null }>(
          `SELECT SUM(CASE WHEN sl.min_shelf IS NOT NULL THEN 1 ELSE 0 END) AS with_min,
                  SUM(CASE WHEN sl.min_shelf IS NOT NULL AND sl.on_hand IS NOT NULL
                            AND sl.on_hand < sl.min_shelf THEN 1 ELSE 0 END) AS below
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1${scope.clause("sl.location_code")}`, scope.params);
        const linesWithMin = Number(belowMin?.with_min ?? 0);

        /* The screen reads "the plan says to order N lines; of those, U are
           critical or high", so U has to be drawn from the same N. Counting
           every urgent line, ordered or not, put Road Stars at 58 lines to
           order of which 84 were urgent — a figure a buyer cannot act on. */
        const toOrder = await store.one<{ lines: number | null; urgent: number | null }>(
          `SELECT SUM(CASE WHEN suggested_qty > 0 THEN 1 ELSE 0 END) AS lines,
                  SUM(CASE WHEN suggested_qty > 0 AND urgency IN ('critical','high') THEN 1 ELSE 0 END) AS urgent
             FROM plan_lines WHERE 1 = 1${scope.clause("location_code")}`, scope.params);

        /* ------------------------------------------------ what we are owed */
        /* Accounts are kept once for the division rather than per company,
           so the only honest per-company figure is the accounts this company
           has actually traded with. The note says so on screen. */
        const owed = canSales
          ? await store.one<{
              exposure: number | null; overdue: number | null; over: number | null;
              with_limit: number | null; accounts: number;
            }>(`SELECT SUM(credit_used) AS exposure, SUM(overdue_value) AS overdue,
                       SUM(CASE WHEN credit_limit IS NOT NULL THEN 1 ELSE 0 END) AS with_limit,
                       SUM(CASE WHEN ${overCreditLimitSql("customers")} THEN 1 ELSE 0 END) AS over,
                       COUNT(*) AS accounts
                  FROM customers WHERE status <> 'closed'${cs.clause("code")}`, cs.params)
          : null;
        /* "0 accounts over their limit" is the same boast as "0 lines below
           their minimum": not one of the 23 accounts Al Amoudi invoices
           carries a credit limit at all, so nobody can be over one. */
        const accountsWithLimit = Number(owed?.with_limit ?? 0);
        const accountsSeen = owed ? Number(owed.accounts ?? 0) : null;

        const stockAsOf = stockRow?.as_of ?? lastStock?.d ?? null;
        const stockLines = Number(stockRow?.lines ?? 0);
        const onHandUnits = n(stockRow?.units);

        /* The age of a balance is not in the ERP export, so it is worked out
           separately — and it has not been rebuilt since this company's
           catalogue was last loaded. When the buckets no longer add up to
           what is on the shelf, the panel shows the SHAPE of the stock's age
           and says plainly that it is not the balance. Drawing a tidy donut
           over 51,000 units against 8,919 on hand would be the lie. */
        const reconciles = ageUnits !== null && onHandUnits !== null && onHandUnits !== 0
          ? Math.abs(ageUnits - onHandUnits) / Math.abs(onHandUnits) <= 0.02
          : null;
        const ageing = ageRows.length === 0
          ? { available: false as const,
              reason: "The ERP export does not say how long a balance has been on the shelf for this company, "
                + "so stock cannot be split by age." }
          : { available: true as const,
              basis: fifoUnits !== null && estimatedUnits !== null
                ? `${u.count(Math.round(fifoUnits), "unit", "units")} counted off the receipts, oldest first; `
                  + `${u.count(Math.round(estimatedUnits), "unit", "units")} worked out from how fast the part moves.`
                : fifoUnits !== null
                  ? "Counted off the receipts, oldest first."
                  : "Worked out from how fast each part moves, not off the receipts.",
              totalUnits: ageUnits,
              onHandUnits,
              reconciles,
              caveat: reconciles === false
                ? `These buckets add up to ${u.count(Math.round(ageUnits ?? 0), "unit", "units")} against `
                  + `${u.count(Math.round(onHandUnits ?? 0), "unit", "units")} on the shelf, so read them as the `
                  + "shape of the stock's age and not as its balance. The age of a line is not in the ERP export: "
                  + "it is worked out separately, and it has not been rebuilt since the catalogue was last loaded."
                : null,
              rows: BUCKETS.filter((b) => ageRows.some((r) => r.bucket === b)).map((b) => ({
                bucket: b,
                label: BUCKET_LABELS[b] ?? b,
                units: sum(ageRows.filter((r) => r.bucket === b).map((r) => r.units)),
                costValue: canCost ? sum(ageRows.filter((r) => r.bucket === b).map((r) => r.value)) : null,
              })) };

        return u.redact(req, {
          ...shape(found),
          asOf: today,
          /* Every figure below is as fresh as the feed it came from, which
             is not the same as the day it is being read on. */
          feed: {
            lastMovementOn,
            lastStockOn: stockAsOf,
            lastReportedMonth: lastReported,
            daysBehind,
            stale,
            rows: feedRows,
            monthsMissing,
            /* Three days behind over a weekend and four months behind are
               both "stale", and they are not the same news. Only the second
               one leaves whole months with nothing in them. */
            reason: lastMovementOn === null
              ? "This company has never sent a stock movement, so there is nothing to date the trade figures by."
              : monthsMissing
                ? `Nothing has been recorded since ${lastMovementOn}, ${u.count(daysBehind ?? 0, "day", "days")} ago. `
                  + "Months after that read as no data rather than as nothing sold, because the figures stop "
                  + "there — not the trade."
                : stale
                  ? `The last movement on record is ${lastMovementOn}, ${u.count(daysBehind ?? 0, "day", "days")} ago, `
                    + "so anything sold since then is not in these figures yet."
                  : null,
          },
          locations: sites.map((s) => {
            const st = stockPerSite.find((x) => x.code === s.code);
            const sa = salesPerSite.find((x) => x.code === s.code);
            const fl = fillPerSite.find((x) => x.code === s.code);
            const tracked = Number(s.tracked) === 1;
            return {
              code: s.code, name: s.name, kind: s.kind,
              kindLabel: kindLabel(s.kind),
              city: s.city, region: s.region, openedOn: s.opened_on,
              stoppedReportingOn: s.stopped,
              tracked,
              salesSixMonths: sa ? n(sa.value) : null,
              unitsSixMonths: sa ? n(sa.units) : null,
              linesSixMonths: sa ? n(sa.lines) : null,
              stockUnits: tracked && st ? n(st.units) : null,
              stockValue: tracked && st ? n(st.value) : null,
              stockLines: st ? Number(st.lines) : null,
              emptyLines: st ? n(st.empty_lines) : null,
              stockAsOf: st?.as_of ?? null,
              fillRate: fl && Number(fl.carried) > 0
                ? Math.round((Number(fl.held ?? 0) / Number(fl.carried)) * 1000) / 10 : null,
              fillReason: s.stopped
                ? `This site stopped reporting on ${s.stopped}, so it is listed rather than counted as empty.`
                : !tracked
                  ? "The ERP does not track this site's balance, so availability cannot be worked out for it."
                  : fl && Number(fl.carried) > 0 ? null
                    : "No part is marked as carried here yet, so there is nothing to measure availability against.",
              link: u.link("location", s.code, s.name),
            };
          }),
          months,
          trade,
          tradeNotes: {
            counter: hasBranch ? null : "This company has no branch, so there is no main store and branch split to show.",
            trade: hasStore ? null : "This company has no main store, so there is no main store and branch split to show.",
            purchases: canCost ? null : "Purchases are a cost figure, and you do not have access to costs.",
            monthsWithSales,
          },
          stock: stockLines === 0
            ? { available: false as const,
                reason: "No stock lines have been loaded for this company yet, so there is nothing to value." }
            : { available: true as const,
                units: n(stockRow?.units), costValue: canCost ? n(stockRow?.value) : null,
                lines: stockLines,
                emptyLines: n(stockRow?.empty_lines),
                negativeLines: n(stockRow?.negative_lines),
                linesWithoutCost: n(stockRow?.no_cost),
                asOf: stockAsOf,
                costReason: canCost
                  ? (Number(stockRow?.no_cost ?? 0) > 0
                      ? `${u.count(Number(stockRow?.no_cost ?? 0), "line", "lines")} have no cost on record and are left out of the value.`
                      : null)
                  : "Stock value is a cost figure, and you do not have access to costs." },
          ageing,
          people: {
            headcount: people.length,
            salesmen: people.filter((p) => p.isSalesman).length,
            rows: people,
            attribution,
            reason: people.length === 0
              ? "Nobody is on this company's register yet, so there is no headcount to show." : null,
          },
          customers: canSales
            ? { available: true as const, rows: topCustomers ?? [],
                reason: (topCustomers ?? []).length === 0
                  ? "No invoiced line in the last six months names a customer for this company." : null }
            : { available: false as const,
                reason: "You do not have access to sales and customer figures." },
          suppliers: {
            available: true as const,
            rows: topSuppliers,
            reason: topSuppliers.length === 0
              ? "No goods received in the last six months carry a named supplier for this company." : null,
          },
          availability: {
            fillRate: fill && Number(fill.carried) > 0
              ? Math.round((Number(fill.held ?? 0) / Number(fill.carried)) * 1000) / 10 : null,
            carried: fill ? Number(fill.carried) : null,
            held: n(fill?.held),
            fillReason: fill && Number(fill.carried) > 0
              ? null
              : "No part is marked as carried at a site that reports its balance, so a fill rate cannot be worked out.",
            belowMin: linesWithMin > 0 ? n(belowMin?.below) : null,
            belowMinReason: linesWithMin > 0 ? null
              : "No part at this company has a minimum shelf quantity set, so nothing can be counted as below it.",
            shelfAsOf: stockAsOf,
            toOrder: n(toOrder?.lines),
            urgent: n(toOrder?.urgent),
            lostByReason: lostByReason.map((r) => ({
              reason: r.reason, lines: Number(r.lines), units: n(r.units),
            })),
            linesLost: lostByReason.length === 0 ? null : lostByReason.reduce((a, r) => a + Number(r.lines), 0),
            lostReason: lostByReason.length === 0
              ? "Nothing has been logged as a lost sale here in the last six months. That may mean the counter is "
                + "not logging them rather than that nobody was turned away."
              : null,
            window: `The last six months, from ${halfYear}.`,
          },
          receivables: {
            exposure: n(owed?.exposure), overdue: n(owed?.overdue),
            overLimit: accountsWithLimit > 0 ? n(owed?.over) : null,
            overLimitReason: accountsWithLimit > 0 ? null
              : "No account this company invoices has a credit limit on record, so none of them can be counted "
                + "as over one.",
            overdueReason: owed?.overdue === null || owed?.overdue === undefined
              ? "No account this company invoices carries an ageing figure, so what is owed cannot be split "
                + "into overdue and current."
              : null,
            accounts: accountsSeen,
            note: "Accounts are kept once for the division, not one per company. These are the accounts this "
              + "company has actually traded with.",
            reason: !canSales
              ? "You do not have access to sales and customer figures."
              : accountsSeen === 0
                ? "This company has not invoiced an account you can see, so there is nothing owed to report here."
                : owed?.exposure === null || owed?.exposure === undefined
                  ? "No balance has come across for these accounts, so what is owed is not known here."
                  : null,
          },
        });
      },

      /** The group at a glance: one row per company, same measures.
       *  This is the only page that deliberately crosses companies. */
      "GET companies/overview": async (req) => {
        u.need(req, "dashboard.view");
        /* This page exists to cross companies, so it ignores the switcher
           and answers for everything the PERSON may see. Honouring the
           filter here would show the group as one company, which is the one
           question this page is not for. Their own scope still applies. */
        const unfiltered = { ...req, query: { ...req.query, company: "" } };
        const scope = await u.locationScope(unfiltered);
        const months = u.monthsBack(13);
        const thisMonth = months[months.length - 1];
        const lastMonth = months[months.length - 2];
        const yearAgo = months[0];

        const rows = await store.query<{
          company_code: string; month: string; units: number | null;
          value: number | null; cost: number | null; lines: number | null;
        }>(`SELECT l.company_code, f.month,
                   SUM(f.units) AS units, SUM(f.value) AS value,
                   SUM(f.cost_value) AS cost, SUM(f.hits) AS lines
              FROM fact_month f JOIN locations l ON l.code = f.location_code
             WHERE f.month >= ?${scope.clause("f.location_code")}
             GROUP BY l.company_code, f.month`, [yearAgo, ...scope.params]);

        const stock = await store.query<{ company_code: string; units: number | null; value: number | null }>(
          `SELECT l.company_code, SUM(COALESCE(sl.on_hand,0)) AS units,
                  SUM(COALESCE(sl.on_hand,0) * COALESCE(p.cost,0)) AS value
             FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             LEFT JOIN parts p ON p.part_no = sl.part_no
            WHERE l.kind IN ('store','branch')${scope.clause("sl.location_code")}
            GROUP BY l.company_code`, scope.params);

        /* Availability, headcount and what the counter turned away: the
           three things an owner asks about straight after the sales figure,
           and none of them is answered by a money column. */
        const fill = await store.query<{ company_code: string; carried: number; held: number }>(
          `SELECT l.company_code, COUNT(*) AS carried,
                  SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS held
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND sl.carries = 1 AND l.tracked_balance = 1 AND l.kind IN ('store','branch')
              AND l.stopped_reporting_on IS NULL${scope.clause("sl.location_code")}
            GROUP BY l.company_code`, scope.params);

        const lost = await store.query<{ company_code: string; lines: number; units: number | null }>(
          `SELECT l.company_code, COUNT(*) AS lines, SUM(ls.qty) AS units
             FROM lost_sales ls JOIN locations l ON l.code = ls.location_code
            WHERE ls.month = ?${scope.clause("ls.location_code")}
            GROUP BY l.company_code`, [thisMonth, ...scope.params]);

        const heads = await store.query<{ company_code: string; n: number; salesmen: number }>(
          `SELECT company_code, COUNT(*) AS n,
                  SUM(CASE WHEN is_salesman = 1 THEN 1 ELSE 0 END) AS salesmen
             FROM employees WHERE status <> 'left' GROUP BY company_code`);

        const sites = await store.query<{ company_code: string; n: number; branches: number }>(
          `SELECT company_code, COUNT(*) AS n,
                  SUM(CASE WHEN kind = 'branch' THEN 1 ELSE 0 END) AS branches
             FROM locations WHERE active = 1 AND kind IN ('store','branch')${scope.clause("code")}
            GROUP BY company_code`, scope.params);

        /* The month in progress against the SAME days of the months before
           it. A part-run month set beside a whole one reads as a collapse
           that never happened, and this is the screen an owner judges the
           division by. */
        const today = ctx.todayIso();
        /* Up to the last day sales are held for, as Today does: the ERP runs a
           day behind, and counting to the calendar's day gave this month one
           day fewer than the months it is set beside. */
        const { latestSaleDay } = await import("../measures.ts");
        const latest = await latestSaleDay(store, scope);
        const dayOfMonth = Number((latest && latest.slice(0, 7) === today.slice(0, 7) ? latest : today).slice(8, 10));
        const windowOf = (month: string) => {
          const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
          return [`${month}-01`, `${month}-${String(Math.min(dayOfMonth, last)).padStart(2, "0")}`];
        };
        const mtdOf = async (month: string) => {
          const [from, to] = windowOf(month);
          return store.query<{ company_code: string; value: number | null; lines: number | null }>(
            `SELECT l.company_code, SUM(COALESCE(m.value,0)) AS value, COUNT(*) AS lines
               FROM movements m JOIN locations l ON l.code = m.location_code
              WHERE m.kind IN ('sale','issue','return') AND m.date >= ? AND m.date <= ?${scope.clause("m.location_code")}
              GROUP BY l.company_code`, [from, to, ...scope.params]);
        };
        const mtdNow = await mtdOf(thisMonth);
        const mtdPrev = await mtdOf(lastMonth);
        const mtdYear = await mtdOf(yearAgo);
        const mtd = (set: Awaited<ReturnType<typeof mtdOf>>, code: string) => {
          const r = set.find((x) => x.company_code === code);
          return r?.value === undefined || r?.value === null ? null : Number(r.value);
        };

        /* What the division is owed. Accounts are held once for the group
           in the ERP rather than per company, so this is deliberately a
           group figure and says so rather than being split four ways on a
           guess. Honours the person's own customer scope. */
        const cs = await u.customerScope(unfiltered);
        const owed = await store.one<{
          exposure: number | null; overdue: number | null; over: number | null; accounts: number | null;
          with_limit: number | null;
        }>(`SELECT SUM(credit_used) AS exposure,
                   SUM(overdue_value) AS overdue,
                   SUM(CASE WHEN ${overCreditLimitSql("customers")} THEN 1 ELSE 0 END) AS over,
                   SUM(CASE WHEN credit_limit IS NOT NULL THEN 1 ELSE 0 END) AS with_limit,
                   COUNT(*) AS accounts
              FROM customers WHERE status <> 'closed'${cs.clause("code")}`, cs.params);

        const companies = (await visible(unfiltered)).filter((c) => c.kind === "company");
        const pick = (code: string, month: string) =>
          rows.find((r) => r.company_code === code && r.month === month);

        const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

        return u.redact(req, {
          month: thisMonth,
          months,
          asOf: today,
          dayOfMonth,
          receivables: {
            /* SUM over nothing is null, and stays null: no balance on record
               is not a balance of nought. */
            exposure: num(owed?.exposure),
            overdue: num(owed?.overdue),
            /* nobody can be over a limit that does not exist */
            overLimit: Number(owed?.with_limit ?? 0) > 0 ? num(owed?.over) : null,
            accounts: Number(owed?.accounts ?? 0) > 0 ? num(owed?.accounts) : null,
            note: "Held once for the division: the ERP keeps one account per customer, not one per company.",
          },
          /* One row per month for the whole division, so the owner's first
             chart is the group and not a company. */
          groupByMonth: months.map((m) => ({
            month: m,
            value: rows.filter((r) => r.month === m).reduce((a, r) => a + Number(r.value ?? 0), 0),
            lines: rows.filter((r) => r.month === m).reduce((a, r) => a + Number(r.lines ?? 0), 0),
            costValue: rows.filter((r) => r.month === m).reduce((a, r) => a + Number(r.cost ?? 0), 0),
          })),
          rows: companies.map((c) => {
            const now = pick(c.code, thisMonth);
            const prev = pick(c.code, lastMonth);
            const year = pick(c.code, yearAgo);
            const st = stock.find((s) => s.company_code === c.code);
            const f = fill.find((x) => x.company_code === c.code);
            const lo = lost.find((x) => x.company_code === c.code);
            const hd = heads.find((x) => x.company_code === c.code);
            const si = sites.find((x) => x.company_code === c.code);
            const value = now?.value === undefined || now?.value === null ? null : Number(now.value);
            const cost = now?.cost === undefined || now?.cost === null ? null : Number(now.cost);
            return {
              code: c.code,
              name: c.short_name ?? c.name,
              brand: c.brand,
              markUrl: c.mark_url,
              byMonth: months.map((m) => ({ month: m, value: num(pick(c.code, m)?.value) })),
              /* month to date, and the same days of the two months we
                 compare it with — the three figures the cards use */
              mtd: mtd(mtdNow, c.code),
              mtdLastMonth: mtd(mtdPrev, c.code),
              mtdYearAgo: mtd(mtdYear, c.code),
              dayOfMonth,
              salesYearAgo: year?.value === undefined || year?.value === null ? null : Number(year.value),
              /* margin is a cost field by name, so it leaves with u.redact */
              marginPct: value && cost !== null && value !== 0
                ? Math.round(((value - cost) / value) * 1000) / 10 : null,
              fillRate: f && Number(f.carried) > 0
                ? Math.round((Number(f.held) / Number(f.carried)) * 1000) / 10 : null,
              fillReason: f && Number(f.carried) > 0 ? null : "No tracked shelf for this company.",
              /* No row at all means this company's counter is not logging lost
                 sales, and no register has been loaded for it. Drawn as 0 it is
                 indistinguishable from a counter that turned nobody away and a
                 company with nobody on the books. */
              linesLost: lo ? Number(lo.lines) : null,
              unitsLost: lo?.units === undefined || lo?.units === null ? null : Number(lo.units),
              lostReason: lo ? null : "This company's counter is not logging what it could not fill.",
              people: hd ? Number(hd.n) : null,
              salesmen: hd ? Number(hd.salesmen) : null,
              peopleReason: hd ? null : "No register of people has been loaded for this company.",
              salesPerHead: value !== null && hd && Number(hd.n) > 0 ? Math.round(value / Number(hd.n)) : null,
              sites: si ? Number(si.n) : 0,
              branches: si ? Number(si.branches) : 0,
              /* A company with no fact rows this month has not reported, which
                 is not the same as having sold nothing. */
              sales: now?.value === undefined || now?.value === null ? null : Number(now.value),
              salesLastMonth: prev?.value === undefined || prev?.value === null ? null : Number(prev.value),
              lines: now?.lines === undefined || now?.lines === null ? null : Number(now.lines),
              units: now?.units === undefined || now?.units === null ? null : Number(now.units),
              stockUnits: st?.units === undefined || st?.units === null ? null : Number(st.units),
              stockValue: st?.value === undefined || st?.value === null ? null : Number(st.value),
              reason: now ? null : "This company has not reported for this month yet.",
            };
          }),
        });
      },
    },
  };
};
