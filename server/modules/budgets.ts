/** §6 Budgets — budget vs actual, "on pace", suggest from data.
 *
 * A budget is only ever compared with actuals that cover the same ground.
 * Every company in the group sits in the same region, so a region budget is
 * the whole group's: set beside one company's sales it made Al Amoudi look
 * like it was running at a few percent of budget. Each budget row therefore
 * knows which locations it spans, and when the reader cannot see all of them
 * the budget is withheld with the reason, never compared with a part of it.
 */
import type { Ctx, ModuleDef } from "../types.ts";
import * as V from "../validate.ts";

const DIMENSIONS = ["company", "region", "group", "customer"] as const;
type Dimension = (typeof DIMENSIONS)[number];

const DIMENSION_WORD: Record<Dimension, string> = {
  company: "company", region: "region", group: "part group", customer: "customer",
};

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const dimensionOf = (v: unknown): Dimension => {
    const s = u.str(v) ?? "company";
    if (!(DIMENSIONS as readonly string[]).includes(s)) bad("Budgets can be set by company, region, part group or customer.");
    return s as Dimension;
  };

  /** The SQL that sums actuals by this dimension, scoped to the reader. */
  function actualSql(dimension: Dimension, clause: (col: string) => string): string {
    switch (dimension) {
      case "company":
        return `SELECT f.month AS month, l.company_code AS key, SUM(f.units) AS units, SUM(f.value) AS value
                  FROM fact_month f JOIN locations l ON l.code = f.location_code
                 WHERE f.month >= ?${clause("f.location_code")} GROUP BY f.month, l.company_code`;
      case "region":
        return `SELECT f.month AS month, l.region AS key, SUM(f.units) AS units, SUM(f.value) AS value
                  FROM fact_month f JOIN locations l ON l.code = f.location_code
                 WHERE f.month >= ?${clause("f.location_code")} GROUP BY f.month, l.region`;
      case "group":
        return `SELECT f.month AS month, p.part_group AS key, SUM(f.units) AS units, SUM(f.value) AS value
                  FROM fact_month f JOIN parts p ON p.part_no = f.part_no
                 WHERE f.month >= ?${clause("f.location_code")} GROUP BY f.month, p.part_group`;
      case "customer":
        /* Scoped like the others. Unscoped, the actuals beside one company's
           budget were the whole group's, and the row list named the sister
           companies' own counter accounts. */
        return `SELECT m.month AS month, m.customer_code AS key, SUM(-m.qty) AS units, SUM(COALESCE(m.value,0)) AS value
                  FROM movements m WHERE m.kind IN ('sale','issue') AND m.customer_code IS NOT NULL
                   AND m.month >= ?${clause("m.location_code")}
                 GROUP BY m.month, m.customer_code`;
    }
  }

  /**
   * Whether a budget for `key` can be read against this reader's actuals: it
   * can when they see every location the budget covers. A company budget
   * covers that company's locations, a region budget the region's; a part
   * group or customer budget is set for the whole group.
   */
  async function coverage(req: Parameters<typeof u.need>[0], dimension: Dimension) {
    const scope = await u.locationScope(req);
    const all = await store.query<{ code: string; company_code: string | null; region: string | null }>(
      "SELECT code, company_code, region FROM locations");
    const names = new Map((await store.query<{ code: string; short_name: string | null; name: string }>(
      "SELECT code, short_name, name FROM companies")).map((c) => [c.code, c.short_name ?? c.name]));
    const seen = scope.codes === null ? null : new Set(scope.codes);
    const visibleCompanies = new Set(all.filter((l) => seen === null || seen.has(l.code))
      .map((l) => l.company_code).filter((c): c is string => !!c));

    const covers = (key: string): { ok: boolean; reason: string | null } => {
      if (seen === null) return { ok: true, reason: null };
      const span = dimension === "company" ? all.filter((l) => l.company_code === key)
        : dimension === "region" ? all.filter((l) => l.region === key)
        : all;
      const missing = span.filter((l) => !seen.has(l.code));
      if (missing.length === 0) return { ok: true, reason: null };
      const others = [...new Set(missing.map((l) => l.company_code).filter((c): c is string => !!c))]
        .map((c) => names.get(c) ?? c);
      return {
        ok: false,
        reason: `This ${DIMENSION_WORD[dimension]} budget covers ${span.length} locations and you see`
          + ` ${span.length - missing.length} of them${others.length ? ` — it includes ${others.join(", ")}` : ""}.`
          + ` Set beside your own sales it would read as a shortfall that is not there, so it is not compared.`
          + (dimension !== "company" ? " Budget by company to see your own." : ""),
      };
    };

    /* Which keys this reader may see a row for at all. */
    const visible = (key: string): boolean =>
      dimension !== "company" || seen === null || visibleCompanies.has(key);

    const label = (key: string) => dimension === "company" ? names.get(key) ?? key : key;
    return { scope, covers, visible, label };
  }

  return {
    action: "budgets",
    routes: {
      "GET budgets/list": async (req, _res, q) => {
        u.needAny(req, ["sales.view", "budgets.edit"]);
        const dimension = dimensionOf(q.dimension);
        const months = u.monthsBack(12);
        const { scope, covers, visible, label } = await coverage(req, dimension);
        const customers = dimension === "customer" ? await u.customerScope(req) : null;
        const customerOk = (k: string) => customers === null || customers.codes === null || customers.codes.includes(k);

        const budgets = await store.query<{ month: string; key: string; units: number | null; value: number | null }>(
          `SELECT month, key, units, value FROM budgets WHERE dimension = ? AND month >= ?`,
          [dimension, months[0]],
        );
        const actuals = await store.query<{ month: string; key: string | null; units: number; value: number }>(
          actualSql(dimension, scope.clause), [months[0], ...scope.params],
        );

        const keys = [...new Set([...budgets.map((b) => b.key), ...actuals.map((a) => a.key ?? "Not set")])]
          .filter((k) => visible(k) && customerOk(k));

        /* The month is as far through as the figures are, not as the clock
           is. A feed that has reached the 9th is paced against the 9th; a
           feed that stopped last month cannot be paced at all. */
        const asOf = await u.asOf(req, "fact_month", "movements");
        const today = ctx.todayIso();
        const thisMonth = months[months.length - 1];
        const daysInThisMonth = new Date(Date.UTC(Number(thisMonth.slice(0, 4)), Number(thisMonth.slice(5, 7)), 0)).getUTCDate();
        const throughDay = asOf && asOf.slice(0, 7) === thisMonth ? Number(asOf.slice(8, 10))
          : asOf && asOf.slice(0, 7) < thisMonth ? 0
          : Number(today.slice(8, 10));
        const pacePct = throughDay / daysInThisMonth;
        const staleReason = throughDay === 0
          ? `Nothing has been recorded for ${thisMonth} yet: the figures stop on ${asOf}. Pace returns when the feed does.`
          : null;

        return {
          dimension,
          months,
          rows: keys.map((key) => {
            const cover = covers(key);
            const cells = months.map((month) => {
              const b = cover.ok ? budgets.find((x) => x.month === month && x.key === key) : undefined;
              const a = actuals.find((x) => x.month === month && (x.key ?? "Not set") === key);
              return {
                month,
                budgetUnits: b?.units === null || b?.units === undefined ? null : Number(b.units),
                budgetValue: b?.value === null || b?.value === undefined ? null : Number(b.value),
                actualUnits: a ? Number(a.units) : null,
                actualValue: a ? Number(a.value) : null,
              };
            });
            const current = cells[cells.length - 1];
            const onPace = current.budgetValue && current.actualValue !== null && pacePct > 0
              ? (current.actualValue / (current.budgetValue * pacePct)) * 100
              : null;
            /* Totals are like for like: only months that carry both a budget
               and an actual, or a month the feed never sent reads as a miss. */
            const both = cells.filter((c) => c.budgetValue !== null && c.actualValue !== null);
            return {
              key,
              label: label(key),
              cells,
              budgetReason: cover.reason,
              onPacePct: onPace,
              onPaceReason: onPace !== null ? null
                : !cover.ok ? cover.reason
                : !current.budgetValue ? "No budget is set for this month, so there is nothing to pace against."
                : staleReason ?? "Nothing has been sold against this budget this month yet.",
              comparedMonths: both.length,
              totalBudget: both.length ? both.reduce((a, c) => a + (c.budgetValue ?? 0), 0) : null,
              totalActual: both.length ? both.reduce((a, c) => a + (c.actualValue ?? 0), 0) : null,
            };
          }),
          total: keys.length,
          pacePct: pacePct * 100,
          paceReason: staleReason,
          asOf, source: "erp",
        };
      },

      "POST budgets": async (req) => {
        u.need(req, "budgets.edit");
        const b = V.obj(req.body ?? {}, "The budget");
        if (!b.month || !b.dimension || !b.key) bad("Choose a month, what the budget is for, and which one.");
        const month = V.month(b.month, "The month");
        const key = V.str(b.key, "Which one", { max: 120 });
        const dimension = dimensionOf(V.str(b.dimension, "What the budget is for", { max: 20 }));
        /* A budget is a count or an amount: a number, not negative. An object
           here was a 500, and NaN was stored and shown as a budget. */
        const units = V.optNum(b.units, "Units", { min: 0, max: 1e12 });
        const value = V.optNum(b.value, "Value", { min: 0, max: 1e12 });
        if (units === null && value === null) bad("Enter the units, the value, or both.");
        const { covers } = await coverage(req, dimension);
        const cover = covers(key);
        if (!cover.ok) bad(`You can only set a budget for ground you can see. ${cover.reason}`, 403);
        await store.run(
          `INSERT INTO budgets (month, dimension, key, units, value, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (month, dimension, key)
           DO UPDATE SET units = excluded.units, value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
          [month, dimension, key, units, value, Date.now(), req.user.id],
        );
        return { ok: true, message: "Budget saved." };
      },

      "POST budgets/suggest": async (req) => {
        u.need(req, "budgets.edit");
        const b = (req.body ?? {}) as { dimension?: string; basis?: "demand" | "invoiced" | "reorder"; growthPct?: number; apply?: boolean; months?: number };
        const dimension = dimensionOf(b.dimension);
        const basis = b.basis ?? "demand";
        const growth = 1 + (V.optNum(b.growthPct, "Growth", { min: -100, max: 1_000 }) ?? 0) / 100;
        const lookback = V.optNum(b.months, "Months to look back", { min: 1, max: 24, int: true }) ?? 6;
        /* Whole months only: the month in progress would pull the average down. */
        const months = u.monthsBack(lookback + 1).slice(0, lookback);
        const { scope, covers, visible, label } = await coverage(req, dimension);

        /* Grouped by the dimension the budget is for. It used to group by
           region whatever was asked, and save region figures under it. */
        const keyCol = dimension === "company" ? "l.company_code" : dimension === "region" ? "l.region"
          : dimension === "group" ? "p.part_group" : null;
        let rows: Array<{ key: string | null; units: number; value: number | null }>;
        if (basis === "reorder") {
          if (keyCol === null) bad("The reorder plan is not kept by customer, so it cannot suggest a customer budget.");
          rows = await store.query(
            `SELECT ${keyCol} AS key, SUM(pl.suggested_qty) AS units, NULL AS value
               FROM plan_lines pl JOIN locations l ON l.code = pl.location_code JOIN parts p ON p.part_no = pl.part_no
              WHERE 1 = 1${scope.clause("pl.location_code")} GROUP BY ${keyCol}`, scope.params);
        } else {
          const sums = await store.query<{ month: string; key: string | null; units: number; value: number }>(
            actualSql(dimension, scope.clause), [months[0], ...scope.params]);
          const by = new Map<string, { units: number; value: number }>();
          for (const r of sums) {
            if (!months.includes(r.month)) continue;
            const k = r.key ?? "Not set";
            const acc = by.get(k) ?? { units: 0, value: 0 };
            acc.units += Number(r.units); acc.value += Number(r.value);
            by.set(k, acc);
          }
          rows = [...by].map(([key, v]) => ({ key, units: v.units / lookback, value: v.value / lookback }));
        }

        const today = ctx.todayIso();
        const nextMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1)).toISOString().slice(0, 7);

        const suggestions = rows
          .filter((r) => visible(r.key ?? "Not set"))
          .map((r) => {
            const key = r.key ?? "Not set";
            const cover = covers(key);
            return {
              key, label: label(key), month: nextMonth,
              units: Math.round(Number(r.units) * growth),
              value: r.value === null ? null : Math.round(Number(r.value) * growth),
              /* A suggestion built from part of what a budget covers would
                 overwrite the whole budget with a part of it. */
              canSave: cover.ok, reason: cover.reason,
            };
          });

        let saved = 0;
        if (b.apply) {
          for (const s of suggestions) {
            if (!s.canSave) continue;
            await store.run(
              `INSERT INTO budgets (month, dimension, key, units, value, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (month, dimension, key)
               DO UPDATE SET units = excluded.units, value = excluded.value, updated_at = excluded.updated_at`,
              [s.month, dimension, s.key, s.units, s.value, Date.now(), req.user.id],
            );
            saved++;
          }
        }
        const skipped = suggestions.length - suggestions.filter((s) => s.canSave).length;

        return {
          preview: !b.apply,
          rows: suggestions,
          basis,
          basisLabel: basis === "reorder" ? "what the reorder plan says we need"
            : `the average of the last ${lookback} whole months of ${basis === "invoiced" ? "invoiced sales" : "demand"}`,
          growthPct: Number(b.growthPct ?? 0),
          message: (b.apply ? `${saved} budgets saved for ${nextMonth}.` : "This is a preview. Nothing has been saved yet.")
            + (skipped ? ` ${skipped} cover ground you only see part of, so ${b.apply ? "they were left alone" : "they will not be saved"}.` : ""),
        };
      },
    },

    idem: ["POST budgets"],
  };
};
