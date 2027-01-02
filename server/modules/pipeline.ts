/** §6 Supply pipeline — the mode bars, CDC to depot, lead times by group,
 *  buffer stock and location history. */
import type { Ctx, ModuleDef } from "../types.ts";
import { depotSend } from "../../lib/domain/replenish.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "pipeline",
    routes: {
      "GET pipeline/modes": async (req) => {
        u.needAny(req, ["stock.view", "replenishment.view", "shipments.view"]);
        const cfg = await store.settings();
        const production = Number(cfg["shipping.productionDays"] ?? 45);
        const sea = Number(cfg["shipping.seaTransitDays"] ?? 20);
        const air = Number(cfg["shipping.airTransitDays"] ?? 5);
        const road = Number(cfg["shipping.roadTransitDays"] ?? 3);

        const observed = await store.query<{ mode: string; n: number }>(
          "SELECT mode, COUNT(*) AS n FROM shipments WHERE received_on IS NOT NULL GROUP BY mode");
        const obsBy = new Map(observed.map((o) => [o.mode, Number(o.n)]));

        const bar = (mode: string, transit: number) => ({
          mode,
          totalDays: production + transit + road,
          steps: [
            { key: "order", label: "Order placed", days: 0, from: "Set by the company" },
            { key: "production", label: "In production", days: production, from: "Settings, Shipping and lead times" },
            { key: "transit", label: `${mode === "air" ? "Air" : "Sea"} to the distribution centre`, days: transit, from: "Settings, Shipping and lead times" },
            { key: "road", label: "Road to the region", days: road, from: "Settings, Shipping and lead times" },
          ],
          deliveriesMeasured: obsBy.get(mode) ?? 0,
        });

        return {
          rows: [bar("sea", sea), bar("air", air)],
          note: "Each step shows where its number came from. A part, its group or its supplier can override any of them; the reorder sheet says which rule it used.",
          asOf: ctx.todayIso(), source: "computed",
        };
      },

      /** The CDC to depot table: what to send, by road or VOR, with the reason. */
      "GET pipeline/cdc-depot": async (req, _res, q) => {
        u.needAny(req, ["stock.view", "replenishment.view"]);
        const cfg = await store.settings();
        const roadDays = Number(cfg["shipping.roadTransitDays"] ?? 3);
        const airDays = Number(cfg["shipping.airTransitDays"] ?? 5);
        const targetCover = Number(cfg["reorder.targetCoverDays"] ?? 90);
        const fillTarget = Number(cfg["shipping.vorBelowFillRate"] ?? 85);
        const hub = cfg["shipping.hubLocation"] ?? "CDC";
        const today = ctx.todayIso();
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const depot = u.str(q.depot);

        const { months, divisor } = await u.demandSpan(3);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT sl.part_no, p.name, p.part_group, sl.location_code, l.name AS depot_name,
                  l.region, l.tracked_balance, sl.on_hand,
                  (SELECT SUM(f.units) FROM fact_month f
                    WHERE f.part_no = sl.part_no AND f.location_code = sl.location_code AND f.month >= ?) AS recent,
                  (SELECT COALESCE(hub.on_hand, 0) FROM stock_lines hub
                    WHERE hub.part_no = sl.part_no AND hub.location_code = ?) AS hub_stock,
                  (SELECT hl.tracked_balance FROM locations hl WHERE hl.code = ?) AS hub_tracked
             FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             JOIN parts p ON p.part_no = sl.part_no
            WHERE l.kind = 'store' AND l.active = 1${depot ? " AND sl.location_code = ?" : ""}${scope.clause("sl.location_code")}
            ORDER BY sl.part_no LIMIT ? OFFSET ?`,
          [months[0], hub, hub, ...(depot ? [depot] : []), ...scope.params, limit, offset],
        );

        /* branch fill rate per part, per region */
        const branchFill = await store.query<{ part_no: string; region: string | null; carried: number; held: number }>(
          `SELECT sl.part_no, l.region, COUNT(*) AS carried,
                  SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS held
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.kind = 'branch' AND l.active = 1 AND sl.carries = 1
            GROUP BY sl.part_no, l.region`,
        );
        const fillBy = new Map(branchFill.map((f) => [`${f.part_no}|${f.region}`, Number(f.carried) === 0 ? null : Number(f.held) / Number(f.carried)]));

        const out = rows.map((r) => {
          const recent = r.recent === null ? null : Number(r.recent);
          const monthly = recent === null ? null : recent / divisor;
          const daily = monthly === null ? null : monthly / 30.44;
          const stock = Number(r.tracked_balance) === 1 ? (r.on_hand === null ? null : Number(r.on_hand)) : null;
          const fill = fillBy.get(`${r.part_no}|${r.region}`) ?? null;

          const send = depotSend({
            dailyDemand: daily,
            depotStock: stock,
            roadDays, airDays, targetCoverDays: targetCover,
            branchFillRate: fill,
            fillRateTarget: fillTarget,
            today,
          });

          return {
            partNo: r.part_no, name: r.name, group: r.part_group,
            depotCode: r.location_code, depotName: r.depot_name, region: r.region,
            onHand: stock,
            monthlyDemand: monthly,
            coverDays: stock !== null && daily !== null && daily > 0 ? stock / daily : null,
            branchFillRate: fill === null ? null : fill * 100,
            mode: send.available ? send.mode : null,
            unitsToSend: send.available ? send.units : null,
            arrivesOn: send.available ? send.arrivesOn : null,
            reason: send.available ? send.reason : send.reason,
            hubStock: Number(r.hub_tracked) === 1 ? Number(r.hub_stock ?? 0) : null,
            /* Two different silences. A hub that is not tracked is a feed
               problem; a hub that is not a depot at all is a settings one,
               and saying "not tracked" sends somebody to look at the wrong
               thing. Settings still name CDC, which no company owns. */
            hubStockReason: Number(r.hub_tracked) === 1 ? null
              : r.hub_tracked === null || r.hub_tracked === undefined
                ? `Settings name ${hub} as the main store that supplies the others, and there is no store by that code, so we cannot say what it holds.`
                : "The hub balance is not tracked in the ERP, so we cannot say what it holds.",
            link: u.link("part", String(r.part_no), String(r.part_no)),
          };
        });

        return {
          rows: out,
          total: out.length,
          fillRateTarget: fillTarget,
          targetCoverDays: targetCover,
          asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp",
        };
      },

      "GET pipeline/group-lead-times": async (req) => {
        u.needAny(req, ["stock.view", "replenishment.view", "shipments.view"]);
        const rows = await store.query<{ name: string; production_days: number; transit_days: number; service_level: number; ageing_days: number }>(
          "SELECT name, production_days, transit_days, service_level, ageing_days FROM part_groups ORDER BY name");
        const counts = await store.query<{ part_group: string; n: number }>(
          "SELECT part_group, COUNT(*) AS n FROM parts GROUP BY part_group");
        const byGroup = new Map(counts.map((c) => [c.part_group, Number(c.n)]));
        return {
          rows: rows.map((r) => ({
            group: r.name,
            productionDays: Number(r.production_days),
            transitDays: Number(r.transit_days),
            totalDays: Number(r.production_days) + Number(r.transit_days),
            serviceLevel: Number(r.service_level) * 100,
            ageingDays: Number(r.ageing_days),
            parts: byGroup.get(r.name) ?? 0,
          })),
          total: rows.length,
          note: "Saving any of these re-runs the reorder plan, so the sheet updates.",
        };
      },

      "PUT pipeline/group-lead-times": async (req) => {
        u.needAny(req, ["settings.manage", "data.manage"]);
        const b = (req.body ?? {}) as { group?: string; productionDays?: number; transitDays?: number; serviceLevel?: number; ageingDays?: number };
        const group = u.str(b.group);
        if (!group) bad("Choose a part group first.");
        const sets: string[] = [];
        const params: Array<number> = [];
        if (b.productionDays !== undefined) { sets.push("production_days = ?"); params.push(Number(b.productionDays)); }
        if (b.transitDays !== undefined) { sets.push("transit_days = ?"); params.push(Number(b.transitDays)); }
        if (b.serviceLevel !== undefined) { sets.push("service_level = ?"); params.push(Number(b.serviceLevel) / 100); }
        if (b.ageingDays !== undefined) { sets.push("ageing_days = ?"); params.push(Number(b.ageingDays)); }
        if (sets.length === 0) bad("Nothing to change.");
        await store.run(`UPDATE part_groups SET ${sets.join(", ")} WHERE name = ?`, [...params, group]);
        ctx.markDirty();
        return { ok: true, message: "Saved. The reorder plan will pick this up within a minute." };
      },

      /** Each location's safety stock against what it holds. */
      "GET pipeline/buffer": async (req, _res, q) => {
        u.needAny(req, ["stock.view", "replenishment.view"]);
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT pl.part_no, p.name, pl.location_code, l.name AS location_name,
                  pl.on_hand, pl.safety_units, pl.target_units, pl.daily_demand, pl.service_level, pl.lead_days
             FROM plan_lines pl
             JOIN locations l ON l.code = pl.location_code
             JOIN parts p ON p.part_no = pl.part_no
            WHERE 1 = 1${scope.clause("pl.location_code")}
            ORDER BY pl.part_no LIMIT ? OFFSET ?`, [...scope.params, limit, offset],
        );
        const total = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM plan_lines pl WHERE 1 = 1${scope.clause("pl.location_code")}`, scope.params);

        return {
          rows: rows.map((r) => {
            const onHand = r.on_hand === null ? null : Number(r.on_hand);
            const safety = r.safety_units === null ? null : Number(r.safety_units);
            const daily = r.daily_demand === null ? null : Number(r.daily_demand);
            const state = onHand === null || safety === null ? "unknown"
              : onHand < safety * 0.9 ? "below" : onHand > safety * 1.5 ? "above" : "within";
            return {
              partNo: r.part_no, name: r.name,
              locationCode: r.location_code, locationName: r.location_name,
              onHand, safetyUnits: safety,
              targetUnits: r.target_units === null ? null : Number(r.target_units),
              bufferDays: safety !== null && daily && daily > 0 ? safety / daily : null,
              serviceLevel: r.service_level === null ? null : Number(r.service_level) * 100,
              leadDays: r.lead_days,
              state,
              reason: state === "unknown" ? "This location's balance is not tracked, or we have no demand on record." : null,
              link: u.link("part", String(r.part_no), String(r.part_no)),
            };
          }),
          total: Number(total?.n ?? 0),
          formula: "The buffer is how much extra we hold on top of expected demand, so a normal swing in demand or a late delivery does not empty the shelf. It is worked out from how much demand varies, how wrong the forecast usually is, and how much delivery times vary, at the service level set for that part's movement class.",
          asOf: await u.asOf(req, "plan"), source: "plan",
        };
      },

      "GET pipeline/locations": async (req) => {
        u.needAny(req, ["stock.view", "replenishment.view"]);
        const scope = await u.locationScope(req);
        const months = u.monthsBack(12);
        const rows = await store.query<{ location_code: string; name: string; kind: string; tracked: number; month: string; units: number; receipts: number }>(
          `SELECT f.location_code, l.name, l.kind, l.tracked_balance AS tracked,
                  f.month, SUM(f.units) AS units, SUM(f.receipts) AS receipts
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE l.kind = 'store' AND f.month >= ?${scope.clause("f.location_code")}
            GROUP BY f.location_code, l.name, l.kind, l.tracked_balance, f.month ORDER BY f.location_code, f.month`,
          [months[0], ...scope.params],
        );
        const stock = await store.query<{ location_code: string; units: number }>(
          `SELECT location_code, SUM(COALESCE(on_hand,0)) AS units FROM stock_lines GROUP BY location_code`);
        const stockBy = new Map(stock.map((s) => [s.location_code, Number(s.units)]));

        const byLoc = new Map<string, { name: string; kind: string; tracked: boolean; months: Array<{ month: string; units: number; receipts: number }> }>();
        for (const r of rows) {
          const e = byLoc.get(r.location_code) ?? { name: r.name, kind: r.kind, tracked: Number(r.tracked) === 1, months: [] };
          e.months.push({ month: r.month, units: Number(r.units), receipts: Number(r.receipts) });
          byLoc.set(r.location_code, e);
        }

        const span = await u.demandSpan(3);
        return {
          rows: [...byLoc.entries()].map(([code, e]) => {
            const recent = e.months.filter((m) => m.month >= span.months[0]).reduce((a, m) => a + m.units, 0) / span.divisor;
            const held = e.tracked ? stockBy.get(code) ?? 0 : null;
            return {
              code, name: e.name, kind: e.kind, tracked: e.tracked,
              onHand: held,
              monthlyOut: recent,
              coverDays: held !== null && recent > 0 ? (held / recent) * 30.44 : null,
              reason: e.tracked ? null : "This location's balance is not tracked in the ERP.",
              months: months.map((m) => {
                const found = e.months.find((x) => x.month === m);
                return { month: m, units: found ? found.units : null, receipts: found ? found.receipts : null };
              }),
            };
          }),
          total: byLoc.size,
          months,
          asOf: await u.asOf(req, "fact_month", "stock_lines"), source: "erp",
        };
      },
    },
  };
};
