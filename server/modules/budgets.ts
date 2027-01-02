/** §6 Budgets — budget vs actual, "on pace", suggest from data, and running costs.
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
import { GROUP_CODE } from "../util.ts";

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

  /** The month, or every month from it through a later one. */
  function monthRange(from: string, through: unknown): string[] {
    const to = through === undefined || through === null || through === "" ? from : V.month(through, "The last month");
    if (to < from) bad("The last month is before the first.");
    const out = [from];
    while (out[out.length - 1] < to) {
      const [y, m] = out[out.length - 1].split("-").map(Number);
      out.push(m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`);
      if (out.length > 24) bad("Two years at a time is the most.");
    }
    return out;
  }

  /** Whether this person may keep this budget: all the ground it covers, and the customer if it is for one. */
  async function mayKeep(req: Parameters<typeof u.need>[0], dimension: Dimension) {
    const { covers, label } = await coverage(req, dimension);
    const mine = dimension === "customer" ? (await u.customerScope(req)).codes : null;
    const ok = (key: string) => covers(key).ok && (mine === null || mine.includes(key));
    return { ok, covers, label };
  }

  /** Everything a budget of this kind can be for. */
  async function keysFor(dimension: Dimension): Promise<string[]> {
    const sql = {
      company: "SELECT DISTINCT company_code AS k FROM locations WHERE company_code IS NOT NULL ORDER BY 1",
      region: "SELECT DISTINCT region AS k FROM locations WHERE region IS NOT NULL AND region <> '' ORDER BY 1",
      group: "SELECT DISTINCT part_group AS k FROM parts WHERE part_group IS NOT NULL AND part_group <> '' ORDER BY 1",
      customer: "SELECT code AS k FROM customers ORDER BY 1",
    }[dimension];
    return (await store.query<{ k: string }>(sql)).map((r) => r.k);
  }

  const costKinds = async () => [...new Set(String((await store.settings())["budgets.costKinds"] ?? "").split(",").map((x) => x.trim()).filter(Boolean))];

  /** The companies whose running costs this person may keep; the group's own shared costs need the whole group. */
  async function costCompanies(req: Parameters<typeof u.need>[0]) {
    const mine = await u.wholeCompanies(req);
    const shown = u.str(req.query?.company);
    return (await store.query<{ code: string; name: string; kind: string }>("SELECT code, COALESCE(short_name, name) AS name, kind FROM companies WHERE active = 1 ORDER BY sort_order, code"))
      .filter((c) => (mine === null || mine.includes(c.code)) && (!shown || shown === GROUP_CODE || c.code === shown))
      .map((c) => ({ code: c.code, name: c.kind === "group" ? `${c.name}: shared costs` : c.name }));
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
              /* set already for the months to come */
              ahead: cover.ok ? budgets.filter((x) => x.key === key && x.month > thisMonth)
                .map((x) => ({ month: x.month, units: x.units === null ? null : Number(x.units), value: x.value === null ? null : Number(x.value) })) : [],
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

      /** What a budget can be set for, whether or not anything has sold yet. */
      "GET budgets/choices": async (req, _res, q) => {
        u.need(req, "budgets.edit");
        const dimension = dimensionOf(q.dimension);
        const { ok, label } = await mayKeep(req, dimension);
        const named = dimension === "customer"
          ? new Map((await store.query<{ code: string; name: string }>("SELECT code, name FROM customers")).map((c) => [c.code, c.name])) : null;
        const rows = (await keysFor(dimension)).filter(ok).map((k) => ({ key: k, label: named?.get(k) || label(k) }))
          .sort((a, b) => a.label.localeCompare(b.label));
        return { dimension, rows, total: rows.length };
      },

      /** Every month one budget is set for, for the form that changes it. */
      "GET budgets/held": async (req, _res, q) => {
        u.need(req, "budgets.edit");
        const dimension = dimensionOf(q.dimension);
        const key = V.str(q.key, "Which one", { max: 120 });
        const rows = !(await mayKeep(req, dimension)).ok(key) ? [] : (await store.query<{ month: string; units: number | null; value: number | null }>(
          "SELECT month, units, value FROM budgets WHERE dimension = ? AND key = ? ORDER BY month", [dimension, key]))
          .map((r) => ({ month: r.month, units: r.units === null ? null : Number(r.units), value: r.value === null ? null : Number(r.value) }));
        return { dimension, key, rows, total: rows.length };
      },

      /** One budget, for a month or the same one for each month through another. Empty figures clear it. */
      "POST budgets": async (req) => {
        u.need(req, "budgets.edit");
        const b = V.obj(req.body ?? {}, "The budget");
        if (!b.month || !b.dimension || !b.key) bad("Choose a month, what the budget is for, and which one.");
        const months = monthRange(V.month(b.month, "The month"), b.through);
        const key = V.str(b.key, "Which one", { max: 120 });
        const dimension = dimensionOf(V.str(b.dimension, "What the budget is for", { max: 20 }));
        /* A budget is a count or an amount: a number, not negative. An object
           here was a 500, and NaN was stored and shown as a budget. */
        const units = V.optNum(b.units, "Units", { min: 0, max: 1e12 });
        const value = V.optNum(b.value, "Value", { min: 0, max: 1e12 });
        const clear = units === null && value === null;
        if (clear && !V.bool(b.clear)) bad("Enter the units, the value, or both.");
        const { ok, covers } = await mayKeep(req, dimension);
        if (!ok(key)) bad(`You can only set a budget for ground you can see. ${covers(key).reason ?? ""}`.trim(), 403);
        if (!(await keysFor(dimension)).includes(key)) bad(`We have no ${DIMENSION_WORD[dimension]} called ${key}.`);
        await store.tx(async (t) => {
          for (const month of months) {
            if (clear) { await t.run("DELETE FROM budgets WHERE month = ? AND dimension = ? AND key = ?", [month, dimension, key]); continue; }
            await t.run(
              `INSERT INTO budgets (month, dimension, key, units, value, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (month, dimension, key)
               DO UPDATE SET units = excluded.units, value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
              [month, dimension, key, units, value, Date.now(), req.user.id]);
          }
        });
        return { ok: true, message: `Budget ${clear ? "cleared" : "saved"}${months.length > 1 ? ` for ${months.length} months` : ""}.` };
      },

      /** Running costs for one month: planned and spent, by kind. Only for the
       *  people who set budgets, because salaries are in it. */
      "GET budgets/costs": async (req, _res, q) => {
        u.need(req, "budgets.edit");
        const month = q.month ? V.month(q.month, "The month") : ctx.todayIso().slice(0, 7);
        const companies = await costCompanies(req);
        /* ?company= is the top bar's, and narrows the list; ?of= is the one picked on the page */
        /* one picked before the top bar changed is no longer on the list, and is let go */
        const company = companies.find((c) => c.code === u.str(q.of))?.code ?? (companies.length === 1 ? companies[0].code : null);
        const codes = company ? [company] : companies.map((c) => c.code);
        const held = codes.length === 0 ? [] : await store.query<{ month: string; company_code: string; kind: string; budget: number | null; spent: number | null; note: string | null }>(
          `SELECT month, company_code, kind, budget, spent, note FROM running_costs
            WHERE month >= ? AND month <= ? AND company_code IN (${codes.map(() => "?").join(",")})`,
          [`${month.slice(0, 4)}-01`, month, ...codes]);
        const sum = (rows: Array<number | null>) => {
          const known = rows.filter((v): v is number => v !== null).map(Number);
          return known.length ? known.reduce((a, v) => a + v, 0) : null;
        };
        const kinds = await costKinds();
        const rows = [...new Set([...kinds, ...held.map((h) => h.kind)])].map((kind) => {
          const mine = held.filter((h) => h.kind === kind);
          const now = mine.filter((h) => h.month === month);
          /* like for like: a company or month with only one of the two would read as a saving or an overspend */
          const both = mine.filter((h) => h.budget !== null && h.spent !== null);
          const nowBoth = both.filter((h) => h.month === month);
          return {
            kind, budget: sum(now.map((h) => h.budget)), spent: sum(now.map((h) => h.spent)),
            note: company ? now[0]?.note ?? null : null,
            monthBudget: sum(nowBoth.map((h) => h.budget)), monthSpent: sum(nowBoth.map((h) => h.spent)),
            yearBudget: sum(both.map((h) => h.budget)), yearSpent: sum(both.map((h) => h.spent)),
            /* counted company by company, or one's saving would hide another's overspend */
            over: nowBoth.filter((h) => Number(h.spent) > Number(h.budget)).length,
          };
        });
        return {
          month, company, companies, rows, total: rows.length,
          budget: sum(rows.map((r) => r.budget)), spent: sum(rows.map((r) => r.spent)),
          over: rows.reduce((n, r) => n + r.over, 0), compared: rows.some((r) => r.monthBudget !== null),
        };
      },

      /** One running cost. The budget can be repeated through a later month; what was spent belongs to its own month only. */
      "POST budgets/costs": async (req) => {
        u.need(req, "budgets.edit");
        const b = V.obj(req.body ?? {}, "The cost");
        const months = monthRange(V.month(b.month, "The month"), b.through);
        const company = V.str(b.company, "The company", { max: 20 });
        if (!(await costCompanies(req)).some((c) => c.code === company)) bad("We could not find that company.", 404);
        const kind = V.str(b.kind, "The kind of cost", { max: 80 });
        if (!(await costKinds()).includes(kind)
          && !(await store.one("SELECT 1 AS x FROM running_costs WHERE company_code = ? AND kind = ? LIMIT 1", [company, kind]))) {
          bad("That kind of cost is not in Settings → Reorder and budget.");
        }
        const budget = V.optNum(b.budget, "The budget", { min: 0, max: 1e12 });
        const spent = V.optNum(b.spent, "What was spent", { min: 0, max: 1e12 });
        const note = u.str(b.note)?.slice(0, 300) ?? null;
        await store.tx(async (t) => {
          for (const [i, month] of months.entries()) {
            await t.run(
              `INSERT INTO running_costs (month, company_code, kind, budget, spent, note, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (company_code, month, kind)
               DO UPDATE SET budget = excluded.budget, updated_at = excluded.updated_at, updated_by = excluded.updated_by
                 ${i === 0 ? ", spent = excluded.spent, note = excluded.note" : ""}`,
              [month, company, kind, budget, i === 0 ? spent : null, i === 0 ? note : null, Date.now(), req.user.id]);
          }
          await t.run("DELETE FROM running_costs WHERE company_code = ? AND kind = ? AND budget IS NULL AND spent IS NULL AND note IS NULL", [company, kind]);
        });
        return { ok: true, message: `${kind} saved${months.length > 1 ? `, with the same budget for ${months.length} months` : ""}.` };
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

        const mine = dimension === "customer" ? (await u.customerScope(req)).codes : null;
        const today = ctx.todayIso();
        const nextMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1)).toISOString().slice(0, 7);

        const suggestions = rows
          .filter((r) => visible(r.key ?? "Not set") && (mine === null || mine.includes(r.key ?? "")))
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

        const set = new Set((await store.query<{ key: string }>("SELECT key FROM budgets WHERE dimension = ? AND month = ?", [dimension, nextMonth])).map((r) => r.key));
        const replaced = suggestions.filter((s) => s.canSave && set.has(s.key)).length;

        let saved = 0;
        if (b.apply) {
          for (const s of suggestions) {
            if (!s.canSave) continue;
            await store.run(
              `INSERT INTO budgets (month, dimension, key, units, value, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (month, dimension, key)
               DO UPDATE SET units = excluded.units, value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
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
            + (replaced ? ` ${replaced} ${b.apply ? "replaced" : "will replace"} a budget that was already set.` : "")
            + (skipped ? ` ${skipped} cover ground you only see part of, so ${b.apply ? "they were left alone" : "they will not be saved"}.` : ""),
        };
      },
    },

    idem: ["POST budgets", "POST budgets/costs"],
  };
};
