/**
 * §6 The staff reward scheme — what the hand-kept KPI tracker records, and
 * what measuring it found.
 *
 * The figures and the defects both come out of `kpi_tracker_*`: the import
 * reads the sheet and measures it in one pass (lib/domain/kpisheet.ts), so
 * what this module serves is as fresh as the file behind it and no caveat is
 * re-derived in a second voice here.
 *
 * This module deliberately resolves nothing. Where two period rows give
 * opposite answers it hands both to the page and says which rows they are;
 * it does not pick one. A product that quietly chose a winner would be
 * deciding somebody's bonus on its own.
 */
import type { Ctx, ModuleDef } from "../types.ts";

interface MonthRow {
  employee_name: string; employee_code: string | null;
  company_code: string | null; store_name: string | null;
  month: string;
  target_pct: number | null; gate: string | null; margin_3m_pct: number | null;
  cost_of_sales: number | null; purchases: number | null;
  status: string | null; note: string | null; status_formula: string | null;
  source: string;
}

interface PeriodRow {
  employee_name: string; period_type: string;
  period_start: string; period_end: string;
  span_months: number | null; months_observed: number | null;
  eligible_months: number | null; review_months: number | null;
  recent_status: string | null; reward_eligible: string | null;
  answer_formula: string | null;
}

interface DefectRow {
  kind: string; subject: string; month: string | null;
  headline: string; detail: string; measure: number | null;
}

const num = (v: unknown): number | null =>
  v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);

const lower = (v: string | null | undefined): string | null =>
  v === null || v === undefined ? null : String(v).trim().toLowerCase() || null;

/** "YES" / "NO" as the sheet writes it. Anything else is not an answer. */
const answer = (v: string | null): boolean | null => {
  const s = lower(v);
  return s === "yes" ? true : s === "no" ? false : null;
};

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  /* ponytail: a probe rather than a catalogue read, so it reads the same on
     SQLite and on Neon. A database that has not run migration 0006 says so
     in words instead of throwing. */
  async function present(): Promise<boolean> {
    try {
      await store.query("SELECT 1 FROM kpi_tracker_months LIMIT 1");
      return true;
    } catch {
      return false;
    }
  }

  /** Pay-adjacent rows follow the company boundary, like the employee file. */
  async function companyClause(req: Parameters<typeof u.need>[0], col: string) {
    const scope = await u.locationScope(req);
    if (scope.codes === null) return { clause: "", params: [] as string[] };
    const rows = await store.query<{ company_code: string }>(
      `SELECT DISTINCT company_code FROM locations WHERE code IN (${scope.codes.map(() => "?").join(",") || "''"})`,
      scope.codes);
    const codes = rows.map((r) => r.company_code);
    if (codes.length === 0) return { clause: " AND 1 = 0", params: [] as string[] };
    return { clause: ` AND ${col} IN (${codes.map(() => "?").join(",")})`, params: codes };
  };

  /**
   * Which period rows are in a group that disagrees with itself: same person,
   * same dates, same counts, same latest status — different answer. The label
   * is left out of the key on purpose, because the label is the thing under
   * suspicion.
   */
  function markConflicts(periods: PeriodRow[]): Map<PeriodRow, number> {
    const groups = new Map<string, PeriodRow[]>();
    for (const p of periods) {
      if (answer(p.reward_eligible) === null) continue;
      const key = [p.employee_name, p.period_start, p.period_end, p.months_observed,
        p.eligible_months, p.review_months, lower(p.recent_status)].join("|");
      const list = groups.get(key);
      if (list) list.push(p); else groups.set(key, [p]);
    }
    const out = new Map<PeriodRow, number>();
    let n = 0;
    for (const rows of groups.values()) {
      if (rows.length < 2) continue;
      if (new Set(rows.map((r) => answer(r.reward_eligible))).size < 2) continue;
      n += 1;
      for (const r of rows) out.set(r, n);
    }
    return out;
  }

  return {
    routes: {
      /**
       * Everyone the tracker holds, and one of them in full. One read: the
       * page is one person at a time with a picker above them.
       */
      "GET scheme/person": async (req, _res, q) => {
        u.need(req, "hr.view");

        const nothing = {
          available: false, people: [], person: null, withheld: 0,
          asOf: null, source: "kpi_tracker",
        };

        if (!(await present())) {
          return { ...nothing, reason: "No reward tracker loaded yet. Upload the KPI tracker workbook (kpi_sales.xlsx) in Data Centre, and the scheme shows here." };
        }

        const co = await companyClause(req, "company_code");

        const people = await store.query<{
          key: string; employee_name: string; store_name: string | null; company_code: string | null;
          n: number; first_month: string; last_month: string;
        }>(
          /* One row per person, whatever stores their months name: grouped
             by store as well, a person who moved appeared twice under one key. */
          `SELECT COALESCE(employee_code, employee_name) AS key, MIN(employee_name) AS employee_name,
                  MAX(store_name) AS store_name, MAX(company_code) AS company_code,
                  COUNT(*) AS n, MIN(month) AS first_month, MAX(month) AS last_month
             FROM kpi_tracker_months
            WHERE 1 = 1${co.clause}
            GROUP BY COALESCE(employee_code, employee_name)
            ORDER BY MIN(employee_name)`,
          co.params);

        /* People the tracker holds but this viewer's companies do not cover.
           Counted, never listed — the page says how many are missing so an
           empty picker is never read as "nobody is on the scheme". */
        const all = await store.one<{ n: number }>(
          "SELECT COUNT(DISTINCT COALESCE(employee_code, employee_name)) AS n FROM kpi_tracker_months");
        const withheld = Math.max(0, Number(all?.n ?? 0) - people.length);

        const list = people.map((p) => ({
          key: p.key, name: p.employee_name, store: p.store_name, companyCode: p.company_code,
          months: Number(p.n), firstMonth: p.first_month, lastMonth: p.last_month,
        }));

        const wanted = u.str(q.person) ?? list[0]?.key ?? null;
        const chosen = list.find((x) => x.key === wanted) ?? null;

        if (!chosen) {
          return {
            ...nothing,
            people: list, withheld,
            reason: list.length === 0
              ? Number(all?.n ?? 0) === 0
                /* An empty tracker is not "nobody you may see": nothing has been loaded at all. */
                ? "No reward tracker loaded yet. Upload the KPI tracker workbook (kpi_sales.xlsx) in Data Centre, and the scheme shows here."
                : "Nobody on the scheme works for a company you may see."
              : "That person is not on the scheme.",
          };
        }

        const months = await store.query<MonthRow>(
          `SELECT source, employee_name, employee_code, company_code, store_name, month,
                  target_pct, gate, margin_3m_pct, cost_of_sales, purchases,
                  status, note, status_formula
             FROM kpi_tracker_months
            WHERE COALESCE(employee_code, employee_name) = ?${co.clause}
            ORDER BY month`,
          [chosen.key, ...co.params]);

        const periods = await store.query<PeriodRow>(
          `SELECT employee_name, period_type, period_start, period_end, span_months,
                  months_observed, eligible_months, review_months,
                  recent_status, reward_eligible, answer_formula
             FROM kpi_tracker_periods
            WHERE COALESCE(employee_code, employee_name) = ?${co.clause}
            ORDER BY period_start, period_end, period_type`,
          [chosen.key, ...co.params]);

        /* The defects are measured per sheet, not per person, so they are
           read for the sheets this person's rows came out of. */
        const sources = [...new Set(months.map((m) => m.source))];
        const defects = sources.length === 0 ? [] : await store.query<DefectRow>(
          `SELECT kind, subject, month, headline, detail, measure
             FROM kpi_tracker_defects
            WHERE source IN (${sources.map(() => "?").join(",")})
              AND (company_code = ? OR company_code IS NULL)
              AND (employee_name = ? OR employee_name IS NULL)
            ORDER BY kind, month`,
          [...sources, chosen.companyCode ?? "", chosen.name]);

        /* The chart needs to know where to stop drawing, which is the month
           the measurement says the basis changed at. */
        const breakAt = defects.find((d) => d.kind === "basis_break" && d.month !== null)?.month ?? null;
        const conflict = markConflicts(periods);

        return {
          available: months.length > 0,
          reason: months.length === 0 ? "No month on the scheme has been recorded for this person." : null,
          people: list,
          withheld,
          person: {
            key: chosen.key, name: chosen.name, store: chosen.store,
            sources,
            months: months.map((m) => ({
              month: m.month,
              targetPct: num(m.target_pct),
              gate: lower(m.gate),
              marginPct: num(m.margin_3m_pct),
              costOfSales: num(m.cost_of_sales),
              /* named for the strip: a reader without cost.view never gets it */
              purchaseCost: num(m.purchases),
              status: lower(m.status),
              note: m.note,
              statusFormula: m.status_formula,
              /* which side of the accounting change this month sits on */
              basis: breakAt === null ? null : m.month < breakAt ? "before" : "after",
            })),
            periods: periods.map((p) => ({
              periodType: p.period_type,
              start: p.period_start,
              end: p.period_end,
              spanMonths: num(p.span_months),
              monthsObserved: num(p.months_observed),
              eligibleMonths: num(p.eligible_months),
              reviewMonths: num(p.review_months),
              recentStatus: lower(p.recent_status),
              rewardEligible: answer(p.reward_eligible),
              answerFormula: p.answer_formula,
              /* same number = these rows disagree with each other */
              conflictGroup: conflict.get(p) ?? null,
            })),
            defects: defects.map((d) => ({
              kind: d.kind, subject: d.subject, month: d.month,
              headline: d.headline, detail: d.detail, measure: num(d.measure),
            })),
            basisBreakMonth: breakAt,
          },
          /* Rule 7: as fresh as the last month the sheet actually carries. */
          asOf: months.length > 0 ? months[months.length - 1].month : null,
          source: "kpi_tracker",
        };
      },
    },
  };
};
