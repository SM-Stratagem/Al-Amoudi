/** §6 Fill rate — the headline availability page (the NISR analogue). */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { fillRate, firstPickRate } from "../../lib/domain/metrics.ts";
import { SELLING_KINDS, kindLabel } from "../measures.ts";

/* Main stores and branches both sell over the counter, so both count. The
   page used to measure the branches alone and file the main stores under
   "depot", which left MARS — a main store and nothing else — with no fill
   rate at all. One definition: server/measures.ts `fillRateFor`. */
const SELLING = [...SELLING_KINDS];
const KIND_IN = "l.kind IN ('store','branch')";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  async function limits() {
    const cfg = await store.settings();
    return {
      target: Number(cfg["stock.fillRateTarget"] ?? 90),
      firstPickTarget: Number(cfg["stock.firstPickTarget"] ?? 85),
      carriesMonths: Number(cfg["stock.carriesMonths"] ?? 6),
      newLineMonths: Number(cfg["stock.newLineMonths"] ?? 6),
    };
  }

  async function lines(req: Req, kinds: string[], extra: { partNo?: string | null; region?: string | null; location?: string | null; group?: string | null; cls?: string | null }) {
    const scope = await u.locationScope(req);
    const where: string[] = [`l.kind IN (${kinds.map(() => "?").join(",")})`, "l.active = 1", "sl.carries = 1"];
    const params: Array<string | number> = [...kinds];
    if (extra.partNo) { where.push("sl.part_no = ?"); params.push(extra.partNo); }
    if (extra.region) { where.push("l.region = ?"); params.push(extra.region); }
    if (extra.location) { where.push("sl.location_code = ?"); params.push(extra.location); }
    if (extra.group) { where.push("p.part_group = ?"); params.push(extra.group); }
    if (extra.cls) { where.push("COALESCE(p.movement_class, p.suggested_class) = ?"); params.push(extra.cls); }

    return store.query<{
      part_no: string; location_code: string; location_name: string; kind: string; region: string | null;
      on_hand: number | null; tracked: number; stopped: string | null;
      part_group: string; cls: string | null; launched_on: string | null;
    }>(
      `SELECT sl.part_no, sl.location_code, l.name AS location_name, l.kind, l.region,
              sl.on_hand, l.tracked_balance AS tracked, l.stopped_reporting_on AS stopped,
              p.part_group, COALESCE(p.movement_class, p.suggested_class) AS cls, p.launched_on
         FROM stock_lines sl
         JOIN locations l ON l.code = sl.location_code
         JOIN parts p ON p.part_no = sl.part_no
        WHERE ${where.join(" AND ")}${scope.clause("sl.location_code")}`,
      [...params, ...scope.params],
    );
  }

  const toCarry = (r: { location_code: string; on_hand: number | null; tracked: number; stopped: string | null }) => ({
    locationCode: r.location_code,
    carries: true,
    onHand: Number(r.tracked) === 1 ? (r.on_hand === null ? null : Number(r.on_hand)) : null,
    reported: Number(r.tracked) === 1 && !r.stopped,
  });

  function group<T>(rows: T[], key: (r: T) => string | null): Map<string, T[]> {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      const k = key(r) ?? "Not set";
      const list = m.get(k) ?? [];
      list.push(r);
      m.set(k, list);
    }
    return m;
  }

  return {
    action: "fillrate",
    routes: {
      "GET fill-rate/overview": async (req, _res, q) => {
        u.need(req, "stock.view");
        const lim = await limits();
        const rows = await lines(req, SELLING, { region: u.str(q.region), group: u.str(q.group), cls: u.str(q.class) });

        const overall = fillRate(rows.map(toCarry), lim.carriesMonths);
        const mains = fillRate(rows.filter((r) => r.kind === "store").map(toCarry), lim.carriesMonths);
        const branchesOnly = fillRate(rows.filter((r) => r.kind === "branch").map(toCarry), lim.carriesMonths);

        const breakdown = (rs: typeof rows, key: (r: typeof rows[number]) => string | null) =>
          [...group(rs, key).entries()].map(([name, list]) => {
            const r = fillRate(list.map(toCarry), lim.carriesMonths);
            return {
              name,
              rate: r.available ? r.rate * 100 : null,
              carrying: r.available ? r.carrying : 0,
              lines: list.length,
              reason: r.available ? null : r.reason,
              notReported: r.available ? r.notReported : [],
            };
          }).sort((a, b) => (a.rate ?? -1) - (b.rate ?? -1));

        /* history, from the monthly facts: a part with demand but no stock
           in that month is treated as an empty bin that month */
        const months = u.monthsBack(13);
        const scope = await u.locationScope(req);
        /* A month after the one we are in cannot have a fill rate; bad data
           with a future date must not draw a cliff on the chart. */
        const thisMonth = months[months.length - 1];
        const hist = await store.query<{ month: string; carried: number; held: number }>(
          `SELECT f.month AS month, COUNT(*) AS carried,
                  SUM(CASE WHEN f.units > 0 THEN 1 ELSE 0 END) AS held
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE ${KIND_IN} AND f.month >= ? AND f.month <= ?${scope.clause("f.location_code")}
            GROUP BY f.month ORDER BY f.month`, [months[0], thisMonth, ...scope.params],
        );

        const weakest = [...group(rows, (r) => r.part_no).entries()]
          .map(([partNo, list]) => {
            const r = fillRate(list.map(toCarry), lim.carriesMonths);
            return { partNo, rate: r.available ? r.rate * 100 : null, carrying: list.length };
          })
          .filter((x) => x.rate !== null && x.carrying >= 3)
          .sort((a, b) => (a.rate as number) - (b.rate as number))
          .slice(0, 25);

        const names = weakest.length
          ? await store.query<{ part_no: string; name: string; part_group: string }>(
              `SELECT part_no, name, part_group FROM parts WHERE part_no IN (${weakest.map(() => "?").join(",")})`,
              weakest.map((w) => w.partNo))
          : [];
        const nameBy = new Map(names.map((n) => [n.part_no, n]));

        return {
          target: lim.target,
          definition: overall.available ? overall.definition :
            `A location carries a part if it held or sold it in the last ${lim.carriesMonths} months. The fill rate is the share of those locations that have it on the shelf. Locations that did not report are listed, never counted as empty. A negative balance counts as empty.`,
          /* every selling store, then the same split into main stores and
             branches, so the three always add up from one set of lines */
          overall: overall.available
            ? { rate: overall.rate * 100, carrying: overall.carrying, inStock: overall.inStock,
                notReported: overall.notReported, negative: overall.negative }
            : { rate: null, reason: overall.reason },
          main: mains.available
            ? { rate: mains.rate * 100, carrying: mains.carrying, inStock: mains.inStock,
                notReported: mains.notReported, negative: mains.negative }
            : { rate: null, reason: mains.reason },
          branch: branchesOnly.available
            ? { rate: branchesOnly.rate * 100, carrying: branchesOnly.carrying, inStock: branchesOnly.inStock,
                notReported: branchesOnly.notReported, negative: branchesOnly.negative }
            : { rate: null, reason: branchesOnly.reason },
          /* the older names for the two halves, still read by the KPI
             measure (server/kpimeasure.ts): branches alone, main stores alone */
          branches: branchesOnly.available
            ? { rate: branchesOnly.rate * 100, carrying: branchesOnly.carrying, inStock: branchesOnly.inStock,
                notReported: branchesOnly.notReported, negative: branchesOnly.negative }
            : { rate: null, reason: branchesOnly.reason },
          depots: mains.available
            ? { rate: mains.rate * 100, carrying: mains.carrying, inStock: mains.inStock,
                notReported: mains.notReported, negative: mains.negative }
            : { rate: null, reason: mains.reason },
          byBranch: breakdown(rows, (r) => `${r.location_name} · ${kindLabel(r.kind)}`),
          byRegion: breakdown(rows, (r) => r.region),
          byGroup: breakdown(rows, (r) => r.part_group),
          byClass: breakdown(rows, (r) => r.cls),
          history: hist.map((h) => ({
            month: h.month,
            rate: Number(h.carried) === 0 ? null : (Number(h.held) / Number(h.carried)) * 100,
          })),
          weakest: weakest.map((w) => ({
            ...w,
            name: nameBy.get(w.partNo)?.name ?? w.partNo,
            group: nameBy.get(w.partNo)?.part_group ?? null,
            link: u.link("part", w.partNo, w.partNo),
          })),
          asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp",
        };
      },

      /** First pick — the number the counter feels. Needs recorded lost sales. */
      "GET fill-rate/first-pick": async (req, _res, q) => {
        u.need(req, "stock.view");
        const lim = await limits();
        const scope = await u.locationScope(req);
        const months = u.monthsBack(Number(u.int(q.months, 6)) || 6);

        const demand = await store.query<{ location_code: string; name: string; hits: number }>(
          `SELECT f.location_code, l.name, SUM(f.hits) AS hits
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE ${KIND_IN} AND f.month >= ?${scope.clause("f.location_code")}
            GROUP BY f.location_code, l.name`, [months[0], ...scope.params],
        );
        const lost = await store.query<{ location_code: string; n: number }>(
          `SELECT location_code, COUNT(*) AS n FROM lost_sales
            WHERE month >= ? AND reason = 'no_stock'${scope.clause("location_code")}
            GROUP BY location_code`, [months[0], ...scope.params],
        );
        const lostBy = new Map(lost.map((l) => [l.location_code, Number(l.n)]));

        const rows = demand.map((d) => {
          const recorded = lostBy.get(d.location_code) ?? null;
          const r = firstPickRate({
            linesRequested: Number(d.hits) + (recorded ?? 0),
            linesFilled: Number(d.hits),
            recordedLostSales: recorded,
          });
          return {
            code: d.location_code, name: d.name,
            rate: r.available ? r.rate * 100 : null,
            requested: r.available ? r.requested : null,
            filled: r.available ? r.filled : null,
            reason: r.available ? null : r.reason,
            link: u.link("location", d.location_code, d.name),
          };
        }).sort((a, b) => (a.rate ?? 999) - (b.rate ?? 999));

        const withData = rows.filter((r) => r.rate !== null);
        return {
          target: lim.firstPickTarget,
          overall: withData.length === 0
            ? { rate: null, reason: "No store has logged a lost sale, so first pick cannot be worked out. It needs counter staff to log requests they could not fill." }
            : { rate: withData.reduce((a, r) => a + (r.rate as number), 0) / withData.length },
          rows,
          note: "First pick counts the lines filled from the shelf at the first ask. It is only meaningful where counter staff log the requests they could not fill.",
          asOf: await u.asOf(req, "fact_month", "lost_sales"), source: "counter",
        };
      },

      "GET fill-rate/new-lines": async (req) => {
        u.need(req, "stock.view");
        const lim = await limits();
        const since = u.monthsBack(lim.newLineMonths)[0];
        const rows = await lines(req, SELLING, {});
        const newOnes = rows.filter((r) => r.launched_on && r.launched_on.slice(0, 7) >= since);
        const byPart = group(newOnes, (r) => r.part_no);
        const out = [...byPart.entries()].map(([partNo, list]) => {
          const r = fillRate(list.map(toCarry), lim.carriesMonths);
          return {
            partNo,
            launchedOn: list[0].launched_on,
            rate: r.available ? r.rate * 100 : null,
            reason: r.available ? null : r.reason,
            carrying: list.length,
            link: u.link("part", partNo, partNo),
          };
        });
        return {
          rows: out,
          total: out.length,
          target: lim.target,
          empty: out.length === 0
            ? `No part has been launched in the last ${lim.newLineMonths} months, so there are no new lines to measure.`
            : null,
          asOf: await u.asOf(req, "stock_lines"), source: "erp",
        };
      },

      "GET fill-rate/part": async (req, _res, q) => {
        u.need(req, "stock.view");
        const partNo = u.str(q.partNo);
        if (!partNo) bad("Choose a part first.");
        const lim = await limits();

        /* the chain, so the figure follows supersession and says so */
        const chain = await store.query<{ part_no: string }>(
          "SELECT part_no FROM parts WHERE part_no = ? OR superseded_by = ?", [partNo, partNo],
        );
        const codes = chain.map((c) => c.part_no);

        const rows = await lines(req, SELLING, { partNo });
        const r = fillRate(rows.map(toCarry), lim.carriesMonths);

        const months = u.monthsBack(13);
        const scope = await u.locationScope(req);
        const hist = await store.query<{ month: string; carried: number; held: number }>(
          `SELECT f.month AS month, COUNT(*) AS carried, SUM(CASE WHEN f.units > 0 THEN 1 ELSE 0 END) AS held
             FROM fact_month f JOIN locations l ON l.code = f.location_code
            WHERE f.part_no = ? AND ${KIND_IN} AND f.month >= ? AND f.month <= ?${scope.clause("f.location_code")}
            GROUP BY f.month ORDER BY f.month`, [partNo, months[0], months[months.length - 1], ...scope.params],
        );

        return {
          partNo,
          target: lim.target,
          overall: r.available
            ? { rate: r.rate * 100, carrying: r.carrying, inStock: r.inStock, notReported: r.notReported }
            : { rate: null, reason: r.reason },
          byBranch: rows.map((x) => ({
            code: x.location_code, name: x.location_name, kind: x.kind, kindLabel: kindLabel(x.kind), region: x.region,
            onHand: Number(x.tracked) === 1 ? x.on_hand : null,
            inStock: Number(x.on_hand ?? 0) > 0,
            reported: Number(x.tracked) === 1 && !x.stopped,
            reason: x.stopped ? `Stopped reporting on ${x.stopped}` : Number(x.tracked) === 1 ? null : "Balance not tracked",
          })),
          history: hist.map((h) => ({ month: h.month, rate: Number(h.carried) === 0 ? null : (Number(h.held) / Number(h.carried)) * 100 })),
          chain: codes.length > 1 ? { parts: codes, note: "Figures below are for this part alone. Its chain is listed so you can jump along it." } : null,
          asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp",
        };
      },

      "POST fill-rate/target": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { target?: unknown; firstPickTarget?: unknown };
        for (const v of [b.target, b.firstPickTarget]) {
          if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)) {
            bad("A target is a percentage from 0 to 100.");
          }
        }
        if (b.target !== undefined) await store.setSetting("stock.fillRateTarget", b.target as number, req.user);
        if (b.firstPickTarget !== undefined) await store.setSetting("stock.firstPickTarget", b.firstPickTarget as number, req.user);
        return { ok: true, message: "Targets saved." };
      },
    },

    idem: ["POST fill-rate/target"],
  };
};
