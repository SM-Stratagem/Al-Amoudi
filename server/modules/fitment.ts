/** §6 Vehicle fitment — find parts by vehicle, vehicles by part, VIN, gaps. */
import type { Ctx, ModuleDef } from "../types.ts";

/** WMI -> manufacturer and region. Offline only: we never guess a model. */
const WMI: Record<string, { make: string; country: string }> = {
  JT: { make: "Toyota", country: "Japan" }, JTD: { make: "Toyota", country: "Japan" },
  JN: { make: "Nissan", country: "Japan" }, JH: { make: "Honda", country: "Japan" },
  JM: { make: "Mazda", country: "Japan" }, JF: { make: "Subaru", country: "Japan" },
  JA: { make: "Isuzu", country: "Japan" }, JL: { make: "Mitsubishi Fuso", country: "Japan" },
  KM: { make: "Hyundai", country: "South Korea" }, KN: { make: "Kia", country: "South Korea" },
  WDB: { make: "Mercedes-Benz", country: "Germany" }, WDD: { make: "Mercedes-Benz", country: "Germany" },
  WVW: { make: "Volkswagen", country: "Germany" }, WBA: { make: "BMW", country: "Germany" },
  WMA: { make: "MAN", country: "Germany" },
  YV1: { make: "Volvo", country: "Sweden" }, YV2: { make: "Volvo Trucks", country: "Sweden" },
  "1F": { make: "Ford", country: "United States" }, "1G": { make: "General Motors", country: "United States" },
  "3F": { make: "Ford", country: "Mexico" }, MM: { make: "Mitsubishi", country: "Thailand" },
  MP: { make: "Mitsubishi", country: "Thailand" }, MH: { make: "Honda", country: "Indonesia" },
  MR: { make: "Toyota", country: "Thailand" }, MA: { make: "Suzuki", country: "India" },
};

const YEAR_CODES = "ABCDEFGHJKLMNPRSTVWXY123456789";

function decodeVin(vin: string): {
  valid: boolean; wmi: string | null; make: string | null; country: string | null;
  year: number | null; notes: string[];
} {
  const v = vin.trim().toUpperCase();
  const notes: string[] = [];
  if (v.length !== 17) {
    return { valid: false, wmi: null, make: null, country: null, year: null,
      notes: [`A VIN is 17 characters. This one is ${v.length}.`] };
  }
  if (/[IOQ]/.test(v)) notes.push("A VIN never contains I, O or Q. Check it was typed correctly.");

  const wmi3 = v.slice(0, 3), wmi2 = v.slice(0, 2);
  const found = WMI[wmi3] ?? WMI[wmi2] ?? null;

  const yc = v[9];
  const idx = YEAR_CODES.indexOf(yc);
  let year: number | null = null;
  if (idx >= 0) {
    const thisYear = new Date().getUTCFullYear();
    /* the code repeats every 30 years, so pick the one in the last 30 */
    const base = 1980 + idx;
    year = base;
    while (year + 30 <= thisYear + 1) year += 30;
    notes.push(`Character 10 is "${yc}", which means ${year} (the code repeats every 30 years, so this is the most recent match).`);
  } else {
    notes.push(`Character 10 is "${yc}", which is not a model-year code we recognise.`);
  }

  notes.push("The model, engine and trim cannot be read from a VIN without a decoder service. We do not guess them.");
  return {
    valid: true, wmi: wmi3,
    make: found?.make ?? null,
    country: found?.country ?? null,
    year, notes,
  };
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "fitment",
    routes: {
      "GET fitment/makes": async (req) => {
        u.need(req, "stock.view");
        const rows = await store.query<{ make: string; n: number; parc: number }>(
          "SELECT make, COUNT(*) AS n, SUM(COALESCE(parc_count,0)) AS parc FROM vehicles GROUP BY make ORDER BY 3 DESC");
        return { rows: rows.map((r) => ({ make: r.make, models: Number(r.n), parc: Number(r.parc) })), total: rows.length };
      },

      "GET fitment/models": async (req, _res, q) => {
        u.need(req, "stock.view");
        const make = u.str(q.make);
        if (!make) bad("Choose a make first.");
        const rows = await store.query<{ model: string; n: number }>(
          "SELECT model, COUNT(*) AS n FROM vehicles WHERE make = ? GROUP BY model ORDER BY model", [make]);
        return { rows: rows.map((r) => ({ model: r.model, variants: Number(r.n) })), total: rows.length };
      },

      "GET fitment/years": async (req, _res, q) => {
        u.need(req, "stock.view");
        const make = u.str(q.make), model = u.str(q.model);
        if (!make || !model) bad("Choose a make and a model first.");
        const rows = await store.query<{ year_from: number; year_to: number }>(
          "SELECT year_from, year_to FROM vehicles WHERE make = ? AND model = ?", [make, model]);
        const years = new Set<number>();
        for (const r of rows) for (let y = Number(r.year_from); y <= Number(r.year_to); y++) years.add(y);
        return { rows: [...years].sort((a, b) => b - a).map((y) => ({ year: y })), total: years.size };
      },

      "GET fitment/engines": async (req, _res, q) => {
        u.need(req, "stock.view");
        const make = u.str(q.make), model = u.str(q.model);
        const year = u.int(q.year);
        if (!make || !model) bad("Choose a make and a model first.");
        const rows = await store.query<{ engine_code: string; variant: string | null; id: number }>(
          `SELECT DISTINCT engine_code, variant, id FROM vehicles
            WHERE make = ? AND model = ?${year ? " AND year_from <= ? AND year_to >= ?" : ""}
            ORDER BY engine_code`,
          year ? [make, model, year, year] : [make, model],
        );
        return { rows: rows.map((r) => ({ engineCode: r.engine_code, variant: r.variant, vehicleId: r.id })), total: rows.length };
      },

      /** The parts that fit, with availability here and across every main store and branch. */
      "GET fitment/parts": async (req, _res, q) => {
        u.need(req, "stock.view");
        const make = u.str(q.make), model = u.str(q.model), engine = u.str(q.engine);
        const year = u.int(q.year);
        const branch = u.str(q.branch);
        if (!make) bad("Choose a make first.");
        const { limit, offset } = u.page(q);

        const where = ["v.make = ?"];
        const params: Array<string | number> = [make];
        if (model) { where.push("v.model = ?"); params.push(model); }
        if (year) { where.push("v.year_from <= ? AND v.year_to >= ?"); params.push(year, year); }
        if (engine) { where.push("v.engine_code = ?"); params.push(engine); }

        const scope = await u.locationScope(req);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT DISTINCT p.part_no, p.name, p.part_group, p.brand, p.status, p.superseded_by,
                  p.list_price, p.trade_price, p.unit, p.core_charge,
                  (SELECT SUM(COALESCE(sl.on_hand,0)) FROM stock_lines sl
                    JOIN locations l2 ON l2.code = sl.location_code
                   WHERE sl.part_no = p.part_no AND l2.kind IN ('store','branch')${scope.clause("sl.location_code")}) AS branch_stock,
                  (SELECT COALESCE(sl.on_hand,0) FROM stock_lines sl
                    WHERE sl.part_no = p.part_no AND sl.location_code = ?) AS here
             FROM fitment f
             JOIN vehicles v ON v.id = f.vehicle_id
             JOIN parts p ON p.part_no = f.part_no
            WHERE ${where.join(" AND ")}
            ORDER BY p.part_group, p.part_no LIMIT ? OFFSET ?`,
          [...scope.params, branch ?? "", ...params, limit, offset],
        );

        const total = await store.one<{ n: number }>(
          `SELECT COUNT(DISTINCT f.part_no) AS n FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id
            WHERE ${where.join(" AND ")}`, params,
        );

        return {
          rows: rows.map((r) => ({
            partNo: r.part_no, name: r.name, group: r.part_group, brand: r.brand,
            status: r.status, supersededBy: r.superseded_by,
            listPrice: r.list_price === null ? null : Number(r.list_price),
            tradePrice: r.trade_price === null ? null : Number(r.trade_price),
            coreCharge: r.core_charge === null ? null : Number(r.core_charge),
            unit: r.unit,
            hereStock: branch ? Number(r.here ?? 0) : null,
            networkStock: r.branch_stock === null ? null : Number(r.branch_stock),
            link: u.link("part", String(r.part_no), String(r.part_no)),
          })),
          total: Number(total?.n ?? 0),
          asOf: await u.asOf(req, "stock_lines"), source: "erp",
        };
      },

      "GET fitment/vehicles": async (req, _res, q) => {
        u.need(req, "stock.view");
        const partNo = u.str(q.partNo);
        if (!partNo) bad("Choose a part first.");
        const rows = await store.query<Record<string, unknown>>(
          `SELECT v.make, v.model, v.variant, v.year_from, v.year_to, v.engine_code, v.body_type, v.fuel, v.parc_count
             FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id
            WHERE f.part_no = ? ORDER BY v.make, v.model, v.year_from`, [partNo],
        );
        const byMake = new Map<string, Array<Record<string, unknown>>>();
        for (const r of rows) {
          const list = byMake.get(String(r.make)) ?? [];
          list.push(r);
          byMake.set(String(r.make), list);
        }
        return {
          partNo,
          total: rows.length,
          empty: rows.length === 0 ? "No vehicle is listed as taking this part. Add fitment rows on the Data Centre, or it will never show in a vehicle search." : null,
          byMake: [...byMake.entries()].map(([make, list]) => ({
            make,
            parc: list.reduce((a, v) => a + Number(v.parc_count ?? 0), 0),
            vehicles: list.map((v) => ({
              model: v.model, variant: v.variant, yearFrom: v.year_from, yearTo: v.year_to,
              engineCode: v.engine_code, bodyType: v.body_type, fuel: v.fuel,
              parcCount: v.parc_count === null ? null : Number(v.parc_count),
            })),
          })),
        };
      },

      "GET fitment/vin": async (req, _res, q) => {
        u.need(req, "stock.view");
        const vin = u.str(q.vin);
        if (!vin) bad("Type a VIN first.");
        const decoded = decodeVin(vin);
        let candidates: Array<Record<string, unknown>> = [];
        if (decoded.make) {
          candidates = await store.query(
            `SELECT DISTINCT make, model, year_from, year_to FROM vehicles
              WHERE make = ?${decoded.year ? " AND year_from <= ? AND year_to >= ?" : ""}
              ORDER BY model LIMIT 40`,
            decoded.year ? [decoded.make, decoded.year, decoded.year] : [decoded.make],
          );
        }
        return {
          vin: vin.toUpperCase(),
          ...decoded,
          candidates,
          cannotDetermine: [
            "Model", "Variant and trim", "Engine code", "Body type",
          ],
          note: "We read only what a VIN plainly carries: the maker, the country of build and the model year. Everything else needs a decoder service, and we will not guess it.",
        };
      },

      /** Vehicles in the local parc with no part we stock in a group. */
      "GET fitment/gaps": async (req, _res, q) => {
        u.need(req, "stock.view");
        const { limit, offset } = u.page(q);
        const groupName = u.str(q.group);
        const groups = groupName
          ? [{ name: groupName }]
          : await store.query<{ name: string }>("SELECT name FROM part_groups ORDER BY name");

        const vehicles = await store.query<{ id: number; make: string; model: string; year_from: number; year_to: number; parc_count: number | null }>(
          "SELECT id, make, model, year_from, year_to, parc_count FROM vehicles ORDER BY COALESCE(parc_count,0) DESC LIMIT 400",
        );
        const covered = await store.query<{ vehicle_id: number; part_group: string }>(
          `SELECT DISTINCT f.vehicle_id, p.part_group FROM fitment f JOIN parts p ON p.part_no = f.part_no`,
        );
        const coverBy = new Map<number, Set<string>>();
        for (const c of covered) {
          const s = coverBy.get(Number(c.vehicle_id)) ?? new Set<string>();
          s.add(c.part_group);
          coverBy.set(Number(c.vehicle_id), s);
        }

        const gaps: Array<Record<string, unknown>> = [];
        for (const v of vehicles) {
          const have = coverBy.get(Number(v.id)) ?? new Set<string>();
          for (const g of groups) {
            if (have.has(g.name)) continue;
            gaps.push({
              make: v.make, model: v.model, yearFrom: v.year_from, yearTo: v.year_to,
              group: g.name,
              parcCount: v.parc_count === null ? null : Number(v.parc_count),
            });
          }
        }
        gaps.sort((a, b) => Number(b.parcCount ?? 0) - Number(a.parcCount ?? 0));

        return {
          rows: gaps.slice(offset, offset + limit),
          total: gaps.length,
          note: "Every row is a vehicle in the local parc for which we range nothing in that group. The parc figure is how many of that vehicle are on the road locally.",
          /* With no vehicle on file there are no gaps to find, which is not
             the same as having none. */
          hasData: vehicles.length > 0,
          asOf: vehicles.length > 0 ? ctx.todayIso() : null, source: "erp",
        };
      },
    },

    api: { decodeVin },
  };
};
