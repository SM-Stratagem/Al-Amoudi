/**
 * §7 KPIs, measured.
 *
 * Until this existed nothing in the running product ever worked a KPI out:
 * the seeder wrote random numbers into `kpi_snapshots` and every KPI card
 * read them back, before and after Al Amoudi's real data was loaded.
 *
 * Each KPI is read here as the person it belongs to, through the same scoped
 * routes the pages use — so a KPI carries exactly the company limit, the cost
 * redaction and the stale-feed handling its page does, and cannot drift from
 * it. A figure that cannot be worked out comes back null with the reason.
 *
 * A reading is dated by the day its figures describe, not the day it was
 * taken. Al Amoudi's feed stops on 31 October, so its readings are dated
 * then, and re-measuring in December adds no new points to the history.
 */
import type { Ctx, LocationScope, SessionUser } from "./types.ts";

export interface Reading {
  value: number | null;
  reason: string | null;
  /** the day (YYYY-MM-DD) the figure describes */
  asOf: string | null;
  /** where it was read from, so a measured figure is never mistaken for a typed one */
  source: string;
  /** earlier points that can be read back off data already held */
  history?: Array<{ date: string; value: number | null }>;
}

type Body = Record<string, unknown>;

const num = (v: unknown): number | null =>
  v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);

const lastDay = (month: string) =>
  `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`;

const prevMonth = (month: string) => {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 2, 1));
  return d.toISOString().slice(0, 7);
};

/** The last month the figures cover from its first day to its last. */
function lastWholeMonth(asOf: string): string {
  const m = asOf.slice(0, 7);
  return asOf === lastDay(m) ? m : prevMonth(m);
}

export async function measureKpi(ctx: Ctx, user: SessionUser, key: string): Promise<Reading> {
  const { handle } = await import("./gateway.ts");

  /** One read as this person. A refusal is a reason, not an error. */
  async function read(path: string, query: Record<string, string> = {}): Promise<{ body: Body | null; reason: string | null }> {
    const r = await handle({ method: "GET", path, query, body: undefined, user, headers: {} });
    if (r.status === 403) return { body: null, reason: "Your role cannot see the figures this KPI is worked out from." };
    if (r.status !== 200) {
      const msg = (r.body as { error?: string } | null)?.error;
      return { body: null, reason: msg ?? `The figures this KPI is worked out from could not be read (${r.status}).` };
    }
    return { body: r.body as Body, reason: null };
  }

  const req = { method: "GET", path: "kpi/measure", query: {}, body: undefined, user, headers: {} };
  const canCost = user.permissions.includes("cost.view");
  const noCost: Reading = {
    value: null, asOf: null, source: "computed",
    reason: "This KPI is a cost figure, and your role does not see costs.",
  };

  /** The reader's scope and the date their sales figures run to. */
  async function salesFrame(): Promise<{ scope: LocationScope; asOf: string | null }> {
    const scope = await ctx.u.locationScope(req);
    const asOf = await ctx.u.asOf(req, "fact_month", "movements");
    return { scope, asOf };
  }

  /** A monthly money series over the last 12 whole months the feed covers. */
  async function monthly(sqlFor: (scope: LocationScope) => string, label: string): Promise<Reading> {
    if (!canCost) return noCost;
    const { scope, asOf } = await salesFrame();
    if (!asOf) return { value: null, asOf: null, source: "erp", reason: "No sales have been recorded yet." };
    const upTo = lastWholeMonth(asOf);
    const rows = await ctx.store.query<{ month: string; v: number | null }>(sqlFor(scope), [upTo, ...scope.params]);
    const by = new Map(rows.map((r) => [r.month, num(r.v)]));
    const months: string[] = [];
    for (let m = upTo, i = 0; i < 12; i++, m = prevMonth(m)) months.unshift(m);
    const history = months.map((m) => ({ date: lastDay(m), value: by.get(m) ?? null }));
    const value = by.get(upTo) ?? null;
    return {
      value, asOf: lastDay(upTo), source: "erp", history,
      reason: value === null ? `Nothing was recorded for ${label} in ${upTo}.` : null,
    };
  }

  switch (key) {
    /* ------------------------------------------------ availability */
    case "branch_fill_rate":
    case "depot_fill_rate": {
      const { body, reason } = await read("fill-rate/overview");
      if (!body) return { value: null, reason, asOf: null, source: "erp" };
      const side = (key === "branch_fill_rate" ? body.branches : body.depots) as Body | undefined;
      const value = num(side?.rate);
      const history = key === "branch_fill_rate"
        ? ((body.history as Array<{ month: string; rate: number | null }> | undefined) ?? [])
            .map((h) => ({ date: lastDay(h.month), value: num(h.rate) }))
        : undefined;
      return {
        value, asOf: (body.asOf as string) ?? null, source: "erp", history,
        reason: value === null ? `No ${key === "branch_fill_rate" ? "branch" : "depot"} carries a part to measure.` : null,
      };
    }
    case "first_pick_rate": {
      const { body, reason } = await read("fill-rate/first-pick");
      if (!body) return { value: null, reason, asOf: null, source: "counter" };
      const value = num((body.overall as Body | undefined)?.rate);
      return {
        value, asOf: (body.asOf as string) ?? null, source: "counter",
        reason: value === null ? "No counter requests have been logged, so the first pick cannot be measured." : null,
      };
    }

    /* ------------------------------------------------------- stock */
    case "depot_cover_days":
    case "ageing_share": {
      const { body, reason } = await read("ageing/overview");
      if (!body) return { value: null, reason, asOf: null, source: "erp" };
      const asOf = (body.asOf as string) ?? null;
      if (key === "depot_cover_days") {
        return { value: num(body.coverDays), reason: (body.coverReason as string) ?? null, asOf, source: "erp" };
      }
      const older = body.olderThan as { units: number | null; reason: string | null } | undefined;
      const total = num(body.totalUnits);
      const units = num(older?.units);
      const value = units === null || !total ? null : (100 * units) / total;
      return {
        value, asOf, source: "erp",
        reason: value !== null ? null : older?.reason ?? "There is no stock on the shelf to age.",
      };
    }
    case "eo_value": {
      if (!canCost) return noCost;
      const { body, reason } = await read("ageing/eo");
      if (!body) return { value: null, reason, asOf: null, source: "erp" };
      const available = (body.age as { available?: boolean; reason?: string } | undefined);
      const value = available?.available === false ? null : num(body.totalProvision);
      return {
        value, asOf: (body.asOf as string) ?? null, source: "erp",
        reason: value === null ? available?.reason ?? "The stock's age is not known, so it cannot be provided for." : null,
      };
    }

    /* ------------------------------------------------------- sales */
    case "invoiced_vs_budget":
    case "sales_target_achieved": {
      const { body, reason } = await read("budgets/list", { dimension: "company" });
      if (!body) return { value: null, reason, asOf: null, source: "erp" };
      type Row = { budgetReason: string | null; cells: Array<{ month: string; budgetValue: number | null; actualValue: number | null }> };
      const rows = ((body.rows as Row[]) ?? []).filter((r) => r.budgetReason === null);
      const months = (body.months as string[]) ?? [];
      const asOf = (body.asOf as string | null) ?? null;
      const sumAt = (month: string) => {
        let b = 0, a = 0, any = false;
        for (const r of rows) {
          const c = r.cells.find((x) => x.month === month);
          if (c?.budgetValue && c.actualValue !== null) { b += c.budgetValue; a += c.actualValue; any = true; }
        }
        return any && b > 0 ? { b, a } : null;
      };
      if (rows.length === 0) {
        return { value: null, asOf, source: "erp",
          reason: "No company budget is set that covers what you see. Set one under Budgets, by company." };
      }

      if (key === "invoiced_vs_budget") {
        /* the month in progress, paced the way the Budgets page paces it */
        const pace = num(body.pacePct);
        const cur = sumAt(months[months.length - 1]);
        const value = cur && pace ? (100 * cur.a) / (cur.b * (pace / 100)) : null;
        return {
          value, asOf, source: "erp",
          reason: value !== null ? null
            : (body.paceReason as string | null) ?? "There is no budget or no sales yet for this month.",
        };
      }
      /* the last whole month: what was sold against that month's target */
      const upTo = asOf ? lastWholeMonth(asOf) : null;
      const history = months.filter((m) => upTo !== null && m <= upTo).map((m) => {
        const s = sumAt(m);
        return { date: lastDay(m), value: s ? (100 * s.a) / s.b : null };
      });
      const last = history[history.length - 1] ?? null;
      return {
        value: last?.value ?? null, asOf: last?.date ?? null, source: "erp", history,
        reason: last?.value != null ? null
          : upTo ? `No budget is set for ${upTo}, so there is no target to measure against.`
          : "No sales have been recorded yet.",
      };
    }
    case "counter_vs_budget":
      return {
        value: null, asOf: null, source: "computed",
        reason: "Budgets are not kept for counter sales on their own, so there is nothing to measure this against.",
      };
    case "lines_lost": {
      const { body, reason } = await read("lost-sales/summary");
      if (!body) return { value: null, reason, asOf: null, source: "counter" };
      const value = num(body.linesLost);
      return {
        value, asOf: (body.asOf as string) ?? null, source: "counter",
        history: ((body.byMonth as Array<{ month: string; lines: number }> | undefined) ?? [])
          .map((h) => ({ date: lastDay(h.month), value: num(h.lines) })),
        reason: value === null ? "No lost sales have been logged this month." : null,
      };
    }
    case "cores_outstanding": {
      const { body, reason } = await read("returns/cores");
      if (!body) return { value: null, reason, asOf: null, source: "erp" };
      return { value: num((body.totals as Body | undefined)?.due), reason: null, asOf: (body.asOf as string) ?? null, source: "erp" };
    }

    /* ------------------------------------------- the reward scheme's money */
    case "rolling_3m_margin": {
      if (!canCost) return noCost;
      const { scope, asOf } = await salesFrame();
      if (!asOf) return { value: null, asOf: null, source: "erp", reason: "No sales have been recorded yet." };
      const upTo = lastWholeMonth(asOf);
      const rows = await ctx.store.query<{ month: string; v: number | null; c: number | null }>(
        `SELECT f.month AS month, SUM(f.value) AS v, SUM(f.cost_value) AS c FROM fact_month f
          WHERE f.month <= ?${scope.clause("f.location_code")} GROUP BY f.month ORDER BY f.month DESC LIMIT 14`,
        [upTo, ...scope.params]);
      const by = new Map(rows.map((r) => [r.month, { v: num(r.v), c: num(r.c) }]));
      const at = (m: string) => {
        let v = 0, c = 0;
        for (let x = m, i = 0; i < 3; i++, x = prevMonth(x)) {
          const r = by.get(x);
          if (!r || r.v === null || r.c === null) return null;   // a gap is not a zero
          v += r.v; c += r.c;
        }
        return v > 0 ? (100 * (v - c)) / v : null;
      };
      const months: string[] = [];
      for (let m = upTo, i = 0; i < 12; i++, m = prevMonth(m)) months.unshift(m);
      const history = months.map((m) => ({ date: lastDay(m), value: at(m) }));
      const value = at(upTo);
      return {
        value, asOf: lastDay(upTo), source: "erp", history,
        reason: value === null ? `The three months to ${upTo} are not all on file, so the margin across them is not known.` : null,
      };
    }
    case "cost_of_sales":
      return monthly((s) => `SELECT f.month AS month, SUM(f.cost_value) AS v FROM fact_month f
          WHERE f.month <= ?${s.clause("f.location_code")} GROUP BY f.month`, "cost of sales");
    case "purchases_made":
      return monthly((s) => `SELECT m.month AS month, SUM(m.cost_value) AS v FROM movements m
          WHERE m.kind = 'receipt' AND m.month <= ?${s.clause("m.location_code")} GROUP BY m.month`, "purchases");

    /* ------------------------------------------------------ the person */
    case "my_overdue_tasks": {
      const today = ctx.todayIso();
      const row = await ctx.store.one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM tasks
          WHERE assignee = ? AND due_on < ? AND status NOT IN ('done','cancelled')`, [user.id, today]);
      return { value: Number(row?.n ?? 0), reason: null, asOf: today, source: "tasks" };
    }

    default:
      return { value: null, asOf: null, source: "computed", reason: "This KPI has no measurement yet." };
  }
}

/**
 * Measure one KPI for one person and keep the reading. A reading replaces
 * one for the same day; seeded rows (no source) for that KPI are dropped,
 * because once a figure is measured a random one beside it is only noise.
 */
export async function recordKpi(ctx: Ctx, user: SessionUser, key: string): Promise<Reading> {
  const r = await measureKpi(ctx, user, key);
  const { store } = ctx;
  await store.run("DELETE FROM kpi_snapshots WHERE kpi_key = ? AND user_id = ? AND source IS NULL", [key, user.id]);
  const now = Date.now();
  /* A month still in progress is dated by its last reading, never by a
     last day that has not happened yet. */
  const cap = r.asOf ?? ctx.todayIso();
  const points = (r.history ?? []).map((p) => ({ ...p, date: p.date > cap ? cap : p.date }));
  if (r.asOf) points.push({ date: r.asOf, value: r.value });
  const seen = new Set<string>();
  for (const p of points.reverse()) {     // the latest reading wins a shared date
    if (seen.has(p.date)) continue;
    seen.add(p.date);
    await store.run(
      `INSERT INTO kpi_snapshots (kpi_key, user_id, date, value, source, reason, measured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (kpi_key, user_id, date)
       DO UPDATE SET value = excluded.value, source = excluded.source, reason = excluded.reason, measured_at = excluded.measured_at`,
      [key, user.id, p.date, p.value, r.source, p.date === r.asOf ? r.reason : null, now]);
  }
  return r;
}

/** Measure every KPI of every active person who has one, or only of the
 *  people in `only`. The "KPI snapshot" job and Measure now both use this. */
export async function measureEveryone(ctx: Ctx, only: Set<number> | null = null): Promise<{ measured: number; failed: number; people: number }> {
  const { userToSession } = await import("./session.ts");
  const people = (await ctx.store.query<{ id: number; email: string | null; username: string | null; name: string; role: string; active: number; two_factor_enabled: number }>(
    `SELECT DISTINCT usr.id, usr.email, usr.username, usr.name, usr.role, usr.active, usr.two_factor_enabled
       FROM users usr JOIN kpis k ON k.user_id = usr.id WHERE usr.active = 1`))
    .filter((p) => only === null || only.has(Number(p.id)));
  let measured = 0, failed = 0;
  for (const p of people) {
    const keys = (await ctx.store.query<{ kpi_key: string }>("SELECT kpi_key FROM kpis WHERE user_id = ?", [p.id])).map((k) => k.kpi_key);
    try {
      const user = await userToSession(ctx, p);
      for (const key of keys) { await recordKpi(ctx, user, key); measured++; }
    } catch {
      failed++;
    }
  }
  return { measured, failed, people: people.length };
}
