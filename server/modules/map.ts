/** §6 Network map. No outside map or geocoding service: a built-in land
 *  outline and a city table only. Locations whose record places them in the
 *  wrong region are placed where their NAME says, and flagged. */
import type { Ctx, ModuleDef } from "../types.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  return {
    action: "map",
    routes: {
      "GET map/points": async (req, _res, q) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const size = u.str(q.size) ?? "stock";
        const months = u.monthsBack(3);

        const locs = await store.query<Record<string, unknown>>(
          `SELECT code, name, kind, region, stated_region, city, lat, lng, tracked_balance, is_hub
             FROM locations WHERE active = 1${scope.clause("code")} ORDER BY kind, code`, scope.params);

        const stock = await store.query<{ location_code: string; units: number; lines: number; empty: number }>(
          `SELECT location_code, SUM(COALESCE(on_hand,0)) AS units, COUNT(*) AS lines,
                  SUM(CASE WHEN COALESCE(on_hand,0) <= 0 THEN 1 ELSE 0 END) AS empty
             FROM stock_lines GROUP BY location_code`);
        const sales = await store.query<{ location_code: string; units: number; value: number }>(
          `SELECT location_code, SUM(units) AS units, SUM(value) AS value FROM fact_month
            WHERE month >= ? GROUP BY location_code`, [months[0]]);
        const lost = await store.query<{ location_code: string; units: number; lines: number }>(
          `SELECT location_code, SUM(qty) AS units, COUNT(*) AS lines FROM lost_sales
            WHERE month >= ? GROUP BY location_code`, [months[0]]);

        const stockBy = new Map(stock.map((s) => [s.location_code, s]));
        const salesBy = new Map(sales.map((s) => [s.location_code, s]));
        const lostBy = new Map(lost.map((s) => [s.location_code, s]));

        const points = locs.map((l) => {
          const st = stockBy.get(String(l.code));
          const sa = salesBy.get(String(l.code));
          const lo = lostBy.get(String(l.code));
          const tracked = Number(l.tracked_balance) === 1;
          const emptyShare = st && Number(st.lines) > 0 ? Number(st.empty) / Number(st.lines) : null;
          const mislabelled = l.stated_region !== null && l.stated_region !== l.region;
          return {
            code: l.code, name: l.name, kind: l.kind, city: l.city,
            region: mislabelled ? l.stated_region : l.region,
            recordRegion: l.region,
            mislabelled,
            placedBy: mislabelled ? "its name" : "its record",
            placedNote: mislabelled
              ? `${l.name}: the record says ${l.region}, but the name says ${l.stated_region}. It is drawn where the name says, and flagged.`
              : null,
            lat: l.lat === null ? null : Number(l.lat),
            lng: l.lng === null ? null : Number(l.lng),
            stock: tracked && st ? Number(st.units) : null,
            stockReason: tracked ? null : "This location's balance is not tracked in the ERP.",
            lines: st ? Number(st.lines) : 0,
            partsOut: st ? Number(st.empty) : null,
            sales: sa ? Number(sa.value) : null,
            salesUnits: sa ? Number(sa.units) : null,
            lostUnits: lo ? Number(lo.units) : null,
            lostLines: lo ? Number(lo.lines) : null,
            status: emptyShare === null ? "unknown" : emptyShare > 0.3 ? "bad" : emptyShare > 0.15 ? "warn" : "good",
            size: size === "sales" ? (sa ? Number(sa.value) : 0)
              : size === "lost" ? (lo ? Number(lo.units) : 0)
              : (tracked && st ? Number(st.units) : 0),
            link: u.link("location", String(l.code), String(l.name)),
          };
        });

        const customerSites = await store.query<Record<string, unknown>>(
          `SELECT s.code, s.name, s.region, s.city, s.lat, s.lng, c.type
             FROM customer_sites s JOIN customers c ON c.code = s.customer_code LIMIT 400`);

        const byRegion = new Map<string, { count: number; stock: number }>();
        for (const p of points) {
          const key = String(p.region ?? "Not set");
          const e = byRegion.get(key) ?? { count: 0, stock: 0 };
          e.count += 1;
          e.stock += p.stock ?? 0;
          byRegion.set(key, e);
        }

        return {
          points,
          hub: points.find((p) => p.kind === "store") ?? null,
          customerSites: customerSites.map((s) => ({
            code: s.code, name: s.name, region: s.region, city: s.city,
            lat: s.lat === null ? null : Number(s.lat), lng: s.lng === null ? null : Number(s.lng),
            type: s.type,
          })),
          regions: [...byRegion.entries()].map(([region, e]) => ({ region, count: e.count, stock: e.stock })),
          size,
          note: "Drawn from a built-in outline and our own city table. No outside map or geocoding service is used.",
          asOf: ctx.todayIso(), source: "erp",
        };
      },
    },
  };
};
