/** §6 Daily sales by salesman.
 *
 *  Read straight off movements — there is no summary table to drift out of
 *  step, and the index ix_mv_salesman_date is what makes that affordable.
 *
 *  A salesman is an employee, not a user: most of the counter never signs in
 *  to anything. Attributing a sale to a login would have covered a third of
 *  the people who actually sell. */
import type { Ctx, ModuleDef } from "../types.ts";
import { kindLabel, latestSaleDay } from "../measures.ts";

/**
 * The one sentence this product says about an ERP that never names the
 * salesman on a stock line. It is written once and read from both the day's
 * sheet and one person's page: two wordings of the same fact, side by side,
 * make a reader wonder which of them is true.
 */
const NOT_NAMED_ON_A_LINE =
  "This company's ERP does not name the salesman on a stock line, so a day cannot be split between them. "
  + "What each of them sells is known monthly — it is on their record under People.";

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
        const asked = u.str(q.date);
        if (asked !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(asked) || Number.isNaN(Date.parse(`${asked}T00:00:00Z`)))) {
          bad("Give the day as YYYY-MM-DD.");
        }
        /* Left alone, the sheet opens on the last day that has sales on
           record. The calendar day has nothing posted until the ERP closes
           it, and every morning read "Nothing sold yet" beside a list of
           everybody who "sold nothing today". */
        const latestDay = await latestSaleDay(store, scope);
        const date = asked ?? latestDay ?? ctx.todayIso();
        const prev = u.addDays(date, -1);

        /* One row per salesman per shop the sale was rung up in: somebody
           who covers both of a company's shops is credited at each, not all
           of it at their home store. */
        const rows = await store.query<{
          salesman_code: string | null; location_code: string | null; date: string;
          lines: number; units: number | null; value: number | null; cost_value: number | null;
          tickets: number;
        }>(`SELECT m.salesman_code, m.location_code, m.date,
                   COUNT(*) AS lines,
                   SUM(-m.qty) AS units,
                   SUM(COALESCE(m.value,0)) AS value,
                   SUM(COALESCE(m.cost_value,0)) AS cost_value,
                   COUNT(DISTINCT m.ref) AS tickets   -- see the note below
              FROM movements m
             WHERE m.kind IN ('sale','return') AND m.date IN (?, ?)
               AND m.salesman_code IS NOT NULL${scope.clause("m.location_code")}
             GROUP BY m.salesman_code, m.location_code, m.date`, [date, prev, ...scope.params]);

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
        /* The store under each name, as "Rashidiya · Main store", so the page
           shows a place rather than a code. */
        const stores = await store.query<{ code: string; name: string; kind: string }>(
          "SELECT code, name, kind FROM locations");
        const storeName = new Map(stores.map((l) => [l.code, `${l.name} · ${kindLabel(l.kind)}`]));
        const where = (code: string | null | undefined) => (code ? storeName.get(code) ?? code : null);
        const today = rows.filter((r) => r.date === date);
        const at = (r: { salesman_code: string | null; location_code: string | null }) => `${r.salesman_code}|${r.location_code}`;
        const yesterday = new Map(rows.filter((r) => r.date === prev).map((r) => [at(r), r]));

        const out = today.map((r) => {
          const p = byPerson.get(r.salesman_code ?? "");
          const y = yesterday.get(at(r));
          const value = r.value === null ? null : Number(r.value);
          const cost = r.cost_value === null ? null : Number(r.cost_value);
          return {
            code: r.salesman_code,
            name: p?.name ?? "Not on the employee list",
            companyCode: p?.company_code ?? null,
            /* where the sale was made, and where they normally work */
            locationCode: r.location_code,
            locationName: where(r.location_code),
            homeLocationCode: p?.location_code ?? null,
            homeLocationName: where(p?.location_code),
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
        /* A target is the person's, not the shop's: shown once, on their
           home shop's row, or their first row when they sold only elsewhere. */
        const targetShown = new Set<string>();
        for (const r of [...out].sort((a, b) => Number(b.locationCode === b.homeLocationCode) - Number(a.locationCode === a.homeLocationCode))) {
          const key = String(r.code);
          if (targetShown.has(key)) r.monthlyTarget = null;
          else targetShown.add(key);
        }

        const totals = {
          lines: out.reduce((a, r) => a + r.lines, 0),
          value: out.every((r) => r.value === null) ? null : out.reduce((a, r) => a + (r.value ?? 0), 0),
          units: out.every((r) => r.units === null) ? null : out.reduce((a, r) => a + (r.units ?? 0), 0),
          people: new Set(out.map((r) => r.code)).size,
        };

        /* Somebody on the list who sold nothing today is the interesting
           row, so they are kept rather than dropped — but only on a day the
           ERP has posted. With no sales on record at all, nobody "sold
           nothing": there is simply nothing to read. */
        const dayPosted = latestDay !== null && date <= latestDay;
        const quiet = !dayPosted ? [] : people
          .filter((p) => p.status === "active" && !today.some((r) => r.salesman_code === p.code))
          .filter((p) => scope.codes === null || (p.location_code !== null && scope.codes.includes(p.location_code)))
          .map((p) => ({ code: p.code, name: p.name, locationCode: p.location_code, locationName: where(p.location_code) }));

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
          ? NOT_NAMED_ON_A_LINE
          : null;

        return u.redact(req, {
          date, previousDate: prev, rows: out, totals, quiet, attribution,
          /* the last day with sales in view, whether there are any, and
             whether the day asked for has been posted yet */
          latestDay, hasData: latestDay !== null, dayPosted,
          asOf: latestDay, source: "erp",
        });
      },

      /** One salesman, in full: who they are, what the ledger says they sold,
       *  what their own record says they sell, and the size of both.
       *
       *  The page this answers has two halves and only one of them lights up
       *  for any given company. Where the ERP names the salesman on a stock
       *  line there is a real month-by-month series. Where it does not —
       *  Al Amoudi — the only figure anybody holds is a monthly one off a
       *  period report, and drawing a line through it would be inventing the
       *  shape of six months nobody measured. Every figure here is dated by
       *  the ledger at their own counter, never by the clock. */
      "GET salesmen/one": async (req, _res, q) => {
        u.need(req, "sales.view");
        const code = u.str(q.code);
        if (!code) bad("Choose a salesman first.");
        const scope = await u.locationScope(req);
        const cs = await u.customerScope(req);
        const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
        /* Nothing to add is not the same as adding up to nothing. */
        const sum = (vals: Array<number | null>) => {
          const real = vals.filter((v): v is number => v !== null && Number.isFinite(v));
          return real.length === 0 ? null : real.reduce((a, b) => a + b, 0);
        };

        const person = await store.one<{
          code: string; name: string; company_code: string; location_code: string | null;
          role: string; started_on: string | null; monthly_target: number | null; status: string;
          company_name: string | null; location_name: string | null; location_kind: string | null;
        }>(`SELECT e.code, e.name, e.company_code, e.location_code, e.role, e.started_on,
                   e.monthly_target, e.status, c.short_name AS company_name,
                   l.name AS location_name, l.kind AS location_kind
              FROM employees e
              LEFT JOIN companies c ON c.code = e.company_code
              LEFT JOIN locations l ON l.code = e.location_code
             WHERE e.code = ?`, [code]);
        if (!person) bad("We could not find that person.", 404);
        if (scope.codes !== null && person.location_code !== null && !scope.codes.includes(person.location_code)) {
          bad("That person works somewhere you do not have access to.", 403);
        }

        /* The ledger behind this page is the one at their own counter. Dating
           the page off the whole group would tell an Al Amoudi storeman his
           figures ran to last night because a sister company reported. */
        const here = person.location_code;
        const hereClause = here === null ? "" : " AND m.location_code = ?";
        const hereParams: string[] = here === null ? [] : [here];
        const span = await store.one<{ first: string | null; last: string | null }>(
          `SELECT MIN(m.date) AS first, MAX(m.date) AS last
             FROM movements m WHERE 1 = 1${hereClause}${scope.clause("m.location_code")}`,
          [...hereParams, ...scope.params]);
        const ledgerTo = span?.last ?? null;
        const ledgerFrom = span?.first ?? null;
        /* The month the ledger stops in has not run its course. It is still
           drawn, because leaving it out would hide trade that happened, but
           it is named so nobody reads the step down as a collapse. */
        const runningMonth = ledgerTo === null ? null : ledgerTo.slice(0, 7);

        /* Does anything at all in this company name a salesman? The same
           question the day's sheet asks, asked of one counter. */
        const named = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM movements m
            WHERE m.kind IN ('sale','return') AND m.salesman_code IS NOT NULL${hereClause}${scope.clause("m.location_code")}`,
          [...hereParams, ...scope.params]);
        const namesNobody = Number(named?.n ?? 0) === 0;
        const attribution = namesNobody ? NOT_NAMED_ON_A_LINE : null;

        const months = u.monthsBack(24);
        const since = months[0];
        const halfYear = months[months.length - 6];

        /* ------------------------------------------------ month by month */
        const rows = namesNobody ? [] : await store.query<{
          month: string; value: number | null; cost_value: number | null;
          units: number | null; lines: number;
        }>(`SELECT m.month AS month,
                   SUM(COALESCE(m.value,0)) AS value,
                   SUM(COALESCE(m.cost_value,0)) AS cost_value,
                   SUM(-m.qty) AS units,
                   COUNT(*) AS lines
              FROM movements m
             WHERE m.kind IN ('sale','return') AND m.salesman_code = ?
               AND m.month >= ?${scope.clause("m.location_code")}
             GROUP BY m.month ORDER BY m.month`,
          [code, since, ...scope.params]);

        const byMonth = new Map(rows.map((r) => [r.month, r]));
        const series = months.map((month) => {
          const r = byMonth.get(month);
          const value = r ? n(r.value) : null;
          const cost = r ? n(r.cost_value) : null;
          return {
            month,
            /* A month the feed never sent is a gap, never a nought. */
            value, units: r ? n(r.units) : null, lines: r ? Number(r.lines) : null,
            costValue: cost,
            marginPct: value !== null && value !== 0 && cost !== null
              ? Math.round(((value - cost) / value) * 1000) / 10 : null,
          };
        });
        const withFigure = series.filter((s) => s.value !== null);
        const totalValue = sum(series.map((s) => s.value));
        const totalCost = sum(series.map((s) => s.costValue));

        const sold = withFigure.length === 0
          ? {
              available: false as const,
              reason: attribution
                ?? "No sale in the last two years is filed against this person at a counter you may see."
                  + (person.status === "left" ? " They are marked as having left, which is most likely why." : ""),
            }
          : {
              available: true as const,
              months: series,
              window: withFigure.length === months.length
                ? "Twenty-four months, every one of them carrying a figure."
                : `Twenty-four months. ${u.count(withFigure.length, "of them carries a figure", "of them carry a figure")}; `
                  + "the rest are gaps in the feed, not months without a sale.",
              monthsWithFigure: withFigure.length,
              firstMonth: withFigure[0].month,
              lastMonth: withFigure[withFigure.length - 1].month,
              value: totalValue,
              units: sum(series.map((s) => s.units)),
              lines: sum(series.map((s) => s.lines)),
              costValue: totalCost,
              marginPct: totalValue !== null && totalValue !== 0 && totalCost !== null
                ? Math.round(((totalValue - totalCost) / totalValue) * 1000) / 10 : null,
              /* Their own rate, over the months they actually traded — not
                 over the calendar, which would punish a new starter. */
              monthlyRate: totalValue === null ? null : Math.round((totalValue / withFigure.length) * 100) / 100,
              /* Set when the last month drawn is the one the ledger stops in. */
              partialMonth: withFigure[withFigure.length - 1].month === runningMonth ? runningMonth : null,
            };

        /* ------------------------------------------------ against target
           Against the last month the feed ran all the way through. The month
           the ledger stops in is part-run, and a half month set beside a
           whole target reads as a collapse that never happened. */
        const target = person.monthly_target === null ? null : Number(person.monthly_target);
        const whole = withFigure.filter((s) => s.month !== runningMonth);
        const lastWhole = whole.length === 0 ? null : whole[whole.length - 1];
        const against = {
          monthly: target,
          month: lastWhole?.month ?? null,
          achieved: lastWhole?.value ?? null,
          pct: target && lastWhole?.value != null && target !== 0
            ? Math.round((lastWhole.value / target) * 1000) / 10 : null,
          reason: target === null
            ? "Nobody has set this person a monthly figure, so there is nothing to measure against."
            : namesNobody
              ? "The figure on their record is what they sell in a month, and no stock line names them, "
                + "so there is no second figure to set beside it."
              : lastWhole === null
                ? "No month in the feed has run all the way through for this person yet, and a part month "
                  + "set beside a whole target reads as a collapse that never happened."
                : null,
        };

        /* ------------------------------------------------- who buys from them */
        const custRows = namesNobody ? [] : await store.query<{
          code: string; name: string; value: number | null; units: number | null; lines: number;
        }>(`SELECT m.customer_code AS code, c.name AS name,
                   SUM(COALESCE(m.value,0)) AS value, SUM(-m.qty) AS units, COUNT(*) AS lines
              FROM movements m JOIN customers c ON c.code = m.customer_code
             WHERE m.kind IN ('sale','return') AND m.salesman_code = ?
               AND m.month >= ? AND m.customer_code IS NOT NULL${scope.clause("m.location_code")}${cs.clause("m.customer_code")}
             GROUP BY m.customer_code, c.name ORDER BY 3 DESC LIMIT 12`,
          [code, halfYear, ...scope.params, ...cs.params]);

        const customers = custRows.length > 0
          ? {
              available: true as const, reason: null,
              rows: custRows.map((r) => ({
                code: r.code, name: r.name, value: n(r.value), units: n(r.units),
                lines: Number(r.lines), link: u.link("customer", r.code, r.name),
              })),
            }
          : {
              available: false as const,
              reason: attribution
                ?? "No sale in the last six months is filed against this person with a named account on it. "
                  + "Counter trade is often rung up without one.",
            };

        /* ------------------------------------- what they sell most of */
        const groupRows = namesNobody ? [] : await store.query<{
          part_group: string; value: number | null; units: number | null; lines: number;
        }>(`SELECT p.part_group AS part_group,
                   SUM(COALESCE(m.value,0)) AS value, SUM(-m.qty) AS units, COUNT(*) AS lines
              FROM movements m JOIN parts p ON p.part_no = m.part_no
             WHERE m.kind IN ('sale','return') AND m.salesman_code = ?
               AND m.month >= ?${scope.clause("m.location_code")}
             GROUP BY p.part_group ORDER BY 2 DESC LIMIT 10`,
          [code, halfYear, ...scope.params]);

        const groups = {
          rows: groupRows.map((r) => ({
            group: r.part_group, value: n(r.value), units: n(r.units), lines: Number(r.lines),
          })),
          reason: groupRows.length === 0
            ? attribution ?? "Nothing they sold in the last six months reaches a part group."
            : null,
        };

        const top = namesNobody ? [] : await store.query<{
          part_no: string; name: string | null; units: number | null; value: number | null;
        }>(`SELECT m.part_no, p.name, SUM(-m.qty) AS units, SUM(COALESCE(m.value,0)) AS value
              FROM movements m LEFT JOIN parts p ON p.part_no = m.part_no
             WHERE m.kind = 'sale' AND m.salesman_code = ?
               AND m.month >= ?${scope.clause("m.location_code")}
             GROUP BY m.part_no, p.name ORDER BY 4 DESC LIMIT 10`,
          [code, halfYear, ...scope.params]);

        /* ---------------------------------------- the size of the counter
           Not a league table: no rank, no names, no ordering. The middle of
           the register is here to give one man's figure a size, because a
           number on its own tells a storeman nothing. */
        const register = await store.query<{ code: string; monthly_target: number | null }>(
          `SELECT code, monthly_target FROM employees
            WHERE is_salesman = 1 AND status <> 'left' AND company_code = ?`,
          [person.company_code]);
        const mates = new Set(register.map((r) => r.code));

        let basis: "ledger" | "record" = "record";
        let rates = new Map<string, number>();
        if (!namesNobody) {
          const theirs = await store.query<{ code: string; value: number | null; months: number }>(
            `SELECT m.salesman_code AS code, SUM(COALESCE(m.value,0)) AS value,
                    COUNT(DISTINCT m.month) AS months
               FROM movements m
              WHERE m.kind IN ('sale','return') AND m.salesman_code IS NOT NULL
                AND m.month >= ?${scope.clause("m.location_code")}
              GROUP BY m.salesman_code`, [since, ...scope.params]);
          for (const r of theirs) {
            if (!mates.has(r.code) || Number(r.months) === 0) continue;
            rates.set(r.code, Number(r.value ?? 0) / Number(r.months));
          }
          if (rates.size > 0) basis = "ledger";
        }
        if (basis === "record") {
          rates = new Map(register
            .filter((r) => r.monthly_target !== null)
            .map((r) => [r.code, Number(r.monthly_target)]));
        }
        const ranked = [...rates.values()].sort((a, b) => a - b);
        const middle = ranked.length === 0
          ? null
          : ranked.length % 2 === 1
            ? ranked[(ranked.length - 1) / 2]
            : (ranked[ranked.length / 2 - 1] + ranked[ranked.length / 2]) / 2;

        return u.redact(req, {
          person: {
            code: person.code, name: person.name,
            companyCode: person.company_code, companyName: person.company_name,
            locationCode: person.location_code, locationName: person.location_name,
            locationKind: person.location_kind,
            role: person.role, startedOn: person.started_on, status: person.status,
            monthlyTarget: target,
          },
          /* Where a man works two counters the register keeps him once, at
             the busier one, carrying both shops' figures — splitting him
             would put the same man on the payroll twice. The page must not
             read that as "he only stands here". */
          locationNote: namesNobody && person.location_name
            ? "Where a man sells through both the shop and the branch, the register keeps him once, at "
              + "whichever counter he sells more through, carrying both shops' figures — splitting him "
              + "would put the same man on the payroll twice. So the counter named here is where his "
              + "trade lands, not proof that it is the only one he stands at."
            : null,
          attribution,
          sold,
          target: against,
          customers,
          groups,
          topParts: top.map((t) => ({
            partNo: t.part_no, name: t.name ?? t.part_no, units: n(t.units), value: n(t.value),
            link: u.link("part", t.part_no, t.part_no),
          })),
          topPartsReason: top.length === 0
            ? attribution ?? "Nothing is filed against this person in the last six months."
            : null,
          register: {
            basis,
            counted: rates.size,
            middle: middle === null ? null : Math.round(middle * 100) / 100,
            theirs: basis === "ledger"
              ? (rates.has(code) ? Math.round(rates.get(code)! * 100) / 100 : null)
              : target,
            reason: rates.size === 0
              ? "Nobody else on this register carries a figure to set beside his."
              : null,
            note: basis === "ledger"
              ? "A monthly rate, worked out over the months each of them actually traded, so a new starter is "
                + "not measured against two years they were not here for."
              : "What each of them sells in a month, as their record holds it.",
            /* Both of these are read out on a page headed by one person's own
               name, and the register is not all men — Mariam Sharma stands at
               the Road Stars counter. A sentence about fairness that calls the
               reader's colleague "a man" is the one sentence on the page that
               must not be careless. */
            fairness: "What somebody writes follows the counter they stand at as much as the person "
              + "themselves — the territory, the shift, and which trade walks through the door. This is "
              + "here to give their own figure a size, not to put the register in order.",
          },
          ledger: { from: ledgerFrom, to: ledgerTo },
          asOf: ledgerTo,
          source: "erp",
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
                   SUM(COALESCE(m.value,0)) AS value,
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
