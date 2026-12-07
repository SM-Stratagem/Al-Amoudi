/** §6 Cover, ageing and E&O (with the provision value, cost-gated). */
import type { Ctx, ModuleDef } from "../types.ts";
import { movementVerdict, provision, weeksOfStock, daysOfCover, AGE_BUCKETS } from "../../lib/domain/metrics.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  async function cfgNums() {
    const cfg = await store.settings();
    return {
      coverDemandDays: Number(cfg["ageing.coverDemandDays"] ?? 90),
      ageingAfterDays: Number(cfg["ageing.ageingAfterDays"] ?? 180),
      recentMonths: Number(cfg["ageing.recentDemandMonths"] ?? 3),
      slowMonths: Number(cfg["ageing.slowMovingMonths"] ?? 6),
      excessMonths: Number(cfg["ageing.excessMonths"] ?? 12),
      minReceipts: Number(cfg["ageing.fifoMinReceipts"] ?? 3),
      minMonths: Number(cfg["ageing.fifoMinMonths"] ?? 2),
      bands: {
        at180: Number(cfg["ageing.provision180"] ?? 25),
        at365: Number(cfg["ageing.provision365"] ?? 50),
        at730: Number(cfg["ageing.provision730"] ?? 100),
      },
    };
  }

  /**
   * One pass over the stock lines, with demand and receipts joined from the
   * pre-aggregated monthly facts rather than looked up per row. The earlier
   * version used correlated subqueries over the movement table, which meant
   * one scan of 1.2 million rows per stock line.
   */
  async function rows(req: Parameters<typeof u.locationScope>[0], q: Record<string, string>) {
    const scope = await u.locationScope(req);
    const c = await cfgNums();
    const months = u.monthsBack(c.recentMonths);

    const where: string[] = ["l.active = 1", "l.tracked_balance = 1", "COALESCE(sl.on_hand, 0) > 0"];
    const params: Array<string | number> = [];
    for (const [key, col] of [["region", "l.region"], ["location", "sl.location_code"],
      ["group", "p.part_group"], ["brand", "p.brand"], ["supplier", "p.supplier_code"],
      ["class", "COALESCE(p.movement_class, p.suggested_class)"]] as const) {
      const v = u.str(q[key]);
      if (v) { where.push(`${col} = ?`); params.push(v); }
    }

    const limit = Math.min(4000, Number(q.limit ?? 0) > 0 ? Number(q.limit) * 20 : 4000);

    const data = await store.query<Record<string, unknown>>(
      `SELECT sl.part_no, p.name, p.part_group, p.brand, p.supplier_code, p.cost, p.status,
              COALESCE(p.movement_class, p.suggested_class) AS cls,
              sl.location_code, l.name AS location_name, l.kind, l.region,
              sl.on_hand, sl.last_demand_on,
              f.recent AS recent, f.receipts AS receipts
         FROM stock_lines sl
         JOIN locations l ON l.code = sl.location_code
         JOIN parts p ON p.part_no = sl.part_no
         LEFT JOIN (
           SELECT part_no, location_code, SUM(units) AS recent, SUM(receipts) AS receipts
             FROM fact_month WHERE month >= ? GROUP BY part_no, location_code
         ) f ON f.part_no = sl.part_no AND f.location_code = sl.location_code
        WHERE ${where.join(" AND ")}${scope.clause("sl.location_code")}
        ORDER BY sl.on_hand DESC
        LIMIT ?`,
      [months[0], ...params, ...scope.params, limit],
    );

    return { c, data, scope };
  }

  return {
    action: "ageing",
    routes: {
      "GET ageing/overview": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { c, data, scope } = await rows(req, q);
        const canCost = u.can(req, "cost.view");

        const buckets = await store.query<{ bucket: string; units: number; basis: string }>(
          `SELECT sa.bucket, SUM(sa.units) AS units, sa.basis FROM stock_age sa
             JOIN locations l ON l.code = sa.location_code
            WHERE l.active = 1${scope.clause("sa.location_code")}
            GROUP BY sa.bucket, sa.basis`, scope.params,
        );
        const byBucket: Record<string, number> = {};
        for (const b of buckets) byBucket[b.bucket] = (byBucket[b.bucket] ?? 0) + Number(b.units);
        const fifoShare = buckets.filter((b) => b.basis === "fifo").reduce((a, b) => a + Number(b.units), 0);
        const totalAged = buckets.reduce((a, b) => a + Number(b.units), 0);

        const depotUnits = data.filter((r) => r.kind === "cdc" || r.kind === "depot")
          .reduce((a, r) => a + Number(r.on_hand ?? 0), 0);
        const branchUnits = data.filter((r) => r.kind === "branch")
          .reduce((a, r) => a + Number(r.on_hand ?? 0), 0);

        const dailyTotal = data.reduce((a, r) => a + (Number(r.recent ?? 0) / (c.recentMonths * 30.44)), 0);
        const totalUnits = depotUnits + branchUnits;

        /* the provision, per part, only for cost.view */
        let provisionValue: number | null = null;
        let provisionMissing = 0;
        if (canCost) {
          const perPart = await store.query<{ part_no: string; bucket: string; units: number; cost: number | null; status: string }>(
            `SELECT sa.part_no, sa.bucket, SUM(sa.units) AS units, p.cost, p.status
               FROM stock_age sa JOIN parts p ON p.part_no = sa.part_no
               JOIN locations l ON l.code = sa.location_code
              WHERE l.active = 1${scope.clause("sa.location_code")}
              GROUP BY sa.part_no, sa.bucket, p.cost, p.status`, scope.params,
          );
          const byPart = new Map<string, { buckets: Record<string, number>; cost: number | null; status: string }>();
          for (const r of perPart) {
            const entry = byPart.get(r.part_no) ?? { buckets: {}, cost: r.cost === null ? null : Number(r.cost), status: r.status };
            entry.buckets[r.bucket] = (entry.buckets[r.bucket] ?? 0) + Number(r.units);
            byPart.set(r.part_no, entry);
          }
          let sum = 0;
          for (const [, e] of byPart) {
            const p = provision({ buckets: e.buckets, unitCost: e.cost, status: e.status, bands: c.bands });
            if (p.available) sum += p.value; else provisionMissing++;
          }
          provisionValue = sum;
        }

        return {
          depotUnits, branchUnits, totalUnits,
          coverDays: dailyTotal > 0 ? totalUnits / dailyTotal : null,
          coverReason: dailyTotal > 0 ? null : "No demand on record over the window, so days of cover cannot be worked out.",
          olderThan: {
            days: c.ageingAfterDays,
            units: (byBucket["181-365"] ?? 0) + (byBucket["365+"] ?? 0),
          },
          buckets: AGE_BUCKETS.map((b) => ({ bucket: b, units: byBucket[b] ?? 0 })),
          ageBasis: {
            fifoSharePct: totalAged === 0 ? null : (fifoShare / totalAged) * 100,
            note: totalAged === 0
              ? "No receipt history, so we cannot age this stock."
              : fifoShare / totalAged > 0.8
                ? "Ages are worked out exactly, from receipt history (oldest out first)."
                : `Ages are partly estimated: ${Math.round((1 - fifoShare / totalAged) * 100)}% of units sit at locations with fewer than ${c.minReceipts} receipts over ${c.minMonths} months.`,
          },
          provision: canCost
            ? { value: provisionValue, missingCost: provisionMissing,
                bands: c.bands,
                note: provisionMissing > 0 ? `${provisionMissing} parts have no cost on record, so they are not in this figure.` : null }
            : undefined,
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      "GET ageing/cover": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { c, data } = await rows(req, q);
        const { limit, offset } = u.page(q);
        const out = data.map((r) => {
          const onHand = Number(r.on_hand ?? 0);
          const recent = r.recent === null ? null : Number(r.recent);
          const monthly = recent === null ? null : recent / c.recentMonths;
          const daily = monthly === null ? null : monthly / 30.44;
          const v = movementVerdict({
            onHand, monthlyDemand: monthly,
            slowMonths: c.slowMonths, excessMonths: c.excessMonths,
          });
          return {
            partNo: r.part_no, name: r.name, group: r.part_group, brand: r.brand,
            locationCode: r.location_code, locationName: r.location_name, region: r.region,
            onHand,
            soldLast3Months: recent,
            monthlyDemand: monthly,
            coverDays: daysOfCover(onHand, daily),
            weeks: weeksOfStock(onHand, [monthly, monthly, monthly]),
            monthsToSell: v.monthsToSell,
            verdict: v.verdict,
            why: v.why,
            lastDemandOn: r.last_demand_on,
            link: u.link("part", String(r.part_no), String(r.part_no)),
          };
        }).sort((a, b) => (b.monthsToSell ?? -1) - (a.monthsToSell ?? -1));
        return { rows: out.slice(offset, offset + limit), total: out.length, asOf: ctx.todayIso(), source: "erp" };
      },

      "GET ageing/buckets": async (req, _res, q) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const rowsOut = await store.query<Record<string, unknown>>(
          `SELECT sa.part_no, p.name, sa.location_code, l.name AS location_name, sa.bucket,
                  SUM(sa.units) AS units, sa.basis
             FROM stock_age sa
             JOIN locations l ON l.code = sa.location_code
             JOIN parts p ON p.part_no = sa.part_no
            WHERE l.active = 1${scope.clause("sa.location_code")}
            GROUP BY sa.part_no, p.name, sa.location_code, l.name, sa.bucket, sa.basis`, scope.params,
        );
        const byKey = new Map<string, Record<string, unknown>>();
        for (const r of rowsOut) {
          const key = `${r.part_no}|${r.location_code}`;
          const e = byKey.get(key) ?? {
            partNo: r.part_no, name: r.name, locationCode: r.location_code,
            locationName: r.location_name, basis: r.basis, total: 0,
            ...Object.fromEntries(AGE_BUCKETS.map((b) => [b, 0])),
          };
          e[String(r.bucket)] = Number(r.units);
          e.total = Number(e.total) + Number(r.units);
          byKey.set(key, e);
        }
        const all = [...byKey.values()].sort((a, b) =>
          Number(b["365+"] ?? 0) + Number(b["181-365"] ?? 0) - (Number(a["365+"] ?? 0) + Number(a["181-365"] ?? 0)));
        return { rows: all.slice(offset, offset + limit), total: all.length, buckets: AGE_BUCKETS, asOf: ctx.todayIso(), source: "erp" };
      },

      /** E&O candidates with a proposed action and its reason. */
      "GET ageing/eo": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { c, data, scope } = await rows(req, q);
        const { limit, offset } = u.page(q);
        const canCost = u.can(req, "cost.view");

        const ageRows = await store.query<{ part_no: string; location_code: string; bucket: string; units: number }>(
          `SELECT sa.part_no, sa.location_code, sa.bucket, SUM(sa.units) AS units FROM stock_age sa
             JOIN locations l ON l.code = sa.location_code
            WHERE l.active = 1${scope.clause("sa.location_code")}
            GROUP BY sa.part_no, sa.location_code, sa.bucket`, scope.params,
        );
        const ageBy = new Map<string, Record<string, number>>();
        for (const r of ageRows) {
          const key = `${r.part_no}|${r.location_code}`;
          const e = ageBy.get(key) ?? {};
          e[r.bucket] = Number(r.units);
          ageBy.set(key, e);
        }

        /* Where else does this part sell? That decides transfer against scrap.
           Bounded to the parts actually on this page, so it stays one small query. */
        const partNos = [...new Set(data.map((r) => String(r.part_no)))].slice(0, 500);
        const sellsElsewhere = partNos.length
          ? await store.query<{ part_no: string; location_code: string; units: number }>(
              `SELECT part_no, location_code, SUM(units) AS units FROM fact_month
                WHERE month >= ? AND part_no IN (${partNos.map(() => "?").join(",")})
                GROUP BY part_no, location_code HAVING SUM(units) > 0`,
              [u.monthsBack(3)[0], ...partNos])
          : [];
        const sellsBy = new Map<string, Array<{ code: string; units: number }>>();
        for (const s of sellsElsewhere) {
          const list = sellsBy.get(s.part_no) ?? [];
          list.push({ code: s.location_code, units: Number(s.units) });
          sellsBy.set(s.part_no, list);
        }

        const out = data.map((r) => {
          const key = `${r.part_no}|${r.location_code}`;
          const buckets = ageBy.get(key) ?? {};
          const old = (buckets["181-365"] ?? 0) + (buckets["365+"] ?? 0);
          const recent = r.recent === null ? null : Number(r.recent);
          const monthly = recent === null ? null : recent / c.recentMonths;
          const v = movementVerdict({ onHand: Number(r.on_hand ?? 0), monthlyDemand: monthly, slowMonths: c.slowMonths, excessMonths: c.excessMonths });
          if (v.verdict !== "excess" && v.verdict !== "dead" && old <= 0) return null;

          const p = canCost
            ? provision({ buckets, unitCost: r.cost === null ? null : Number(r.cost), status: String(r.status), bands: c.bands })
            : null;

          const elsewhere = (sellsBy.get(String(r.part_no)) ?? []).filter((x) => x.code !== r.location_code);
          const action =
            String(r.status) === "nla" || String(r.status) === "obsolete"
              ? { kind: "scrap", why: "The part is no longer available, and nothing has sold here. Write it off or sell it down at a discount." }
              : elsewhere.length > 0
                ? { kind: "transfer", why: `It is selling at ${elsewhere.length} other ${elsewhere.length === 1 ? "location" : "locations"} (${elsewhere.slice(0, 3).map((e) => e.code).join(", ")}). Move it there rather than discount it.` }
                : v.verdict === "dead"
                  ? { kind: "return", why: "Nothing has sold anywhere over the window. Ask the supplier whether they will take it back." }
                  : { kind: "discount", why: "It still sells, slowly. A discount will clear it faster than holding it." };

          return {
            partNo: r.part_no, name: r.name, group: r.part_group, status: r.status,
            locationCode: r.location_code, locationName: r.location_name,
            onHand: Number(r.on_hand ?? 0),
            unitsOver180: old,
            lastDemandOn: r.last_demand_on,
            monthsToSell: v.monthsToSell,
            verdict: v.verdict,
            why: v.why,
            action: action.kind,
            actionWhy: action.why,
            provision: p && p.available ? p.value : null,
            provisionReason: p && !p.available ? p.reason : null,
            link: u.link("part", String(r.part_no), String(r.part_no)),
          };
        }).filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => (b.provision ?? b.unitsOver180) - (a.provision ?? a.unitsOver180));

        return {
          rows: out.slice(offset, offset + limit),
          total: out.length,
          totalProvision: canCost ? out.reduce((a, r) => a + (r.provision ?? 0), 0) : null,
          asOf: ctx.todayIso(), source: "erp",
        };
      },
    },
  };
};
