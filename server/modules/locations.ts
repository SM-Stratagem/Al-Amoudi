/** §6 Locations and the source-of-truth rules. Every page, export and AI
 *  answer follows these rules, and every figure shows which source it used. */
import type { Ctx, ModuleDef } from "../types.ts";

const SOURCES = [
  { value: "erp", label: "ERP" },
  { value: "crm", label: "CRM" },
  { value: "file", label: "File import" },
  { value: "default", label: "The company default" },
];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "locations",
    routes: {
      "GET locations/list": async (req, _res, q) => {
        u.needAny(req, ["settings.manage", "stock.view"]);
        const scope = await u.locationScope(req);
        const kind = u.str(q.kind);
        const region = u.str(q.region);
        const where: string[] = [];
        const params: Array<string | number> = [];
        if (kind) { where.push("kind = ?"); params.push(kind); }
        if (region) { where.push("region = ?"); params.push(region); }
        const clause = where.length ? ` AND ${where.join(" AND ")}` : "";

        const rows = await store.query<Record<string, unknown>>(
          `SELECT * FROM locations WHERE 1 = 1${clause}${scope.clause("code")} ORDER BY kind, code`,
          [...params, ...scope.params],
        );
        const cfg = await store.settings();
        const defaultSource = cfg["feeds.defaultSource"] ?? "erp";

        return {
          rows: rows.map((r) => ({
            code: r.code, name: r.name, companyCode: r.company_code, kind: r.kind, internalKind: r.internal_kind,
            region: r.region, statedRegion: r.stated_region, city: r.city,
            lat: r.lat === null ? null : Number(r.lat), lng: r.lng === null ? null : Number(r.lng),
            currency: r.currency, timezone: r.timezone,
            isHub: Number(r.is_hub) === 1,
            tracked: Number(r.tracked_balance) === 1,
            reportDay: r.report_day, openedOn: r.opened_on, suppliesFrom: r.supplies_from,
            active: Number(r.active) === 1,
            stoppedReportingOn: r.stopped_reporting_on,
            sources: {
              stock: r.source_stock ?? defaultSource,
              sales: r.source_sales ?? defaultSource,
              returns: r.source_returns ?? defaultSource,
            },
            allowFallback: Number(r.allow_fallback) === 1,
            regionMismatch: r.stated_region !== null && r.stated_region !== r.region,
            link: u.link("location", String(r.code), String(r.name)),
          })),
          total: rows.length,
          sources: SOURCES,
          defaultSource,
          regions: (cfg["regions.list"] ?? "").split(",").filter(Boolean),
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      "PUT locations/one": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = u.str(b.code);
        if (!code) bad("Choose a location first.");
        const allowed: Array<[string, string]> = [
          ["name", "name"], ["companyCode", "company_code"], ["kind", "kind"],
          ["region", "region"], ["city", "city"], ["lat", "lat"], ["lng", "lng"],
          ["currency", "currency"], ["reportDay", "report_day"], ["openedOn", "opened_on"],
          ["suppliesFrom", "supplies_from"], ["trackedBalance", "tracked_balance"],
          ["active", "active"], ["sourceStock", "source_stock"], ["sourceSales", "source_sales"],
          ["sourceReturns", "source_returns"], ["allowFallback", "allow_fallback"],
        ];
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        for (const [key, col] of allowed) {
          if (!(key in b)) continue;
          sets.push(`${col} = ?`);
          const v = b[key];
          params.push(typeof v === "boolean" ? (v ? 1 : 0) : v === "" || v === undefined ? null : (v as string | number));
        }
        if ("kind" in b && !["store", "branch", "van", "internal"].includes(String(b.kind))) {
          bad("A location is a store, a branch, a van or an internal hold.");
        }
        if ("companyCode" in b) {
          const exists = await store.one("SELECT code FROM companies WHERE code = ? AND active = 1", [String(b.companyCode)]);
          if (!exists) bad("We do not hold a company with that code.");
        }
        if (sets.length === 0) bad("Nothing to change.");
        params.push(code);
        await store.run(`UPDATE locations SET ${sets.join(", ")} WHERE code = ?`, params);
        return { ok: true, message: "Saved." };
      },

      /** Set the source rules for every location in a region. Preview first. */
      "POST locations/source-rules": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { region?: string; stock?: string; sales?: string; returns?: string; apply?: boolean };
        const region = u.str(b.region);
        if (!region) bad("Choose a region first.");
        const affected = await store.query<{ code: string; name: string; source_stock: string | null; source_sales: string | null }>(
          "SELECT code, name, source_stock, source_sales FROM locations WHERE region = ? AND active = 1", [region],
        );
        if (!b.apply) {
          return {
            preview: true,
            rows: affected.map((a) => ({
              code: a.code, name: a.name,
              stockFrom: a.source_stock, stockTo: b.stock ?? a.source_stock,
              salesFrom: a.source_sales, salesTo: b.sales ?? a.source_sales,
            })),
            total: affected.length,
            message: `This would change ${u.count(affected.length, "location")} in ${region}. Nothing has been saved yet.`,
          };
        }
        const sets: string[] = [];
        const params: Array<string | null> = [];
        if (b.stock) { sets.push("source_stock = ?"); params.push(b.stock); }
        if (b.sales) { sets.push("source_sales = ?"); params.push(b.sales); }
        if (b.returns) { sets.push("source_returns = ?"); params.push(b.returns); }
        if (sets.length === 0) bad("Choose at least one source to set.");
        params.push(region);
        const r = await store.run(`UPDATE locations SET ${sets.join(", ")} WHERE region = ?`, params);
        return { ok: true, changed: r.changes, message: `${r.changes} locations in ${region} updated.` };
      },

      "POST locations/import": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { rows?: Array<Record<string, string>> };
        const rows = b.rows ?? [];
        if (rows.length === 0) bad("Nothing to import.");
        let added = 0, updated = 0;
        for (const r of rows) {
          if (!r.code || !r.name) continue;
          const exists = await store.one("SELECT code FROM locations WHERE code = ?", [r.code]);
          if (exists) {
            await store.run("UPDATE locations SET name = ?, region = ?, city = ? WHERE code = ?",
              [r.name, r.region ?? null, r.city ?? null, r.code]);
            updated++;
          } else {
            await store.run(
              `INSERT INTO locations (code, name, kind, region, city, currency, timezone, is_hub,
                                      tracked_balance, report_day, opened_on, active)
               VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, 7, ?, 1)`,
              [r.code, r.name, r.kind ?? "branch", r.region ?? null, r.city ?? null,
               r.currency ?? "AED", "Asia/Dubai", r.openedOn ?? ctx.todayIso()],
            );
            added++;
          }
        }
        return { ok: true, added, updated, message: `${added} added, ${updated} updated.` };
      },
    },
  };
};
