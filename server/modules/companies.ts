/** §6 The group and its companies.
 *
 *  Everything else in this product reports at one of three levels — group,
 *  company, location — and they are all the same query with a different
 *  scope. This module serves the switcher and the group's own roll-up. */
import type { Ctx, ModuleDef } from "../types.ts";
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
        u.need(req, "dashboard.view");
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

      /** One company, with the locations under it. */
      "GET companies/one": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        const code = u.str(q.code);
        if (!code) bad("Choose a company first.");
        const rows = await visible(req);
        const found = rows.find((r) => r.code === code);
        if (!found) bad("We could not find that company, or it is not yours to see.", 403);

        const sites = await store.query<{
          code: string; name: string; kind: string; city: string | null; opened_on: string | null;
        }>(`SELECT code, name, kind, city, opened_on FROM locations
             WHERE company_code = ? AND kind IN ('store','branch') AND active = 1
             ORDER BY kind DESC, code`, [code]);

        return {
          ...shape(found),
          locations: sites.map((s) => ({
            code: s.code, name: s.name, kind: s.kind, city: s.city, openedOn: s.opened_on,
            link: u.link("location", s.code, s.name),
          })),
        };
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
            WHERE l.active = 1 AND sl.carries = 1 AND l.tracked_balance = 1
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
        const dayOfMonth = Number(today.slice(8, 10));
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
        }>(`SELECT SUM(COALESCE(credit_used,0)) AS exposure,
                   SUM(COALESCE(overdue_value,0)) AS overdue,
                   SUM(CASE WHEN credit_limit IS NOT NULL AND credit_used > credit_limit THEN 1 ELSE 0 END) AS over,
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
            exposure: num(owed?.exposure),
            overdue: num(owed?.overdue),
            overLimit: num(owed?.over),
            accounts: num(owed?.accounts),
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
              linesLost: lo ? Number(lo.lines) : 0,
              unitsLost: lo?.units === undefined || lo?.units === null ? null : Number(lo.units),
              people: hd ? Number(hd.n) : 0,
              salesmen: hd ? Number(hd.salesmen) : 0,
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
