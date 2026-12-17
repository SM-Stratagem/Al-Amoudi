/** §6 Trends (explore + gallery), Compare, and the Sales summary. */
import type { Ctx, ModuleDef } from "../types.ts";
import { salesThisMonth, salesTotal } from "../measures.ts";

const MEASURES = [
  { key: "units", label: "Units sold" },
  { key: "value", label: "Sales value" },
  { key: "hits", label: "Demand lines" },
  { key: "receipts", label: "Units received" },
  { key: "returns", label: "Units returned" },
] as const;

const SPLITS = [
  { key: "none", label: "Nothing (one line)" },
  /* Region is left off the list: every store is in one region, so the split
     drew a single line. Main store against branch is the split that differs. */
  { key: "kind", label: "Main store or branch" },
  { key: "location", label: "Store" },
  { key: "group", label: "Part group" },
  { key: "brand", label: "Brand" },
  { key: "customer", label: "Customer" },
  { key: "supplier", label: "Supplier" },
] as const;

/* The store's kind as the words the pages use (see KIND_LABEL in measures.ts) */
const KIND_CASE = "CASE l.kind WHEN 'store' THEN 'Main store' WHEN 'branch' THEN 'Branch' ELSE 'Store room' END";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const measureSql: Record<string, string> = {
    units: "SUM(f.units)", value: "SUM(f.value)", hits: "SUM(f.hits)",
    receipts: "SUM(f.receipts)", returns: "SUM(f.returns_units)",
  };

  const splitSql: Record<string, { col: string; join: string }> = {
    none: { col: "'All'", join: "" },
    /* kept so an old link with by=region still draws */
    region: { col: "l.region", join: "" },
    kind: { col: KIND_CASE, join: "" },
    location: { col: "l.name", join: "" },
    group: { col: "p.part_group", join: " JOIN parts p ON p.part_no = f.part_no" },
    brand: { col: "p.brand", join: " JOIN parts p ON p.part_no = f.part_no" },
    supplier: { col: "p.supplier_code", join: " JOIN parts p ON p.part_no = f.part_no" },
    customer: { col: "'All'", join: "" },
  };

  return {
    action: "trends",
    routes: {
      /* Categories (part groups): the level between the whole company and one part. */
      "GET categories/list": async (req) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const from = u.monthsBack(12)[0];
        const rows = await store.query<{ part_group: string; parts: number; units: number; value: number }>(
          `SELECT p.part_group, COUNT(DISTINCT p.part_no) AS parts,
                  COALESCE(SUM(f.units),0) AS units, COALESCE(SUM(f.value),0) AS value
             FROM parts p LEFT JOIN fact_month f ON f.part_no = p.part_no AND f.month >= ?${scope.clause("f.location_code")}
            GROUP BY p.part_group ORDER BY 4 DESC`, [from, ...scope.params]);
        return { from, rows: rows.map((r) => ({ ...r, group: r.part_group, link: { href: `/dashboard/categories/${encodeURIComponent(r.part_group)}` } })),
                 asOf: await u.asOf(req, "movements") };
      },

      "GET categories/one": async (req, _res, q) => {
        u.need(req, "sales.view");
        const group = u.str(q.group);
        if (!group) bad("Say which category.");
        const scope = await u.locationScope(req);
        const cs = await u.customerScope(req);
        const from = u.monthsBack(12)[0];
        const base = `FROM fact_month f JOIN parts p ON p.part_no = f.part_no WHERE p.part_group = ? AND f.month >= ?${scope.clause("f.location_code")}`;
        const args = [group, from, ...scope.params];
        const [months, brands, parts, customers, stock] = await Promise.all([
          store.query<{ month: string; units: number; value: number }>(
            `SELECT f.month, SUM(f.units) AS units, SUM(f.value) AS value ${base} GROUP BY f.month ORDER BY f.month`, args),
          store.query<{ brand: string | null; units: number; value: number }>(
            `SELECT p.brand, SUM(f.units) AS units, SUM(f.value) AS value ${base} GROUP BY p.brand ORDER BY 3 DESC LIMIT 10`, args),
          store.query<{ part_no: string; name: string; units: number; value: number }>(
            `SELECT p.part_no, p.name, SUM(f.units) AS units, SUM(f.value) AS value ${base} GROUP BY p.part_no, p.name ORDER BY 4 DESC LIMIT 15`, args),
          store.query<{ code: string; name: string; units: number; value: number }>(
            `SELECT c.code, c.name, SUM(-m.qty) AS units, SUM(COALESCE(m.value,0)) AS value
               FROM movements m JOIN parts p ON p.part_no = m.part_no JOIN customers c ON c.code = m.customer_code
              WHERE p.part_group = ? AND m.kind IN ('sale','issue') AND m.month >= ?${scope.clause("m.location_code")}${cs.clause("m.customer_code")}
              GROUP BY c.code, c.name ORDER BY 4 DESC LIMIT 10`, [group, from, ...scope.params, ...cs.params]),
          store.one<{ units: number; value: number }>(
            `SELECT COALESCE(SUM(sl.on_hand),0) AS units, COALESCE(SUM(sl.on_hand * COALESCE(p.cost,0)),0) AS value
               FROM stock_lines sl JOIN parts p ON p.part_no = sl.part_no
              WHERE p.part_group = ?${scope.clause("sl.location_code")}`, [group, ...scope.params]),
        ]);
        return { group, from, months, brands, stock,
          parts: parts.map((r) => ({ ...r, link: { href: `/dashboard/parts/${encodeURIComponent(r.part_no)}` } })),
          customers: customers.map((r) => ({ ...r, link: { href: `/dashboard/customers/${encodeURIComponent(r.code)}` } })),
          asOf: await u.asOf(req, "movements") };
      },

      "GET trends/options": async (req) => {
        u.need(req, "sales.view");
        return { measures: MEASURES, splits: SPLITS, months: u.monthsBack(24) };
      },

      "GET trends/explore": async (req, _res, q) => {
        u.need(req, "sales.view");
        const measure = u.str(q.metric) ?? "units";
        const split = u.str(q.by) ?? "none";
        if (!measureSql[measure]) bad("That is not a measure we hold.");
        if (!splitSql[split]) bad("That is not a way we can split it.");
        const scope = await u.locationScope(req);
        const from = u.str(q.from) ?? u.monthsBack(13)[0];
        const to = u.str(q.to) ?? u.monthsBack(1)[0];

        if (split === "customer") {
          /* Scoped like every other branch of this route. Without this the
             customer split was counted over the whole group, so one company's
             chart named the sister companies' garages and their units. */
          const rows = await store.query<{ month: string; key: string | null; v: number }>(
            `SELECT m.month AS month, c.name AS key, SUM(-m.qty) AS v
               FROM movements m JOIN customers c ON c.code = m.customer_code
              WHERE m.kind IN ('sale','issue') AND m.month >= ? AND m.month <= ?${scope.clause("m.location_code")}
              GROUP BY m.month, c.name ORDER BY m.month`, [from, to, ...scope.params]);
          return shape(rows, from, to, measure, split, await u.asOf(req, "movements"));
        }

        const s = splitSql[split];
        /* "No split" selects the literal 'All' as the key. Postgres refuses a
           constant in GROUP BY, so group by the month alone in that case.
           SQLite accepts either, which is why this only showed up on Neon. */
        const groupBy = s.col.startsWith("'") ? "f.month" : `f.month, ${s.col}`;
        const rows = await store.query<{ month: string; key: string | null; v: number }>(
          `SELECT f.month AS month, ${s.col} AS key, ${measureSql[measure]} AS v
             FROM fact_month f JOIN locations l ON l.code = f.location_code${s.join}
            WHERE f.month >= ? AND f.month <= ?${scope.clause("f.location_code")}
            GROUP BY ${groupBy} ORDER BY f.month`, [from, to, ...scope.params]);
        return shape(rows, from, to, measure, split, await u.asOf(req, "fact_month"));
      },

      "GET trends/gallery": async (req) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const months = u.monthsBack(13);
        const since = months[0];
        const sets: Array<{ key: string; title: string; subtitle: string; rows: unknown }> = [];

        const q1 = await store.query<{ month: string; units: number; value: number }>(
          `SELECT month, SUM(units) AS units, SUM(value) AS value FROM fact_month f
            WHERE month >= ?${scope.clause("f.location_code")} GROUP BY month ORDER BY month`, [since, ...scope.params]);
        sets.push({ key: "sales-trend", title: "Sales over the year", subtitle: "Units and value by month",
          rows: q1.map((r) => ({ month: r.month, units: Number(r.units), value: Number(r.value) })) });

        const q2 = await store.query<{ month: string; kind: string | null; units: number }>(
          `SELECT f.month AS month, ${KIND_CASE} AS kind, SUM(f.units) AS units FROM fact_month f
             JOIN locations l ON l.code = f.location_code
            WHERE f.month >= ?${scope.clause("f.location_code")} GROUP BY f.month, ${KIND_CASE} ORDER BY f.month`,
          [since, ...scope.params]);
        sets.push({ key: "by-kind", title: "Units by main store and branch", subtitle: "Where the demand is",
          rows: pivot(q2.map((r) => ({ month: r.month, key: r.kind ?? "Not set", v: Number(r.units) }))) });

        const q3 = await store.query<{ month: string; part_group: string; units: number }>(
          `SELECT f.month AS month, p.part_group, SUM(f.units) AS units FROM fact_month f
             JOIN parts p ON p.part_no = f.part_no JOIN locations l ON l.code = f.location_code
            WHERE f.month >= ?${scope.clause("f.location_code")} GROUP BY f.month, p.part_group ORDER BY f.month`,
          [since, ...scope.params]);
        sets.push({ key: "by-group", title: "Units by part group", subtitle: "Seasonality shows here",
          rows: pivot(q3.map((r) => ({ month: r.month, key: r.part_group, v: Number(r.units) }))) });

        const q4 = await store.query<{ month: string; lines: number; units: number }>(
          `SELECT month, COUNT(*) AS lines, SUM(qty) AS units FROM lost_sales
            WHERE month >= ?${scope.clause("location_code")} GROUP BY month ORDER BY month`, [since, ...scope.params]);
        sets.push({ key: "lost-sales", title: "Lost sales recorded", subtitle: "Lines turned away each month",
          rows: q4.map((r) => ({ month: r.month, lines: Number(r.lines), units: Number(r.units) })) });

        const q5 = await store.query<{ month: string; received: number; sold: number }>(
          `SELECT month, SUM(receipts) AS received, SUM(units) AS sold FROM fact_month f
            WHERE month >= ?${scope.clause("f.location_code")} GROUP BY month ORDER BY month`, [since, ...scope.params]);
        sets.push({ key: "received-vs-sold", title: "Received against sold", subtitle: "Is stock building or draining?",
          rows: q5.map((r) => ({ month: r.month, received: Number(r.received), sold: Number(r.sold) })) });

        const q6 = await store.query<{ month: string; returned: number; sold: number }>(
          `SELECT month, SUM(CASE WHEN kind = 'return' THEN qty ELSE 0 END) AS returned,
                  SUM(CASE WHEN kind IN ('sale','issue') THEN -qty ELSE 0 END) AS sold
             FROM movements WHERE month >= ?${scope.clause("location_code")} GROUP BY month ORDER BY month`,
          [since, ...scope.params]);
        sets.push({ key: "returns", title: "Returns against sales", subtitle: "A rising line needs looking into",
          rows: q6.map((r) => ({ month: r.month, returned: Number(r.returned), sold: Number(r.sold) })) });

        const asOf = await u.asOf(req, "fact_month", "movements", "lost_sales");
        return { sets, months, asOf, hasData: asOf !== null, source: "erp" };
      },

      "GET compare": async (req, _res, q) => {
        u.need(req, "sales.view");
        /* Store by default: every store sits in one region today, so a
           region comparison had one row and nothing to compare. */
        const dimension = u.str(q.dimension) ?? "location";
        const a = u.str(q.a), b = u.str(q.b);
        const scope = await u.locationScope(req);
        const months = u.monthsBack(13);

        const col = { region: "l.region", location: "l.name", kind: KIND_CASE, group: "p.part_group", brand: "p.brand", supplier: "p.supplier_code" }[dimension];
        if (!col) bad("That is not something we can compare.");
        const join = ["group", "brand", "supplier"].includes(dimension) ? " JOIN parts p ON p.part_no = f.part_no" : "";

        const all = await store.query<{ key: string | null; units: number; value: number; hits: number }>(
          `SELECT ${col} AS key, SUM(f.units) AS units, SUM(f.value) AS value, SUM(f.hits) AS hits
             FROM fact_month f JOIN locations l ON l.code = f.location_code${join}
            WHERE f.month >= ?${scope.clause("f.location_code")} GROUP BY ${col} ORDER BY 3 DESC`,
          [months[months.length - 4], ...scope.params]);

        const series = a || b ? await store.query<{ month: string; key: string | null; units: number; value: number }>(
          `SELECT f.month AS month, ${col} AS key, SUM(f.units) AS units, SUM(f.value) AS value
             FROM fact_month f JOIN locations l ON l.code = f.location_code${join}
            WHERE f.month >= ? AND ${col} IN (?, ?)${scope.clause("f.location_code")}
            GROUP BY f.month, ${col} ORDER BY f.month`,
          [months[0], a ?? "", b ?? "", ...scope.params]) : [];

        /* Best and worst only mean something with two or more to rank; one
           row would be marked both. */
        const values = all.map((r) => Number(r.value));
        const best = values.length > 1 ? Math.max(...values) : null;
        const worst = values.length > 1 ? Math.min(...values) : null;
        const asOf = await u.asOf(req, "fact_month");

        return {
          dimension,
          options: all.map((r) => ({ value: r.key ?? "Not set", label: r.key ?? "Not set" })),
          rows: all.map((r) => ({
            key: r.key ?? "Not set",
            units: Number(r.units), value: Number(r.value), hits: Number(r.hits),
            best: Number(r.value) === best, worst: Number(r.value) === worst,
          })),
          series: pivot(series.map((r) => ({ month: r.month, key: r.key ?? "Not set", v: Number(r.value) }))),
          a, b, months,
          hasData: asOf !== null,
          asOf, source: "erp",
        };
      },

      "GET sales/summary": async (req) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const months = u.monthsBack(14);
        const thisMonth = months[months.length - 1];
        const lastMonth = months[months.length - 2];
        const lastYear = months[months.length - 13];

        const byMonth = await store.query<{ month: string; kind: string; units: number; value: number }>(
          `SELECT f.month AS month, l.kind AS kind, SUM(f.units) AS units, SUM(f.value) AS value
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE f.month >= ?${scope.clause("f.location_code")} GROUP BY f.month, l.kind ORDER BY f.month`,
          [months[0], ...scope.params]);

        /* Branch is kind 'branch', main store kind 'store'. Internal store
           rooms do not sell and are left out, where "everything that is not a
           branch" used to count them as the main store. A month with no row
           is null; a month that added up to nought is 0. */
        const pick = (month: string, kind: "branch" | "store") => {
          const hit = byMonth.filter((r) => r.month === month && r.kind === kind);
          return hit.length === 0 ? null : hit.reduce((acc, r) => acc + Number(r.value), 0);
        };

        /* This month is the one definition of "sales this month"
           (server/measures.ts), so it reads the same as Today: to the last
           day with sales, against the same days of last month and of the
           same month a year ago — never fifteen days against thirty-one. */
        const today = ctx.todayIso();
        const branchMtd = await salesThisMonth(store, u, scope, today, { kinds: ["branch"] });
        const mainMtd = await salesThisMonth(store, u, scope, today, { kinds: ["store"] });
        const yearAgoWindow = (mtd: typeof branchMtd) => {
          const from = `${lastYear}-01`;
          const lastDay = Number(u.addDays(`${u.addDays(from, 32).slice(0, 7)}-01`, -1).slice(8, 10));
          return [from, `${lastYear}-${String(Math.min(mtd.days, lastDay)).padStart(2, "0")}`];
        };
        const [byFrom, byTo] = yearAgoWindow(branchMtd);
        const [myFrom, myTo] = yearAgoWindow(mainMtd);

        const topParts = await store.query<{ part_no: string; name: string; now: number; before: number }>(
          `SELECT f.part_no, p.name,
                  SUM(CASE WHEN f.month = ? THEN f.units ELSE 0 END) AS now,
                  SUM(CASE WHEN f.month = ? THEN f.units ELSE 0 END) AS before
             FROM fact_month f JOIN parts p ON p.part_no = f.part_no
             JOIN locations l ON l.code = f.location_code
            WHERE f.month IN (?, ?)${scope.clause("f.location_code")}
            GROUP BY f.part_no, p.name`, [thisMonth, lastMonth, thisMonth, lastMonth, ...scope.params]);
        const moved = topParts.map((p) => ({
          partNo: p.part_no, name: p.name,
          now: Number(p.now), before: Number(p.before), change: Number(p.now) - Number(p.before),
          link: u.link("part", p.part_no, p.part_no),
        }));

        const topVehicles = await store.query<{ make: string; model: string; units: number }>(
          `SELECT v.make, v.model, SUM(f.units) AS units
             FROM fact_month f
             JOIN fitment fi ON fi.part_no = f.part_no
             JOIN vehicles v ON v.id = fi.vehicle_id
             JOIN locations l ON l.code = f.location_code
            WHERE f.month >= ?${scope.clause("f.location_code")}
            GROUP BY v.make, v.model ORDER BY 3 DESC LIMIT 5`, [months[months.length - 4], ...scope.params]);

        const byCustomer = await store.query<{ code: string; name: string; value: number }>(
          `SELECT m.customer_code AS code, c.name, SUM(COALESCE(m.value,0)) AS value
             FROM movements m JOIN customers c ON c.code = m.customer_code
            WHERE m.kind IN ('sale','issue') AND m.month >= ?${scope.clause("m.location_code")}
            GROUP BY m.customer_code, c.name
            ORDER BY 3 DESC LIMIT 10`, [months[months.length - 4], ...scope.params]);

        const byRegion = await store.query<{ region: string | null; value: number; units: number }>(
          `SELECT l.region, SUM(f.value) AS value, SUM(f.units) AS units
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE f.month >= ?${scope.clause("f.location_code")} GROUP BY l.region ORDER BY 2 DESC`,
          [months[months.length - 4], ...scope.params]);

        return {
          /* counter is the branches and trade the main stores: the keys
             predate the Main store / Branch wording */
          counter: { now: branchMtd.value, lastMonth: branchMtd.previous,
            lastYear: await salesTotal(store, scope, byFrom, byTo, ["branch"]), days: branchMtd.days, to: branchMtd.to,
            reason: branchMtd.reason },
          trade: { now: mainMtd.value, lastMonth: mainMtd.previous,
            lastYear: await salesTotal(store, scope, myFrom, myTo, ["store"]), days: mainMtd.days, to: mainMtd.to,
            reason: mainMtd.reason },
          byMonth: months.map((m) => ({
            month: m,
            counter: pick(m, "branch"),
            trade: pick(m, "store"),
          })),
          rising: moved.filter((m) => m.change > 0).sort((a, b) => b.change - a.change).slice(0, 5),
          falling: moved.filter((m) => m.change < 0).sort((a, b) => a.change - b.change).slice(0, 5),
          topVehicles: topVehicles.map((v) => ({ make: v.make, model: v.model, units: Number(v.units) })),
          byCustomer: byCustomer.map((c) => ({
            code: c.code, name: c.name, value: Number(c.value),
            link: u.link("customer", c.code, c.name),
          })),
          byRegion: byRegion.map((r) => ({ region: r.region ?? "Not set", value: Number(r.value), units: Number(r.units) })),
          months,
          hasData: (await u.asOf(req, "movements")) !== null,
          asOf: await u.asOf(req, "fact_month", "movements"), source: "erp",
        };
      },
    },
  };

  function pivot(rows: Array<{ month: string; key: string; v: number }>) {
    const months = [...new Set(rows.map((r) => r.month))].sort();
    const keysAll = [...new Set(rows.map((r) => r.key))];
    const totals = new Map<string, number>();
    for (const r of rows) totals.set(r.key, (totals.get(r.key) ?? 0) + r.v);
    const top = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k);
    const other = keysAll.filter((k) => !top.includes(k));
    return {
      keys: other.length ? [...top, "Other"] : top,
      rows: months.map((month) => {
        const row: Record<string, string | number | null> = { month };
        for (const k of top) {
          const f = rows.find((r) => r.month === month && r.key === k);
          row[k] = f ? f.v : null;
        }
        if (other.length) {
          const sum = rows.filter((r) => r.month === month && other.includes(r.key)).reduce((a, r) => a + r.v, 0);
          row.Other = sum || null;
        }
        return row;
      }),
    };
  }

  function shape(rows: Array<{ month: string; key: string | null; v: number }>, from: string, to: string, measure: string, split: string, asOf: string | null) {
    const p = pivot(rows.map((r) => ({ month: r.month, key: r.key ?? "Not set", v: Number(r.v ?? 0) })));
    return {
      measure, measureLabel: MEASURES.find((m) => m.key === measure)?.label ?? measure,
      split, splitLabel: SPLITS.find((s) => s.key === split)?.label ?? split,
      from, to, ...p,
      total: p.rows.length,
      empty: p.rows.length === 0 ? "Nothing was recorded over that period for this choice." : null,
      /* asOf is null only when nothing at all has been loaded */
      hasData: asOf !== null,
      asOf, source: "erp",
    };
  }
};
