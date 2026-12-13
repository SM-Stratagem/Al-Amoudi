/** §6 Export — JSON for everything, CSV per dataset. Scope and cost
 *  redaction apply to an export exactly as they do to a page. */
import type { Ctx, ModuleDef } from "../types.ts";

const DATASETS: Record<string, { label: string; sql: string; scopeCol?: string }> = {
  parts: { label: "Parts", sql: "SELECT part_no, name, part_group, brand, barcode, unit, list_price, trade_price, cost, core_charge, status, superseded_by, movement_class FROM parts" },
  stock: { label: "Stock by location", sql: "SELECT part_no, location_code, on_hand, on_order, min_shelf, as_of FROM stock_lines", scopeCol: "location_code" },
  movements: { label: "Movements", sql: "SELECT date, part_no, location_code, kind, qty, value, customer_code, ref FROM movements", scopeCol: "location_code" },
  lost_sales: { label: "Lost sales", sql: "SELECT date, part_no, free_text, location_code, qty, reason, customer_code FROM lost_sales", scopeCol: "location_code" },
  customers: { label: "Customers", sql: "SELECT code, name, type, tier, region, credit_limit, credit_used, terms, status FROM customers", scopeCol: "code" },
  locations: { label: "Locations", sql: "SELECT code, name, kind, region, city, tracked_balance, supplies_from FROM locations", scopeCol: "code" },
  suppliers: { label: "Suppliers", sql: "SELECT code, name, country, usual_mode, terms, min_order_value FROM suppliers" },
  shipments: { label: "Shipments", sql: "SELECT ref, supplier_code, destination, mode, stage, ordered_on, eta, received_on FROM shipments", scopeCol: "destination" },
  plan: { label: "Reorder plan", sql: "SELECT part_no, location_code, supplier_code, on_hand, suggested_qty, cover_days, lead_days, mode, urgency, reason FROM plan_lines", scopeCol: "location_code" },
  fitment: { label: "Fitment", sql: "SELECT f.part_no, v.make, v.model, v.year_from, v.year_to, v.engine_code FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id" },
  vehicles: { label: "Vehicles", sql: "SELECT make, model, variant, year_from, year_to, engine_code, fuel, parc_count FROM vehicles" },
  cores: { label: "Cores", sql: "SELECT part_no, customer_code, sold_on, due_qty, returned_qty, core_charge FROM cores", scopeCol: "customer_code" },
  msl: { label: "Minimum shelf stock rules", sql: "SELECT scope, region, location_code, part_group, movement_class, part_no, min_units, precedence FROM msl_rules", scopeCol: "location_code" },
  budgets: { label: "Budgets", sql: "SELECT month, dimension, key, units, value FROM budgets" },
  ageing: { label: "Stock ageing", sql: "SELECT part_no, location_code, bucket, units, basis FROM stock_age", scopeCol: "location_code" },
  tasks: { label: "Tasks", sql: "SELECT id, title, priority, status, due_on, assignee, created_at FROM tasks" },
  audit: { label: "Activity log", sql: "SELECT at, user_name, role, action, target, outcome FROM audit" },
  quality: { label: "Data quality checks", sql: "SELECT check_key, note, at, by_name FROM quality_acks" },
};

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const cols = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n");
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /* One place decides what a dataset may show, so the whole-database export
     and a single CSV cannot drift apart. They did: export/all ignored
     scopeCol and handed every company's rows to anyone holding `export`. */
  async function scoped(req: Parameters<typeof u.redact>[0], key: string, d: typeof DATASETS[string], limit: number) {
    let sql = d.sql;
    const params: Array<string | number> = [];
    if (d.scopeCol) {
      const scope = key === "customers" || key === "cores"
        ? await u.customerScope(req) : await u.locationScope(req);
      if (scope.codes !== null) {
        /* A row with no location belongs to nobody in particular — a minimum
           shelf rule written for a part group covers every branch there is —
           so it stays. A row naming someone else's branch does not. */
        sql += ` WHERE (${d.scopeCol} IS NULL OR ${d.scopeCol} IN (${scope.codes.map(() => "?").join(",")}))`;
        params.push(...scope.params);
      }
    }
    sql += " LIMIT ?";
    params.push(limit);
    return store.query<Record<string, unknown>>(sql, params);
  }

  return {
    action: "export",
    routes: {
      "GET export/datasets": async (req) => {
        u.need(req, "export");
        return {
          rows: Object.entries(DATASETS).map(([key, d]) => ({ key, label: d.label })),
          total: Object.keys(DATASETS).length,
        };
      },

      "GET export/csv": async (req, res, q) => {
        u.need(req, "export");
        const key = u.str(q.dataset);
        const d = key ? DATASETS[key] : undefined;
        if (!d) bad("Choose a dataset to download.");
        const { limit } = u.page({ ...q, limit: q.limit ?? "5000" });

        const rows = await scoped(req, key!, d, limit);
        /* cost redaction runs on the gateway's way out, so strip here too for the raw body */
        const clean = u.redact(req, rows);
        res.headers["content-type"] = "text/csv; charset=utf-8";
        res.headers["content-disposition"] = `attachment; filename="${key}-${ctx.todayIso()}.csv"`;
        return { raw: toCsv(clean as Array<Record<string, unknown>>), headers: res.headers };
      },

      "GET export/all": async (req) => {
        u.need(req, "export");
        const out: Record<string, unknown> = { exportedAt: new Date().toISOString(), scope: req.user.scope };
        for (const [key, d] of Object.entries(DATASETS)) {
          out[key] = u.redact(req, await scoped(req, key, d, 2000));
        }
        return out;
      },
    },
  };
};
