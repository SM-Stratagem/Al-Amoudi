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
        const months = u.monthsBack(2);
        const thisMonth = months[1] ?? months[0];
        const lastMonth = months[0];

        const rows = await store.query<{
          company_code: string; month: string; units: number | null;
          value: number | null; lines: number | null;
        }>(`SELECT l.company_code, f.month,
                   SUM(f.units) AS units, SUM(f.value) AS value, SUM(f.hits) AS lines
              FROM fact_month f JOIN locations l ON l.code = f.location_code
             WHERE f.month IN (?, ?)${scope.clause("f.location_code")}
             GROUP BY l.company_code, f.month`, [lastMonth, thisMonth, ...scope.params]);

        const stock = await store.query<{ company_code: string; units: number | null; value: number | null }>(
          `SELECT l.company_code, SUM(COALESCE(sl.on_hand,0)) AS units,
                  SUM(COALESCE(sl.on_hand,0) * COALESCE(p.cost,0)) AS value
             FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             LEFT JOIN parts p ON p.part_no = sl.part_no
            WHERE l.kind IN ('store','branch')${scope.clause("sl.location_code")}
            GROUP BY l.company_code`, scope.params);

        const companies = (await visible(unfiltered)).filter((c) => c.kind === "company");
        const pick = (code: string, month: string) =>
          rows.find((r) => r.company_code === code && r.month === month);

        return u.redact(req, {
          month: thisMonth,
          rows: companies.map((c) => {
            const now = pick(c.code, thisMonth);
            const prev = pick(c.code, lastMonth);
            const st = stock.find((s) => s.company_code === c.code);
            return {
              code: c.code,
              name: c.short_name ?? c.name,
              brand: c.brand,
              markUrl: c.mark_url,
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
