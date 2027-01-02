/** Where is my stock, the stock locator, and the ONE definition of shelf stock
 *  that every other page uses (§16.5 stock / stockdef). */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { stockStatus, weeksOfStock } from "../../lib/domain/metrics.ts";
import type { ChainPart } from "../../lib/domain/supersession.ts";

export interface ShelfLine {
  partNo: string; name: string; group: string; brand: string | null;
  locationCode: string; locationName: string; locationKind: string; region: string | null;
  onHand: number | null; onOrder: number; allocated: number;
  minShelf: number | null; monthlyDemand: number | null;
  weeks: number | null; status: string; carries: boolean;
  asOf: string | null; source: string | null; tracked: boolean;
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;
  /** One chain, read hop by hop — the supersession module owns the walk. */
  const chainOf = (partNo: string) =>
    (ctx.mod.supersession.chainAround as (p: string) =>
      Promise<{ parts: ChainPart[]; looped: boolean; loopAt: string | null }>)(partNo);

  /** The one definition of shelf stock. Every page reads it through here. */
  async function shelf(req: Req, opts: {
    partNo?: string | null; location?: string | null; region?: string | null;
    group?: string | null; q?: string | null; kinds?: string[];
    limit?: number; offset?: number; worstFirst?: boolean;
  }): Promise<{ rows: ShelfLine[]; total: number; asOf: string | null }> {
    const scope = await u.locationScope(req);
    const { months, divisor } = await u.demandSpan(3);
    const where: string[] = ["l.active = 1"];
    const params: Array<string | number> = [];

    if (opts.kinds?.length) {
      where.push(`l.kind IN (${opts.kinds.map(() => "?").join(",")})`);
      params.push(...opts.kinds);
    }
    if (opts.partNo) { where.push("sl.part_no = ?"); params.push(opts.partNo); }
    if (opts.location) { where.push("sl.location_code = ?"); params.push(opts.location); }
    if (opts.region) { where.push("l.region = ?"); params.push(opts.region); }
    if (opts.group) { where.push("p.part_group = ?"); params.push(opts.group); }
    if (opts.q) {
      where.push("(LOWER(p.part_no) LIKE ? OR LOWER(p.name) LIKE ? OR LOWER(COALESCE(p.barcode,'')) LIKE ? OR LOWER(COALESCE(p.oem_refs,'')) LIKE ?)");
      const like = `%${opts.q.toLowerCase()}%`;
      params.push(like, like, like, like);
    }

    const scopeClause = scope.clause("sl.location_code");
    const scopeParams = scope.params;

    const sql = `
      SELECT sl.part_no, p.name, p.part_group, p.brand, sl.location_code, l.name AS location_name,
             l.kind AS location_kind, l.region, l.tracked_balance,
             sl.on_hand, sl.on_order, sl.allocated, sl.min_shelf, sl.carries, sl.as_of, sl.source,
             (SELECT SUM(f.units) FROM fact_month f
               WHERE f.part_no = sl.part_no AND f.location_code = sl.location_code
                 AND f.month >= ?) AS recent_units
        FROM stock_lines sl
        JOIN locations l ON l.code = sl.location_code
        JOIN parts p ON p.part_no = sl.part_no
       WHERE ${where.join(" AND ")}${scopeClause}
       ORDER BY ${opts.worstFirst ? "COALESCE(sl.on_hand, 999999) ASC, sl.part_no, sl.location_code" : "sl.part_no, sl.location_code"}
       LIMIT ? OFFSET ?`;

    const rows = await store.query<Record<string, unknown>>(
      sql, [months[0], ...params, ...scopeParams, opts.limit ?? 50, opts.offset ?? 0],
    );
    const totalRow = await store.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM stock_lines sl
         JOIN locations l ON l.code = sl.location_code
         JOIN parts p ON p.part_no = sl.part_no
        WHERE ${where.join(" AND ")}${scopeClause}`,
      [...params, ...scopeParams],
    );

    const cfg = await store.settings();
    const limits = {
      critical: Number(cfg["stock.criticalWeeks"] ?? 2),
      low: Number(cfg["stock.lowWeeks"] ?? 4),
      over: Number(cfg["stock.overstockWeeks"] ?? 26),
    };

    const out: ShelfLine[] = rows.map((r) => {
      const tracked = Number(r.tracked_balance) === 1;
      const onHand = tracked ? (r.on_hand === null ? null : Number(r.on_hand)) : null;
      const recent = r.recent_units === null ? null : Number(r.recent_units);
      const monthly = recent === null ? null : recent / divisor;
      const weeks = weeksOfStock(onHand, [monthly, monthly, monthly]);
      return {
        partNo: String(r.part_no),
        name: String(r.name),
        group: String(r.part_group),
        brand: r.brand === null ? null : String(r.brand),
        locationCode: String(r.location_code),
        locationName: String(r.location_name),
        locationKind: String(r.location_kind),
        region: r.region === null ? null : String(r.region),
        onHand,
        onOrder: Number(r.on_order ?? 0),
        allocated: Number(r.allocated ?? 0),
        minShelf: r.min_shelf === null ? null : Number(r.min_shelf),
        monthlyDemand: monthly,
        weeks,
        status: stockStatus(onHand, weeks, limits),
        carries: Number(r.carries) === 1,
        asOf: r.as_of === null ? null : String(r.as_of),
        source: r.source === null ? null : String(r.source),
        tracked,
      };
    });

    const asOf = out.reduce<string | null>((a, r) => (r.asOf && (!a || r.asOf > a) ? r.asOf : a), null);
    return { rows: out, total: Number(totalRow?.n ?? 0), asOf };
  }

  return {
    action: "stock",
    routes: {
      "GET stock/search": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { limit, offset } = u.page(q);
        const out = await shelf(req, {
          q: u.str(q.q), group: u.str(q.group), region: u.str(q.region),
          location: u.str(q.branch ?? q.location),
          kinds: q.kinds ? q.kinds.split(",") : ["store", "branch"],
          limit, offset, worstFirst: q.sort !== "code",
        });
        return { ...out, source: "erp" };
      },

      /** One part everywhere: depots, branches, shipments carrying it, and
       *  its supersession chain. This is the stock locator. */
      "GET stock/part": async (req, _res, q) => {
        u.need(req, "stock.view");
        const partNo = u.str(q.partNo);
        if (!partNo) bad("Choose a part first.");

        const part = await store.partByNo(partNo);
        if (!part) bad("We could not find that part.", 404);

        const everywhere = await shelf(req, { partNo, limit: 500 });

        /* the supersession chain, always labelled, never silently merged.
           Read hop by hop: a chain is a handful of codes, and this used to
           load the whole catalogue to find them. */
        const walked = await chainOf(partNo);
        const chain = walked.parts.map((c) => c.partNo);
        const chainDetail = walked.parts.map((c) => ({
          partNo: c.partNo, name: c.name ?? c.partNo, status: c.status, current: c.partNo === partNo,
        }));

        /* Scoped like the shelf list above it: what the superseding codes
           hold is this reader's stock, not the group's. */
        const chainScope = await u.locationScope(req);
        const chainStock = chain.length > 1
          ? await store.query<{ part_no: string; total: number }>(
              `SELECT part_no, SUM(COALESCE(on_hand,0)) AS total FROM stock_lines
                WHERE part_no IN (${chain.map(() => "?").join(",")})${chainScope.clause("location_code")}
                GROUP BY part_no`, [...chain, ...chainScope.params])
          : [];

        const shipments = await store.query<{ ref: string; stage: string; eta: string | null; qty: number; received_qty: number; mode: string }>(
          `SELECT s.ref, s.stage, s.eta, sl.qty, sl.received_qty, s.mode
             FROM shipment_lines sl JOIN shipments s ON s.ref = sl.shipment_ref
            WHERE sl.part_no = ? AND s.stage <> 'received'${chainScope.clause("s.destination")} ORDER BY s.eta`, [partNo, ...chainScope.params],
        );

        return {
          part: {
            partNo: part.part_no, name: part.name, group: part.part_group, brand: part.brand,
            status: part.status, unit: part.unit, barcode: part.barcode,
            listPrice: part.list_price, tradePrice: part.trade_price, cost: part.cost,
            coreCharge: part.core_charge, isReman: Number(part.is_reman) === 1,
            movementClass: part.movement_class, suggestedClass: part.suggested_class,
            supplierCode: part.supplier_code, packInner: part.pack_inner, weightKg: part.weight_kg,
          },
          locations: everywhere.rows,
          asOf: everywhere.asOf,
          source: "erp",
          chain: {
            parts: chainDetail,
            looped: walked.looped,
            loopAt: walked.loopAt,
            stock: chainStock.map((c) => ({ partNo: c.part_no, onHand: Number(c.total) })),
            note: chain.length > 1
              ? "Stock and demand below are for this part alone. The chain is shown so you can jump along it; figures are never merged without a label."
              : null,
          },
          shipments: shipments.map((s) => ({
            ref: s.ref, stage: s.stage, eta: s.eta, mode: s.mode,
            qty: Number(s.qty), receivedQty: Number(s.received_qty),
            link: u.link("shipment", s.ref, s.ref),
          })),
        };
      },

      /** Totals by stage, the health donut, and splits by region/group/brand. */
      "GET stock/overview": async (req) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const clause = scope.clause("sl.location_code");
        const cfg = await store.settings();
        const limits = {
          critical: Number(cfg["stock.criticalWeeks"] ?? 2),
          low: Number(cfg["stock.lowWeeks"] ?? 4),
          over: Number(cfg["stock.overstockWeeks"] ?? 26),
        };

        const stages = await store.query<{ kind: string; units: number; lines: number; untracked: number }>(
          `SELECT l.kind AS kind,
                  SUM(CASE WHEN l.tracked_balance = 1 THEN COALESCE(sl.on_hand,0) ELSE 0 END) AS units,
                  COUNT(*) AS lines,
                  SUM(CASE WHEN l.tracked_balance = 1 THEN 0 ELSE 1 END) AS untracked
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1${clause} GROUP BY l.kind`, scope.params,
        );

        const onOrder = await store.one<{ ordered: number; arriving: number }>(
          `SELECT SUM(CASE WHEN s.stage IN ('ordered','production') THEN sl.qty - sl.received_qty ELSE 0 END) AS ordered,
                  SUM(CASE WHEN s.stage IN ('transit','customs','arriving') THEN sl.qty - sl.received_qty ELSE 0 END) AS arriving
             FROM shipment_lines sl JOIN shipments s ON s.ref = sl.shipment_ref
            WHERE s.stage <> 'received'${scope.clause("s.destination")}`, scope.params,
        );

        const months = await u.demandMonths(3);
        const health = await store.query<{ status: string; n: number }>(
          `SELECT CASE
                    WHEN l.tracked_balance = 0 THEN 'unknown'
                    WHEN sl.on_hand IS NULL THEN 'unknown'
                    WHEN sl.on_hand < 0 THEN 'negative'
                    WHEN sl.on_hand = 0 THEN 'out'
                    ELSE 'held' END AS status, COUNT(*) AS n
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1${clause} GROUP BY 1`, scope.params,
        );

        const byRegion = await store.query<{ region: string | null; units: number; lines: number }>(
          `SELECT l.region AS region,
                  SUM(CASE WHEN l.tracked_balance = 1 THEN COALESCE(sl.on_hand,0) ELSE 0 END) AS units,
                  COUNT(*) AS lines
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1${clause} GROUP BY l.region ORDER BY 2 DESC`, scope.params,
        );

        const byGroup = await store.query<{ part_group: string; units: number; lines: number }>(
          `SELECT p.part_group, SUM(CASE WHEN l.tracked_balance = 1 THEN COALESCE(sl.on_hand,0) ELSE 0 END) AS units,
                  COUNT(*) AS lines
             FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             JOIN parts p ON p.part_no = sl.part_no
            WHERE l.active = 1${clause} GROUP BY p.part_group ORDER BY 2 DESC`, scope.params,
        );

        const byBrand = await store.query<{ brand: string | null; units: number }>(
          `SELECT p.brand, SUM(CASE WHEN l.tracked_balance = 1 THEN COALESCE(sl.on_hand,0) ELSE 0 END) AS units
             FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             JOIN parts p ON p.part_no = sl.part_no
            WHERE l.active = 1${clause} GROUP BY p.brand ORDER BY 2 DESC LIMIT 10`, scope.params,
        );

        const value = u.can(req, "cost.view")
          ? await store.one<{ v: number }>(
              `SELECT SUM(COALESCE(sl.on_hand,0) * COALESCE(p.cost,0)) AS v
                 FROM stock_lines sl
                 JOIN locations l ON l.code = sl.location_code
                 JOIN parts p ON p.part_no = sl.part_no
                WHERE l.active = 1 AND l.tracked_balance = 1 AND p.cost IS NOT NULL${clause}`, scope.params)
          : null;

        const noCost = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM parts WHERE cost IS NULL",
        );

        void months; void limits;
        return {
          stages: stages.map((s) => ({
            kind: s.kind, units: Number(s.units), lines: Number(s.lines),
            untrackedLines: Number(s.untracked),
          })),
          incoming: { ordered: Number(onOrder?.ordered ?? 0), arriving: Number(onOrder?.arriving ?? 0) },
          health: health.map((h) => ({ status: h.status, lines: Number(h.n) })),
          byRegion: byRegion.map((r) => ({ region: r.region, units: Number(r.units), lines: Number(r.lines) })),
          byGroup: byGroup.map((r) => ({ group: r.part_group, units: Number(r.units), lines: Number(r.lines) })),
          byBrand: byBrand.map((r) => ({ brand: r.brand, units: Number(r.units) })),
          stockValue: value === null || value === undefined ? null : Number(value.v),
          stockValueNote: value === null || value === undefined ? null
            : Number(noCost?.n ?? 0) > 0
              ? `${Number(noCost?.n ?? 0)} parts have no cost on record, so they are not in this figure.`
              : null,
          /* The group's newest balance file used to date this page, so a
             company whose feed stopped in October was told its stock was
             as of this morning because a sister company had reported. */
          asOf: await u.asOf(req, "stock_lines"),
          source: "erp",
        };
      },

      /** One branch, every part. */
      "GET stock/branch": async (req, _res, q) => {
        u.need(req, "stock.view");
        const code = u.str(q.branch);
        if (!code) bad("Choose a branch first.");
        if (!(await u.depotVisible(req, code))) bad("You do not have access to that branch.", 403);
        const { limit, offset } = u.page(q);
        const out = await shelf(req, { location: code, limit, offset, worstFirst: true });
        const loc = await store.locationByCode(code);
        return {
          ...out,
          location: loc ? { code: loc.code, name: loc.name, kind: loc.kind, region: loc.region, tracked: Number(loc.tracked_balance) === 1 } : null,
          belowMinimum: out.rows.filter((r) => r.minShelf !== null && r.onHand !== null && r.onHand < r.minShelf).length,
          source: "erp",
        };
      },

      "GET stock/locations": async (req) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT code, name, kind, region, city, lat, lng, tracked_balance, supplies_from,
                  stopped_reporting_on, source_stock, company_code
             FROM locations WHERE active = 1${scope.clause("code")} ORDER BY kind, code`, scope.params,
        );
        return {
          rows: rows.map((r) => ({
            code: r.code, name: r.name, kind: r.kind, region: r.region, city: r.city,
            companyCode: r.company_code,
            lat: r.lat, lng: r.lng,
            tracked: Number(r.tracked_balance) === 1,
            suppliesFrom: r.supplies_from,
            stoppedReportingOn: r.stopped_reporting_on,
            sourceStock: r.source_stock,
          })),
          total: rows.length,
        };
      },
    },

    api: { shelf },
  };
};
