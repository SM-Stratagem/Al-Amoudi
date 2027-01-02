/**
 * The questions an owner asks every morning, each for any period and each
 * downloadable:
 *
 *   sales/breakdown    sales and margin by brand, part group, part, customer,
 *                      salesman or shop, against the period before;
 *   stock/value        what the shelf is worth at cost, by shop, and the stock
 *                      that has not sold (cash tied up), line by line;
 *   customers/lapsed   customers who have gone quiet by their OWN rhythm:
 *                      someone who orders weekly is late after a fortnight,
 *                      someone who orders quarterly is not.
 *
 * Sales are the movement lines every other page adds up (server/measures.ts):
 * sale and issue lines less returns, at selling shops. Margin is over the
 * lines that carry a cost, and is stripped for anyone without cost.view.
 */
import { csvLines } from "../../lib/sx/csv.ts";
import type { Ctx, ModuleDef } from "../types.ts";
import { SALE_KINDS_SQL, latestSaleDay } from "../measures.ts";

const DIMENSIONS = {
  brand: { label: "Brand", key: "COALESCE(NULLIF(p.brand, ''), 'No brand')", name: "COALESCE(NULLIF(p.brand, ''), 'No brand')", join: "" },
  group: { label: "Part group", key: "COALESCE(NULLIF(p.part_group, ''), 'General')", name: "COALESCE(NULLIF(p.part_group, ''), 'General')", join: "" },
  part: { label: "Part", key: "m.part_no", name: "MAX(p.name)", join: "" },
  customer: { label: "Customer", key: "COALESCE(m.customer_code, '')", name: "MAX(c.name)", join: " LEFT JOIN customers c ON c.code = m.customer_code" },
  salesman: { label: "Salesman", key: "COALESCE(m.salesman_code, '')", name: "MAX(e.name)", join: " LEFT JOIN employees e ON e.code = m.salesman_code" },
  shop: { label: "Shop", key: "m.location_code", name: "MAX(l.name)", join: "" },
} as const;
type Dimension = keyof typeof DIMENSIONS;

const csv = (head: string[], rows: unknown[][]) => `\ufeff${csvLines([head, ...rows])}\n`;
const r2 = (n: number) => Math.round(n * 100) / 100;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;
  const DAY = /^\d{4}-\d{2}-\d{2}$/;

  /** from/to as asked, else the month of the last day sales are held for, up to that day. */
  async function period(req: Parameters<typeof u.locationScope>[0], q: Record<string, string>) {
    const scope = await u.locationScope(req);
    const fromQ = u.str(q.from), toQ = u.str(q.to);
    for (const v of [fromQ, toQ]) if (v !== null && (!DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)))) bad("Give the days as YYYY-MM-DD.");
    const latest = await latestSaleDay(store, scope);
    const to = toQ ?? latest ?? ctx.todayIso();
    const from = fromQ ?? `${to.slice(0, 7)}-01`;
    if (from > to) bad("The first day must come before the last.");
    if (u.daysBetween(from, to) > 731) bad("Ask for two years or less at a time.");
    /* the same number of days, ending the day before this period starts */
    const prevTo = u.addDays(from, -1);
    const prevFrom = u.addDays(prevTo, -u.daysBetween(from, to));
    return { scope, from, to, prevFrom, prevTo, latest };
  }

  return {
    routes: {
      "GET sales/breakdown": async (req, res, q) => {
        u.need(req, "sales.view");
        if (q.format === "csv") u.need(req, "export");
        const by = (Object.keys(DIMENSIONS) as Dimension[]).includes(q.by as Dimension) ? q.by as Dimension : "brand";
        const d = DIMENSIONS[by];
        const { scope, from, to, prevFrom, prevTo, latest } = await period(req, q);
        const canCost = u.can(req, "cost.view");
        const sql = (withNames: boolean) =>
          `SELECT ${d.key} AS k${withNames ? `, ${d.name} AS name` : ""},
                  SUM(COALESCE(m.value, 0)) AS sales,
                  SUM(CASE WHEN m.cost_value IS NULL THEN 0 ELSE COALESCE(m.value, 0) END) AS costed,
                  SUM(COALESCE(m.cost_value, 0)) AS cost,
                  SUM(CASE WHEN m.cost_value IS NULL THEN 0 ELSE 1 END) AS costed_lines,
                  SUM(-m.qty) AS units, COUNT(*) AS lines
             FROM movements m JOIN locations l ON l.code = m.location_code JOIN parts p ON p.part_no = m.part_no${d.join}
            WHERE m.kind IN ${SALE_KINDS_SQL} AND m.date >= ? AND m.date <= ? AND l.kind IN ('store','branch')${scope.clause("m.location_code")}
            GROUP BY ${d.key}`;
        const now = await store.query<Record<string, unknown>>(sql(true), [from, to, ...scope.params]);
        const before = new Map((await store.query<{ k: string; sales: number }>(sql(false), [prevFrom, prevTo, ...scope.params])).map((r) => [String(r.k), Number(r.sales)]));
        const total = now.reduce((a, r) => a + Number(r.sales ?? 0), 0);
        const rows = now.map((r) => {
          const k = String(r.k ?? "");
          const sales = Number(r.sales ?? 0), costed = Number(r.costed ?? 0), cost = Number(r.cost ?? 0);
          const hasCost = Number(r.costed_lines ?? 0) > 0;
          const prev = before.get(k) ?? null;
          return {
            key: k,
            name: by === "customer" && !k ? "Cash and walk-in" : by === "salesman" && !k ? "No salesman named" : String(r.name ?? k),
            sales: r2(sales), share: total ? sales / total : null,
            units: Number(r.units ?? 0), lines: Number(r.lines ?? 0),
            previous: prev === null ? null : r2(prev), change: prev ? (sales - prev) / Math.abs(prev) : null,
            /* over the lines that carry a cost only; null when none does */
            cost: hasCost ? r2(cost) : null, margin: hasCost ? r2(costed - cost) : null, marginPct: hasCost && costed ? (costed - cost) / costed : null,
          };
        }).sort((a, b) => b.sales - a.sales);

        if (q.format === "csv") {
          res.headers["content-type"] = "text/csv; charset=utf-8";
          res.headers["content-disposition"] = `attachment; filename="sales-by-${by}-${from}-to-${to}.csv"`;
          const head = [d.label, "Code", "Sales", "Share", "Units", "Lines", "Previous period", "Change", ...(canCost ? ["Cost", "Margin", "Margin %"] : [])];
          return { raw: csv(head, rows.map((r) => [r.name, r.key, r.sales, r.share === null ? "" : r2(r.share * 100), r.units, r.lines, r.previous, r.change === null ? "" : r2(r.change * 100),
            ...(canCost ? [r.cost, r.margin, r.marginPct === null ? "" : r2(r.marginPct * 100)] : [])])), headers: res.headers };
        }
        const costedAll = rows.reduce((a, r) => a + (r.margin === null ? 0 : r.margin + (r.cost ?? 0)), 0);
        const marginAll = rows.reduce((a, r) => a + (r.margin ?? 0), 0);
        const limit = Math.min(500, Math.max(1, Number(q.limit) || 200));
        return {
          by, label: d.label, dimensions: Object.entries(DIMENSIONS).map(([key, v]) => ({ key, label: v.label })),
          from, to, prevFrom, prevTo, lastSaleDay: latest,
          rows: rows.slice(0, limit), total: rows.length,
          totals: { sales: r2(total), margin: costedAll ? r2(marginAll) : null, marginPct: costedAll ? marginAll / costedAll : null,
            previous: r2([...before.values()].reduce((a, b) => a + b, 0)) },
          canCost,
        };
      },

      "GET stock/value": async (req, res, q) => {
        u.need(req, "stock.view");
        if (q.format === "csv") u.need(req, "export");
        const scope = await u.locationScope(req);
        const months = Math.min(36, Math.max(1, Number(q.months) || 6));
        const window = await u.demandMonths(months);
        const canCost = u.can(req, "cost.view");
        /* ONE definition: units actually on the shelf (above nought) at shops whose balance is tracked, at the part's cost. */
        const base = `FROM stock_lines sl JOIN locations l ON l.code = sl.location_code JOIN parts p ON p.part_no = sl.part_no
                     WHERE l.active = 1 AND l.tracked_balance = 1 AND COALESCE(sl.on_hand, 0) > 0${scope.clause("sl.location_code")}`;
        const byShop = await store.query<Record<string, unknown>>(
          `SELECT l.code, MAX(l.name) AS name, MAX(l.company_code) AS company, COUNT(*) AS lines, SUM(sl.on_hand) AS units,
                  SUM(sl.on_hand * COALESCE(p.cost, 0)) AS value, SUM(CASE WHEN p.cost IS NULL THEN 1 ELSE 0 END) AS uncosted
             ${base} GROUP BY l.code ORDER BY 6 DESC`, scope.params);
        /* not sold in the window: nothing in the monthly table for that part at that shop since its first month */
        const dead = await store.query<Record<string, unknown>>(
          `SELECT sl.part_no, p.name, p.part_group, p.brand, sl.location_code, l.name AS shop, sl.on_hand, p.cost,
                  sl.on_hand * COALESCE(p.cost, 0) AS value, sl.last_demand_on, sl.last_receipt_on
             ${base}
              AND NOT EXISTS (SELECT 1 FROM fact_month f WHERE f.part_no = sl.part_no AND f.location_code = sl.location_code AND f.month >= ? AND f.units > 0)
            ORDER BY 9 DESC, sl.part_no LIMIT 5000`, [...scope.params, window[0]]);
        const deadTotal = await store.one<{ lines: number; value: number; units: number }>(
          `SELECT COUNT(*) AS lines, SUM(sl.on_hand * COALESCE(p.cost, 0)) AS value, SUM(sl.on_hand) AS units ${base}
              AND NOT EXISTS (SELECT 1 FROM fact_month f WHERE f.part_no = sl.part_no AND f.location_code = sl.location_code AND f.month >= ? AND f.units > 0)`,
          [...scope.params, window[0]]);
        const rows = dead.map((r) => ({
          partNo: r.part_no, name: r.name, group: r.part_group, brand: r.brand, locationCode: r.location_code, shop: r.shop,
          onHand: Number(r.on_hand), cost: r.cost === null ? null : Number(r.cost), stockValue: r2(Number(r.value ?? 0)),
          lastSoldOn: r.last_demand_on ? String(r.last_demand_on).slice(0, 10) : null, lastReceivedOn: r.last_receipt_on ? String(r.last_receipt_on).slice(0, 10) : null,
        }));
        if (q.format === "csv") {
          res.headers["content-type"] = "text/csv; charset=utf-8";
          res.headers["content-disposition"] = `attachment; filename="stock-not-sold-in-${months}-months-${ctx.todayIso()}.csv"`;
          return { raw: csv(["Part", "Name", "Group", "Brand", "Shop", "On hand", ...(canCost ? ["Unit cost", "Value at cost"] : []), "Last sold", "Last received"],
            rows.map((r) => [r.partNo, r.name, r.group, r.brand, r.shop, r.onHand, ...(canCost ? [r.cost, r.stockValue] : []), r.lastSoldOn, r.lastReceivedOn])), headers: res.headers };
        }
        const totalValue = byShop.reduce((a, r) => a + Number(r.value ?? 0), 0);
        return {
          months, since: window[0], canCost,
          definition: "Units on the shelf above nought, at shops whose balance is tracked, at each part's cost.",
          stockValue: r2(totalValue), lines: byShop.reduce((a, r) => a + Number(r.lines ?? 0), 0), units: byShop.reduce((a, r) => a + Number(r.units ?? 0), 0),
          uncostedLines: byShop.reduce((a, r) => a + Number(r.uncosted ?? 0), 0),
          shops: byShop.map((r) => ({ code: r.code, name: r.name, company: r.company, lines: Number(r.lines), units: Number(r.units), stockValue: r2(Number(r.value ?? 0)) })),
          notSold: { lines: Number(deadTotal?.lines ?? 0), units: Number(deadTotal?.units ?? 0), stockValue: r2(Number(deadTotal?.value ?? 0)),
            share: totalValue ? Number(deadTotal?.value ?? 0) / totalValue : null },
          rows: rows.slice(0, Math.min(5000, Math.max(1, Number(q.limit) || 500))), asOf: ctx.todayIso(),
        };
      },

      /**
       * Sales that are probably being missed, three ways, each from the
       * invoice lines and nothing else:
       *   customers  a part group most customers of the same kind buy, and this one does not;
       *   shops      a part that sells at other shops and is neither sold nor on the shelf here;
       *   together   parts usually on the same invoice, and how often one was sold without the other.
       */
      "GET sales/gaps": async (req, res, q) => {
        u.need(req, "sales.view");
        if (q.format === "csv") u.need(req, "export");
        const kind = ["customers", "shops", "together"].includes(q.kind) ? q.kind : "customers";
        const scope = await u.locationScope(req);
        const anchor = (await latestSaleDay(store, scope)) ?? ctx.todayIso();
        const file = (head: string[], rows: unknown[][]) => {
          res.headers["content-type"] = "text/csv; charset=utf-8";
          res.headers["content-disposition"] = `attachment; filename="sales-gaps-${kind}-${anchor}.csv"`;
          return { raw: csv(head, rows), headers: res.headers };
        };

        if (kind === "customers") {
          const since = u.addDays(anchor, -365);
          const lines = await store.query<{ customer_code: string; type: string | null; name: string; grp: string | null; value: number }>(
            `SELECT m.customer_code, MAX(c.type) AS type, MAX(c.name) AS name, COALESCE(NULLIF(p.part_group, ''), 'General') AS grp, SUM(COALESCE(m.value, 0)) AS value
               FROM movements m JOIN customers c ON c.code = m.customer_code JOIN parts p ON p.part_no = m.part_no
              WHERE m.kind IN ('sale','issue') AND m.date >= ? AND COALESCE(c.type, '') <> 'counter_cash'${scope.clause("m.location_code")}
              GROUP BY m.customer_code, COALESCE(NULLIF(p.part_group, ''), 'General')`, [since, ...scope.params]);
          const visible = await u.customerScope(req);
          const byCust = new Map<string, { type: string; name: string; groups: Map<string, number>; total: number }>();
          for (const l of lines) {
            const c = byCust.get(l.customer_code) ?? { type: l.type ?? "other", name: l.name, groups: new Map(), total: 0 };
            c.groups.set(String(l.grp), Number(l.value)); c.total += Number(l.value);
            byCust.set(l.customer_code, c);
          }
          /* per kind of customer: how many buy each group, and what a buyer typically spends on it */
          const byType = new Map<string, { n: number; groups: Map<string, number[]> }>();
          for (const c of byCust.values()) {
            const t = byType.get(c.type) ?? { n: 0, groups: new Map() };
            t.n++;
            for (const [g, v] of c.groups) if (v > 0) (t.groups.get(g) ?? t.groups.set(g, []).get(g)!).push(v);
            byType.set(c.type, t);
          }
          const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
          const rows: Array<Record<string, unknown>> = [];
          for (const [code, c] of byCust) {
            if (visible.codes !== null && !visible.codes.includes(code)) continue;
            const t = byType.get(c.type)!;
            if (t.n < 5) continue;                               // too few alike to say what is usual
            for (const [g, spends] of t.groups) {
              const share = spends.length / t.n;
              if (share < 0.5 || (c.groups.get(g) ?? 0) > 0) continue;
              rows.push({ customerCode: code, customer: c.name, type: c.type, group: g, buyersShare: share, buyers: spends.length, alike: t.n,
                typicalSpend: r2(median(spends)), theirSpend: r2(c.total) });
            }
          }
          rows.sort((a, b) => Number(b.typicalSpend) - Number(a.typicalSpend));
          if (q.format === "csv") return file(["Customer", "Code", "Kind", "Part group they do not buy", "Share of similar customers who do", "What a buyer typically spends in a year", "This customer's spend in a year"],
            rows.map((r) => [r.customer, r.customerCode, r.type, r.group, r2(Number(r.buyersShare) * 100), r.typicalSpend, r.theirSpend]));
          return { kind, asOf: anchor, rows: rows.slice(0, 300), total: rows.length, worth: r2(rows.reduce((a, r) => a + Number(r.typicalSpend), 0)),
            rule: "A part group that at least half the customers of the same kind bought in the last 12 months and this customer did not. The figure is what a buyer of that group typically spends in a year." };
        }

        if (kind === "shops") {
          const { months: window, divisor } = await u.demandSpan(6);
          const sold = await store.query<{ part_no: string; location_code: string; units: number; value: number }>(
            `SELECT f.part_no, f.location_code, SUM(f.units) AS units, SUM(COALESCE(f.value, 0)) AS value FROM fact_month f
              WHERE f.month >= ? GROUP BY f.part_no, f.location_code HAVING SUM(f.units) > 0`, [window[0]]);
          const shops = await store.query<{ code: string; name: string }>(
            `SELECT code, name FROM locations WHERE active = 1 AND kind IN ('store','branch') AND tracked_balance = 1${scope.clause("code")}`, scope.params);
          const all = new Set((await store.query<{ code: string }>("SELECT code FROM locations WHERE active = 1 AND kind IN ('store','branch')")).map((l) => l.code));
          const shelf = new Set((await store.query<{ part_no: string; location_code: string }>(
            `SELECT part_no, location_code FROM stock_lines WHERE COALESCE(on_hand, 0) > 0${scope.clause("location_code")}`, scope.params)).map((x) => `${x.part_no}|${x.location_code}`));
          const byPart = new Map<string, Array<{ loc: string; units: number; value: number }>>();
          for (const x of sold) if (all.has(x.location_code)) (byPart.get(x.part_no) ?? byPart.set(x.part_no, []).get(x.part_no)!).push({ loc: x.location_code, units: Number(x.units), value: Number(x.value) });
          const rows: Array<{ partNo: string; locationCode: string; shop: string; sellingShops: number; unitsElsewhere: number; monthlyValue: number }> = [];
          for (const [partNo, at] of byPart) {
            if (at.length < 2) continue;                          // selling in one place is not a pattern
            const monthly = at.reduce((a, x) => a + x.units, 0) / at.length / divisor;
            const price = at.reduce((a, x) => a + x.value, 0) / Math.max(1, at.reduce((a, x) => a + x.units, 0));
            for (const shop of shops) {
              if (at.some((x) => x.loc === shop.code) || shelf.has(`${partNo}|${shop.code}`)) continue;
              rows.push({ partNo, locationCode: shop.code, shop: shop.name, sellingShops: at.length, unitsElsewhere: r2(monthly), monthlyValue: r2(monthly * price) });
            }
          }
          rows.sort((a, b) => Number(b.monthlyValue) - Number(a.monthlyValue));
          const top = rows.slice(0, 500);
          const names = top.length ? await store.query<{ part_no: string; name: string; part_group: string | null; brand: string | null }>(
            `SELECT part_no, name, part_group, brand FROM parts WHERE part_no IN (${[...new Set(top.map((r) => String(r.partNo)))].map(() => "?").join(",")})`,
            [...new Set(top.map((r) => String(r.partNo)))]) : [];
          const named = top.map((r) => { const p = names.find((n) => n.part_no === r.partNo); return { ...r, name: p?.name ?? "", group: p?.part_group ?? null, brand: p?.brand ?? null }; });
          if (q.format === "csv") return file(["Part", "Name", "Group", "Brand", "Shop without it", "Shops selling it", "Units a month at a selling shop", "Sales a month it could add"],
            named.map((r) => [r.partNo, r.name, r.group, r.brand, r.shop, r.sellingShops, r.unitsElsewhere, r.monthlyValue]));
          return { kind, asOf: anchor, since: window[0], rows: named.slice(0, 300), total: rows.length, worth: r2(rows.reduce((a, r) => a + Number(r.monthlyValue), 0)),
            rule: `A part sold at two or more shops since ${window[0]} that this shop neither sold nor has on the shelf. The figure is what an average selling shop makes from it in a month.` };
        }

        /* bought together */
        const since = u.addDays(anchor, -180);
        const lines = await store.query<{ ref: string; location_code: string; date: string; part_no: string }>(
          `SELECT m.ref, m.location_code, m.date, m.part_no FROM movements m
            WHERE m.kind = 'sale' AND m.ref IS NOT NULL AND m.ref <> '' AND m.date >= ?${scope.clause("m.location_code")}`, [since, ...scope.params]);
        const baskets = new Map<string, Set<string>>();
        for (const l of lines) {
          const k = `${l.location_code}|${l.date}|${l.ref}`;
          (baskets.get(k) ?? baskets.set(k, new Set()).get(k)!).add(l.part_no);
        }
        const count = new Map<string, number>(), pair = new Map<string, number>();
        let invoices = 0;
        for (const b of baskets.values()) {
          if (b.size < 2 || b.size > 30) { for (const p of b) count.set(p, (count.get(p) ?? 0) + 1); invoices++; continue; }
          const parts = [...b].sort();
          invoices++;
          for (const p of parts) count.set(p, (count.get(p) ?? 0) + 1);
          for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
            const k = `${parts[i]}|${parts[j]}`;
            pair.set(k, (pair.get(k) ?? 0) + 1);
          }
        }
        const minTogether = Math.max(3, Number(q.min) || 5);
        const rows: Array<{ partNo: string; withPartNo: string; together: number; soldAlone: number; confidence: number; lift: number }> = [];
        for (const [k, n] of pair) {
          if (n < minTogether) continue;
          const [a, b] = k.split("|");
          /* both directions: "with A, B is bought" and the other way round */
          for (const [x, y] of [[a, b], [b, a]]) {
            const confidence = n / count.get(x)!;
            const lift = confidence / (count.get(y)! / invoices);
            if (confidence < 0.25 || lift < 1.5) continue;
            rows.push({ partNo: x, withPartNo: y, together: n, soldAlone: count.get(x)! - n, confidence, lift: r2(lift) });
          }
        }
        rows.sort((a, b) => Number(b.soldAlone) * Number(b.confidence) - Number(a.soldAlone) * Number(a.confidence));
        const top = rows.slice(0, 300);
        const codes = [...new Set(top.flatMap((r) => [String(r.partNo), String(r.withPartNo)]))];
        const names = codes.length ? new Map((await store.query<{ part_no: string; name: string }>(
          `SELECT part_no, name FROM parts WHERE part_no IN (${codes.map(() => "?").join(",")})`, codes)).map((p) => [p.part_no, p.name])) : new Map<string, string>();
        const named = top.map((r) => ({ ...r, name: names.get(String(r.partNo)) ?? "", withName: names.get(String(r.withPartNo)) ?? "" }));
        if (q.format === "csv") return file(["When this is sold", "Name", "This usually goes with it", "Name", "Sold together", "Sold without it", "How often together (%)", "Times more likely than chance"],
          named.map((r) => [r.partNo, r.name, r.withPartNo, r.withName, r.together, r.soldAlone, r2(Number(r.confidence) * 100), r.lift]));
        return { kind, asOf: anchor, since, invoices, rows: named, total: rows.length,
          rule: `Two parts on the same invoice at least ${minTogether} times since ${since}, where one is on at least a quarter of the other's invoices and far more often than chance. "Sold without it" is how many times the counter could have offered the second part.` };
      },

      "GET customers/lapsed": async (req, res, q) => {
        u.need(req, "sales.view");
        if (q.format === "csv") u.need(req, "export");
        const scope = await u.locationScope(req);
        /* "today" is the last day sales are held for: a feed a week behind must not make every customer look late */
        const anchor = (await latestSaleDay(store, scope)) ?? ctx.todayIso();
        const since = u.addDays(anchor, -548);
        const days = await store.query<{ customer_code: string; date: string; value: number; loc: string }>(
          `SELECT m.customer_code, m.date, SUM(COALESCE(m.value, 0)) AS value, MAX(m.location_code) AS loc FROM movements m
            WHERE m.kind IN ('sale','issue') AND m.customer_code IS NOT NULL AND m.date >= ?${scope.clause("m.location_code")}
            GROUP BY m.customer_code, m.date ORDER BY m.customer_code, m.date`, [since, ...scope.params]);
        /* Each shop's own last day of sales: a customer of a shop whose figures stop in June
           is not "quiet since June", we simply do not know. They are judged up to that day. */
        const lastBy = new Map((await store.query<{ location_code: string; d: string }>(
          `SELECT m.location_code, MAX(m.date) AS d FROM movements m WHERE m.kind IN ('sale','issue')${scope.clause("m.location_code")} GROUP BY m.location_code`,
          scope.params)).map((r) => [r.location_code, String(r.d).slice(0, 10)]));
        const by = new Map<string, Array<{ date: string; value: number }>>();
        const upTo = new Map<string, string>();
        for (const d of days) {
          (by.get(d.customer_code) ?? by.set(d.customer_code, []).get(d.customer_code)!).push({ date: String(d.date).slice(0, 10), value: Number(d.value) });
          const shopLast = lastBy.get(d.loc) ?? anchor;
          if (!upTo.has(d.customer_code) || shopLast > upTo.get(d.customer_code)!) upTo.set(d.customer_code, shopLast);
        }
        const yearAgo = u.addDays(anchor, -365);
        const out: Array<{ code: string; usualGapDays: number; lastOrderOn: string; daysQuiet: number; timesLate: number; orders12m: number; sales12m: number }> = [];
        for (const [code, list] of by) {
          if (list.length < 4) continue;                       // no rhythm to speak of yet
          const gaps = list.slice(1).map((d, i) => u.daysBetween(list[i].date, d.date)).sort((a, b) => a - b);
          const usual = gaps[Math.floor(gaps.length / 2)];
          const last = list[list.length - 1].date;
          const quiet = u.daysBetween(last, upTo.get(code) ?? anchor);
          /* late: half as long again as they usually leave it, and at least a fortnight */
          if (quiet <= Math.max(14, Math.round(usual * 1.5)) || quiet > 365) continue;
          const year = list.filter((d) => d.date >= yearAgo);
          out.push({ code, usualGapDays: usual, lastOrderOn: last, daysQuiet: quiet, timesLate: r2(quiet / Math.max(1, usual)),
            orders12m: year.length, sales12m: r2(year.reduce((a, d) => a + d.value, 0)) });
        }
        const names = out.length ? await store.query<{ code: string; name: string; type: string | null; region: string | null; account_manager: string | null }>(
          `SELECT code, name, type, region, NULL AS account_manager FROM customers WHERE code IN (${out.map(() => "?").join(",")})`, out.map((o) => o.code)) : [];
        const visible = await u.customerScope(req);
        const rows = out.filter((o) => names.find((n) => n.code === o.code)?.type !== "counter_cash").map((o) => ({ ...o, name: names.find((n) => n.code === o.code)?.name ?? o.code, type: names.find((n) => n.code === o.code)?.type ?? null,
          region: names.find((n) => n.code === o.code)?.region ?? null }))
          .filter((o) => visible.codes === null || visible.codes.includes(String(o.code)))
          /* the most money at risk first */
          .sort((a, b) => Number(b.sales12m) - Number(a.sales12m));
        if (q.format === "csv") {
          res.headers["content-type"] = "text/csv; charset=utf-8";
          res.headers["content-disposition"] = `attachment; filename="customers-gone-quiet-${anchor}.csv"`;
          return { raw: csv(["Customer", "Code", "Type", "Region", "Usually orders every (days)", "Last order", "Days quiet", "Orders in 12 months", "Sales in 12 months"],
            rows.map((r) => [r.name, r.code, r.type, r.region, r.usualGapDays, r.lastOrderOn, r.daysQuiet, r.orders12m, r.sales12m])), headers: res.headers };
        }
        return {
          asOf: anchor, rows: rows.slice(0, 500), total: rows.length,
          atRisk: r2(rows.reduce((a, r) => a + Number(r.sales12m), 0)),
          rule: "A customer with at least four order days in 18 months, quiet for half as long again as they usually leave between orders (and at least 14 days), counted up to the last day their shop has sales for. Cash counter accounts are left out.",
        };
      },
    },
  };
};
