/**
 * §16.6 — the plan worker.
 *
 * The reorder plan is NOT computed per request. It is a background job that
 * writes plan lines, and the pages read them.
 *   - re-plan 20 s after new data arrives (markDirty coalesces repeats)
 *   - a scheduled re-plan every 60 minutes regardless
 *   - a same-day re-plan keeps the earlier quantity unless it moved by more
 *     than a pack AND 10%, so a buyer's screen does not twitch under them
 */
import type { Ctx } from "./types.ts";
import type { Param } from "./db.ts";
import { forecast, type History } from "../lib/domain/forecast.ts";
import { leadTime, modeAdvice, orderPlan, SERVICE_BY_CLASS } from "../lib/domain/replenish.ts";
import { stdev, type MovementClass, type ShipMode } from "../lib/domain/types.ts";

/* One plan at a time across every instance: a lease in job_marks, taken
   only when free or expired. ponytail: a run longer than LEASE_MS can be
   joined by a second one; renew the lease mid-run if plans get that slow. */
const LEASE = "lock:plan";
const LEASE_MS = 30 * 60_000;

export async function runPlan(ctx: Ctx): Promise<void> {
  const started = Date.now();
  const s = ctx.store;
  const until = started + LEASE_MS;
  const took = await s.run(
    `INSERT INTO job_marks (key, at) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET at = excluded.at WHERE job_marks.at < ?`, [LEASE, until, started]);
  if (took.changes === 0) return;

  const run = await s.run(
    `INSERT INTO plan_runs (started_at, inputs) VALUES (?, ?) ${s.dialect === "postgres" ? "RETURNING id" : ""}`,
    [started, JSON.stringify({ trigger: "worker" })],
  );
  const runId = run.lastId ??
    (await s.one<{ id: number }>("SELECT id FROM plan_runs ORDER BY id DESC LIMIT 1"))?.id ?? 1;

  try {
    const cfg = await s.settings();
    const num = (k: string, d: number) => {
      const v = Number(cfg[k]);
      return Number.isFinite(v) ? v : d;
    };
    const today = ctx.todayIso();
    const reviewDays = num("planning.reviewDays", 7);
    const stdProduction = num("shipping.productionDays", 45);
    const transitByMode: Record<string, number> = {
      sea: num("shipping.seaTransitDays", 20),
      air: num("shipping.airTransitDays", 5),
      road: num("shipping.roadTransitDays", 3),
    };
    const freightByMode: Record<string, number> = {
      sea: num("shipping.seaFreightPerKg", 0.9),
      air: num("shipping.airFreightPerKg", 4.5),
      road: 1.4,
    };
    const preference = (cfg["shipping.modeOrder"] ?? "sea,air,road").split(",") as ShipMode[];
    const serviceByClass: Record<string, number> = {
      A: num("planning.serviceA", 98) / 100,
      B: num("planning.serviceB", 95) / 100,
      C: num("planning.serviceC", 90) / 100,
      D: num("planning.serviceD", 85) / 100,
      N: 0.8,
    };
    const criticalDays = num("priority.reorderCriticalDays", 14);
    const highDays = num("priority.reorderHighDays", 30);

    /* ---- inputs, read once ---- */
    /* Finished months only: a part-month read as a whole one looks like a
       fall in demand. The running month is left off; an older month the data
       stopped inside is unknown. */
    const months = ctx.u.monthsBack(25).slice(0, 24);
    const { partial } = await ctx.u.demandSpan(1);
    const since = months[0];

    const groups = await s.query<{ name: string; production_days: number; transit_days: number }>(
      "SELECT name, production_days, transit_days FROM part_groups",
    );
    const groupBy = new Map(groups.map((g) => [g.name, g]));

    const suppliers = await s.query<{ code: string; usual_mode: string; min_order_value: number | null }>(
      "SELECT code, usual_mode, min_order_value FROM suppliers",
    );
    const supplierBy = new Map(suppliers.map((x) => [x.code, x]));

    const supplierLeads = await s.query<{ supplier_code: string; mode: string; production_days: number | null; transit_days: number | null }>(
      "SELECT supplier_code, mode, production_days, transit_days FROM supplier_lead_times",
    );
    const supplierLeadBy = new Map<string, Map<string, { production: number | null; transit: number | null }>>();
    for (const l of supplierLeads) {
      const m = supplierLeadBy.get(l.supplier_code) ?? new Map();
      m.set(l.mode, { production: l.production_days, transit: l.transit_days });
      supplierLeadBy.set(l.supplier_code, m);
    }

    /* only places we replenish: the hub and the depots */
    const stockRows = await s.query<{
      part_no: string; location_code: string; on_hand: number | null; on_order: number | null;
      allocated: number | null; min_shelf: number | null;
    }>(
      `SELECT sl.part_no, sl.location_code, sl.on_hand, sl.on_order, sl.allocated, sl.min_shelf
         FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
        WHERE l.kind = 'store' AND l.active = 1`,
    );

    const parts = await s.query<{
      part_no: string; part_group: string; supplier_code: string | null; pack_inner: number | null;
      movement_class: string | null; suggested_class: string | null; production_days: number | null;
      status: string; weight_kg: number | null;
    }>(
      `SELECT part_no, part_group, supplier_code, pack_inner, movement_class, suggested_class,
              production_days, status, weight_kg FROM parts`,
    );
    const partBy = new Map(parts.map((p) => [p.part_no, p]));

    /* monthly demand per part x location, from the fact table */
    const facts = await s.query<{ part_no: string; location_code: string; month: string; units: number }>(
      `SELECT part_no, location_code, month, units FROM fact_month WHERE month >= ?`, [since],
    );
    const histBy = new Map<string, Map<string, number>>();
    /* A month in which the location reported is a known ZERO for a part with
       no line, not an unknown. A month it did not report at all stays null,
       because we genuinely do not know (hard rule 1). */
    const reportedBy = new Map<string, Set<string>>();
    for (const f of facts) {
      const key = `${f.part_no}|${f.location_code}`;
      const m = histBy.get(key) ?? new Map<string, number>();
      m.set(f.month, Number(f.units));
      histBy.set(key, m);
      const r = reportedBy.get(f.location_code) ?? new Set<string>();
      r.add(f.month);
      reportedBy.set(f.location_code, r);
    }

    /* branch demand rolled up to the depot that supplies it */
    const branchParents = await s.query<{ code: string; supplies_from: string | null }>(
      "SELECT code, supplies_from FROM locations WHERE kind = 'branch'",
    );
    const parentOf = new Map(branchParents.map((b) => [b.code, b.supplies_from]));
    const branchRollup = new Map<string, Map<string, number>>();
    const includeBranch = cfg["reorder.includeBranchDemand"] ?? "add";
    /* "store" was called "depot" before the group restructure */
    if (includeBranch !== "store") {
      for (const f of facts) {
        const parent = parentOf.get(f.location_code);
        if (!parent) continue;
        const key = `${f.part_no}|${parent}`;
        const m = branchRollup.get(key) ?? new Map<string, number>();
        m.set(f.month, (m.get(f.month) ?? 0) + Number(f.units));
        branchRollup.set(key, m);
      }
    }

    /* yesterday's quantities, so a same-day re-plan is stable */
    const previous = await s.query<{ part_no: string; location_code: string; suggested_qty: number | null }>(
      "SELECT part_no, location_code, suggested_qty FROM plan_lines",
    );
    const prevBy = new Map(previous.map((p) => [`${p.part_no}|${p.location_code}`, p.suggested_qty]));

    /* sales lost to an empty shelf, by part, shop and month (the counter logs them) */
    const lostBy = new Map<string, Map<string, number>>();
    for (const l of await s.query<{ part_no: string; location_code: string; month: string; qty: number }>(
      `SELECT part_no, location_code, month, SUM(qty) AS qty FROM lost_sales
        WHERE reason = 'no_stock' AND part_no IS NOT NULL AND month >= ? GROUP BY part_no, location_code, month`, [months[0]])) {
      const k = `${l.part_no}|${l.location_code}`;
      (lostBy.get(k) ?? lostBy.set(k, new Map()).get(k)!).set(l.month, Number(l.qty));
    }

    /* ---- the plan ---- */
    const rows: Param[][] = [];
    for (const sl of stockRows) {
      const part = partBy.get(sl.part_no);
      if (!part) continue;
      if (part.status === "superseded" || part.status === "nla") continue;

      const key = `${sl.part_no}|${sl.location_code}`;
      const own = histBy.get(key);
      const branch = branchRollup.get(key);
      const reported = reportedBy.get(sl.location_code) ?? new Set<string>();
      const history: History[] = months.map((month) => {
        if (month === partial) return { month, units: null };
        const o = own?.get(month) ?? null;
        const b = branch?.get(month) ?? null;
        if (o === null && b === null) {
          return { month, units: reported.has(month) ? 0 : null };
        }
        const a = o ?? 0, c = b ?? 0;
        return { month, units: includeBranch === "larger" ? Math.max(a, c) : includeBranch === "store" ? a : a + c };
      });

      /* What customers asked for and the shelf could not give is demand too:
         a month we were out of stock is not a month nobody wanted the part. */
      const lost = lostBy.get(key);
      let unserved = 0;
      if (lost) {
        for (const h of history) {
          const q = lost.get(h.month);
          if (q && h.units !== null) { h.units += q; unserved += q; }
        }
      }
      const f = forecast(history, { forMonth: ctx.u.monthsBack(1)[0], unservedUnits: unserved });
      if (!f.available) continue;

      const group = groupBy.get(part.part_group);
      const supplier = part.supplier_code ? supplierBy.get(part.supplier_code) : undefined;
      const mode = (supplier?.usual_mode ?? cfg["shipping.usualMode"] ?? "sea") as ShipMode;
      const supLead = part.supplier_code ? supplierLeadBy.get(part.supplier_code)?.get(mode) : undefined;

      const lead = leadTime({
        mode,
        partProductionDays: part.production_days,
        groupProductionDays: group?.production_days ?? null,
        groupTransitDays: group?.transit_days ?? null,
        supplierProductionDays: supLead?.production ?? null,
        supplierTransitDays: supLead?.transit ?? null,
        modeTransitDays: transitByMode[mode] ?? null,
        standardProductionDays: stdProduction,
        standardTransitDays: transitByMode.sea,
        approvalToOrderDays: num("shipping.approvalToOrderDays", 0),
      });

      const cls = (part.movement_class ?? part.suggested_class ?? "C") as MovementClass;
      const units = history.map((h) => h.units);
      const plan = orderPlan({
        dailyDemand: f.daily,
        demandStdev: (() => {
          const sd = stdev(units);
          return sd === null ? null : sd / 30.44;
        })(),
        forecastErrorPct: f.errorPct,
        leadDays: lead.days,
        leadDaysStdev: lead.source === "observed" ? 6 : 10,
        reviewDays,
        stopStartHistory: f.intermittent ? units : null,
        movementClass: cls,
        onHand: sl.on_hand,
        onOrder: sl.on_order ?? 0,
        commitments: sl.allocated ?? 0,
        packSize: part.pack_inner,
        minOrderQty: null,
        previousQty: prevBy.get(key) ?? null,
        serviceOverride: serviceByClass[cls] ?? SERVICE_BY_CLASS[cls],
      });
      if (!plan.available) continue;

      const runsOutOn = plan.coverDays === null ? null : ctx.u.addDays(today, Math.floor(plan.coverDays));
      const advice = modeAdvice({
        today,
        runsOutOn,
        options: (["sea", "air", "road"] as ShipMode[]).map((m) => ({
          mode: m,
          leadDays: (part.production_days ?? group?.production_days ?? stdProduction) + (transitByMode[m] ?? 20),
          freightPerKg: freightByMode[m] ?? null,
        })),
        preference,
        weightKg: part.weight_kg,
        qty: plan.suggestedQty,
      });

      const urgency = plan.coverDays === null ? "normal"
        : plan.coverDays < criticalDays ? "critical"
        : plan.coverDays < highDays ? "high"
        : plan.suggestedQty > 0 ? "normal" : "low";

      rows.push([
        sl.part_no, sl.location_code, part.supplier_code, runId,
        f.monthly, f.daily, sl.on_hand, sl.on_order ?? 0,
        plan.coverDays, lead.days, lead.source,
        plan.safetyUnits, plan.targetUnits, plan.suggestedQty, part.pack_inner,
        advice.available ? advice.mode : mode,
        advice.available ? advice.reason : "No shipping modes are set up for this supplier.",
        urgency, plan.reason, runsOutOn,
        advice.available ? advice.arrivesOn : null,
        f.method, plan.serviceLevel,
      ]);
    }

    const cols = ["part_no", "location_code", "supplier_code", "run_id", "monthly_demand", "daily_demand",
      "on_hand", "on_order", "cover_days", "lead_days", "lead_source", "safety_units", "target_units",
      "suggested_qty", "pack_size", "mode", "mode_reason", "urgency", "reason", "runs_out_on",
      "arrives_on", "forecast_method", "service_level"];
    /* One transaction: readers keep the previous plan until the new one is
       whole. Delete-then-insert on the pool showed an empty or half-written
       plan to every page (and kept a half one after a failed insert). */
    await s.tx(async (t) => {
      await t.run("DELETE FROM plan_lines");
      for (let i = 0; i < rows.length; i += 300) {
        const slice = rows.slice(i, i + 300);
        const ph = slice.map(() => `(${cols.map(() => "?").join(",")})`).join(",");
        const flat: Param[] = [];
        for (const r of slice) for (const v of r) flat.push(v);
        await t.run(`INSERT INTO plan_lines (${cols.join(",")}) VALUES ${ph}`, flat);
      }
    });

    await s.run(
      "UPDATE plan_runs SET finished_at = ?, lines_written = ?, outcome = ? WHERE id = ?",
      [Date.now(), rows.length, "ok", runId],
    );
  } catch (e) {
    await s.run(
      "UPDATE plan_runs SET finished_at = ?, outcome = ? WHERE id = ?",
      [Date.now(), `failed: ${e instanceof Error ? e.message : "unknown"}`, runId],
    );
    throw e;
  } finally {
    await s.run("DELETE FROM job_marks WHERE key = ? AND at = ?", [LEASE, until]).catch(() => {});
  }
}
