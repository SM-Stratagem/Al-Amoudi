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
      bands: {
        at180: Number(cfg["ageing.provision180"] ?? 25),
        at365: Number(cfg["ageing.provision365"] ?? 50),
        at730: Number(cfg["ageing.provision730"] ?? 100),
      },
    };
  }

  /**
   * Does the ageing still describe the stock that is on the shelf?
   *
   * `stock_age` is written by the importer and the seeder, never by a page,
   * so it goes stale the moment a company's catalogue is replaced and the
   * ageing is not rebuilt with it. When it does, nothing fails: the chart
   * simply draws a confident split of stock that is not there. Al Amoudi's
   * read 51,237 units against 8,919 on the shelf and nobody noticed.
   *
   * So the page checks. The buckets have to add up to the balance they claim
   * to describe, within a few per cent for the odd line counted since; past
   * that the split is not shown at all, and the page says why.
   */
  async function reconcile(req: Parameters<typeof u.locationScope>[0]) {
    const scope = await u.locationScope(req);
    const tolerancePct = await u.num("ageing.reconcileTolerancePct", 2);

    /* Both sides by company, so a group view can name which of them is out
       rather than going dark over all five without saying why. */
    const aged = await store.query<{ code: string; units: number }>(
      `SELECT l.company_code AS code, SUM(sa.units) AS units FROM stock_age sa
         JOIN locations l ON l.code = sa.location_code
        WHERE l.active = 1${scope.clause("sa.location_code")}
        GROUP BY l.company_code`, scope.params);
    const shelf = await store.query<{ code: string; units: number }>(
      `SELECT l.company_code AS code, SUM(sl.on_hand) AS units FROM stock_lines sl
         JOIN locations l ON l.code = sl.location_code
        WHERE l.active = 1 AND l.tracked_balance = 1 AND COALESCE(sl.on_hand, 0) > 0
          ${scope.clause("sl.location_code")}
        GROUP BY l.company_code`, scope.params);

    const total = (rs: Array<{ units: number }>) => rs.reduce((a, r) => a + Number(r.units), 0);
    const bucketUnits = total(aged);
    const shelfUnits = total(shelf);
    const difference = bucketUnits - shelfUnits;
    const within = (a: number, b: number) => (b === 0 ? a === 0 : Math.abs(a - b) <= (b * tolerancePct) / 100);
    const agrees = within(bucketUnits, shelfUnits);

    let reason: string | null = null;
    if (!agrees) {
      const byCode = new Map<string, { aged: number; shelf: number }>();
      for (const r of aged) byCode.set(r.code, { aged: Number(r.units), shelf: 0 });
      for (const r of shelf) {
        const e = byCode.get(r.code) ?? { aged: 0, shelf: 0 };
        e.shelf = Number(r.units);
        byCode.set(r.code, e);
      }
      const out = [...byCode].filter(([, e]) => !within(e.aged, e.shelf)).map(([code]) => code);
      const names = out.length === 0 ? [] : (await store.query<{ code: string; name: string }>(
        `SELECT code, name FROM companies WHERE code IN (${out.map(() => "?").join(",")})`, out)).map((r) => r.name);

      reason =
        `The age buckets add up to ${u.count(Math.round(bucketUnits), "unit")}, but `
        + `${u.count(Math.round(shelfUnits), "unit")} ${Math.round(shelfUnits) === 1 ? "is" : "are"} on the shelf`
        + (Math.round(difference) === 0 ? "" : ` — ${difference > 0 ? "an extra " : "short by "}`
          + `${Math.abs(Math.round(difference)).toLocaleString("en-GB")}`)
        + ". The two have to describe the same stock, and they do not, so the split by age is not shown"
        + (names.length > 0 && byCode.size > 1
          ? `. It is out at ${names.join(", ")}${names.join(", ").endsWith(".") ? "" : "."}`
          : ".")
        + ` The ageing is rebuilt by an import: run one for the ${names.length > 1 ? "companies" : "company"} that `
        + `${names.length > 1 ? "are" : "is"} out, and this page comes back.`;
    }

    return { scope, bucketUnits, shelfUnits, difference, tolerancePct, agrees, reason };
  }

  /**
   * What every figure on this page has to be counted over: the reader's
   * scope, and the filter bar above the figures. A tile that ignores the
   * filter bar is not a rounder version of the same number, it is a
   * different company's number sitting under the storeman's filter.
   */
  async function filters(req: Parameters<typeof u.locationScope>[0], q: Record<string, string>) {
    const scope = await u.locationScope(req);
    const c = await cfgNums();
    const { months, divisor } = await u.demandSpan(c.recentMonths);

    const where: string[] = ["l.active = 1", "l.tracked_balance = 1", "COALESCE(sl.on_hand, 0) > 0"];
    const params: Array<string | number> = [];
    for (const [key, col] of [["region", "l.region"], ["location", "sl.location_code"],
      ["group", "p.part_group"], ["brand", "p.brand"], ["supplier", "p.supplier_code"],
      ["class", "COALESCE(p.movement_class, p.suggested_class)"]] as const) {
      const v = u.str(q[key]);
      if (v) { where.push(`${col} = ?`); params.push(v); }
    }
    return { scope, c, months, divisor, where, params };
  }

  /**
   * One pass over the stock lines, with demand and receipts joined from the
   * pre-aggregated monthly facts rather than looked up per row. The earlier
   * version used correlated subqueries over the movement table, which meant
   * one scan of 1.2 million rows per stock line.
   */
  async function rows(req: Parameters<typeof u.locationScope>[0], q: Record<string, string>) {
    const { scope, c, months, divisor, where, params } = await filters(req, q);

    /* The lines worth the most first: cut by units, a few expensive slow
       lines were the first to drop out of the excess and obsolete totals. */
    const limit = Math.min(20_000, Number(q.limit ?? 0) > 0 ? Number(q.limit) * 20 : 20_000);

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
        ORDER BY sl.on_hand * COALESCE(p.cost, 0) DESC, sl.on_hand DESC, sl.part_no
        LIMIT ?`,
      [months[0], ...params, ...scope.params, limit],
    );

    return { c, divisor, data, scope };
  }

  return {
    action: "ageing",
    routes: {
      "GET ageing/overview": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { c, months, divisor, where, params } = await filters(req, q);
        const canCost = u.can(req, "cost.view");
        const rec = await reconcile(req);
        const scope = rec.scope;

        /* The stat tiles are totals, so they are counted as totals: over
           every line the filter bar allows, and not just the first 4,000 of
           them. Reading them off the capped row list understated the group
           by 5,118 units. Reading them off an aggregate that ignored the
           filter bar was worse: a filter then moved the demand underneath
           days of cover without moving the stock it is divided into, and one
           branch read 10,934 days of cover against the whole company's
           units. Both sides of every figure here are counted the same way. */
        const byKind = await store.query<{ kind: string; units: number; recent: number | null }>(
          `SELECT l.kind, SUM(sl.on_hand) AS units, SUM(COALESCE(f.recent, 0)) AS recent
             FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             LEFT JOIN parts p ON p.part_no = sl.part_no
             LEFT JOIN (
               SELECT part_no, location_code, SUM(units) AS recent
                 FROM fact_month WHERE month >= ? GROUP BY part_no, location_code
             ) f ON f.part_no = sl.part_no AND f.location_code = sl.location_code
            WHERE ${where.join(" AND ")}${scope.clause("sl.location_code")}
            GROUP BY l.kind`,
          [months[0], ...params, ...scope.params]);
        const unitsOf = (kind: string) =>
          byKind.filter((r) => r.kind === kind).reduce((a, r) => a + Number(r.units), 0);
        const depotUnits = unitsOf("store");
        const branchUnits = unitsOf("branch");
        const totalUnits = byKind.reduce((a, r) => a + Number(r.units), 0);

        const dailyTotal =
          byKind.reduce((a, r) => a + Number(r.recent ?? 0), 0) / (divisor * 30.44);

        const buckets = rec.agrees
          ? await store.query<{ bucket: string; units: number; basis: string }>(
              `SELECT sa.bucket, SUM(sa.units) AS units, sa.basis FROM stock_age sa
                 JOIN locations l ON l.code = sa.location_code
                WHERE l.active = 1${scope.clause("sa.location_code")}
                GROUP BY sa.bucket, sa.basis`, scope.params)
          : [];
        const byBucket: Record<string, number> = {};
        for (const b of buckets) byBucket[b.bucket] = (byBucket[b.bucket] ?? 0) + Number(b.units);
        const fifoShare = buckets.filter((b) => b.basis === "fifo").reduce((a, b) => a + Number(b.units), 0);
        const totalAged = buckets.reduce((a, b) => a + Number(b.units), 0);
        const estimatePct = totalAged === 0 ? null : (1 - fifoShare / totalAged) * 100;

        /* the provision, per part, only for cost.view */
        let provisionValue: number | null = null;
        let provisionMissing = 0;
        if (canCost && rec.agrees) {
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
            units: rec.agrees ? (byBucket["181-365"] ?? 0) + (byBucket["365+"] ?? 0) : null,
            reason: rec.agrees ? null : rec.reason,
          },
          age: rec.agrees
            ? {
                available: true as const,
                buckets: AGE_BUCKETS.map((b) => ({ bucket: b, units: byBucket[b] ?? 0 })),
                note: totalAged === 0
                  ? "Nothing is on the shelf here, so there is no stock to age."
                  : estimatePct === null || estimatePct < 1
                    ? "Ages are worked out from the receipts: what is left on the shelf is the newest stock in, so each unit carries the day it arrived."
                    /* The basis is recorded per part and location, not per
                       unit, so this share is "units on lines the receipts do
                       not reach", which is what it now says. Calling them
                       units that predate our records read 56% at Al Amoudi
                       where 50% of units actually do. */
                    : `Ages come from the receipts. ${Math.round(estimatePct)}% of units sit on lines whose receipts do not reach the whole balance: that stock was already there before our records start, so it is aged from the first day we can prove it was on the shelf and is at least that old.`,
                fifoSharePct: totalAged === 0 ? null : (fifoShare / totalAged) * 100,
              }
            : { available: false as const, reason: rec.reason as string },
          reconciliation: {
            bucketUnits: rec.bucketUnits, shelfUnits: rec.shelfUnits,
            differenceUnits: rec.difference, tolerancePct: rec.tolerancePct, agrees: rec.agrees,
          },
          provision: canCost
            ? { value: rec.agrees ? provisionValue : null, missingCost: provisionMissing,
                bands: c.bands,
                note: !rec.agrees
                  ? "The provision is worked out from the age of the stock, and the ageing does not match what is on the shelf, so it cannot be valued."
                  : provisionMissing > 0 ? `${provisionMissing} parts have no cost on record, so they are not in this figure.` : null }
            : undefined,
          asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp",
        };
      },

      "GET ageing/cover": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { c, divisor, data } = await rows(req, q);
        const { limit, offset } = u.page(q);
        const out = data.map((r) => {
          const onHand = Number(r.on_hand ?? 0);
          const recent = r.recent === null ? null : Number(r.recent);
          const monthly = recent === null ? null : recent / divisor;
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
        return { rows: out.slice(offset, offset + limit), total: out.length, asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp" };
      },

      "GET ageing/buckets": async (req, _res, q) => {
        u.need(req, "stock.view");
        const rec = await reconcile(req);
        const scope = rec.scope;
        const { limit, offset } = u.page(q);
        /* Same rule as the chart: ageing that does not add up to the shelf is
           not shown part by part either. A table of it is no more true than a
           bar of it, and it reads as the more authoritative of the two. */
        if (!rec.agrees) {
          return { available: false as const, reason: rec.reason as string,
            rows: [], total: 0, buckets: AGE_BUCKETS, asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp" };
        }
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
        return { available: true as const, rows: all.slice(offset, offset + limit), total: all.length,
          buckets: AGE_BUCKETS, asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp" };
      },

      /** E&O candidates with a proposed action and its reason. */
      "GET ageing/eo": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { c, divisor, data } = await rows(req, q);
        const { limit, offset } = u.page(q);
        const canCost = u.can(req, "cost.view");
        const rec = await reconcile(req);
        const scope = rec.scope;

        /* Stale ageing would read "0 units over 180 days" against every line
           here — hard rule 1, told as a reassurance. Where it does not add up
           the age columns come back null with the reason on them; the verdict
           beside them is worked out from demand, which is still sound. */
        const ageRows = rec.agrees
          ? await store.query<{ part_no: string; location_code: string; bucket: string; units: number }>(
              `SELECT sa.part_no, sa.location_code, sa.bucket, SUM(sa.units) AS units FROM stock_age sa
                 JOIN locations l ON l.code = sa.location_code
                WHERE l.active = 1${scope.clause("sa.location_code")}
                GROUP BY sa.part_no, sa.location_code, sa.bucket`, scope.params)
          : [];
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
              [(await u.demandMonths(3))[0], ...partNos])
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
          const monthly = recent === null ? null : recent / divisor;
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
                  /* "It still sells, slowly" is a claim about demand, and a
                     line reaches here with no demand on record at all — 473
                     of Al Amoudi's first 500 E&O rows, every one of them
                     telling a buyer the part sells when nothing says so. */
                  : v.verdict === "unknown"
                    ? { kind: "discount", why: "It is over 180 days old and there is no demand on record for it here, so we cannot say whether it still sells. A discount is the usual way to clear stock this age." }
                    : { kind: "discount", why: "It still sells, slowly. A discount will clear it faster than holding it." };

          return {
            partNo: r.part_no, name: r.name, group: r.part_group, status: r.status,
            locationCode: r.location_code, locationName: r.location_name,
            onHand: Number(r.on_hand ?? 0),
            unitsOver180: rec.agrees ? old : null,
            lastDemandOn: r.last_demand_on,
            monthsToSell: v.monthsToSell,
            verdict: v.verdict,
            why: v.why,
            action: action.kind,
            actionWhy: action.why,
            provision: rec.agrees && p && p.available ? p.value : null,
            provisionReason: !rec.agrees ? rec.reason : p && !p.available ? p.reason : null,
            link: u.link("part", String(r.part_no), String(r.part_no)),
          };
        }).filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => (b.provision ?? b.unitsOver180 ?? 0) - (a.provision ?? a.unitsOver180 ?? 0));

        return {
          rows: out.slice(offset, offset + limit),
          total: out.length,
          totalProvision: canCost && rec.agrees ? out.reduce((a, r) => a + (r.provision ?? 0), 0) : null,
          age: rec.agrees ? { available: true as const } : { available: false as const, reason: rec.reason as string },
          asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp",
        };
      },
    },
  };
};
