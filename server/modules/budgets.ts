/** §6 Budgets — budget vs actual, "on pace", suggest from data. */
import type { Ctx, ModuleDef } from "../types.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "budgets",
    routes: {
      "GET budgets/list": async (req, _res, q) => {
        u.needAny(req, ["sales.view", "budgets.edit"]);
        const dimension = u.str(q.dimension) ?? "region";
        const months = u.monthsBack(12);
        const scope = await u.locationScope(req);

        const budgets = await store.query<{ month: string; key: string; units: number | null; value: number | null }>(
          `SELECT month, key, units, value FROM budgets WHERE dimension = ? AND month >= ?`,
          [dimension, months[0]],
        );

        const actualSql = dimension === "region"
          ? `SELECT f.month AS month, l.region AS key, SUM(f.units) AS units, SUM(f.value) AS value
               FROM fact_month f JOIN locations l ON l.code = f.location_code
              WHERE f.month >= ?${scope.clause("f.location_code")} GROUP BY f.month, l.region`
          : dimension === "group"
            ? `SELECT f.month AS month, p.part_group AS key, SUM(f.units) AS units, SUM(f.value) AS value
                 FROM fact_month f JOIN parts p ON p.part_no = f.part_no
                WHERE f.month >= ?${scope.clause("f.location_code")} GROUP BY f.month, p.part_group`
            /* Scoped like the other two dimensions. Unscoped, the actuals
               beside one company's budget were the whole group's, and the row
               list named the sister companies' own counter accounts. */
            : `SELECT m.month AS month, m.customer_code AS key, SUM(-m.qty) AS units, SUM(COALESCE(m.value,0)) AS value
                 FROM movements m WHERE m.kind IN ('sale','issue') AND m.customer_code IS NOT NULL AND m.month >= ?${scope.clause("m.location_code")}
                GROUP BY m.month, m.customer_code`;
        const actuals = await store.query<{ month: string; key: string | null; units: number; value: number }>(
          actualSql, [months[0], ...scope.params],
        );

        const keys = [...new Set([...budgets.map((b) => b.key), ...actuals.map((a) => a.key ?? "Not set")])];
        const today = ctx.todayIso();
        const dayOfMonth = Number(today.slice(8, 10));
        const daysInThisMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
        const pacePct = dayOfMonth / daysInThisMonth;

        return {
          dimension,
          months,
          rows: keys.map((key) => {
            const cells = months.map((month) => {
              const b = budgets.find((x) => x.month === month && x.key === key);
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
            return {
              key,
              cells,
              onPacePct: onPace,
              onPaceReason: onPace === null ? "No budget set for this month, so there is nothing to pace against." : null,
              totalBudget: cells.reduce((a, c) => a + (c.budgetValue ?? 0), 0) || null,
              totalActual: cells.reduce((a, c) => a + (c.actualValue ?? 0), 0) || null,
            };
          }),
          total: keys.length,
          pacePct: pacePct * 100,
          asOf: await u.asOf(req, "fact_month", "movements"), source: "erp",
        };
      },

      "POST budgets": async (req) => {
        u.need(req, "budgets.edit");
        const b = (req.body ?? {}) as { month?: string; dimension?: string; key?: string; units?: number | null; value?: number | null };
        const month = u.str(b.month), dimension = u.str(b.dimension), key = u.str(b.key);
        if (!month || !dimension || !key) bad("Choose a month, what the budget is for, and which one.");
        await store.run(
          `INSERT INTO budgets (month, dimension, key, units, value, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (month, dimension, key)
           DO UPDATE SET units = excluded.units, value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
          [month, dimension, key, b.units ?? null, b.value ?? null, Date.now(), req.user.id],
        );
        return { ok: true, message: "Budget saved." };
      },

      "POST budgets/suggest": async (req) => {
        u.need(req, "budgets.edit");
        const b = (req.body ?? {}) as { dimension?: string; basis?: "demand" | "invoiced" | "reorder"; growthPct?: number; apply?: boolean; months?: number };
        const dimension = u.str(b.dimension) ?? "region";
        const basis = b.basis ?? "demand";
        const growth = 1 + Number(b.growthPct ?? 0) / 100;
        const lookback = Number(b.months ?? 6);
        const months = u.monthsBack(lookback);
        const scope = await u.locationScope(req);

        const rows = basis === "reorder"
          ? await store.query<{ key: string | null; units: number; value: number }>(
              `SELECT l.region AS key, SUM(pl.suggested_qty) AS units, 0 AS value
                 FROM plan_lines pl JOIN locations l ON l.code = pl.location_code
                WHERE 1 = 1${scope.clause("pl.location_code")} GROUP BY l.region`, scope.params)
          : await store.query<{ key: string | null; units: number; value: number }>(
              `SELECT l.region AS key, SUM(f.units) AS units, SUM(f.value) AS value
                 FROM fact_month f JOIN locations l ON l.code = f.location_code
                WHERE f.month >= ?${scope.clause("f.location_code")} GROUP BY l.region`,
              [months[0], ...scope.params]);

        const next = u.monthsBack(0).length ? null : null;
        void next;
        const d = new Date();
        const nextMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);

        const suggestions = rows.map((r) => ({
          key: r.key ?? "Not set",
          month: nextMonth,
          units: Math.round((Number(r.units) / (basis === "reorder" ? 1 : lookback)) * growth),
          value: basis === "reorder" ? null : Math.round((Number(r.value) / lookback) * growth),
        }));

        if (b.apply) {
          for (const s of suggestions) {
            await store.run(
              `INSERT INTO budgets (month, dimension, key, units, value, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (month, dimension, key)
               DO UPDATE SET units = excluded.units, value = excluded.value, updated_at = excluded.updated_at`,
              [s.month, dimension, s.key, s.units, s.value, Date.now(), req.user.id],
            );
          }
        }

        return {
          preview: !b.apply,
          rows: suggestions,
          basis,
          basisLabel: basis === "demand" ? `the average of the last ${lookback} months of demand`
            : basis === "invoiced" ? `the average of the last ${lookback} months of invoiced sales`
            : "what the reorder plan says we need",
          growthPct: Number(b.growthPct ?? 0),
          message: b.apply ? `${suggestions.length} budgets saved for ${nextMonth}.` : "This is a preview. Nothing has been saved yet.",
        };
      },
    },

    idem: ["POST budgets"],
  };
};
