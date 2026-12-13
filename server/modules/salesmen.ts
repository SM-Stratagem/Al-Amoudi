/** §6 Daily sales by salesman.
 *
 *  Read straight off movements — there is no summary table to drift out of
 *  step, and the index ix_mv_salesman_date is what makes that affordable.
 *
 *  A salesman is an employee, not a user: most of the counter never signs in
 *  to anything. Attributing a sale to a login would have covered a third of
 *  the people who actually sell. */
import type { Ctx, ModuleDef } from "../types.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "salesmen",
    routes: {
      /** The day's sheet: one row per salesman, busiest first. */
      "GET salesmen/daily": async (req, _res, q) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const date = u.str(q.date) ?? ctx.todayIso();
        const prev = u.addDays(date, -1);

        const rows = await store.query<{
          salesman_code: string | null; date: string;
          lines: number; units: number | null; value: number | null; cost_value: number | null;
          tickets: number;
        }>(`SELECT m.salesman_code, m.date,
                   COUNT(*) AS lines,
                   SUM(-m.qty) AS units,
                   SUM(COALESCE(m.value,0)) AS value,
                   SUM(COALESCE(m.cost_value,0)) AS cost_value,
                   COUNT(DISTINCT m.ref) AS tickets   -- see the note below
              FROM movements m
             WHERE m.kind IN ('sale','return') AND m.date IN (?, ?)
               AND m.salesman_code IS NOT NULL${scope.clause("m.location_code")}
             GROUP BY m.salesman_code, m.date`, [date, prev, ...scope.params]);

        /* A sale is stored with a negative quantity and a positive value; a
           credit note the other way round. Summing both as they are nets the
           returns off the day, which is what a counter manager means by "how
           did she do today". */

        const people = await store.query<{
          code: string; name: string; company_code: string; location_code: string | null;
          monthly_target: number | null; status: string;
        }>(`SELECT code, name, company_code, location_code, monthly_target, status
              FROM employees WHERE is_salesman = 1`);

        const byPerson = new Map(people.map((p) => [p.code, p]));
        const today = rows.filter((r) => r.date === date);
        const yesterday = new Map(rows.filter((r) => r.date === prev).map((r) => [r.salesman_code, r]));

        const out = today.map((r) => {
          const p = byPerson.get(r.salesman_code ?? "");
          const y = yesterday.get(r.salesman_code ?? "");
          const value = r.value === null ? null : Number(r.value);
          const cost = r.cost_value === null ? null : Number(r.cost_value);
          return {
            code: r.salesman_code,
            name: p?.name ?? "Not on the employee list",
            companyCode: p?.company_code ?? null,
            locationCode: p?.location_code ?? null,
            status: p?.status ?? null,
            lines: Number(r.lines),
            units: r.units === null ? null : Number(r.units),
            value,
            /* margin is a cost figure, so it leaves with u.redact for anyone
               without cost.view */
            costValue: cost,
            marginPct: value && cost !== null && value !== 0
              ? Math.round(((value - cost) / value) * 1000) / 10 : null,
            /* Deliberately not reported. In the demo data every line
               carries its own invoice number, so this equals `lines` and
               would read as a real figure while being an artefact. Lines
               per invoice is a genuine counter measure and needs the real
               document number from the ERP — it is in the data request. */
            tickets: null as number | null,
            valueYesterday: y?.value === undefined || y?.value === null ? null : Number(y.value),
            /* A target is monthly; the daily share is it divided by the
               trading days in the month, which is a rule of thumb and is
               labelled as one on the page. */
            monthlyTarget: p?.monthly_target === null || p?.monthly_target === undefined
              ? null : Number(p.monthly_target),
          };
        }).sort((a, b) => (b.value ?? 0) - (a.value ?? 0));

        const totals = {
          lines: out.reduce((a, r) => a + r.lines, 0),
          value: out.every((r) => r.value === null) ? null : out.reduce((a, r) => a + (r.value ?? 0), 0),
          units: out.every((r) => r.units === null) ? null : out.reduce((a, r) => a + (r.units ?? 0), 0),
          people: out.length,
        };

        /* Somebody on the list who sold nothing today is the interesting
           row, so they are kept rather than dropped. */
        const quiet = people
          .filter((p) => p.status === "active" && !today.some((r) => r.salesman_code === p.code))
          .filter((p) => scope.codes === null || (p.location_code !== null && scope.codes.includes(p.location_code)))
          .map((p) => ({ code: p.code, name: p.name, locationCode: p.location_code }));

        /* Some ERPs post the salesman on every sale line and some only
           report it monthly. When nothing in scope carries one, the page
           would show six people who all "sold nothing" every day of their
           lives — true of the data and false about the business. Say which
           it is. */
        const named = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM movements m
            WHERE m.kind IN ('sale','return') AND m.salesman_code IS NOT NULL${scope.clause("m.location_code")}`,
          scope.params);
        const attribution = Number(named?.n ?? 0) === 0 && people.length > 0
          ? "This company's ERP does not name the salesman on a stock line, so a day cannot be split between them. "
            + "What each of them sells is known monthly — it is on their record under People."
          : null;

        return u.redact(req, {
          date, previousDate: prev, rows: out, totals, quiet, attribution,
          asOf: date, source: "erp",
        });
      },

      /** One salesman over a month: the trend behind the day. */
      "GET salesmen/one": async (req, _res, q) => {
        u.need(req, "sales.view");
        const code = u.str(q.code);
        if (!code) bad("Choose a salesman first.");
        const scope = await u.locationScope(req);

        const person = await store.one<{
          code: string; name: string; company_code: string; location_code: string | null;
          role: string; started_on: string | null; monthly_target: number | null; status: string;
        }>("SELECT code, name, company_code, location_code, role, started_on, monthly_target, status FROM employees WHERE code = ?", [code]);
        if (!person) bad("We could not find that person.", 404);
        if (scope.codes !== null && person.location_code !== null && !scope.codes.includes(person.location_code)) {
          bad("That person works somewhere you do not have access to.", 403);
        }

        const days = await store.query<{ date: string; lines: number; value: number | null }>(
          `SELECT m.date, COUNT(*) AS lines, SUM(COALESCE(m.value,0)) AS value
             FROM movements m
            WHERE m.kind IN ('sale','return') AND m.salesman_code = ?
              AND m.date >= ?${scope.clause("m.location_code")}
            GROUP BY m.date ORDER BY m.date`,
          [code, u.addDays(ctx.todayIso(), -60), ...scope.params]);

        const top = await store.query<{ part_no: string; name: string; units: number; value: number | null }>(
          `SELECT m.part_no, p.name, SUM(-m.qty) AS units, SUM(COALESCE(m.value,0)) AS value
             FROM movements m LEFT JOIN parts p ON p.part_no = m.part_no
            WHERE m.kind = 'sale' AND m.salesman_code = ?
              AND m.date >= ?${scope.clause("m.location_code")}
            GROUP BY m.part_no, p.name ORDER BY 4 DESC LIMIT 10`,
          [code, u.addDays(ctx.todayIso(), -30), ...scope.params]);

        return u.redact(req, {
          person: {
            code: person.code, name: person.name, companyCode: person.company_code,
            locationCode: person.location_code, role: person.role,
            startedOn: person.started_on, status: person.status,
            monthlyTarget: person.monthly_target === null ? null : Number(person.monthly_target),
          },
          days: days.map((d) => ({ date: d.date, lines: Number(d.lines), value: d.value === null ? null : Number(d.value) })),
          topParts: top.map((t) => ({
            partNo: t.part_no, name: t.name, units: Number(t.units),
            value: t.value === null ? null : Number(t.value),
            link: u.link("part", t.part_no, t.part_no),
          })),
        });
      },

      /** The month so far, against target. */
      "GET salesmen/month": async (req, _res, q) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const month = u.str(q.month) ?? ctx.todayIso().slice(0, 7);

        const rows = await store.query<{
          salesman_code: string | null; lines: number; value: number | null; days: number;
        }>(`SELECT m.salesman_code, COUNT(*) AS lines,
                   SUM(-COALESCE(m.value,0)) AS value,
                   COUNT(DISTINCT m.date) AS days
              FROM movements m
             WHERE m.kind = 'sale' AND m.month = ?
               AND m.salesman_code IS NOT NULL${scope.clause("m.location_code")}
             GROUP BY m.salesman_code`, [month, ...scope.params]);

        const people = await store.query<{ code: string; name: string; location_code: string | null; monthly_target: number | null }>(
          "SELECT code, name, location_code, monthly_target FROM employees WHERE is_salesman = 1 AND status <> 'left'");
        const byCode = new Map(people.map((p) => [p.code, p]));

        return u.redact(req, {
          month,
          rows: rows.map((r) => {
            const p = byCode.get(r.salesman_code ?? "");
            const value = r.value === null ? null : Number(r.value);
            const target = p?.monthly_target === null || p?.monthly_target === undefined ? null : Number(p.monthly_target);
            return {
              code: r.salesman_code,
              name: p?.name ?? "Not on the employee list",
              locationCode: p?.location_code ?? null,
              lines: Number(r.lines), days: Number(r.days), value, target,
              againstTarget: value !== null && target ? Math.round((value / target) * 1000) / 10 : null,
            };
          }).sort((a, b) => (b.value ?? 0) - (a.value ?? 0)),
        });
      },
    },
  };
};
