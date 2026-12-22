/** §6 Minimum shelf stock. The most specific rule wins, and the page shows
 *  the precedence order explicitly. */
import type { Ctx, ModuleDef } from "../types.ts";

const PRECEDENCE = [
  { scope: "part", precedence: 50, label: "A rule for one part" },
  { scope: "class", precedence: 40, label: "A rule for a movement class" },
  { scope: "group", precedence: 30, label: "A rule for a part group" },
  { scope: "customer", precedence: 25, label: "A rule for one customer" },
  { scope: "branch", precedence: 20, label: "A rule for one branch" },
  { scope: "region", precedence: 10, label: "A rule for a region" },
  { scope: "company", precedence: 0, label: "The company-wide minimum" },
];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "msl",
    routes: {
      "GET msl/rules": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, scope, region, location_code, customer_code, part_group, movement_class,
                  part_no, min_units, precedence, source, updated_at
             FROM msl_rules ORDER BY precedence DESC, id LIMIT ? OFFSET ?`, [limit, offset],
        );
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM msl_rules");
        const cfg = await store.settings();
        return {
          rows: rows.map((r) => ({
            id: r.id, scope: r.scope,
            scopeLabel: PRECEDENCE.find((p) => p.scope === r.scope)?.label ?? String(r.scope),
            region: r.region, locationCode: r.location_code, customerCode: r.customer_code,
            group: r.part_group, movementClass: r.movement_class, partNo: r.part_no,
            minUnits: Number(r.min_units), precedence: Number(r.precedence),
            source: r.source, updatedAt: r.updated_at,
          })),
          total: Number(total?.n ?? 0),
          precedence: PRECEDENCE,
          companyMinimum: Number(cfg["branch.companyMinShelf"] ?? 0),
          note: "When more than one rule could apply, the most specific wins. The order is listed above, most specific first.",
        };
      },

      "GET msl/below": async (req, _res, q) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const where: string[] = ["l.active = 1", "sl.min_shelf IS NOT NULL", "l.tracked_balance = 1"];
        const params: Array<string | number> = [];
        for (const [key, col] of [["branch", "sl.location_code"], ["region", "l.region"], ["group", "p.part_group"]] as const) {
          const v = u.str(q[key]);
          if (v) { where.push(`${col} = ?`); params.push(v); }
        }

        const rows = await store.query<Record<string, unknown>>(
          `SELECT sl.part_no, p.name, p.part_group, COALESCE(p.movement_class, p.suggested_class) AS cls,
                  sl.location_code, l.name AS location_name, l.region,
                  sl.on_hand, sl.min_shelf
             FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             JOIN parts p ON p.part_no = sl.part_no
            WHERE ${where.join(" AND ")} AND COALESCE(sl.on_hand, 0) < sl.min_shelf${scope.clause("sl.location_code")}
            ORDER BY (sl.min_shelf - COALESCE(sl.on_hand,0)) DESC, sl.part_no, sl.location_code LIMIT ? OFFSET ?`,
          [...params, ...scope.params, limit, offset],
        );
        const total = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM stock_lines sl
             JOIN locations l ON l.code = sl.location_code
             JOIN parts p ON p.part_no = sl.part_no
            WHERE ${where.join(" AND ")} AND COALESCE(sl.on_hand,0) < sl.min_shelf${scope.clause("sl.location_code")}`,
          [...params, ...scope.params],
        );

        const byRegion = await store.query<{ region: string | null; n: number; short: number }>(
          `SELECT l.region, COUNT(*) AS n, SUM(sl.min_shelf - COALESCE(sl.on_hand,0)) AS short
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND sl.min_shelf IS NOT NULL AND COALESCE(sl.on_hand,0) < sl.min_shelf${scope.clause("sl.location_code")}
            GROUP BY l.region ORDER BY 3 DESC`, scope.params,
        );
        /* By store as well: every store sits in one region today, so the
           region split said "1" whatever happened. */
        const byStore = await store.query<{ code: string; name: string; n: number; short: number }>(
          `SELECT l.code, l.name, COUNT(*) AS n, SUM(sl.min_shelf - COALESCE(sl.on_hand,0)) AS short
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND sl.min_shelf IS NOT NULL AND COALESCE(sl.on_hand,0) < sl.min_shelf${scope.clause("sl.location_code")}
            GROUP BY l.code, l.name ORDER BY 4 DESC`, scope.params,
        );
        /* "Every shelf is at its minimum" is only true when some shelf has a
           minimum to be at. With none set, the page says so instead. */
        const withMin = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM stock_lines sl
            WHERE sl.min_shelf IS NOT NULL${scope.clause("sl.location_code")}`, scope.params);
        const asOf = await u.asOf(req, "stock_lines");

        return {
          rows: rows.map((r) => ({
            partNo: r.part_no, name: r.name, group: r.part_group, movementClass: r.cls,
            locationCode: r.location_code, locationName: r.location_name, region: r.region,
            onHand: Number(r.on_hand ?? 0),
            negative: Number(r.on_hand ?? 0) < 0,
            countedAs: Math.max(0, Number(r.on_hand ?? 0)),
            minShelf: Number(r.min_shelf),
            short: Number(r.min_shelf) - Math.max(0, Number(r.on_hand ?? 0)),
            ruleUsed: "The most specific rule that matches this part and location.",
            link: u.link("part", String(r.part_no), String(r.part_no)),
          })),
          total: Number(total?.n ?? 0),
          byRegion: byRegion.map((r) => ({ region: r.region ?? "Not set", lines: Number(r.n), unitsShort: Number(r.short) })),
          byStore: byStore.map((r) => ({ code: r.code, name: r.name, lines: Number(r.n), unitsShort: Number(r.short) })),
          minimumsSet: Number(withMin?.n ?? 0),
          hasData: asOf !== null,
          note: "A negative balance counts as zero here, and is flagged, because you cannot sell from a negative shelf.",
          asOf, source: "erp",
        };
      },

      /** Suggest a minimum from the local parc, where parc data exists. */
      "GET msl/suggest": async (req, _res, q) => {
        u.need(req, "stock.view");
        const branch = u.str(q.branch);
        if (!branch) bad("Choose a branch first.");
        if (!(await u.depotVisible(req, branch))) bad("You do not have access to that branch.", 403);

        const rows = await store.query<Record<string, unknown>>(
          `SELECT sl.part_no, p.name, p.part_group, COALESCE(p.movement_class, p.suggested_class) AS cls,
                  sl.min_shelf, sl.on_hand,
                  (SELECT SUM(COALESCE(v.parc_count,0)) FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id
                    WHERE f.part_no = sl.part_no) AS parc,
                  (SELECT COUNT(*) FROM fitment f WHERE f.part_no = sl.part_no) AS fits,
                  pg.service_frequency
             FROM stock_lines sl
             JOIN parts p ON p.part_no = sl.part_no
             JOIN part_groups pg ON pg.name = p.part_group
            WHERE sl.location_code = ? ORDER BY sl.part_no LIMIT 500`, [branch],
        );

        const branches = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM locations WHERE kind = 'branch' AND active = 1");
        const share = 1 / Math.max(1, Number(branches?.n ?? 1));

        return {
          branch,
          rows: rows.map((r) => {
            const parc = Number(r.parc ?? 0);
            const fits = Number(r.fits ?? 0);
            if (fits === 0 || parc === 0) {
              return {
                partNo: r.part_no, name: r.name, group: r.part_group, movementClass: r.cls,
                current: r.min_shelf === null ? null : Number(r.min_shelf),
                suggested: null,
                reason: fits === 0
                  ? "This part has no fitment rows, so we cannot tell which vehicles it serves. Add fitment before relying on a suggestion."
                  : "None of the vehicles this part fits has a parc figure on record.",
              };
            }
            const freq = Number(r.service_frequency ?? 0.2);
            const monthly = (parc * share * freq) / 12;
            const cls = String(r.cls ?? "C");
            const weeks = cls === "A" ? 6 : cls === "B" ? 4 : cls === "C" ? 3 : 2;
            const suggested = Math.max(1, Math.ceil((monthly / 4.345) * weeks));
            return {
              partNo: r.part_no, name: r.name, group: r.part_group, movementClass: cls,
              current: r.min_shelf === null ? null : Number(r.min_shelf),
              suggested,
              parc, fits,
              reason: `${parc.toLocaleString("en-GB")} of these vehicles are on the road locally; this branch is one of ${branches?.n ?? 1}, and a class ${cls} part is kept for ${weeks} weeks.`,
            };
          }),
          total: rows.length,
          note: "Where a part has no fitment rows or the vehicles have no parc figure, the suggestion reads blank rather than a guess.",
        };
      },

      "POST msl/rules": async (req) => {
        u.needAny(req, ["data.manage", "settings.manage"]);
        const b = (req.body ?? {}) as Record<string, unknown>;
        const scopeKind = u.str(b.scope);
        const def = PRECEDENCE.find((p) => p.scope === scopeKind);
        if (!def) bad("Choose what the rule applies to.");
        const minUnits = u.int(b.minUnits);
        if (minUnits === null || minUnits < 0) bad("Enter how many units to keep on the shelf.");
        const r = await store.run(
          `INSERT INTO msl_rules (scope, region, location_code, customer_code, part_group,
                                  movement_class, part_no, min_units, precedence, source, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
          [scopeKind, u.str(b.region), u.str(b.locationCode), u.str(b.customerCode),
           u.str(b.group), u.str(b.movementClass), u.str(b.partNo), minUnits, def.precedence, "rule", Date.now()],
        );
        await store.exec(`
          UPDATE stock_lines SET min_shelf = (
            SELECT m.min_units FROM msl_rules m
             WHERE (m.scope = 'part' AND m.part_no = stock_lines.part_no)
                OR (m.scope = 'branch' AND m.location_code = stock_lines.location_code)
             ORDER BY m.precedence DESC LIMIT 1)`);
        ctx.markDirty();
        return { id: r.lastId, ok: true, message: "Rule saved and applied." };
      },

      "DELETE msl/rules": async (req, _res, q) => {
        u.needAny(req, ["data.manage", "settings.manage"]);
        const id = u.int(q.id);
        if (!id) bad("Choose a rule first.");
        await store.run("DELETE FROM msl_rules WHERE id = ?", [id]);
        return { ok: true, message: "Rule removed." };
      },
    },

    idem: ["POST msl/rules"],
  };
};
