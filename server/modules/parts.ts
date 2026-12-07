/** The part master, movement classes, prices, core charges, the part drawer. */
import type { Ctx, ModuleDef } from "../types.ts";
import type { Param } from "../db.ts";
import { movementClass } from "../../lib/domain/metrics.ts";
import { walkForward, type ChainPart } from "../../lib/domain/supersession.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "parts",
    routes: {
      "GET parts/list": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { limit, offset } = u.page(q);
        const cfg = await store.settings();
        const noMoveMonths = Number(cfg["stock.noMovementMonths"] ?? 12);
        const since = u.monthsBack(noMoveMonths)[0];
        const tab = u.str(q.tab) ?? "current";

        const where: string[] = [];
        const params: Array<string | number> = [];
        if (tab === "current") where.push("p.status IN ('current','upcoming')");
        else if (tab === "superseded") where.push("p.status = 'superseded'");
        else if (tab === "obsolete") where.push("p.status IN ('obsolete','nla')");
        else if (tab === "nomovement") {
          where.push(`NOT EXISTS (SELECT 1 FROM fact_month f WHERE f.part_no = p.part_no AND f.month >= ? AND f.units > 0)`);
          params.push(since);
        }
        for (const [key, col] of [["group", "p.part_group"], ["brand", "p.brand"], ["supplier", "p.supplier_code"],
          ["class", "p.movement_class"], ["suggested", "p.suggested_class"], ["status", "p.status"]] as const) {
          const v = u.str(q[key]);
          if (v) { where.push(`${col} = ?`); params.push(v); }
        }
        const make = u.str(q.make);
        if (make) {
          where.push(`EXISTS (SELECT 1 FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id
                                WHERE f.part_no = p.part_no AND v.make = ?)`);
          params.push(make);
        }
        const search = u.str(q.q);
        if (search) {
          where.push("(LOWER(p.part_no) LIKE ? OR LOWER(p.name) LIKE ? OR LOWER(COALESCE(p.oem_refs,'')) LIKE ? OR COALESCE(p.barcode,'') = ?)");
          const like = `%${search.toLowerCase()}%`;
          params.push(like, like, like, search);
        }
        const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

        const rows = await store.query<Record<string, unknown>>(
          `SELECT p.part_no, p.name, p.part_group, p.brand, p.movement_class, p.suggested_class,
                  p.supplier_code, p.barcode, p.list_price, p.trade_price, p.cost, p.core_charge,
                  p.status, p.superseded_by, p.unit, p.is_reman,
                  (SELECT SUM(COALESCE(sl.on_hand,0)) FROM stock_lines sl WHERE sl.part_no = p.part_no) AS stock,
                  (SELECT MAX(sl.last_demand_on) FROM stock_lines sl WHERE sl.part_no = p.part_no) AS last_demand,
                  (SELECT COUNT(*) FROM fitment f WHERE f.part_no = p.part_no) AS fits
             FROM parts p ${clause}
            ORDER BY p.part_no LIMIT ? OFFSET ?`, [...params, limit, offset],
        );
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM parts p ${clause}`, params);
        const counts = await store.one<{ current: number; superseded: number; obsolete: number }>(
          `SELECT SUM(CASE WHEN status IN ('current','upcoming') THEN 1 ELSE 0 END) AS current,
                  SUM(CASE WHEN status = 'superseded' THEN 1 ELSE 0 END) AS superseded,
                  SUM(CASE WHEN status IN ('obsolete','nla') THEN 1 ELSE 0 END) AS obsolete FROM parts`,
        );

        return {
          rows: rows.map((r) => ({
            partNo: r.part_no, name: r.name, group: r.part_group, brand: r.brand,
            movementClass: r.movement_class, suggestedClass: r.suggested_class,
            supplierCode: r.supplier_code, barcode: r.barcode,
            listPrice: r.list_price === null ? null : Number(r.list_price),
            tradePrice: r.trade_price === null ? null : Number(r.trade_price),
            cost: r.cost === null ? null : Number(r.cost),
            coreCharge: r.core_charge === null ? null : Number(r.core_charge),
            status: r.status, supersededBy: r.superseded_by, unit: r.unit,
            isReman: Number(r.is_reman) === 1,
            stock: r.stock === null ? null : Number(r.stock),
            lastDemandOn: r.last_demand,
            fitsVehicles: Number(r.fits ?? 0),
            link: u.link("part", String(r.part_no), String(r.part_no)),
          })),
          total: Number(total?.n ?? 0),
          counts: {
            current: Number(counts?.current ?? 0),
            superseded: Number(counts?.superseded ?? 0),
            obsolete: Number(counts?.obsolete ?? 0),
          },
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      "GET parts/one": async (req, _res, q) => {
        u.need(req, "stock.view");
        const partNo = u.str(q.partNo);
        if (!partNo) bad("Choose a part first.");
        const p = await store.partByNo(partNo);
        if (!p) bad("We could not find that part.", 404);

        const months = u.monthsBack(24);
        const demand = await store.query<{ month: string; units: number; hits: number }>(
          `SELECT month, SUM(units) AS units, SUM(hits) AS hits FROM fact_month
            WHERE part_no = ? AND month >= ? GROUP BY month ORDER BY month`, [partNo, months[0]] as Param[],
        );
        const byMonth = new Map(demand.map((d) => [d.month, d]));

        const stockRows = await store.query<Record<string, unknown>>(
          `SELECT sl.location_code, l.name, l.kind, l.region, sl.on_hand, sl.on_order, sl.min_shelf, l.tracked_balance
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE sl.part_no = ? AND l.active = 1 ORDER BY l.kind, l.code`, [partNo],
        );

        const fits = await store.query<Record<string, unknown>>(
          `SELECT v.make, v.model, v.variant, v.year_from, v.year_to, v.engine_code, v.parc_count
             FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id
            WHERE f.part_no = ? ORDER BY v.make, v.model LIMIT 400`, [partNo],
        );

        const chainRows = await store.query<{ part_no: string; status: string; superseded_by: string | null; name: string }>(
          "SELECT part_no, status, superseded_by, name FROM parts WHERE superseded_by IS NOT NULL OR part_no = ?", [partNo],
        );
        const allRows = await store.query<{ part_no: string; status: string; superseded_by: string | null; name: string }>(
          "SELECT part_no, status, superseded_by, name FROM parts",
        );
        const by = new Map<string, ChainPart>(allRows.map((r) => [r.part_no, {
          partNo: r.part_no, name: r.name, status: r.status, supersededBy: r.superseded_by,
        }]));
        const forward = walkForward(partNo, by);
        const back = allRows.filter((r) => r.superseded_by === partNo).map((r) => r.part_no);
        void chainRows;

        const orders = await store.query<Record<string, unknown>>(
          `SELECT s.ref, s.stage, s.mode, s.ordered_on, s.eta, sl.qty, sl.received_qty
             FROM shipment_lines sl JOIN shipments s ON s.ref = sl.shipment_ref
            WHERE sl.part_no = ? ORDER BY s.ordered_on DESC LIMIT 20`, [partNo],
        );

        const returnsRows = await store.query<{ return_kind: string | null; units: number }>(
          `SELECT return_kind, SUM(qty) AS units FROM movements
            WHERE part_no = ? AND kind = 'return' GROUP BY return_kind`, [partNo],
        );
        const claims = await store.query<Record<string, unknown>>(
          `SELECT ref, raised_on, closed_on, status, credit_expected, credit_received
             FROM warranty_claims WHERE part_no = ? ORDER BY raised_on DESC LIMIT 10`, [partNo],
        );

        /* prices by customer tier; margin is cost-gated and stripped server-side */
        const tiers = await store.query<{ tier: string | null; discount_pct: number | null }>(
          "SELECT tier, discount_pct FROM price_rules WHERE scope = 'tier' AND part_group = ?", [String(p.part_group)],
        );
        const trade = p.trade_price === null ? null : Number(p.trade_price);
        const cost = p.cost === null ? null : Number(p.cost);
        const prices = tiers.map((t) => {
          const net = trade === null ? null : trade * (1 - Number(t.discount_pct ?? 0) / 100);
          return {
            tier: t.tier,
            tradePrice: trade,
            net,
            marginPct: net === null || cost === null || net === 0 ? null : ((net - cost) / net) * 100,
          };
        });

        const group = await store.one<{ production_days: number; transit_days: number }>(
          "SELECT production_days, transit_days FROM part_groups WHERE name = ?", [String(p.part_group)],
        );
        const supLead = p.supplier_code
          ? await store.query<{ mode: string; production_days: number | null; transit_days: number | null; source: string }>(
              "SELECT mode, production_days, transit_days, source FROM supplier_lead_times WHERE supplier_code = ?", [String(p.supplier_code)])
          : [];

        return {
          part: {
            partNo: p.part_no, name: p.name, group: p.part_group, subGroup: p.sub_group,
            brand: p.brand, oemRefs: String(p.oem_refs ?? "").split(",").filter(Boolean),
            barcode: p.barcode, unit: p.unit,
            packInner: p.pack_inner, packOuter: p.pack_outer,
            weightKg: p.weight_kg === null ? null : Number(p.weight_kg),
            volumeM3: p.volume_m3 === null ? null : Number(p.volume_m3),
            hazmat: Number(p.hazmat) === 1,
            supplierCode: p.supplier_code,
            listPrice: p.list_price === null ? null : Number(p.list_price),
            tradePrice: trade, cost,
            coreCharge: p.core_charge === null ? null : Number(p.core_charge),
            isReman: Number(p.is_reman) === 1,
            status: p.status, supersededBy: p.superseded_by,
            movementClass: p.movement_class, suggestedClass: p.suggested_class,
            launchedOn: p.launched_on, obsoletedOn: p.obsoleted_on,
            productionDays: p.production_days,
          },
          chain: {
            parts: [...back.reverse(), ...forward.parts].map((code) => ({
              partNo: code, name: by.get(code)?.name ?? code,
              status: by.get(code)?.status ?? "current", current: code === partNo,
            })),
            looped: forward.looped, loopAt: forward.loopAt,
          },
          leadTimes: (supLead.length ? supLead : [{ mode: "sea", production_days: null, transit_days: null, source: "group" }]).map((l) => ({
            mode: l.mode,
            productionDays: l.production_days ?? p.production_days ?? group?.production_days ?? null,
            transitDays: l.transit_days ?? group?.transit_days ?? null,
            source: p.production_days !== null ? "this part" : l.production_days !== null ? `supplier (${l.source})` : "its part group",
          })),
          demand: months.map((m) => ({
            month: m,
            units: byMonth.has(m) ? Number(byMonth.get(m)?.units) : null,
            hits: byMonth.has(m) ? Number(byMonth.get(m)?.hits) : null,
          })),
          stock: stockRows.map((r) => ({
            locationCode: r.location_code, locationName: r.name, kind: r.kind, region: r.region,
            onHand: Number(r.tracked_balance) === 1 ? (r.on_hand === null ? null : Number(r.on_hand)) : null,
            onOrder: Number(r.on_order ?? 0),
            minShelf: r.min_shelf === null ? null : Number(r.min_shelf),
            tracked: Number(r.tracked_balance) === 1,
          })),
          fitment: fits.map((v) => ({
            make: v.make, model: v.model, variant: v.variant,
            yearFrom: v.year_from, yearTo: v.year_to, engineCode: v.engine_code,
            parcCount: v.parc_count === null ? null : Number(v.parc_count),
          })),
          prices,
          orders: orders.map((o) => ({
            ref: o.ref, stage: o.stage, mode: o.mode, orderedOn: o.ordered_on, eta: o.eta,
            qty: Number(o.qty), receivedQty: Number(o.received_qty),
            link: u.link("shipment", String(o.ref), String(o.ref)),
          })),
          returns: returnsRows.map((r) => ({ kind: r.return_kind ?? "wrong_part", units: Number(r.units) })),
          claims: claims.map((c) => ({
            ref: c.ref, raisedOn: c.raised_on, closedOn: c.closed_on, status: c.status,
            creditExpected: c.credit_expected === null ? null : Number(c.credit_expected),
            creditReceived: c.credit_received === null ? null : Number(c.credit_received),
          })),
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      /** Suggested classes: preview first, then apply. Always audited. */
      "GET parts/classes/preview": async (req, _res, q) => {
        u.need(req, "stock.view");
        const onlyBlank = q.onlyBlank === "1";
        const rows = await store.query<{ part_no: string; name: string; movement_class: string | null; suggested_class: string | null }>(
          `SELECT part_no, name, movement_class, suggested_class FROM parts
            WHERE suggested_class IS NOT NULL
              AND (movement_class IS NULL OR movement_class <> suggested_class)
              ${onlyBlank ? "AND movement_class IS NULL" : ""}
            ORDER BY part_no LIMIT 500`,
        );
        const total = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM parts WHERE suggested_class IS NOT NULL
             AND (movement_class IS NULL OR movement_class <> suggested_class)
             ${onlyBlank ? "AND movement_class IS NULL" : ""}`,
        );
        return {
          rows: rows.map((r) => ({
            partNo: r.part_no, name: r.name, from: r.movement_class, to: r.suggested_class,
            link: u.link("part", r.part_no, r.part_no),
          })),
          total: Number(total?.n ?? 0),
        };
      },

      "POST parts/classes/apply": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { onlyBlank?: boolean };
        const r = await store.run(
          `UPDATE parts SET movement_class = suggested_class
            WHERE suggested_class IS NOT NULL
              AND (movement_class IS NULL OR movement_class <> suggested_class)
              ${b.onlyBlank ? "AND movement_class IS NULL" : ""}`,
        );
        ctx.markDirty();
        return { changed: r.changes, message: `${r.changes} parts now use their suggested class.` };
      },

      "PUT parts/one": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const partNo = u.str(b.partNo);
        if (!partNo) bad("Choose a part first.");
        const allowed: Array<[string, string]> = [
          ["name", "name"], ["movementClass", "movement_class"], ["barcode", "barcode"],
          ["listPrice", "list_price"], ["tradePrice", "trade_price"], ["cost", "cost"],
          ["coreCharge", "core_charge"], ["productionDays", "production_days"],
          ["supplierCode", "supplier_code"], ["status", "status"], ["supersededBy", "superseded_by"],
        ];
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        for (const [key, col] of allowed) {
          if (!(key in b)) continue;
          if (/price|cost|core|Days/i.test(key) && u.can(req, "cost.view") === false && /cost/i.test(key)) {
            bad("You do not have access to change costs.", 403);
          }
          sets.push(`${col} = ?`);
          const v = b[key];
          params.push(v === "" || v === undefined ? null : (v as string | number));
        }
        if (sets.length === 0) bad("Nothing to change.");
        params.push(partNo);
        await store.run(`UPDATE parts SET ${sets.join(", ")} WHERE part_no = ?`, params);
        ctx.markDirty();
        return { ok: true, message: "Saved." };
      },

      "GET parts/filters": async (req) => {
        u.need(req, "stock.view");
        const groups = await store.query<{ part_group: string; n: number }>(
          "SELECT part_group, COUNT(*) AS n FROM parts GROUP BY part_group ORDER BY part_group");
        const brands = await store.query<{ brand: string | null; n: number }>(
          "SELECT brand, COUNT(*) AS n FROM parts WHERE brand IS NOT NULL GROUP BY brand ORDER BY brand");
        const suppliers = await store.query<{ code: string; name: string }>(
          "SELECT code, name FROM suppliers ORDER BY name");
        const makes = await store.query<{ make: string }>(
          "SELECT DISTINCT make FROM vehicles ORDER BY make");
        return {
          groups: groups.map((g) => ({ value: g.part_group, label: g.part_group, count: Number(g.n) })),
          brands: brands.map((b) => ({ value: b.brand, label: b.brand, count: Number(b.n) })),
          suppliers: suppliers.map((s) => ({ value: s.code, label: s.name })),
          makes: makes.map((m) => ({ value: m.make, label: m.make })),
        };
      },
    },

    api: {
      async classFor(partNo: string, locationCode: string) {
        const row = await store.one<{ hits: number }>(
          `SELECT SUM(hits) AS hits FROM fact_month
            WHERE part_no = ? AND location_code = ? AND month >= ?`,
          [partNo, locationCode, u.monthsBack(12)[0]],
        );
        return movementClass({ hitsPerYear: row?.hits === null ? null : Number(row?.hits ?? 0) });
      },
    },
  };
};
