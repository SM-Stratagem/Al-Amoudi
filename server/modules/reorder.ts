/** §6 Reorder sheet and Replenishment — the plan's own figures, the reasons,
 *  fit to budget, approval with a reason when it differs. */
import { atRiskSql } from "../measures.ts";
import type { Ctx, ModuleDef } from "../types.ts";
import * as V from "../validate.ts";
import { fillToTargetCover, fitToBudget, orderPlan, leadTime } from "../../lib/domain/replenish.ts";
import { forecast, type History } from "../../lib/domain/forecast.ts";
import type { MovementClass } from "../../lib/domain/types.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /* Which review bucket a plan line is in. "At risk" is the one definition
     (server/measures.ts), so the bucket is the same count as Today's. */
  const BUCKET_SQL = `CASE
      WHEN pl.on_hand IS NULL THEN 'verify'
      WHEN pl.mode = 'vor' THEN 'needsFaster'
      WHEN ${atRiskSql("pl")} THEN 'atRisk'
      ELSE 'covered' END`;

  async function sheetRows(
    req: Parameters<typeof u.locationScope>[0],
    q: Record<string, string>,
    opts?: { limit?: number; offset?: number; bucket?: string },
  ) {
    const scope = await u.locationScope(req);
    const supplier = u.str(q.supplier);
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (opts?.bucket) { where.push(`${BUCKET_SQL} = ?`); params.push(opts.bucket); }
    if (supplier) { where.push("pl.supplier_code = ?"); params.push(supplier); }
    if (q.onlyNeeded !== "0") where.push("pl.suggested_qty > 0");
    const partNo = u.str(q.partNo);
    if (partNo) { where.push("pl.part_no = ?"); params.push(partNo); }
    const clause = where.length ? ` AND ${where.join(" AND ")}` : "";

    const rows = await store.query<Record<string, unknown>>(
      `SELECT pl.*, p.name, p.part_group, p.pack_inner, p.pack_outer, p.weight_kg, p.volume_m3,
              p.cost, p.unit, p.list_price, l.name AS location_name,
              sup.name AS supplier_name, sup.min_order_value,
              d.qty AS draft_qty, d.reason_for_change,
              a.approved_at, a.approved_qty
         FROM plan_lines pl
         JOIN parts p ON p.part_no = pl.part_no
         JOIN locations l ON l.code = pl.location_code
         LEFT JOIN suppliers sup ON sup.code = pl.supplier_code
         LEFT JOIN reorder_drafts d ON d.part_no = pl.part_no AND d.location_code = pl.location_code
              AND d.supplier_code = COALESCE(pl.supplier_code, '')
         LEFT JOIN approvals a ON a.kind = 'reorder' AND a.ref = pl.part_no || '|' || pl.location_code
        WHERE 1 = 1${clause}${scope.clause("pl.location_code")}
        ORDER BY CASE pl.urgency WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
                 pl.cover_days NULLS LAST, pl.part_no, pl.location_code
        LIMIT ? OFFSET ?`,
      [...params, ...scope.params, opts?.limit ?? 500, opts?.offset ?? 0],
    );
    return rows;
  }

  /** How many lines the sheet has in all, without fetching them. */
  async function sheetCount(req: Parameters<typeof u.locationScope>[0], q: Record<string, string>) {
    const scope = await u.locationScope(req);
    const supplier = u.str(q.supplier);
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (supplier) { where.push("pl.supplier_code = ?"); params.push(supplier); }
    if (q.onlyNeeded !== "0") where.push("pl.suggested_qty > 0");
    const clause = where.length ? ` AND ${where.join(" AND ")}` : "";
    const row = await store.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM plan_lines pl WHERE 1 = 1${clause}${scope.clause("pl.location_code")}`,
      [...params, ...scope.params],
    );
    return Number(row?.n ?? 0);
  }

  return {
    action: "reorder",
    routes: {
      "GET reorder/suppliers": async (req) => {
        u.need(req, "replenishment.view");
        const scope = await u.locationScope(req);
        const rows = await store.query<{ supplier_code: string | null; name: string | null; lines: number; units: number; critical: number }>(
          `SELECT pl.supplier_code, sup.name, COUNT(*) AS lines, SUM(pl.suggested_qty) AS units,
                  SUM(CASE WHEN pl.urgency = 'critical' THEN 1 ELSE 0 END) AS critical
             FROM plan_lines pl LEFT JOIN suppliers sup ON sup.code = pl.supplier_code
            WHERE pl.suggested_qty > 0${scope.clause("pl.location_code")}
            GROUP BY pl.supplier_code, sup.name ORDER BY 5 DESC, 3 DESC`, scope.params,
        );
        return {
          rows: rows.map((r) => ({
            code: r.supplier_code, name: r.name ?? "No supplier set",
            lines: Number(r.lines), units: Number(r.units), critical: Number(r.critical),
          })),
          total: rows.length,
        };
      },

      "GET reorder/sheet": async (req, _res, q) => {
        u.need(req, "replenishment.view");
        const { limit, offset } = u.page(q);
        const rows = await sheetRows(req, q, { limit, offset });
        const total = await sheetCount(req, q);
        const canCost = u.can(req, "cost.view");
        const cfg = await store.settings();
        const targetCover = Number(cfg["reorder.targetCoverDays"] ?? 90);
        const plan = await ctx.getPlan();

        const out = rows.map((r) => {
          const suggested = Number(r.suggested_qty ?? 0);
          const qty = r.draft_qty === null || r.draft_qty === undefined ? suggested : Number(r.draft_qty);
          const pack = r.pack_inner === null ? null : Number(r.pack_inner);
          const warnings: string[] = [];
          if (pack && pack > 1 && qty % pack !== 0) warnings.push(`Not a whole pack of ${pack}.`);
          if (qty < suggested) warnings.push("Below what the plan asks for, so cover will be short.");
          return {
            partNo: r.part_no, name: r.name, group: r.part_group, unit: r.unit,
            locationCode: r.location_code, locationName: r.location_name,
            supplierCode: r.supplier_code, supplierName: r.supplier_name,
            onHand: r.on_hand === null ? null : Number(r.on_hand),
            onOrder: Number(r.on_order ?? 0),
            monthlyDemand: r.monthly_demand === null ? null : Number(r.monthly_demand),
            coverDays: r.cover_days === null ? null : Number(r.cover_days),
            leadDays: r.lead_days === null ? null : Number(r.lead_days),
            leadSource: r.lead_source,
            suggestedQty: suggested,
            qty,
            packSize: pack,
            mode: r.mode, modeReason: r.mode_reason,
            urgency: r.urgency,
            reason: r.reason,
            runsOutOn: r.runs_out_on,
            arrivesOn: r.arrives_on,
            forecastMethod: r.forecast_method,
            weightKg: r.weight_kg === null ? null : Number(r.weight_kg),
            volumeM3: r.volume_m3 === null ? null : Number(r.volume_m3),
            unitCost: canCost ? (r.cost === null ? null : Number(r.cost)) : null,
            approvedAt: r.approved_at,
            approvedQty: r.approved_qty === null ? null : Number(r.approved_qty),
            reasonForChange: r.reason_for_change,
            warnings,
            link: u.link("part", String(r.part_no), String(r.part_no)),
          };
        });

        const knownCost = out.every((r) => r.unitCost !== null);
        const knownWeight = out.every((r) => r.weightKg !== null);
        const totalCartons = out.reduce((a, r) => a + (r.packSize ? Math.ceil(r.qty / r.packSize) : r.qty), 0);

        return {
          rows: out,
          total,
          totals: {
            units: out.reduce((a, r) => a + r.qty, 0),
            cartons: totalCartons,
            volumeM3: out.every((r) => r.volumeM3 !== null)
              ? out.reduce((a, r) => a + (r.volumeM3 as number) * r.qty, 0) : null,
            weightKg: knownWeight ? out.reduce((a, r) => a + (r.weightKg as number) * r.qty, 0) : null,
            cost: canCost && knownCost ? out.reduce((a, r) => a + (r.unitCost as number) * r.qty, 0) : null,
            costNote: canCost && !knownCost
              ? `${u.count(out.filter((r) => r.unitCost === null).length, "line")} ${out.filter((r) => r.unitCost === null).length === 1 ? "has" : "have"} no cost on record, so a money total cannot be worked out.`
              : null,
          },
          minOrderValue: rows[0]?.min_order_value === null || rows[0]?.min_order_value === undefined
            ? null : Number(rows[0].min_order_value),
          targetCoverDays: targetCover,
          planRunAt: plan.at,
          planLines: plan.lines,
          asOf: await u.asOf(req, "plan"), source: "plan",
        };
      },

      /** "Why this quantity?" — generated from the same function that set it. */
      "GET reorder/why": async (req, _res, q) => {
        u.need(req, "replenishment.view");
        const partNo = u.str(q.partNo), location = u.str(q.location);
        if (!partNo || !location) bad("Choose a part and a location first.");
        if (!(await u.depotVisible(req, location))) bad("You do not have access to that location.", 403);

        const pl = await store.one<Record<string, unknown>>(
          "SELECT * FROM plan_lines WHERE part_no = ? AND location_code = ?", [partNo, location]);
        if (!pl) bad("This part has no plan line at that location, so there is nothing to explain. It may have no demand on record.", 404);

        const part = await store.partByNo(partNo);
        const cfg = await store.settings();
        const months = u.monthsBack(24);
        const facts = await store.query<{ month: string; units: number }>(
          "SELECT month, units FROM fact_month WHERE part_no = ? AND location_code = ? AND month >= ?",
          [partNo, location, u.monthsBack(25)[0]],
        );
        const byMonth = new Map(facts.map((f) => [f.month, Number(f.units)]));
        /* as the plan does: forecast from finished months only; the chart below keeps this month so far */
        const { partial } = await u.demandSpan(1);
        const history: History[] = u.monthsBack(25).slice(0, 24).map((m) => ({
          month: m, units: m !== partial && byMonth.has(m) ? (byMonth.get(m) as number) : null,
        }));
        /* as the plan does: demand the shelf could not serve is added back */
        const lostRows = await store.query<{ month: string; qty: number }>(
          "SELECT month, SUM(qty) AS qty FROM lost_sales WHERE reason = 'no_stock' AND part_no = ? AND location_code = ? AND month >= ? GROUP BY month",
          [partNo, location, u.monthsBack(25)[0]]);
        let unserved = 0;
        for (const l of lostRows) {
          const h = history.find((x) => x.month === l.month);
          if (h && h.units !== null) { h.units += Number(l.qty); unserved += Number(l.qty); }
        }

        const f = forecast(history, { forMonth: months[months.length - 1], unservedUnits: unserved });
        const group = await store.one<{ production_days: number; transit_days: number }>(
          "SELECT production_days, transit_days FROM part_groups WHERE name = ?", [String(part?.part_group ?? "")]);
        /* The lead time is worked out for the supplier's USUAL mode. The mode
           on the plan line is the advice, which may be faster; it is explained
           separately in step 4 so the two are never confused. */
        const supplier = part?.supplier_code
          ? await store.one<{ usual_mode: string }>(
              "SELECT usual_mode FROM suppliers WHERE code = ?", [String(part.supplier_code)])
          : undefined;
        const mode = supplier?.usual_mode ?? String(cfg["shipping.usualMode"] ?? "sea");
        const transitByMode: Record<string, number> = {
          sea: Number(cfg["shipping.seaTransitDays"] ?? 20),
          air: Number(cfg["shipping.airTransitDays"] ?? 5),
          road: Number(cfg["shipping.roadTransitDays"] ?? 3),
          vor: Number(cfg["shipping.airTransitDays"] ?? 5),
        };
        const lead = leadTime({
          mode: mode as "sea",
          partProductionDays: part?.production_days === null ? null : Number(part?.production_days),
          groupProductionDays: group?.production_days ?? null,
          groupTransitDays: group?.transit_days ?? null,
          supplierProductionDays: null, supplierTransitDays: null,
          modeTransitDays: transitByMode[mode] ?? transitByMode.sea,
          standardProductionDays: Number(cfg["shipping.productionDays"] ?? 45),
          standardTransitDays: transitByMode.sea,
        });

        const plan = f.available
          ? orderPlan({
              dailyDemand: f.daily,
              forecastErrorPct: f.errorPct,
              stopStartHistory: f.intermittent ? history.map((h) => h.units) : null,
              leadDays: Number(pl.lead_days ?? lead.days),
              reviewDays: Number(cfg["planning.reviewDays"] ?? 7),
              movementClass: (part?.movement_class ?? part?.suggested_class ?? "C") as MovementClass,
              onHand: pl.on_hand === null ? null : Number(pl.on_hand),
              onOrder: Number(pl.on_order ?? 0),
              packSize: part?.pack_inner === null ? null : Number(part?.pack_inner),
            })
          : null;

        return {
          partNo, location,
          forecast: f.available
            ? { monthly: f.monthly, daily: f.daily, method: f.methodLabel, errorPct: f.errorPct, steps: f.steps, summary: f.summary, intermittent: f.intermittent }
            : { available: false, reason: f.reason },
          leadTime: {
            days: Number(pl.lead_days ?? lead.days),
            mode,
            source: pl.lead_source ?? lead.source,
            sourceLabel: lead.sourceLabel,
            steps: lead.steps,
          },
          order: plan && plan.available
            ? { steps: plan.steps, summary: plan.summary, reason: plan.reason, suggestedQty: plan.suggestedQty, targetUnits: plan.targetUnits, safetyUnits: plan.safetyUnits }
            : { available: false, reason: plan ? plan.reason : "We could not forecast demand for this part, so no quantity can be worked out." },
          mode: { mode: pl.mode, usualMode: mode, reason: pl.mode_reason },
          history: months.map((m) => ({ month: m, units: byMonth.has(m) ? byMonth.get(m) : null })),
        };
      },

      "PUT reorder/draft": async (req) => {
        u.need(req, "replenishment.view");
        const b = V.obj(req.body ?? {}, "The line");
        const partNo = V.optStr(b.partNo, "Part", { max: 80 }), location = V.optStr(b.location, "Location", { max: 40 });
        if (!partNo || !location) bad("Choose a part and a location first.");
        const qty = V.optNum(b.qty, "Quantity", { min: 0, max: 10_000_000, int: true }) ?? 0;
        const reason = V.optStr(b.reason, "The reason", { max: 1_000 });
        const supplierCode = V.optStr(b.supplier, "Supplier", { max: 40 }) ?? "";
        if (!(await u.depotVisible(req, location))) bad("You do not have access to that location.", 403);
        await store.run(
          `INSERT INTO reorder_drafts (supplier_code, part_no, location_code, qty, reason_for_change, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (supplier_code, part_no, location_code)
           DO UPDATE SET qty = excluded.qty, reason_for_change = excluded.reason_for_change,
                         updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
          [supplierCode, partNo, location, qty, reason, Date.now(), req.user.id],
        );
        return { ok: true };
      },

      "POST reorder/fill-to-target": async (req) => {
        u.need(req, "replenishment.view");
        const b = V.obj(req.body ?? {}, "The request");
        const cfg = await store.settings();
        const fallback = Number(cfg["reorder.targetCoverDays"] ?? 90);
        const target = V.optNum(b.targetCoverDays, "Target cover", { min: 1, max: 730 })
          ?? (Number.isFinite(fallback) && fallback > 0 ? fallback : 90);
        const supplier = V.optStr(b.supplier, "Supplier", { max: 40 }) ?? "";
        const rows = await sheetRows(req, { supplier, onlyNeeded: "0" }, { limit: 5000 });
        const now = Date.now();
        const writes: Array<[string, string, string, number]> = [];
        for (const r of rows) {
          const qty = fillToTargetCover({
            dailyDemand: r.daily_demand === null ? null : Number(r.daily_demand),
            leadDays: Number(r.lead_days ?? 65),
            targetCoverDays: target,
            onHand: r.on_hand === null ? null : Number(r.on_hand),
            onOrder: Number(r.on_order ?? 0),
            packSize: r.pack_inner === null ? null : Number(r.pack_inner),
          });
          if (qty === null) continue;
          writes.push([String(r.supplier_code ?? ""), String(r.part_no), String(r.location_code), qty]);
        }
        /* All of it or none of it, and in batches: five thousand single
           upserts outside a transaction ran past the time limit on Neon and
           left the sheet half filled with no way to tell which half. */
        const BATCH = 200;
        await store.tx(async (t) => {
          for (let i = 0; i < writes.length; i += BATCH) {
            const chunk = writes.slice(i, i + BATCH);
            await t.run(
              `INSERT INTO reorder_drafts (supplier_code, part_no, location_code, qty, reason_for_change, updated_at, updated_by)
               VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}
               ON CONFLICT (supplier_code, part_no, location_code)
               DO UPDATE SET qty = excluded.qty, reason_for_change = excluded.reason_for_change, updated_at = excluded.updated_at`,
              chunk.flatMap(([sup, part, loc, qty]) => [sup, part, loc, qty, `Filled to ${target} days of cover`, now, req.user.id]),
            );
          }
        });
        const changed = writes.length;
        return { changed, message: `${changed} lines filled to ${target} days of cover.` };
      },

      "POST reorder/fit-to-budget": async (req) => {
        u.need(req, "replenishment.view");
        const b = (req.body ?? {}) as { supplier?: string; budget?: number; unit?: "units" | "money"; apply?: boolean };
        const budget = Number(b.budget);
        if (!Number.isFinite(budget) || budget <= 0) bad("Enter a budget first.");
        const unit = b.unit ?? "units";
        if (unit === "money" && !u.can(req, "cost.view")) {
          bad("A money budget needs access to costs. Use a units budget instead.", 403);
        }
        const rows = await sheetRows(req, { supplier: b.supplier ?? "" }, { limit: 5000 });
        const fit = fitToBudget(
          rows.map((r) => ({
            key: `${r.part_no}|${r.location_code}`,
            suggestedQty: Number(r.suggested_qty ?? 0),
            coverDays: r.cover_days === null ? null : Number(r.cover_days),
            leadDays: Number(r.lead_days ?? 65),
            packSize: r.pack_inner === null ? null : Number(r.pack_inner),
            unitCost: r.cost === null ? null : Number(r.cost),
          })),
          budget, unit,
        );

        if (b.apply) {
          for (const l of fit.lines) {
            const [partNo, location] = l.key.split("|");
            const row = rows.find((r) => r.part_no === partNo && r.location_code === location);
            await store.run(
              `INSERT INTO reorder_drafts (supplier_code, part_no, location_code, qty, reason_for_change, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (supplier_code, part_no, location_code)
               DO UPDATE SET qty = excluded.qty, reason_for_change = excluded.reason_for_change, updated_at = excluded.updated_at`,
              [String(row?.supplier_code ?? ""), partNo, location, l.qty,
               `Fitted to a ${unit} budget of ${budget}`, Date.now(), req.user.id],
            );
          }
        }

        const byKey = new Map(rows.map((r) => [`${r.part_no}|${r.location_code}`, r]));
        return {
          preview: !b.apply,
          lines: fit.lines.map((l) => {
            const r = byKey.get(l.key);
            return {
              partNo: r?.part_no, name: r?.name, locationCode: r?.location_code,
              suggestedQty: Number(r?.suggested_qty ?? 0), qty: l.qty,
              dropped: l.qty < Number(r?.suggested_qty ?? 0),
            };
          }),
          usedUnits: fit.usedUnits,
          usedValue: fit.usedValue,
          fullNeedUnits: fit.fullNeedUnits,
          fullNeedValue: fit.fullNeedValue,
          unknownCost: fit.unknownCost,
          unknownCostNote: fit.unknownCost.length
            ? `${u.count(fit.unknownCost.length, "line")} ${fit.unknownCost.length === 1 ? "has" : "have"} no unit cost on record, so a money budget cannot include them. Their cost reads unknown, not zero.`
            : null,
          summary: fit.summary,
        };
      },

      "POST reorder/approve": async (req) => {
        u.need(req, "replenishment.approve");
        const b = V.obj(req.body ?? {}, "The approval");
        const lines = V.list<Record<string, unknown>>(b.lines, "Lines", { max: 1_000 }).map((l, i) => {
          const line = V.obj(l, `Line ${i + 1}`);
          return {
            partNo: V.str(line.partNo, `Line ${i + 1}'s part`, { max: 80 }),
            location: V.str(line.location, `Line ${i + 1}'s location`, { max: 40 }),
            qty: V.num(line.qty, `Line ${i + 1}'s quantity`, { min: 0, max: 10_000_000 }),
            reason: V.optStr(line.reason, `Line ${i + 1}'s reason`, { max: 1_000 }),
          };
        });
        if (lines.length === 0) bad("Tick the lines you want to approve.");

        /* An approval belongs to one review cycle. The unique index on
           (kind, ref) used to mean a part at a place could be approved once
           EVER: the next cycle's order for it was refused for good. Now an
           approval older than the review cycle is replaced by the new one
           (the audit log keeps the old), and one inside it still cannot be
           made twice. */
        const cfg = await store.settings();
        const reviewDays = Number(cfg["planning.reviewDays"] ?? 7);
        const cycleMs = (Number.isFinite(reviewDays) && reviewDays > 0 ? reviewDays : 7) * 86_400_000;

        const results: Array<{ partNo: string; location: string; ok: boolean; message?: string }> = [];
        await store.tx(async (t) => {
          for (const l of lines) {
            const ref = `${l.partNo}|${l.location}`;
            if (!(await u.depotVisible(req, l.location))) {
              results.push({ partNo: l.partNo, location: l.location, ok: false, message: "You do not have access to that location." });
              continue;
            }
            const already = await t.one<{ id: number; approved_at: number | null }>(
              "SELECT id, approved_at FROM approvals WHERE kind = 'reorder' AND ref = ?", [ref]);
            if (already && Date.now() - Number(already.approved_at ?? 0) < cycleMs) {
              results.push({ partNo: l.partNo, location: l.location, ok: false, message: "Already approved in this review cycle. Approving twice is not possible." });
              continue;
            }
            const pl = await t.one<{ suggested_qty: number }>(
              "SELECT suggested_qty FROM plan_lines WHERE part_no = ? AND location_code = ?", [l.partNo, l.location]);
            const planQty = Number(pl?.suggested_qty ?? 0);
            if (l.qty !== planQty && !l.reason) {
              results.push({ partNo: l.partNo, location: l.location, ok: false,
                message: `You asked for ${l.qty} where the plan asks for ${planQty}. Give a reason and it will be kept with the order.` });
              continue;
            }
            /* The conditional write is the real guard: two approvers pressing
               at the same moment cannot both win it. */
            const wrote = already
              ? await t.run(
                `UPDATE approvals SET approved_by = ?, approved_name = ?, approved_at = ?, plan_qty = ?, approved_qty = ?, reason = ?
                  WHERE id = ? AND COALESCE(approved_at, 0) = ?`,
                [req.user.id, req.user.name, Date.now(), planQty, l.qty, l.reason, already.id, Number(already.approved_at ?? 0)])
              : await t.run(
                `INSERT INTO approvals (kind, ref, approved_by, approved_name, approved_at, plan_qty, approved_qty, reason)
                 VALUES ('reorder', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (kind, ref) DO NOTHING`,
                [ref, req.user.id, req.user.name, Date.now(), planQty, l.qty, l.reason]);
            if (wrote.changes === 0) {
              results.push({ partNo: l.partNo, location: l.location, ok: false, message: "Someone else approved this a moment ago." });
              continue;
            }
            results.push({ partNo: l.partNo, location: l.location, ok: true });
          }

          /* tell whoever arranges shipping, once, and only when something was approved */
          const okNow = results.filter((r) => r.ok);
          if (okNow.length > 0) {
            const shippers = await t.query<{ id: number }>(
              "SELECT id FROM users WHERE role IN ('ops','owner') AND active = 1");
            for (const s of shippers) {
              await t.run(
                `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref)
                 VALUES (?, ?, 'order_approved', ?, ?, 'part', ?)`,
                [s.id, Date.now(), "An order was approved",
                 `${okNow.length} ${okNow.length === 1 ? "line was" : "lines were"} approved and ${okNow.length === 1 ? "is" : "are"} ready to ship.`,
                 okNow[0].partNo],
              );
            }
          }
        });

        const okCount = results.filter((r) => r.ok).length;
        return {
          results, approved: okCount,
          message: okCount === lines.length
            ? `${okCount} lines approved.`
            : `${okCount} of ${u.count(lines.length, "line")} approved. The rest are listed with the reason.`,
        };
      },

      /** Replenishment: review lines grouped by what needs doing. */
      "GET replenishment/review": async (req, _res, q) => {
        u.need(req, "replenishment.view");
        /* The buckets are for looking at, not for downloading: show the worst
           of each and say how many there are in all. */
        const PER_BUCKET = 150;
        const totals = await store.query<{ bucket: string; n: number }>(
          /* "At risk" is the one definition (server/measures.ts), so this
             bucket is the same count as Today's; a line the plan says is
             covered is never counted at risk beside a reason saying so. */
          `SELECT ${BUCKET_SQL} AS bucket, COUNT(*) AS n
             FROM plan_lines pl
            WHERE 1 = 1${(await u.locationScope(req)).clause("pl.location_code")}
            GROUP BY 1`, (await u.locationScope(req)).params);
        const countBy = Object.fromEntries(totals.map((t) => [t.bucket, Number(t.n)]));
        /* One query per bucket, each with its own limit. Taking the first 1,500
           lines overall and splitting them left a bucket empty beside a count
           of hundreds whenever its lines sorted after the cut (on Postgres,
           the Verify lines, whose cover is unknown). */
        const shape = (r: Record<string, unknown>) => ({
            partNo: r.part_no, name: r.name, locationCode: r.location_code, locationName: r.location_name,
            onHand: r.on_hand === null ? null : Number(r.on_hand),
            coverDays: r.cover_days === null ? null : Number(r.cover_days),
            leadDays: r.lead_days === null ? null : Number(r.lead_days),
            suggestedQty: Number(r.suggested_qty ?? 0),
            mode: r.mode, modeReason: r.mode_reason,
            runsOutOn: r.runs_out_on, arrivesOn: r.arrives_on,
            reason: r.reason, urgency: r.urgency,
            inTime: r.arrives_on && r.runs_out_on ? String(r.arrives_on) <= String(r.runs_out_on) : null,
            link: u.link("part", String(r.part_no), String(r.part_no)),
        });
        const bucket = async (b: string) =>
          (await sheetRows(req, { ...q, onlyNeeded: "0" }, { limit: PER_BUCKET, bucket: b })).map(shape);
        const [atRisk, needsFaster, verify, covered] = await Promise.all(
          ["atRisk", "needsFaster", "verify", "covered"].map(bucket));
        return {
          atRisk, needsFaster, verify, covered,
          counts: {
            atRisk: countBy.atRisk ?? 0, needsFaster: countBy.needsFaster ?? 0,
            verify: countBy.verify ?? 0, covered: countBy.covered ?? 0,
          },
          showing: PER_BUCKET,
          /* no plan lines at all is "no data yet", not "nothing at risk" */
          hasData: totals.length > 0,
          asOf: await u.asOf(req, "plan"), source: "plan",
        };
      },

      "POST reorder/replan": async (req) => {
        u.need(req, "replenishment.view");
        await ctx.runPlan();
        const plan = await ctx.getPlan();
        return { ok: true, ...plan, message: `The plan ran and wrote ${plan.lines ?? 0} lines.` };
      },
    },

    idem: ["POST reorder/approve"],
    jobs: [{ every: "60m", key: "plan.rerun", label: "Re-run the reorder plan", run: () => ctx.runPlan() }],
  };
};
