/** The part master, movement classes, prices, core charges, the part drawer. */
import type { Ctx, ModuleDef } from "../types.ts";
import type { Param } from "../db.ts";
import { movementClass } from "../../lib/domain/metrics.ts";
import type { ChainPart } from "../../lib/domain/supersession.ts";

/** The five a part may hold. Anything else is a typo or a bad import. */
const PART_STATUSES = new Set(["current", "upcoming", "superseded", "obsolete", "nla"]);

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;
  /** One chain, read hop by hop — the supersession module owns the walk. */
  const chainOf = (partNo: string) =>
    (ctx.mod.supersession.chainAround as (p: string) =>
      Promise<{ parts: ChainPart[]; looped: boolean; loopAt: string | null }>)(partNo);

  return {
    action: "parts",
    routes: {
      "GET parts/list": async (req, _res, q) => {
        u.need(req, "stock.view");
        /* The catalogue is the group's, but a balance is not. Unscoped, the
           On hand column was the whole group's stock of that part and the
           last demand date was whichever sister company sold one most
           recently — printed under one company's name, beside a date chip
           that names only that company's feed. */
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const cfg = await store.settings();
        const noMoveMonths = Number(cfg["stock.noMovementMonths"] ?? 12);
        const since = u.monthsBack(noMoveMonths)[0];
        const tab = u.str(q.tab) ?? "current";

        const where: string[] = [];
        const params: Array<string | number> = [];
        /* "all" holds back no status. The quality checks count parts whatever
           status they hold, so the page they send you to has to be able to
           show them all, or the count is 37 and the list is 36. */
        if (tab === "all") { /* every status, so nothing is added */ }
        else if (tab === "current") where.push("p.status IN ('current','upcoming')");
        else if (tab === "superseded") where.push("p.status = 'superseded'");
        else if (tab === "obsolete") where.push("p.status IN ('obsolete','nla')");
        else if (tab === "nomovement") {
          where.push(`NOT EXISTS (SELECT 1 FROM fact_month f
                                    WHERE f.part_no = p.part_no AND f.month >= ? AND f.units > 0${scope.clause("f.location_code")})`);
          params.push(since, ...scope.params);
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
                  (SELECT SUM(COALESCE(sl.on_hand,0)) FROM stock_lines sl
                    WHERE sl.part_no = p.part_no${scope.clause("sl.location_code")}) AS stock,
                  (SELECT MAX(sl.last_demand_on) FROM stock_lines sl
                    WHERE sl.part_no = p.part_no${scope.clause("sl.location_code")}) AS last_demand,
                  (SELECT COUNT(*) FROM fitment f WHERE f.part_no = p.part_no) AS fits
             FROM parts p ${clause}
            ORDER BY p.part_no LIMIT ? OFFSET ?`,
          [...scope.params, ...scope.params, ...params, limit, offset],
        );
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM parts p ${clause}`, params);
        const counts = await store.one<{ current: number; superseded: number; obsolete: number; all_statuses: number }>(
          `SELECT SUM(CASE WHEN status IN ('current','upcoming') THEN 1 ELSE 0 END) AS current,
                  SUM(CASE WHEN status = 'superseded' THEN 1 ELSE 0 END) AS superseded,
                  SUM(CASE WHEN status IN ('obsolete','nla') THEN 1 ELSE 0 END) AS obsolete,
                  COUNT(*) AS all_statuses FROM parts`,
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
            all: Number(counts?.all_statuses ?? 0),
          },
          asOf: await u.asOf(req, "stock_lines"), source: "erp",
        };
      },

      "GET parts/one": async (req, _res, q) => {
        u.need(req, "stock.view");
        const partNo = u.str(q.partNo);
        if (!partNo) bad("Choose a part first.");
        const p = await store.partByNo(partNo);
        if (!p) bad("We could not find that part.", 404);

        /* §16.3 rule 3 — every figure on this page is counted over the
           shelves this person may see, never over the whole group's. */
        const scope = await u.locationScope(req);

        const months = u.monthsBack(24);
        const demand = await store.query<{ month: string; units: number; hits: number }>(
          `SELECT month, SUM(units) AS units, SUM(hits) AS hits FROM fact_month
            WHERE part_no = ? AND month >= ?${scope.clause("location_code")}
            GROUP BY month ORDER BY month`, [partNo, months[0], ...scope.params] as Param[],
        );
        const byMonth = new Map(demand.map((d) => [d.month, d]));

        const stockRows = await store.query<Record<string, unknown>>(
          `SELECT sl.location_code, l.name, l.kind, l.region, sl.on_hand, sl.on_order, sl.min_shelf,
                  l.tracked_balance, sl.as_of
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE sl.part_no = ? AND l.active = 1${scope.clause("sl.location_code")}
            ORDER BY l.kind, l.code`, [partNo, ...scope.params] as Param[],
        );

        const fits = await store.query<Record<string, unknown>>(
          `SELECT v.make, v.model, v.variant, v.year_from, v.year_to, v.engine_code, v.parc_count
             FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id
            WHERE f.part_no = ? ORDER BY v.make, v.model LIMIT 400`, [partNo],
        );

        /* The chain is read hop by hop, not by loading the catalogue. */
        const chain = await chainOf(partNo);

        /* An order is scoped by where it is going, the same way the shipments
           page scopes it. Without this a storeman held to one company reads
           another company's inbound orders, references and quantities off the
           part page, while the shipment itself refuses to open for them.

           And both screens that draw this call it "open orders" with an
           "outstanding" column, so an order that is marked received and has
           nothing left to come is finished and does not belong on the list.
           A shipment marked received that is still short stays, because the
           rest of it genuinely has not arrived. */
        const orders = await store.query<Record<string, unknown>>(
          `SELECT s.ref, s.stage, s.mode, s.ordered_on, s.eta, sl.qty, sl.received_qty
             FROM shipment_lines sl JOIN shipments s ON s.ref = sl.shipment_ref
            WHERE sl.part_no = ?
              AND (s.stage <> 'received' OR COALESCE(sl.received_qty, 0) < sl.qty)
              ${scope.clause("s.destination").trim()}
            ORDER BY s.ordered_on DESC LIMIT 20`, [partNo, ...scope.params] as Param[],
        );

        /* A line with no return_kind is a wrong-part return, the same way
           the returns page reads it. Grouping before that is settled gives
           two rows that both say "returned as the wrong part", each holding
           half the figure. */
        const returnsRows = await store.query<{ return_kind: string; units: number }>(
          `SELECT COALESCE(return_kind, 'wrong_part') AS return_kind, SUM(qty) AS units FROM movements
            WHERE part_no = ? AND kind = 'return'${scope.clause("location_code")}
            GROUP BY COALESCE(return_kind, 'wrong_part')`, [partNo, ...scope.params] as Param[],
        );

        /* The last thing that happened to this part, on the shelves this
           person may see. A buyer asks "when did we last touch it?" and the
           monthly chart cannot answer that. */
        const moveRows = await store.query<Record<string, unknown>>(
          `SELECT m.id, m.date, m.kind, m.qty, m.location_code, l.name AS location_name,
                  m.customer_code, m.ref, m.source
             FROM movements m LEFT JOIN locations l ON l.code = m.location_code
            WHERE m.part_no = ?${scope.clause("m.location_code")}
            ORDER BY m.date DESC, m.id DESC LIMIT 25`, [partNo, ...scope.params] as Param[],
        );
        /* A movement names a customer; this reader may not be allowed that
           customer. The movement still happened, so the row stays and the
           name goes. */
        const custScope = await u.customerScope(req);
        const customerSeen = (code: unknown) =>
          code === null || code === undefined || custScope.codes === null
            ? (code ?? null)
            : custScope.codes.includes(String(code)) ? code : null;

        /* Price history. `cost` is a cost field, so it never leaves the
           server for somebody without cost.view — u.redact cannot see it
           here, because the column is called old_value. */
        const seesCost = u.can(req, "cost.view");
        const priceRows = await store.query<{ at: number; field: string; old_value: number | null; new_value: number | null; by_name: string | null }>(
          `SELECT at, field, old_value, new_value, by_name FROM price_history
            WHERE part_no = ? ORDER BY at DESC LIMIT 40`, [partNo],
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
            parts: chain.parts.map((c) => ({
              partNo: c.partNo, name: c.name ?? c.partNo,
              status: c.status, current: c.partNo === partNo,
            })),
            looped: chain.looped, loopAt: chain.loopAt,
          },
          leadTimes: (supLead.length ? supLead : [{ mode: "sea", production_days: null, transit_days: null, source: "group" }]).map((l) => ({
            mode: l.mode,
            productionDays: l.production_days ?? p.production_days ?? group?.production_days ?? null,
            transitDays: l.transit_days ?? group?.transit_days ?? null,
            /* The label has to name whichever number was actually taken, in
               the order the line above takes them. It used to say "this part"
               over a figure read off the supplier's record. */
            source: l.production_days !== null ? `supplier (${l.source})`
              : p.production_days !== null ? "this part"
                : (group?.production_days ?? null) !== null ? "its part group"
                  : "nowhere — nobody has set one",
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
          returns: returnsRows.map((r) => ({ kind: r.return_kind, units: Number(r.units) })),
          movements: moveRows.map((m) => ({
            id: Number(m.id), date: m.date, kind: m.kind, qty: Number(m.qty),
            locationCode: m.location_code, locationName: m.location_name ?? m.location_code,
            customerCode: customerSeen(m.customer_code),
            ref: m.ref, source: m.source,
          })),
          priceHistory: priceRows
            .filter((r) => seesCost || r.field !== "cost")
            .map((r) => ({
              at: Number(r.at), field: r.field,
              from: r.old_value === null ? null : Number(r.old_value),
              to: r.new_value === null ? null : Number(r.new_value),
              byName: r.by_name,
            })),
          priceHistoryNote: priceRows.length === 0
            ? "No price change has been recorded against this part. Prices loaded by the ERP import arrive without a before-and-after, so only changes typed here show up."
            : !seesCost && priceRows.some((r) => r.field === "cost")
              ? "Changes to cost are left out because you do not have access to costs."
              : null,
          scopedTo: scope.codes === null ? null : scope.codes.length,
          /* A part is as fresh as the shelves it sits on. Stamped with today it
             put "ERP · up to date" on an Al Amoudi spark plug whose feed stopped
             on 31 October — on the same screen as a company page saying so.

             And a part no shelf carries has no date at all: 1,653 of the 8,356
             were falling through to today's, so a part nobody has ever filed a
             stock line for wore a green "up to date" over four panels that all
             said "Needs data". Null is the answer; the chip reads "No data
             yet", which is what stock/part already says for the same part. */
          asOf: stockRows.reduce<string | null>(
            (latest, r) => {
              const d = r.as_of === null || r.as_of === undefined ? null : String(r.as_of);
              return d !== null && (latest === null || d > latest) ? d : latest;
            }, null),
          source: "erp",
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

        /* The catalogue is the trust boundary, not the modal that happens to
           be in front of it today. A status nobody recognises, or a part
           marked superseded with nothing to sell instead, breaks the chain
           for every page that walks it. */
        const was = await store.partByNo(partNo);
        if (!was) bad("We could not find that part.", 404);
        const status = "status" in b ? u.str(b.status) : String(was.status);
        if (status === null || !PART_STATUSES.has(status)) {
          bad(`"${b.status}" is not a status a part can hold. Use one of: ${[...PART_STATUSES].join(", ")}.`);
        }
        const replacement = "supersededBy" in b ? u.str(b.supersededBy) : (was.superseded_by as string | null);
        /* A part already in that state is left alone — the quality page
           already lists it, and refusing here would block an unrelated edit
           to its name. What is refused is walking a good part into it. */
        const wasDeadEnd = String(was.status) === "superseded" && !was.superseded_by;
        if (status === "superseded" && !replacement && !wasDeadEnd) {
          bad("A superseded part needs the number that replaced it, or the counter hand is sent to a dead end. Type the replacement, or leave the status as it was.");
        }
        if (replacement && replacement === partNo) {
          bad("A part cannot be replaced by itself. That is a chain with no end, and demand would never stop pooling along it.");
        }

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
