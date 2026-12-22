/** §6 Insights — the board.
 *
 *  Every other page answers one question. This one reads the same tables and
 *  writes down what it FOUND: where the money moved, what moved it, and what
 *  is about to go wrong. Each insight carries its own figure, its own series
 *  to draw, the sentence that explains it, and the page that fixes it.
 *
 *  Nothing here is invented. An insight whose inputs are missing says so and
 *  shows no number — a zero and "we do not know" are opposite answers, and
 *  the board is the worst place to confuse them.
 *
 *  Cost-bearing insights name their fields with the COST_FIELDS vocabulary,
 *  so u.redact strips them for anyone without cost.view and the insight
 *  drops out rather than leaking a margin. */
import { fillRateFor, hasAnyData, salesThisMonth } from "../measures.ts";
import type { Ctx, ModuleDef } from "../types.ts";

export type Tone = "good" | "warn" | "bad" | "neutral";

export interface Insight {
  key: string;
  theme: "money" | "stock" | "customers" | "people" | "risk";
  title: string;
  /** The headline figure. null when we genuinely do not know. */
  value: number | null;
  unit: "money" | "count" | "%" | "days" | "units";
  previous?: number | null;
  tone: Tone;
  /** What the number means, in one sentence. */
  detail: string;
  /** What to do about it. */
  action: string | null;
  href: string | null;
  /** Drawn as a line or bar chart when present. */
  series?: Array<{ x: string; y: number | null }>;
  seriesLabel?: string;
  /** Drawn as a ranked bar list when present. */
  bars?: Array<{ label: string; value: number | null; note?: string | null; href?: string | null }>;
  barsLabel?: string;
  reason?: string | null;
}

const n = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v);

const pct = (a: number | null, b: number | null): number | null =>
  a === null || b === null || b === 0 ? null : ((a - b) / b) * 100;

const round1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  /** The group's own month labels, not UTC's. */
  const monthLabel = (m: string) => {
    const [y, mm] = m.split("-");
    const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${names[Number(mm) - 1] ?? mm} ${y.slice(2)}`;
  };

  return {
    action: "boardroom",
    routes: {
      /** The whole board in one read. Fifteen-odd insights, each self-contained. */
      "GET insights/board": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        const scope = await u.locationScope(req);
        const canCost = u.can(req, "cost.view");
        const canSales = u.can(req, "sales.view");
        const theme = u.str(q.theme);
        const today = ctx.todayIso();
        const months = u.monthsBack(14);
        const thisMonth = months[months.length - 1];
        const lastMonth = months[months.length - 2];
        const yearAgo = months[months.length - 13];
        const out: Insight[] = [];

        /* ================================================== 1. the money */

        const byMonth = await store.query<{ month: string; value: number | null; units: number | null; cost: number | null; hits: number | null }>(
          `SELECT f.month AS month, SUM(f.value) AS value, SUM(f.units) AS units,
                  SUM(f.cost_value) AS cost, SUM(f.hits) AS hits
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE f.month >= ?${scope.clause("f.location_code")}
            GROUP BY f.month ORDER BY f.month`, [months[0], ...scope.params]);

        const mv = new Map(byMonth.map((r) => [r.month, r]));
        const salesSeries = months.map((m) => ({ x: monthLabel(m), y: n(mv.get(m)?.value) }));

        /* Month to date against the SAME days of the months before it. A
           part-run month set beside a whole one reads as a collapse that
           never happened, and that is the comparison a person makes by hand
           without thinking about it. */
        /* "Sales this month" is the one definition (server/measures.ts): to
           the last day with sales, against the same days of last month. */
        const sharedSales = await salesThisMonth(store, u, scope, today);
        const dayOfMonth = sharedSales.days;
        const sameDays = (month: string) => {
          const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
          return [`${month}-01`, `${month}-${String(Math.min(dayOfMonth, last)).padStart(2, "0")}`];
        };
        const mtdOf = async (month: string) => {
          const [from, to] = sameDays(month);
          const r = await store.one<{ value: number | null; lines: number | null }>(
            `SELECT SUM(COALESCE(m.value,0)) AS value, COUNT(*) AS lines
               FROM movements m
              WHERE m.kind IN ('sale','issue','return') AND m.date >= ? AND m.date <= ?${scope.clause("m.location_code")}`,
            [from, to, ...scope.params]);
          return { value: n(r?.value), lines: n(r?.lines) };
        };
        const mtdNow = { value: sharedSales.value, lines: (await mtdOf(thisMonth)).lines };
        const mtdPrev = { value: sharedSales.previous, lines: (await mtdOf(lastMonth)).lines };
        const mtdYear = await mtdOf(yearAgo);
        const now = mtdNow.value;
        const prev = mtdPrev.value;
        const lastYear = mtdYear.value;
        const dayWord = `the first ${dayOfMonth} days`;

        out.push({
          key: "sales_momentum", theme: "money",
          title: "Sales this month",
          value: now, previous: prev, unit: "money",
          /* Month-on-month moves inside a few per cent are noise on a
             counter this size. Calling a 2% dip "act" teaches people to
             ignore the colour. */
          tone: now === null || prev === null ? "neutral"
            : (pct(now, prev) ?? 0) >= 3 ? "good"
            : (pct(now, prev) ?? 0) <= -5 ? "bad"
            : "neutral",
          detail: now === null
            ? "No sales have been posted for this month yet."
            : prev === null
              ? `${monthLabel(thisMonth)} so far. There is no previous month to compare it with.`
              : `Over ${dayWord} of ${monthLabel(thisMonth)} we are ${Math.abs(round1(pct(now, prev)) ?? 0)}% ${now >= prev ? "ahead of" : "behind"} the same days of ${monthLabel(lastMonth)}${lastYear !== null && lastYear !== 0 ? `, and ${Math.abs(round1(pct(now, lastYear)) ?? 0)}% ${now >= lastYear ? "ahead of" : "behind"} the same days a year ago` : ""}. The chart below is whole months, so the last column is still filling up.`,
          action: "Open the sales summary",
          href: "/dashboard/sales",
          series: salesSeries, seriesLabel: "Sales by month",
          reason: now === null ? "Nothing has been posted to this month." : null,
        });

        /* lines per month — volume moves independently of value, and when the
           two disagree the price did the work, not the counter. */
        const linesNow = mtdNow.lines;
        const linesPrev = mtdPrev.lines;
        const priceEffect = now !== null && prev !== null && linesNow !== null && linesPrev !== null && linesPrev > 0 && linesNow > 0
          ? round1(((now / linesNow) - (prev / linesPrev)) / (prev / linesPrev) * 100) : null;
        out.push({
          key: "lines_sold", theme: "money",
          title: "Lines sold this month",
          value: linesNow, previous: linesPrev, unit: "count",
          tone: linesNow === null || linesPrev === null ? "neutral"
            : (pct(linesNow, linesPrev) ?? 0) >= 3 ? "good"
            : (pct(linesNow, linesPrev) ?? 0) <= -5 ? "warn"
            : "neutral",
          detail: linesNow === null
            ? "No demand lines have been posted for this month yet."
            : priceEffect === null
              ? `${linesNow.toLocaleString("en-GB")} separate demand lines so far this month.`
              : `${linesNow.toLocaleString("en-GB")} demand lines over ${dayWord}. The average line is worth ${priceEffect >= 0 ? "+" : ""}${priceEffect}% ${priceEffect >= 0 ? "more" : "less"} than the same days last month, so ${Math.abs(priceEffect) > 3 ? "price and mix are doing real work here" : "the change is coming from volume, not price"}.`,
          action: "See what sold",
          href: "/dashboard/trends",
          series: months.map((m) => ({ x: monthLabel(m), y: n(mv.get(m)?.hits) })),
          seriesLabel: "Demand lines by month",
        });

        if (canCost) {
          const marginSeries = months.map((m) => {
            const r = mv.get(m);
            const v = n(r?.value), c = n(r?.cost);
            return { x: monthLabel(m), y: v && c !== null && v !== 0 ? round1(((v - c) / v) * 100) : null };
          });
          const mNow = marginSeries[marginSeries.length - 1]?.y ?? null;
          const mPrev = marginSeries[marginSeries.length - 2]?.y ?? null;
          out.push({
            key: "margin_trend", theme: "money",
            title: "Gross margin this month",
            value: mNow, previous: mPrev, unit: "%",
            tone: mNow === null || mPrev === null ? "neutral" : mNow >= mPrev - 0.5 ? "good" : "bad",
            detail: mNow === null
              ? "No cost is recorded against this month's sales, so margin cannot be worked out."
              : mPrev === null
                ? `${mNow}% on what has been sold this month.`
                : Math.abs(mNow - mPrev) < 0.05
                ? `${mNow}%, unchanged on last month. Margin moving less than a tenth of a point either way is the price list holding, not luck.`
                : `${mNow}% against ${mPrev}% last month — ${Math.abs(round1(mNow - mPrev) ?? 0)} points ${mNow >= mPrev ? "better" : "worse"}. On what has been sold this month that is worth about ${Math.round(Math.abs((mNow - mPrev) / 100) * (now ?? 0)).toLocaleString("en-GB")}.`,
            action: "Check the price list",
            href: "/dashboard/prices",
            series: marginSeries, seriesLabel: "Margin % by month",
            reason: mNow === null ? "No cost on the month's sales." : null,
          });
        }

        /* ------------------------------------- who is carrying the group */

        const companies = await store.query<{ code: string; name: string; short_name: string | null; brand: string | null }>(
          "SELECT code, name, short_name, brand FROM companies WHERE active = 1 AND kind = 'company' ORDER BY sort_order, name");

        /* This one insight deliberately crosses companies. Honouring the
           switcher here would answer "who is carrying the group" with
           "the company you are looking at, 100%", which is not a fact. The
           person's own scope still applies. */
        const wide = await u.locationScope({ ...req, query: { ...req.query, company: "" } });
        const compMtd = async (month: string) => {
          const [from, to] = sameDays(month);
          return store.query<{ company_code: string; value: number | null }>(
            `SELECT l.company_code, SUM(COALESCE(m.value,0)) AS value
               FROM movements m JOIN locations l ON l.code = m.location_code
              WHERE m.kind IN ('sale','issue','return') AND m.date >= ? AND m.date <= ?${wide.clause("m.location_code")}
              GROUP BY l.company_code`, [from, to, ...wide.params]);
        };
        const compThis = await compMtd(thisMonth);
        const compLast = await compMtd(lastMonth);

        const compNow = companies.map((c) => ({
          code: c.code,
          label: c.short_name ?? c.name,
          brand: c.brand,
          value: n(compThis.find((r) => r.company_code === c.code)?.value),
          prev: n(compLast.find((r) => r.company_code === c.code)?.value),
        }));
        const groupNow = compNow.reduce((a, c) => a + (c.value ?? 0), 0);
        const leader = [...compNow].sort((a, b) => (b.value ?? 0) - (a.value ?? 0))[0];
        const laggard = [...compNow].filter((c) => c.prev !== null && c.value !== null)
          .sort((a, b) => (pct(a.value, a.prev) ?? 0) - (pct(b.value, b.prev) ?? 0))[0];

        out.push({
          key: "company_mix", theme: "money",
          title: "Who is carrying the group",
          value: leader && groupNow > 0 ? round1(((leader.value ?? 0) / groupNow) * 100) : null,
          unit: "%",
          tone: leader && groupNow > 0 && (leader.value ?? 0) / groupNow > 0.45 ? "warn" : "neutral",
          detail: !leader || groupNow === 0
            ? "No company has posted sales this month."
            : `Across every company you can see — this one card ignores the company switcher on purpose. Over ${dayWord}, ${leader.label} is ${round1(((leader.value ?? 0) / groupNow) * 100)}% of the group this month.${laggard && pct(laggard.value, laggard.prev) !== null && (pct(laggard.value, laggard.prev) ?? 0) < -5 ? ` ${laggard.label} is down ${Math.abs(round1(pct(laggard.value, laggard.prev)) ?? 0)}% on last month and is the one to ask about.` : ""}`,
          action: "Open the group view",
          href: "/dashboard/group",
          bars: compNow.map((c) => ({
            label: c.label,
            value: c.value,
            note: c.prev === null || c.value === null ? "no comparison" :
              `${(pct(c.value, c.prev) ?? 0) >= 0 ? "+" : ""}${round1(pct(c.value, c.prev))}% on the same days last month`,
            href: `/dashboard?company=${c.code}`,
          })),
          barsLabel: "Sales so far this month, by company",
        });

        /* ======================================= 2. what moved, and what did not */

        /* Three COMPLETE months against the three before them. Letting the
           month in progress into either window makes every part look like
           it is falling away, which is an artefact of the calendar rather
           than anything the counter did. */
        const end = months.length - 1;              // drop the part-run month
        const recent = months.slice(end - 3, end);
        const before = months.slice(end - 6, end - 3);
        const windowFrom = before[0];
        const windowCut = recent[0];
        const windowTo = recent[recent.length - 1];

        /* Grouped by ordinal rather than by repeating the CASE: Postgres
           will not accept two placeholder-bearing expressions as the same
           one, and `window` is a reserved word there. SQLite takes both
           spellings, so this is the portable pair. */
        const partWindows = await store.query<{ part_no: string; name: string | null; bucket: string; value: number | null; units: number | null }>(
          `SELECT f.part_no, p.name,
                  CASE WHEN f.month >= ? THEN 'recent' ELSE 'before' END AS bucket,
                  SUM(f.value) AS value, SUM(f.units) AS units
             FROM fact_month f
             JOIN locations l ON l.code = f.location_code
             LEFT JOIN parts p ON p.part_no = f.part_no
            WHERE f.month >= ? AND f.month <= ?${scope.clause("f.location_code")}
            GROUP BY 1, 2, 3`,
          [windowCut, windowFrom, windowTo, ...scope.params]);

        const partMap = new Map<string, { name: string; recent: number; before: number }>();
        for (const r of partWindows) {
          const e = partMap.get(r.part_no) ?? { name: r.name ?? r.part_no, recent: 0, before: 0 };
          if (r.bucket === "recent") e.recent += Number(r.value ?? 0);
          else e.before += Number(r.value ?? 0);
          partMap.set(r.part_no, e);
        }
        const moved = [...partMap.entries()]
          .filter(([, e]) => e.before > 2000 || e.recent > 2000)
          .map(([part, e]) => ({ part, name: e.name, delta: e.recent - e.before, recent: e.recent, before: e.before }));
        const risers = [...moved].sort((a, b) => b.delta - a.delta).slice(0, 8);
        const fallers = [...moved].sort((a, b) => a.delta - b.delta).slice(0, 8);

        out.push({
          key: "risers", theme: "money",
          title: "What is selling more",
          value: risers.length ? Math.round(risers.reduce((a, r) => a + r.delta, 0)) : null,
          unit: "money",
          tone: "good",
          detail: risers.length === 0
            ? "Not enough history yet to say which parts are picking up."
            : `The eight biggest risers add up to this. ${risers[0].name} leads them: ${Math.round(risers[0].recent).toLocaleString("en-GB")} over the last three months against ${Math.round(risers[0].before).toLocaleString("en-GB")} in the three before. Make sure the shelf can keep up.`,
          action: "Check cover on these",
          href: "/dashboard/reorder",
          bars: risers.map((r) => ({ label: r.name, value: Math.round(r.delta), note: r.part, href: `/dashboard/parts?part=${encodeURIComponent(r.part)}` })),
          barsLabel: "Change in three-month sales",
          reason: risers.length === 0 ? "Fewer than six months of history." : null,
        });

        out.push({
          key: "fallers", theme: "money",
          title: "What is selling less",
          value: fallers.length ? Math.round(fallers.reduce((a, r) => a + r.delta, 0)) : null,
          unit: "money",
          tone: "bad",
          detail: fallers.length === 0
            ? "Not enough history yet to say which parts are falling away."
            : `The eight biggest falls add up to this. ${fallers[0].name} leads them, down ${Math.round(Math.abs(fallers[0].delta)).toLocaleString("en-GB")} over three months. Either demand has gone, or we stopped having it on the shelf — the lost-sales log tells you which.`,
          action: "Was it demand, or was it us?",
          href: "/dashboard/lost-sales",
          bars: fallers.map((r) => ({ label: r.name, value: Math.round(r.delta), note: r.part, href: `/dashboard/parts?part=${encodeURIComponent(r.part)}` })),
          barsLabel: "Change in three-month sales",
          reason: fallers.length === 0 ? "Fewer than six months of history." : null,
        });

        /* ======================================================= 3. stock */

        const stock = await store.query<{ company_code: string; units: number | null; lines: number | null; empty: number | null; value: number | null }>(
          `SELECT l.company_code, SUM(COALESCE(sl.on_hand,0)) AS units, COUNT(*) AS lines,
                  SUM(CASE WHEN COALESCE(sl.on_hand,0) <= 0 THEN 1 ELSE 0 END) AS empty,
                  SUM(COALESCE(sl.on_hand,0) * COALESCE(p.cost,0)) AS value
             FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             LEFT JOIN parts p ON p.part_no = sl.part_no
            WHERE l.active = 1 AND l.tracked_balance = 1${scope.clause("sl.location_code")}
            GROUP BY l.company_code`, scope.params);

        const stockValue = stock.reduce((a, s) => a + Number(s.value ?? 0), 0);
        const monthlyCost = n(mv.get(lastMonth)?.cost) ?? n(mv.get(thisMonth)?.cost);
        const coverMonths = canCost && monthlyCost && monthlyCost > 0 ? round1(stockValue / monthlyCost) : null;

        if (canCost) {
          out.push({
            key: "stock_cover", theme: "stock",
            title: "Months of stock on the shelf",
            value: coverMonths, unit: "days",
            tone: coverMonths === null ? "neutral" : coverMonths > 6 ? "bad" : coverMonths > 4 ? "warn" : "good",
            detail: coverMonths === null
              ? "Either stock has no cost against it, or no month has enough cost of sale to measure against."
              : `${stockValue.toLocaleString("en-GB", { maximumFractionDigits: 0 })} sitting on the shelf, about ${coverMonths} months of what the group sells. ${coverMonths > 5 ? "Money is parked here that could be in the bank." : "That is a sensible working level."}`,
            action: "Find the slow money",
            href: "/dashboard/ageing",
            bars: stock.map((s) => ({
              label: companies.find((c) => c.code === s.company_code)?.short_name ?? s.company_code,
              value: Math.round(Number(s.value ?? 0)),
              note: `${Number(s.lines ?? 0).toLocaleString("en-GB")} lines`,
            })),
            barsLabel: "Stock value by company",
            reason: coverMonths === null ? "No cost on stock or on sales." : null,
          });
        }

        const aged = await store.query<{ bucket: string; units: number | null; value: number | null }>(
          `SELECT sa.bucket, SUM(sa.units) AS units,
                  SUM(sa.units * COALESCE(p.cost,0)) AS value
             FROM stock_age sa
             JOIN locations l ON l.code = sa.location_code
             LEFT JOIN parts p ON p.part_no = sa.part_no
            WHERE l.active = 1${scope.clause("sa.location_code")}
            GROUP BY sa.bucket`, scope.params);
        const ORDER = ["0-30", "31-90", "91-180", "181-365", "365+"];
        const dead = aged.filter((a) => a.bucket === "365+").reduce((a, r) => a + Number(r.value ?? 0), 0);
        const deadUnits = aged.filter((a) => a.bucket === "365+").reduce((a, r) => a + Number(r.units ?? 0), 0);

        out.push({
          key: "dead_stock", theme: "stock",
          title: "Stock that has not moved in a year",
          value: canCost ? Math.round(dead) : deadUnits,
          unit: canCost ? "money" : "units",
          tone: stockValue > 0 && dead / stockValue > 0.12 ? "bad" : dead > 0 ? "warn" : "good",
          detail: aged.length === 0
            ? "No ageing has been worked out yet."
            : `${deadUnits.toLocaleString("en-GB")} units have been on the shelf more than a year${canCost ? `, worth about ${Math.round(dead).toLocaleString("en-GB")}` : ""}${stockValue > 0 && canCost ? ` — ${round1((dead / stockValue) * 100)}% of everything we hold` : ""}. This is the first money to go after.`,
          action: "Open the ageing list",
          href: "/dashboard/ageing",
          bars: ORDER.map((b) => {
            const row = aged.find((a) => a.bucket === b);
            return { label: `${b} days`, value: canCost ? Math.round(Number(row?.value ?? 0)) : Number(row?.units ?? 0) };
          }),
          barsLabel: canCost ? "Stock value by age" : "Units by age",
          reason: aged.length === 0 ? "Ageing has not been run." : null,
        });

        /* Fill rate by company — the single best read on availability. The
           headline is the one definition every page uses (server/measures.ts):
           main stores and branches, never the internal store rooms, which
           made this card read 56.4% beside Today's 55.0%. */
        const fillRows = await store.query<{ company_code: string; carried: number; held: number }>(
          `SELECT l.company_code, COUNT(*) AS carried,
                  SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS held
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND sl.carries = 1 AND l.tracked_balance = 1 AND l.kind IN ('store','branch')
              AND l.stopped_reporting_on IS NULL${scope.clause("sl.location_code")}
            GROUP BY l.company_code`, scope.params);
        const shared = (await fillRateFor(store, scope)).all;
        const fill = shared.available ? round1(shared.rate * 100) : null;

        out.push({
          key: "fill_rate", theme: "stock",
          title: "Fill rate across the group",
          value: fill, unit: "%",
          tone: fill === null ? "neutral" : fill >= 92 ? "good" : fill >= 85 ? "warn" : "bad",
          detail: fill === null
            ? "No location reports a tracked balance, so a fill rate cannot be worked out."
            : `Of the ${(shared.available ? shared.carrying : 0).toLocaleString("en-GB")} part-and-store combinations we choose to carry, ${(shared.available ? shared.inStock : 0).toLocaleString("en-GB")} have something on the shelf. Every point here is a customer who walked out with the part instead of an apology.`,
          action: "Find the empty shelves",
          href: "/dashboard/fill-rate",
          bars: fillRows.map((r) => ({
            label: companies.find((c) => c.code === r.company_code)?.short_name ?? r.company_code,
            value: Number(r.carried) > 0 ? round1((Number(r.held) / Number(r.carried)) * 100) : null,
            note: `${Number(r.carried).toLocaleString("en-GB")} lines carried`,
          })),
          barsLabel: "Fill rate by company",
          reason: fill === null ? "No tracked balances." : null,
        });

        /* ================================================== 4. the counter */

        if (canSales || u.can(req, "lostsale.capture")) {
          const lost = await store.query<{ month: string; lines: number; units: number | null; value: number | null }>(
            `SELECT ls.month, COUNT(*) AS lines, SUM(ls.qty) AS units,
                    SUM(ls.qty * COALESCE(p.trade_price, p.list_price, 0)) AS value
               FROM lost_sales ls
               LEFT JOIN parts p ON p.part_no = ls.part_no
              WHERE ls.month >= ?${scope.clause("ls.location_code")}
              GROUP BY ls.month ORDER BY ls.month`, [months[months.length - 7], ...scope.params]);
          const lostNow = lost.find((l) => l.month === thisMonth);
          const lostValue = n(lostNow?.value);

          out.push({
            key: "lost_sales", theme: "customers",
            title: "Turned away at the counter",
            value: lostValue, unit: "money",
            previous: n(lost.find((l) => l.month === lastMonth)?.value),
            tone: lostValue === null || lostValue === 0 ? "good" : "bad",
            detail: !lostNow
              ? "Nothing has been logged at the counter this month."
              : `${Number(lostNow.lines).toLocaleString("en-GB")} requests we could not fill this month, ${Number(lostNow.units ?? 0).toLocaleString("en-GB")} units${lostValue ? `, about ${Math.round(lostValue).toLocaleString("en-GB")} at list` : ""}. This is demand we already have — it only needs stock behind it.`,
            action: "See what people asked for",
            href: "/dashboard/lost-sales",
            series: lost.map((l) => ({ x: monthLabel(l.month), y: n(l.value) })),
            seriesLabel: "Value turned away by month",
            reason: lostNow ? null : "Nothing logged this month.",
          });
        }

        if (canSales) {
          const cs = await u.customerScope(req);
          const custRows = await store.query<{ customer_code: string; name: string; value: number | null }>(
            `SELECT m.customer_code, c.name, SUM(COALESCE(m.value,0)) AS value
               FROM movements m JOIN customers c ON c.code = m.customer_code
              WHERE m.kind IN ('sale','issue') AND m.month >= ? AND m.customer_code IS NOT NULL${cs.clause("m.customer_code")}
              GROUP BY m.customer_code, c.name ORDER BY 3 DESC LIMIT 200`,
            [windowCut, ...cs.params]);
          /* The share's denominator is all trade, not the 200 rows fetched for
             the bars: with more accounts than that, the tail went missing and
             the top ten looked bigger than they are. */
          const all = await store.one<{ v: number | null }>(
            `SELECT SUM(COALESCE(m.value,0)) AS v FROM movements m JOIN customers c ON c.code = m.customer_code
              WHERE m.kind IN ('sale','issue') AND m.month >= ? AND m.customer_code IS NOT NULL${cs.clause("m.customer_code")}`,
            [windowCut, ...cs.params]);
          const total = Number(all?.v ?? 0);
          const top10 = custRows.slice(0, 10).reduce((a, r) => a + Number(r.value ?? 0), 0);
          const share = total > 0 ? round1((top10 / total) * 100) : null;

          out.push({
            key: "customer_concentration", theme: "customers",
            title: "How much rides on the top ten accounts",
            value: share, unit: "%",
            tone: share === null ? "neutral" : share > 60 ? "bad" : share > 45 ? "warn" : "good",
            detail: share === null
              ? "No trade sales are on record for the last three months."
              : `The ten biggest accounts are ${share}% of three months of trade. ${share > 55 ? "Losing one of them would be felt immediately — worth knowing which, and who looks after them." : "That is a healthy spread for this trade."}`,
            action: "Open the accounts",
            href: "/dashboard/accounts",
            bars: custRows.slice(0, 8).map((r) => ({
              label: r.name, value: Math.round(Number(r.value ?? 0)),
              note: total > 0 ? `${round1((Number(r.value ?? 0) / total) * 100)}% of trade` : null,
              href: `/dashboard/customers?customer=${encodeURIComponent(r.customer_code)}`,
            })),
            barsLabel: "Three-month sales by account",
            reason: share === null ? "No trade sales on record." : null,
          });

          const quiet = await store.query<{ code: string; name: string; last_order_on: string | null; value: number | null }>(
            `SELECT c.code, c.name, c.last_order_on,
                    /* COALESCE: a customer with nothing in the window is 0, not
                       NULL, which Postgres sorts FIRST under DESC and so filled
                       the list with silent accounts worth nothing */
                    COALESCE((SELECT SUM(COALESCE(m.value,0)) FROM movements m
                      WHERE m.customer_code = c.code AND m.month >= ?), 0) AS value
               FROM customers c
              WHERE c.status <> 'closed'
                AND (c.last_order_on IS NULL OR c.last_order_on < ?)${cs.clause("c.code")}
              ORDER BY 4 DESC LIMIT 10`,
            [months[months.length - 7], u.addDays(today, -45), ...cs.params]);
          const quietValue = quiet.reduce((a, r) => a + Number(r.value ?? 0), 0);

          out.push({
            key: "quiet_accounts", theme: "customers",
            title: "Good accounts that have gone quiet",
            value: quiet.length, unit: "count",
            tone: quiet.length === 0 ? "good" : quiet.length > 5 ? "bad" : "warn",
            detail: quiet.length === 0
              ? "Every open account has ordered in the last six weeks."
              : `${quiet.length} accounts have not ordered in six weeks, between them worth ${Math.round(quietValue).toLocaleString("en-GB")} over the last six months. A phone call is cheaper than winning a new one.`,
            action: "Call them",
            href: "/dashboard/expected",
            bars: quiet.map((r) => ({
              label: r.name, value: Math.round(Number(r.value ?? 0)),
              note: r.last_order_on ? `last ordered ${r.last_order_on}` : "never ordered",
              href: `/dashboard/customers?customer=${encodeURIComponent(r.code)}`,
            })),
            barsLabel: "Six-month value of the accounts that went quiet",
          });

          /* --------------------------------------- the counter's own week */
          const dayRows = await store.query<{ date: string; value: number | null; lines: number }>(
            `SELECT m.date, SUM(COALESCE(m.value,0)) AS value, COUNT(*) AS lines
               FROM movements m
              WHERE m.kind IN ('sale','issue') AND m.date >= ?${scope.clause("m.location_code")}
              GROUP BY m.date ORDER BY m.date`, [u.addDays(today, -84), ...scope.params]);
          /* Day-of-week is worked out here rather than in SQL: SQLite and
             Postgres spell it differently, and 84 rows is nothing. */
          const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
          const byDow = DOW.map(() => ({ sum: 0, days: 0 }));
          for (const r of dayRows) {
            const d = new Date(`${r.date}T00:00:00Z`).getUTCDay();
            byDow[d].sum += Number(r.value ?? 0);
            byDow[d].days += 1;
          }
          const avgDow = byDow.map((b, i) => ({ label: DOW[i], value: b.days ? Math.round(b.sum / b.days) : null }));
          const best = [...avgDow].filter((a) => a.value !== null).sort((a, b) => (b.value ?? 0) - (a.value ?? 0))[0];
          const worst = [...avgDow].filter((a) => a.value !== null).sort((a, b) => (a.value ?? 0) - (b.value ?? 0))[0];

          out.push({
            key: "week_shape", theme: "customers",
            title: "The shape of the trading week",
            value: best?.value ?? null, unit: "money",
            tone: "neutral",
            detail: !best || !worst
              ? "Not enough days on record to see a weekly pattern."
              : `${best.label} is the busiest day — ${Math.round(best.value ?? 0).toLocaleString("en-GB")} on an average one, against ${Math.round(worst.value ?? 0).toLocaleString("en-GB")} on ${worst.label}. Staff the counter and time the deliveries around that, not around the calendar.`,
            action: "See the daily sheet",
            href: "/dashboard/salesmen",
            bars: avgDow, barsLabel: "Average sales by day of week, last twelve weeks",
            reason: best ? null : "Fewer than a week of sales on record.",
          });

          /* ------------------------------------------------- the salesmen */
          const sm = await store.query<{ salesman_code: string; value: number | null; lines: number }>(
            `SELECT m.salesman_code, SUM(COALESCE(m.value,0)) AS value, COUNT(*) AS lines
               FROM movements m
              WHERE m.kind IN ('sale','return') AND m.month = ? AND m.salesman_code IS NOT NULL${scope.clause("m.location_code")}
              GROUP BY m.salesman_code ORDER BY 2 DESC`, [thisMonth, ...scope.params]);
          const people = await store.query<{ code: string; name: string; monthly_target: number | null }>(
            /* somebody who has left cannot be behind their target */
            "SELECT code, name, monthly_target FROM employees WHERE is_salesman = 1 AND status <> 'left'");
          const nameOf = new Map(people.map((p) => [p.code, p.name]));
          const vals = sm.map((s) => Number(s.value ?? 0)).sort((a, b) => a - b);
          const median = vals.length ? vals[Math.floor(vals.length / 2)] : null;
          const top = sm[0] ? Number(sm[0].value ?? 0) : null;
          const spread = median && top ? round1(top / median) : null;

          out.push({
            key: "salesman_spread", theme: "people",
            title: "Best counter hand against the middle of the pack",
            value: spread, unit: "count",
            tone: spread === null ? "neutral" : spread > 3 ? "bad" : spread > 2 ? "warn" : "good",
            detail: spread === null
              ? "No sales are attributed to a salesman this month."
              : `${nameOf.get(sm[0].salesman_code) ?? sm[0].salesman_code} has written ${Math.round(top ?? 0).toLocaleString("en-GB")} this month — ${spread}× the middle of the counter. ${spread > 2.5 ? "That gap is usually training or territory, and both are fixable." : "The counter is reasonably even."}`,
            action: "Open the daily sheet",
            href: "/dashboard/salesmen",
            bars: sm.slice(0, 10).map((s) => ({
              label: nameOf.get(s.salesman_code) ?? s.salesman_code,
              value: Math.round(Number(s.value ?? 0)),
              note: `${Number(s.lines).toLocaleString("en-GB")} lines`,
              href: `/dashboard/salesmen?person=${encodeURIComponent(s.salesman_code)}`,
            })),
            barsLabel: "Sales this month by salesman",
            reason: spread === null ? "No sale carries a salesman this month." : null,
          });

          /* target attainment — only counts people who have one */
          const withTarget = people.filter((p) => p.monthly_target !== null && Number(p.monthly_target) > 0);
          /* A target is for the whole month. On the tenth, a third of it is
             the honest bar; judging anyone against the full figure on day
             ten is how a dashboard loses the counter's trust. */
          const daysInThis = new Date(Date.UTC(Number(thisMonth.slice(0, 4)), Number(thisMonth.slice(5, 7)), 0)).getUTCDate();
          const elapsed = dayOfMonth / daysInThis;
          const attain = withTarget.map((p) => {
            const got = Number(sm.find((s) => s.salesman_code === p.code)?.value ?? 0);
            return {
              label: p.name,
              value: round1((got / (Number(p.monthly_target) * elapsed)) * 100),
              note: null as string | null,
            };
          }).sort((a, b) => (a.value ?? 0) - (b.value ?? 0));
          const behind = attain.filter((a) => (a.value ?? 0) < 80);

          out.push({
            key: "target_attainment", theme: "people",
            title: "Counter staff behind their target",
            value: withTarget.length ? behind.length : null, unit: "count",
            tone: withTarget.length === 0 ? "neutral" : behind.length === 0 ? "good" : behind.length > 4 ? "bad" : "warn",
            detail: withTarget.length === 0
              ? "No salesman has a monthly target on record, so attainment cannot be worked out."
              : `${behind.length} of ${withTarget.length} are under 80% of where they should be ${dayOfMonth} days into the month. ${behind.length > 0 ? `${behind[0].label} is furthest behind at ${behind[0].value}% of a pro-rata target.` : "Nobody is adrift."} The bar is the monthly target scaled to the day of the month, not the whole figure.`,
            action: "Open the month sheet",
            href: "/dashboard/salesmen?view=month",
            bars: attain.slice(0, 10),
            barsLabel: "Against a pro-rata target, %",
            reason: withTarget.length === 0 ? "No targets on record." : null,
          });
        }

        /* ======================================================= 5. risk */

        const plan = await store.one<{ lines: number | null; units: number | null; value: number | null; vor: number | null }>(
          `SELECT COUNT(*) AS lines, SUM(pl.suggested_qty) AS units,
                  SUM(pl.suggested_qty * COALESCE(p.cost,0)) AS value,
                  SUM(CASE WHEN pl.mode = 'vor' THEN 1 ELSE 0 END) AS vor
             FROM plan_lines pl LEFT JOIN parts p ON p.part_no = pl.part_no
            WHERE pl.suggested_qty > 0${scope.clause("pl.location_code")}`, scope.params);

        out.push({
          key: "reorder_exposure", theme: "risk",
          title: "What the reorder sheet is asking for",
          value: canCost ? Math.round(Number(plan?.value ?? 0)) : n(plan?.lines),
          unit: canCost ? "money" : "count",
          tone: Number(plan?.vor ?? 0) > 0 ? "warn" : "neutral",
          detail: !plan || Number(plan.lines ?? 0) === 0
            ? "The reorder plan has nothing outstanding."
            : `${Number(plan.lines).toLocaleString("en-GB")} lines, ${Number(plan.units ?? 0).toLocaleString("en-GB")} units${canCost ? `, about ${Math.round(Number(plan.value ?? 0)).toLocaleString("en-GB")} at cost` : ""}. ${Number(plan.vor ?? 0) > 0 ? `${Number(plan.vor)} of them are vehicle-off-road: a customer is waiting on each one.` : "Nothing on it is a vehicle-off-road line."}`,
          action: "Open the reorder sheet",
          href: "/dashboard/reorder",
        });

        const late = await store.one<{ late: number | null; soon: number | null }>(
          `SELECT SUM(CASE WHEN eta < ? AND stage <> 'received' THEN 1 ELSE 0 END) AS late,
                  SUM(CASE WHEN eta >= ? AND eta <= ? AND stage <> 'received' THEN 1 ELSE 0 END) AS soon
             FROM shipments`, [today, today, u.addDays(today, 14)]);

        out.push({
          key: "late_shipments", theme: "risk",
          title: "Shipments past their date",
          value: n(late?.late), unit: "count",
          tone: Number(late?.late ?? 0) === 0 ? "good" : Number(late?.late ?? 0) > 3 ? "bad" : "warn",
          detail: Number(late?.late ?? 0) === 0
            ? `Nothing is late. ${Number(late?.soon ?? 0)} shipments are due in the next fortnight.`
            : `${Number(late?.late)} shipments are past the date the supplier gave, and ${Number(late?.soon ?? 0)} more are due inside a fortnight. Chase the late ones before they become empty shelves.`,
          action: "Open shipments",
          href: "/dashboard/shipments",
        });

        /* supplier dependency: one supplier going quiet is a real risk */
        const sup = await store.query<{ supplier_code: string | null; name: string | null; value: number | null; lines: number }>(
          `SELECT p.supplier_code, s.name, SUM(f.value) AS value, COUNT(*) AS lines
             FROM fact_month f
             JOIN parts p ON p.part_no = f.part_no
             LEFT JOIN suppliers s ON s.code = p.supplier_code
             JOIN locations l ON l.code = f.location_code
            WHERE f.month >= ? AND p.supplier_code IS NOT NULL${scope.clause("f.location_code")}
            GROUP BY p.supplier_code, s.name ORDER BY 3 DESC LIMIT 10`, [windowCut, ...scope.params]);
        const supTotal = sup.reduce((a, r) => a + Number(r.value ?? 0), 0);
        const supShare = supTotal > 0 && sup[0] ? round1((Number(sup[0].value ?? 0) / supTotal) * 100) : null;

        out.push({
          key: "supplier_dependency", theme: "risk",
          title: "How much of what we sell comes from one supplier",
          value: supShare, unit: "%",
          tone: supShare === null ? "neutral" : supShare > 40 ? "warn" : "good",
          detail: supShare === null
            ? "No part on record carries a supplier, so dependency cannot be worked out."
            : `${sup[0].name ?? sup[0].supplier_code} is behind ${supShare}% of three months of sales. ${supShare > 35 ? "If their lead time slips, so does a third of the counter — worth a second source on the fast lines." : "No single supplier dominates."}`,
          action: "Open suppliers",
          href: "/dashboard/suppliers",
          bars: sup.map((r) => ({
            label: r.name ?? r.supplier_code ?? "Not named",
            value: Math.round(Number(r.value ?? 0)),
            note: supTotal > 0 ? `${round1((Number(r.value ?? 0) / supTotal) * 100)}% of sales` : null,
          })),
          barsLabel: "Three-month sales by supplier",
          reason: supShare === null ? "No supplier on the part record." : null,
        });

        /* returns — the counter's own quality signal */
        const ret = await store.query<{ month: string; returned: number | null; sold: number | null }>(
          `SELECT m.month,
                  SUM(CASE WHEN m.kind = 'return' THEN m.qty ELSE 0 END) AS returned,
                  SUM(CASE WHEN m.kind IN ('sale','issue') THEN -m.qty ELSE 0 END) AS sold
             FROM movements m
            WHERE m.month >= ?${scope.clause("m.location_code")}
            GROUP BY m.month ORDER BY m.month`, [months[months.length - 7], ...scope.params]);
        const retSeries = ret.map((r) => ({
          x: monthLabel(r.month),
          y: Number(r.sold ?? 0) > 0 ? round1((Number(r.returned ?? 0) / Number(r.sold)) * 100) : null,
        }));
        const retNow = retSeries[retSeries.length - 1]?.y ?? null;

        out.push({
          key: "returns_rate", theme: "risk",
          title: "Returns as a share of what we sold",
          value: retNow, unit: "%",
          previous: retSeries[retSeries.length - 2]?.y ?? null,
          tone: retNow === null ? "neutral" : retNow > 4 ? "bad" : retNow > 2.5 ? "warn" : "good",
          detail: retNow === null
            ? "Nothing has been sold this month, so a returns rate cannot be worked out."
            : `${retNow}% of units came back this month. Returns are the cheapest quality signal the counter produces: a part that keeps coming back is either wrongly catalogued or wrongly sold.`,
          action: "Open returns and cores",
          href: "/dashboard/returns",
          series: retSeries, seriesLabel: "Returns rate by month",
          reason: retNow === null ? "No sales this month." : null,
        });

        /* ================================================ 6. the people */

        if (u.can(req, "hr.view")) {
          const visas = await store.one<{ n30: number | null; n60: number | null; n90: number | null }>(
            `SELECT SUM(CASE WHEN visa_expires_on <= ? THEN 1 ELSE 0 END) AS n30,
                    SUM(CASE WHEN visa_expires_on <= ? THEN 1 ELSE 0 END) AS n60,
                    SUM(CASE WHEN visa_expires_on <= ? THEN 1 ELSE 0 END) AS n90
               FROM employees
              WHERE status <> 'left' AND visa_expires_on IS NOT NULL`,
            [u.addDays(today, 30), u.addDays(today, 60), u.addDays(today, 90)]);

          out.push({
            key: "visa_window", theme: "people",
            title: "Visas running out inside ninety days",
            value: n(visas?.n90), unit: "count",
            tone: Number(visas?.n30 ?? 0) > 0 ? "bad" : Number(visas?.n90 ?? 0) > 0 ? "warn" : "good",
            detail: Number(visas?.n90 ?? 0) === 0
              ? "No visa on record runs out in the next ninety days."
              : `${Number(visas?.n90)} people inside ninety days, ${Number(visas?.n60 ?? 0)} inside sixty, ${Number(visas?.n30 ?? 0)} inside thirty. This is the one date in the product with a legal deadline attached to a person.`,
            action: "Open the people page",
            href: "/dashboard/hr",
            bars: [
              { label: "Inside 30 days", value: n(visas?.n30) },
              { label: "Inside 60 days", value: n(visas?.n60) },
              { label: "Inside 90 days", value: n(visas?.n90) },
            ],
            barsLabel: "People by renewal window",
          });

          const sales12 = n(mv.get(lastMonth)?.value);
          const heads = await store.one<{ n: number | null }>(
            "SELECT COUNT(*) AS n FROM employees WHERE status <> 'left'");
          const perHead = sales12 && Number(heads?.n ?? 0) > 0 ? Math.round(sales12 / Number(heads?.n)) : null;

          out.push({
            key: "sales_per_head", theme: "people",
            title: "Sales per person, last full month",
            value: perHead, unit: "money",
            tone: "neutral",
            detail: perHead === null
              ? "Either no full month is on record or nobody is on the employee list."
              : `${monthLabel(lastMonth)} came to ${perHead.toLocaleString("en-GB")} for each of the ${Number(heads?.n)} people the group employs. It is a blunt figure, but it is the one that moves when a branch is over-staffed or a counter is short-handed.`,
            action: "Open the people page",
            href: "/dashboard/hr",
          });
        }

        /* The money cards and the sales-side cards are sales figures. HR
           opens the dashboard and must not read the group's takings off it,
           so without sales.view only the stock, risk and people cards stay
           (sales_per_head is takings by another name, so it goes too). */
        const SALES_KEYS = new Set(["sales_per_head", "salesman_spread", "target_attainment", "week_shape",
          "customer_concentration", "quiet_accounts"]);
        const allowed = canSales ? out : out.filter((i) => i.theme !== "money" && !SALES_KEYS.has(i.key));
        /* With nothing loaded at all, the cards would still be drawn from
           empty tables: "Stock that has not moved in a year: 0.00" and a
           count of insights that "need attention". The board says it has
           nothing to read instead. */
        const loaded = await hasAnyData(u, req, "movements", "stock_lines", "fact_month");
        const filtered = !loaded ? [] : theme ? allowed.filter((i) => i.theme === theme) : allowed;
        return u.redact(req, {
          hasData: loaded,
          asOf: loaded ? today : null,
          month: thisMonth,
          source: "computed",
          themes: ["money", "stock", "customers", "people", "risk"],
          insights: filtered,
          note: "Every figure here is read from the same tables the pages use. An insight whose inputs are missing shows no number and says why.",
        });
      },
    },
  };
};
