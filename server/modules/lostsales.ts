/** §6 Lost sales — capture, recorded, estimated and range gaps.
 *  "This is the page that makes the company money; give it the most care." */
import type { Ctx, ModuleDef } from "../types.ts";
import { estimatedLostSales } from "../../lib/domain/metrics.ts";
import { LOST_SALE_REASONS } from "../../lib/sx/constants.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "lostsales",
    routes: {
      "GET lost-sales/summary": async (req, _res, q) => {
        u.needAny(req, ["sales.view", "lostsale.capture"]);
        const scope = await u.locationScope(req);
        const months = u.monthsBack(13);
        const thisMonth = months[months.length - 1];
        const branch = u.str(q.branch);
        const extra = branch ? " AND ls.location_code = ?" : "";
        const extraParams = branch ? [branch] : [];

        const month = await store.one<{ lines: number; units: number }>(
          `SELECT COUNT(*) AS lines, SUM(ls.qty) AS units FROM lost_sales ls
            WHERE ls.month = ?${extra}${scope.clause("ls.location_code")}`,
          [thisMonth, ...extraParams, ...scope.params],
        );

        /* value at list — a lost sale with no part has no price, so it is null */
        const valued = await store.one<{ v: number; unpriced: number }>(
          `SELECT SUM(CASE WHEN p.list_price IS NOT NULL THEN ls.qty * p.list_price ELSE 0 END) AS v,
                  SUM(CASE WHEN ls.part_no IS NULL OR p.list_price IS NULL THEN 1 ELSE 0 END) AS unpriced
             FROM lost_sales ls LEFT JOIN parts p ON p.part_no = ls.part_no
            WHERE ls.month = ?${extra}${scope.clause("ls.location_code")}`,
          [thisMonth, ...extraParams, ...scope.params],
        );

        const repeats = await store.query<{ key: string; n: number; units: number }>(
          `SELECT COALESCE(ls.part_no, ls.free_text) AS key, COUNT(*) AS n, SUM(ls.qty) AS units
             FROM lost_sales ls
            WHERE ls.month >= ? AND ls.reason = 'not_stocked'${extra}${scope.clause("ls.location_code")}
            GROUP BY COALESCE(ls.part_no, ls.free_text) HAVING COUNT(*) >= 2
            ORDER BY 2 DESC LIMIT 50`,
          [months[months.length - 4], ...extraParams, ...scope.params],
        );

        const byMonth = await store.query<{ month: string; lines: number; units: number }>(
          `SELECT ls.month AS month, COUNT(*) AS lines, SUM(ls.qty) AS units FROM lost_sales ls
            WHERE ls.month >= ?${extra}${scope.clause("ls.location_code")}
            GROUP BY ls.month ORDER BY ls.month`,
          [months[0], ...extraParams, ...scope.params],
        );

        const byReason = await store.query<{ reason: string; n: number; units: number }>(
          `SELECT ls.reason, COUNT(*) AS n, SUM(ls.qty) AS units FROM lost_sales ls
            WHERE ls.month >= ?${extra}${scope.clause("ls.location_code")}
            GROUP BY ls.reason ORDER BY 2 DESC`,
          [months[months.length - 4], ...extraParams, ...scope.params],
        );

        return {
          month: thisMonth,
          linesLost: month?.lines === undefined ? null : Number(month.lines),
          unitsLost: month?.units === null || month?.units === undefined ? null : Number(month.units),
          valueAtList: u.can(req, "sales.view") ? Number(valued?.v ?? 0) : null,
          valueNote: Number(valued?.unpriced ?? 0) > 0
            ? `${valued?.unpriced} of this month's lines are for a part we do not range or have no price for, so they are not in the value.`
            : null,
          repeatRequests: repeats.length,
          byMonth: byMonth.map((m) => ({ month: m.month, lines: Number(m.lines), units: Number(m.units) })),
          byReason: byReason.map((r) => ({
            reason: r.reason, label: LOST_SALE_REASONS[r.reason] ?? r.reason,
            lines: Number(r.n), units: Number(r.units),
          })),
          asOf: await u.asOf(req, "lost_sales"), source: "counter",
        };
      },

      "GET lost-sales/recorded": async (req, _res, q) => {
        u.needAny(req, ["sales.view", "lostsale.capture"]);
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const where: string[] = [];
        const params: Array<string | number> = [];
        for (const [key, col] of [["reason", "ls.reason"], ["branch", "ls.location_code"],
          ["customer", "ls.customer_code"], ["partNo", "ls.part_no"]] as const) {
          const v = u.str(q[key]);
          if (v) { where.push(`${col} = ?`); params.push(v); }
        }
        const groupName = u.str(q.group);
        if (groupName) { where.push("p.part_group = ?"); params.push(groupName); }
        const from = u.str(q.from);
        if (from) { where.push("ls.date >= ?"); params.push(from); }
        const clause = where.length ? ` AND ${where.join(" AND ")}` : "";

        const rows = await store.query<Record<string, unknown>>(
          `SELECT ls.id, ls.date, ls.part_no, ls.free_text, ls.location_code, l.name AS location_name,
                  ls.qty, ls.reason, ls.customer_code, c.name AS customer_name, ls.captured_name,
                  p.name AS part_name, p.part_group, p.list_price
             FROM lost_sales ls
             JOIN locations l ON l.code = ls.location_code
             LEFT JOIN parts p ON p.part_no = ls.part_no
             LEFT JOIN customers c ON c.code = ls.customer_code
            WHERE 1 = 1${clause}${scope.clause("ls.location_code")}
            ORDER BY ls.date DESC, ls.id DESC LIMIT ? OFFSET ?`,
          [...params, ...scope.params, limit, offset],
        );
        const total = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM lost_sales ls LEFT JOIN parts p ON p.part_no = ls.part_no
            WHERE 1 = 1${clause}${scope.clause("ls.location_code")}`, [...params, ...scope.params],
        );

        /* "same part asked N times" */
        const rollup = await store.query<{ key: string; n: number; units: number }>(
          `SELECT COALESCE(ls.part_no, ls.free_text) AS key, COUNT(*) AS n, SUM(ls.qty) AS units
             FROM lost_sales ls LEFT JOIN parts p ON p.part_no = ls.part_no
            WHERE 1 = 1${clause}${scope.clause("ls.location_code")}
            GROUP BY COALESCE(ls.part_no, ls.free_text)
           HAVING COUNT(*) > 1 ORDER BY 2 DESC LIMIT 30`, [...params, ...scope.params],
        );
        const repeatBy = new Map(rollup.map((r) => [r.key, Number(r.n)]));

        return {
          rows: rows.map((r) => ({
            id: r.id, date: r.date,
            partNo: r.part_no, partName: r.part_name, freeText: r.free_text,
            group: r.part_group,
            locationCode: r.location_code, locationName: r.location_name,
            qty: Number(r.qty), reason: r.reason,
            reasonLabel: LOST_SALE_REASONS[String(r.reason)] ?? String(r.reason),
            customerCode: r.customer_code, customerName: r.customer_name,
            capturedBy: r.captured_name,
            valueAtList: r.list_price === null ? null : Number(r.list_price) * Number(r.qty),
            repeatCount: repeatBy.get(String(r.part_no ?? r.free_text)) ?? 1,
            link: r.part_no ? u.link("part", String(r.part_no), String(r.part_no)) : null,
          })),
          total: Number(total?.n ?? 0),
          rollup: rollup.map((r) => ({ key: r.key, times: Number(r.n), units: Number(r.units) })),
          asOf: await u.asOf(req, "lost_sales"), source: "counter",
        };
      },

      /** The statistical method. Never 0 where it cannot be measured. */
      "GET lost-sales/estimated": async (req, _res, q) => {
        u.need(req, "sales.view");
        const cfg = await store.settings();
        const minComparable = Number(cfg["priority.lostSaleMinComparable"] ?? 2);
        const minUnits = Number(cfg["priority.lostSaleMinUnits"] ?? 2);
        const historyMonths = Number(cfg["priority.lostSaleHistoryMonths"] ?? 3);
        const scope = await u.locationScope(req);
        const months = u.monthsBack(13);
        const since = months[months.length - historyMonths];
        const { limit, offset } = u.page(q);

        /* demand by part x location over the window, plus each location's total */
        const facts = await store.query<{ part_no: string; location_code: string; region: string | null; units: number }>(
          `SELECT f.part_no, f.location_code, l.region, SUM(f.units) AS units
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE l.kind IN ('store','branch') AND f.month >= ?${scope.clause("f.location_code")}
            GROUP BY f.part_no, f.location_code, l.region`, [since, ...scope.params],
        );
        const totals = new Map<string, number>();
        for (const f of facts) totals.set(f.location_code, (totals.get(f.location_code) ?? 0) + Number(f.units));

        const stock = await store.query<{ part_no: string; location_code: string; on_hand: number | null; carries: number }>(
          `SELECT sl.part_no, sl.location_code, sl.on_hand, sl.carries
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.kind IN ('store','branch') AND l.active = 1${scope.clause("sl.location_code")}`, scope.params,
        );
        const stockBy = new Map(stock.map((s) => [`${s.part_no}|${s.location_code}`, s]));

        const regionOf = new Map(facts.map((f) => [f.location_code, f.region]));
        const byPart = new Map<string, typeof facts>();
        for (const f of facts) {
          const list = byPart.get(f.part_no) ?? [];
          list.push(f);
          byPart.set(f.part_no, list);
        }

        const out: Array<Record<string, unknown>> = [];
        let measurable = 0;
        let unmeasurable = 0;
        for (const [partNo, list] of byPart) {
          for (const here of list) {
            const s = stockBy.get(`${partNo}|${here.location_code}`);
            const outOfStock = !s || Number(s.on_hand ?? 0) <= 0;
            if (!outOfStock) continue;
            const comparables = list
              .filter((o) => o.location_code !== here.location_code && regionOf.get(o.location_code) === here.region)
              .map((o) => ({
                locationCode: o.location_code,
                partDemand: Number(o.units),
                totalDemand: totals.get(o.location_code) ?? 0,
              }));
            const r = estimatedLostSales({
              comparables,
              thisLocationTotalDemand: totals.get(here.location_code) ?? null,
              actualDemand: Number(here.units),
              wasOutOfStock: true,
              minComparable, minUnits,
            });
            if (r.available) {
              measurable++;
              out.push({
                partNo, locationCode: here.location_code, region: here.region,
                expected: r.expected, actual: r.actual, lost: r.lost,
                comparables: r.comparables,
                link: u.link("part", partNo, partNo),
              });
            } else {
              unmeasurable++;
            }
          }
        }
        out.sort((a, b) => Number(b.lost) - Number(a.lost));

        const names = out.length
          ? await store.query<{ part_no: string; name: string; part_group: string; list_price: number | null }>(
              `SELECT part_no, name, part_group, list_price FROM parts WHERE part_no IN (${[...new Set(out.slice(0, 500).map((o) => o.partNo))].map(() => "?").join(",")})`,
              [...new Set(out.slice(0, 500).map((o) => String(o.partNo)))])
          : [];
        const nameBy = new Map(names.map((n) => [n.part_no, n]));

        const totalLost = out.reduce((a, o) => a + Number(o.lost), 0);

        return {
          rows: out.slice(offset, offset + limit).map((o) => ({
            ...o,
            name: nameBy.get(String(o.partNo))?.name ?? o.partNo,
            group: nameBy.get(String(o.partNo))?.part_group ?? null,
          })),
          total: out.length,
          totalLostUnits: out.length === 0 ? null : totalLost,
          averagePerMonth: out.length === 0 ? null : totalLost / historyMonths,
          measurable,
          unmeasurable,
          method: `We compare a store with the other stores in the same region that stock the same part. The part's share of their demand, applied to this store's own total demand, is what we would have expected here. Anything above what actually sold, on lines that were out of stock, is counted as lost. Where fewer than ${minComparable} stores are comparable, it reads "Cannot be measured" rather than zero.`,
          cannotMeasureNote: unmeasurable > 0
            ? `${unmeasurable} empty-shelf lines cannot be measured, usually because too few stores in the region stock the same part.`
            : null,
          asOf: await u.asOf(req, "fact_month", "stock_lines"), source: "computed",
        };
      },

      /** Range gaps: parts repeatedly requested that we do not stock. */
      "GET lost-sales/range-gaps": async (req, _res, q) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const months = u.monthsBack(6);

        const rows = await store.query<{ key: string; part_no: string | null; n: number; units: number; branches: number }>(
          `SELECT COALESCE(ls.part_no, ls.free_text) AS key, ls.part_no,
                  COUNT(*) AS n, SUM(ls.qty) AS units,
                  COUNT(DISTINCT ls.location_code) AS branches
             FROM lost_sales ls
            WHERE ls.month >= ? AND ls.reason IN ('not_stocked','no_fitment_match')${scope.clause("ls.location_code")}
            GROUP BY COALESCE(ls.part_no, ls.free_text), ls.part_no
            ORDER BY 3 DESC`, [months[0], ...scope.params],
        );

        const partNos = rows.map((r) => r.part_no).filter((x): x is string => !!x);
        const fits = partNos.length
          ? await store.query<{ part_no: string; make: string; model: string; parc_count: number | null }>(
              `SELECT f.part_no, v.make, v.model, v.parc_count FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id
                WHERE f.part_no IN (${partNos.slice(0, 200).map(() => "?").join(",")})`, partNos.slice(0, 200))
          : [];
        const fitBy = new Map<string, Array<{ make: string; model: string; parc: number }>>();
        for (const f of fits) {
          const list = fitBy.get(f.part_no) ?? [];
          list.push({ make: f.make, model: f.model, parc: Number(f.parc_count ?? 0) });
          fitBy.set(f.part_no, list);
        }
        const parts = partNos.length
          ? await store.query<{ part_no: string; name: string; part_group: string; list_price: number | null }>(
              `SELECT part_no, name, part_group, list_price FROM parts WHERE part_no IN (${partNos.slice(0, 200).map(() => "?").join(",")})`,
              partNos.slice(0, 200))
          : [];
        const partBy = new Map(parts.map((p) => [p.part_no, p]));

        return {
          rows: rows.slice(offset, offset + limit).map((r) => {
            const vehicles = r.part_no ? fitBy.get(r.part_no) ?? [] : [];
            const p = r.part_no ? partBy.get(r.part_no) : undefined;
            return {
              key: r.key,
              partNo: r.part_no,
              name: p?.name ?? null,
              group: p?.part_group ?? null,
              description: r.part_no ? null : r.key,
              requests: Number(r.n),
              units: Number(r.units),
              branches: Number(r.branches),
              valueAtList: p?.list_price == null ? null : Number(p.list_price) * Number(r.units),
              vehicles: vehicles.slice(0, 6).map((v) => `${v.make} ${v.model}`),
              parcBehind: vehicles.length === 0 ? null : vehicles.reduce((a, v) => a + v.parc, 0),
              link: r.part_no ? u.link("part", r.part_no, r.part_no) : null,
            };
          }),
          total: rows.length,
          note: "Every row is something a customer asked for that we could not sell because we do not range it, or could not match it to a part that fits. The parc figure behind each row is how many of those vehicles are on the road locally.",
          asOf: await u.asOf(req, "lost_sales"), source: "counter",
        };
      },

      /** The capture form: three fields and a save. */
      "POST lost-sales": async (req) => {
        u.need(req, "lostsale.capture");
        const b = (req.body ?? {}) as {
          partNo?: string; freeText?: string; qty?: number; reason?: string;
          customerCode?: string; branch?: string; note?: string; date?: string;
        };
        const partNo = u.str(b.partNo);
        const freeText = u.str(b.freeText);
        if (!partNo && !freeText) bad("Say which part was asked for, or describe it in your own words.");
        if (freeText && freeText.length > 200) bad("Keep the description under 200 characters.");
        const qty = u.int(b.qty);
        if (!qty || qty < 1) bad("How many were asked for?");
        if (qty > 100_000) bad("That is more than any one request could be. Check the quantity.");
        const note = u.str(b.note);
        if (note && note.length > 500) bad("Keep the note under 500 characters.");
        const reason = u.str(b.reason);
        if (!reason || !(reason in LOST_SALE_REASONS)) bad("Choose why the sale was lost.");
        const branch = u.str(b.branch);
        if (!branch) bad("Choose a store first.");
        if (!(await store.locationByCode(branch))) bad("We do not know that store.");
        if (!(await u.depotVisible(req, branch))) bad("You do not have access to that store.", 403);

        if (partNo) {
          const p = await store.partByNo(partNo);
          if (!p) bad(`We have no part numbered "${partNo}". Describe it in your own words instead.`);
        }

        const date = u.str(b.date) ?? ctx.todayIso();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
          bad("Give the day as YYYY-MM-DD.");
        }
        if (date > ctx.todayIso()) bad("A lost sale cannot be logged for a day still to come.");
        const r = await store.run(
          `INSERT INTO lost_sales (date, month, part_no, free_text, location_code, qty, reason,
                                   customer_code, captured_by, captured_name, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
          [date, date.slice(0, 7), partNo, freeText, branch, qty, reason,
           u.str(b.customerCode), req.user.id, req.user.name, note, Date.now()],
        );
        ctx.markDirty();
        return { id: r.lastId, ok: true, message: "Logged. Thank you — this is the most useful thing anyone records here." };
      },

      "GET lost-sales/reasons": async (req) => {
        u.needAny(req, ["sales.view", "lostsale.capture"]);
        return {
          rows: Object.entries(LOST_SALE_REASONS).map(([value, label]) => ({ value, label })),
          total: Object.keys(LOST_SALE_REASONS).length,
        };
      },
    },

    idem: ["POST lost-sales"],
  };
};
