/** §6 Network map. No outside map or geocoding service: a built-in coastline
 *  and our own coordinates only, so nothing about the group leaves this
 *  installation — not a tile request, not a lookup, not an address.
 *
 *  Every point carries what the branch is worth, what it is short of, who
 *  works there and which shop supplies it, because a map that only shows
 *  where things are is a picture, not a tool. */
import type { Ctx, ModuleDef } from "../types.ts";
import { kindLabel } from "../measures.ts";

/** Great-circle distance in kilometres. Two shops ten minutes apart is the
 *  single most useful thing a transfer screen can know, and it is arithmetic
 *  rather than a service call. */
function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(s)) * 10) / 10;
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  return {
    action: "map",
    routes: {
      "GET map/points": async (req, _res, q) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const size = u.str(q.size) ?? "stock";
        const months = await u.demandMonths(3);

        const locs = await store.query<Record<string, unknown>>(
          /* Shops and branches only. A core store, a damage hold and a
             packing bench share a building with the shop they sit in, so on
             a map they stack on the same dot and say nothing. */
          `SELECT code, name, kind, company_code, region, stated_region, city, lat, lng,
                  tracked_balance, is_hub, supplies_from, opened_on
             FROM locations WHERE active = 1 AND kind IN ('store','branch')${scope.clause("code")}
            ORDER BY kind, code`, scope.params);

        const companies = await store.query<{ code: string; name: string; short_name: string | null; brand: string | null }>(
          "SELECT code, name, short_name, brand FROM companies WHERE kind = 'company'");
        const companyOf = new Map(companies.map((c) => [c.code, c]));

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
        /* Headcount is on the map because a branch doing half the trade on
           twice the people is the kind of thing you only see side by side. */
        const staff = await store.query<{ location_code: string | null; n: number; salesmen: number }>(
          `SELECT location_code, COUNT(*) AS n,
                  SUM(CASE WHEN is_salesman = 1 THEN 1 ELSE 0 END) AS salesmen
             FROM employees WHERE status <> 'left' GROUP BY location_code`);

        const stockBy = new Map(stock.map((s) => [s.location_code, s]));
        const salesBy = new Map(sales.map((s) => [s.location_code, s]));
        const lostBy = new Map(lost.map((s) => [s.location_code, s]));
        const staffBy = new Map(staff.map((s) => [s.location_code ?? "", s]));

        const points = locs.map((l) => {
          const code = String(l.code);
          const st = stockBy.get(code);
          const sa = salesBy.get(code);
          const lo = lostBy.get(code);
          const pe = staffBy.get(code);
          const tracked = Number(l.tracked_balance) === 1;
          const emptyShare = st && Number(st.lines) > 0 ? Number(st.empty) / Number(st.lines) : null;
          const company = companyOf.get(String(l.company_code));
          /* The region on the record and the region in the name can disagree.
             When they do the name wins on the map and the point is flagged,
             because somebody standing in the shop knows where they are. */
          const mislabelled = l.stated_region !== null && l.stated_region !== l.region;
          const sales3 = sa ? Number(sa.value) : null;
          const heads = pe ? Number(pe.n) : 0;
          return {
            code, name: String(l.name), kind: String(l.kind), kindLabel: kindLabel(String(l.kind)),
            city: l.city as string | null,
            companyCode: String(l.company_code),
            companyName: company?.short_name ?? company?.name ?? String(l.company_code),
            brand: company?.brand ?? null,
            suppliedBy: (l.supplies_from as string | null) ?? null,
            openedOn: (l.opened_on as string | null) ?? null,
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
            stockReason: !tracked ? "This location's balance is not tracked in the ERP."
              : st ? null : "No stock has been loaded for this store yet.",
            lines: st ? Number(st.lines) : 0,
            partsOut: st ? Number(st.empty) : null,
            emptyShare: emptyShare === null ? null : Math.round(emptyShare * 1000) / 10,
            sales: sales3,
            salesUnits: sa ? Number(sa.units) : null,
            lostUnits: lo ? Number(lo.units) : null,
            lostLines: lo ? Number(lo.lines) : null,
            people: heads,
            salesmen: pe ? Number(pe.salesmen) : 0,
            /* Money against heads, which is the comparison a person makes
               when they look at two shops on a map. */
            salesPerHead: sales3 !== null && heads > 0 ? Math.round(sales3 / heads) : null,
            status: emptyShare === null ? "unknown" : emptyShare > 0.3 ? "bad" : emptyShare > 0.15 ? "warn" : "good",
            size: size === "sales" ? (sa ? Number(sa.value) : 0)
              : size === "lost" ? (lo ? Number(lo.units) : 0)
              : size === "people" ? heads
              : (tracked && st ? Number(st.units) : 0),
            link: u.link("location", code, String(l.name)),
          };
        });

        /* How far apart our own shops are. Six points is fifteen pairs — it
           is cheaper to work out here than to ask anybody to guess. */
        const placed = points.filter((p) => p.lat !== null && p.lng !== null) as Array<
          typeof points[number] & { lat: number; lng: number }>;
        const distances = placed.flatMap((a, i) =>
          placed.slice(i + 1).map((b) => ({
            from: a.code, to: b.code, fromName: a.name, toName: b.name,
            km: km({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng }),
          })));

        /* Who supplies whom, drawn as a line rather than guessed from a hub. */
        const supplyLinks = points
          .filter((p) => p.suppliedBy && points.some((o) => o.code === p.suppliedBy))
          .map((p) => ({ from: p.suppliedBy as string, to: p.code }));

        const customerSites = await store.query<Record<string, unknown>>(
          `SELECT s.code, s.name, s.region, s.city, s.lat, s.lng, c.type, c.tier, c.status
             FROM customer_sites s JOIN customers c ON c.code = s.customer_code
            WHERE s.lat IS NOT NULL AND s.lng IS NOT NULL LIMIT 600`);

        /* Areas, not emirates: with one emirate a per-emirate table says
           nothing, and the area is what people actually name. */
        /* stock stays null for an area where no store reports one, so an
           empty database reads "not known" rather than "0 units" */
        const byArea = new Map<string, { count: number; stock: number | null; sales: number | null; people: number }>();
        for (const p of points) {
          const key = String(p.city ?? p.region ?? "Not set");
          const e = byArea.get(key) ?? { count: 0, stock: null, sales: null, people: 0 };
          e.count += 1;
          if (p.stock !== null) e.stock = (e.stock ?? 0) + p.stock;
          if (p.sales !== null) e.sales = (e.sales ?? 0) + p.sales;
          e.people += p.people;
          byArea.set(key, e);
        }

        return u.redact(req, {
          points,
          hub: points.find((p) => p.kind === "store") ?? null,
          supplyLinks,
          distances,
          customerSites: customerSites.map((s) => ({
            code: s.code, name: s.name, region: s.region, city: s.city,
            lat: s.lat === null ? null : Number(s.lat),
            lng: s.lng === null ? null : Number(s.lng),
            type: s.type, tier: s.tier, status: s.status,
          })),
          companies: companies.map((c) => ({
            code: c.code, name: c.short_name ?? c.name, brand: c.brand,
            count: points.filter((p) => p.companyCode === c.code).length,
          })).filter((c) => c.count > 0),
          areas: [...byArea.entries()]
            .map(([area, e]) => ({ area, ...e }))
            .sort((a, b) => (b.sales ?? -1) - (a.sales ?? -1)),
          size,
          note: "Drawn from a built-in coastline and our own coordinates. No outside map or geocoding service is used, so no address leaves this installation.",
          asOf: await u.asOf(req, "stock_lines", "fact_month", "lost_sales"), source: "erp",
        });
      },
    },
  };
};
