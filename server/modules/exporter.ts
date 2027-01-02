/** §6 Export — JSON for everything, CSV per dataset. Scope and cost
 *  redaction apply to an export exactly as they do to a page. */
import type { Ctx, ModuleDef } from "../types.ts";
import { csvLines } from "../../lib/sx/csv.ts";
import { featuresOff } from "../../lib/domain/features.ts";

/* A download is a page in another shape, so it needs the permission the page
   needs. `export` alone said "may download", not "may see": HR holds it for
   people files, and it was handing them the sales ledger and customer
   credit. Each dataset now names the view it belongs to. */
const DATASETS: Record<string, {
  label: string; sql: string; scopeCol?: string; perm: string;
  /** The feature it belongs to: switched off in /admin, its file goes too. */
  feature?: string;
  /** For rows filed by company rather than by store: the WHERE for "these companies". */
  companyWhere?: (marks: string) => string;
  /** Kept for the company as a whole: not for somebody who sees only some of its shops. */
  wholeCompany?: boolean;
  /** A day column: the download takes ?from= and ?to=, and comes newest first. */
  dateCol?: string;
}> = {
  parts: { label: "Parts", feature: "parts", perm: "export", sql: "SELECT part_no, name, part_group, brand, barcode, unit, list_price, trade_price, cost, core_charge, status, superseded_by, movement_class FROM parts" },
  stock: { label: "Stock by location", feature: "stock", perm: "stock.view", sql: "SELECT part_no, location_code, on_hand, on_order, min_shelf, as_of FROM stock_lines", scopeCol: "location_code" },
  movements: { label: "Movements", feature: "sales", perm: "sales.view", sql: "SELECT date, part_no, location_code, kind, qty, value, customer_code, ref FROM movements", scopeCol: "location_code", dateCol: "date" },
  lost_sales: { label: "Lost sales", feature: "lostsales", perm: "sales.view", sql: "SELECT date, part_no, free_text, location_code, qty, reason, customer_code FROM lost_sales", scopeCol: "location_code", dateCol: "date" },
  customers: { label: "Customers", feature: "customers", perm: "sales.view", sql: "SELECT code, name, type, tier, region, credit_limit, credit_used, terms, status FROM customers", scopeCol: "code" },
  locations: { label: "Locations", perm: "dashboard.view", sql: "SELECT code, name, kind, region, city, tracked_balance, supplies_from FROM locations", scopeCol: "code" },
  suppliers: { label: "Suppliers", feature: "suppliers", perm: "stock.view", sql: "SELECT code, name, country, usual_mode, terms, min_order_value FROM suppliers" },
  shipments: { label: "Shipments", feature: "shipments", perm: "shipments.view", sql: "SELECT ref, supplier_code, destination, mode, stage, ordered_on, eta, received_on FROM shipments", scopeCol: "destination" },
  plan: { label: "Reorder plan", feature: "ordering", perm: "replenishment.view", sql: "SELECT part_no, location_code, supplier_code, on_hand, suggested_qty, cover_days, lead_days, mode, urgency, reason FROM plan_lines", scopeCol: "location_code" },
  fitment: { label: "Fitment", feature: "parts", perm: "export", sql: "SELECT f.part_no, v.make, v.model, v.year_from, v.year_to, v.engine_code FROM fitment f JOIN vehicles v ON v.id = f.vehicle_id" },
  vehicles: { label: "Vehicles", feature: "parts", perm: "export", sql: "SELECT make, model, variant, year_from, year_to, engine_code, fuel, parc_count FROM vehicles" },
  cores: { label: "Cores", feature: "returns", perm: "sales.view", sql: "SELECT part_no, customer_code, sold_on, due_qty, returned_qty, core_charge FROM cores", scopeCol: "customer_code" },
  msl: { label: "Minimum shelf stock rules", feature: "stock", perm: "stock.view", sql: "SELECT scope, region, location_code, part_group, movement_class, part_no, min_units, precedence FROM msl_rules", scopeCol: "location_code" },
  running_costs: { label: "Running costs", feature: "budgets", perm: "budgets.edit", wholeCompany: true, sql: "SELECT month, company_code, kind, budget, spent, note FROM running_costs",
    companyWhere: (m) => `company_code IN (${m})` },
  budgets: { label: "Budgets", feature: "budgets", perm: "sales.view", sql: "SELECT month, dimension, key, units, value FROM budgets",
    companyWhere: (m) => `dimension = 'company' AND key IN (${m})` },
  ageing: { label: "Stock ageing", feature: "stock", perm: "stock.view", sql: "SELECT part_no, location_code, bucket, units, basis FROM stock_age", scopeCol: "location_code" },
  tasks: { label: "Tasks", feature: "tasks", perm: "tasks.viewall", sql: "SELECT id, title, priority, status, due_on, assignee, created_at FROM tasks" },
  audit: { label: "Activity log", perm: "audit.view", sql: "SELECT at, user_name, role, action, target, outcome FROM audit",
    companyWhere: (m) => `company_code IN (${m})` },
  quality: { label: "Data quality checks", perm: "data.manage", sql: "SELECT check_key, note, at, by_name FROM quality_acks" },
};

/* The cost columns as the database names them. util.ts strips the API's
   camelCase names on every response, but a raw SELECT hands back snake_case,
   and `cost_value` sailed straight past it to roles without cost.view. */
export const COST_COLUMNS = new Set([
  "cost", "cost_value", "unit_cost", "landed_cost", "margin", "margin_pct", "net_margin",
  "stock_value", "value_at_cost", "provision", "provision_value", "total_cost", "order_cost",
  "freight_cost", "freight_per_kg",
]);

export function stripCostColumns(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !COST_COLUMNS.has(k))));
}

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const cols = Object.keys(rows[0]);
  return csvLines([cols, ...rows.map((r) => cols.map((c) => r[c]))]);
}

/** The most rows one CSV carries. */
const CSV_MAX = 200_000;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /* One place decides what a dataset may show, so the whole-database export
     and a single CSV cannot drift apart. They did: export/all ignored
     scopeCol and handed every company's rows to anyone holding `export`. */
  async function scoped(req: Parameters<typeof u.redact>[0], key: string, d: typeof DATASETS[string], limit: number, days: { from?: string; to?: string } = {}) {
    let sql = d.sql;
    const params: Array<string | number> = [];
    const and = () => (/ WHERE /.test(sql.slice(d.sql.length)) ? " AND" : " WHERE");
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
    if (d.companyWhere) {
      /* Someone held to some companies reads their companies' rows only;
         a row filed against the whole group is not theirs to download. */
      const companies = d.wholeCompany ? await u.wholeCompanies(req) : await u.companyScope(req);
      if (companies !== null) {
        sql += companies.length ? ` WHERE ${d.companyWhere(companies.map(() => "?").join(","))}` : " WHERE 1 = 0";
        params.push(...companies);
      }
    }
    if (d.dateCol) {
      const day = /^\d{4}-\d{2}-\d{2}$/;
      if (days.from && day.test(days.from)) { sql += `${and()} ${d.dateCol} >= ?`; params.push(days.from); }
      if (days.to && day.test(days.to)) { sql += `${and()} ${d.dateCol} <= ?`; params.push(days.to); }
    }
    /* A fixed order, so a capped download is the same rows every time (newest first where there is a day). */
    sql += d.dateCol ? ` ORDER BY ${d.dateCol} DESC, 2, 3` : " ORDER BY 1, 2";
    sql += " LIMIT ?";
    params.push(limit);
    const rows = await store.query<Record<string, unknown>>(sql, params);
    return u.can(req, "cost.view") ? rows : stripCostColumns(rows);
  }
  const readable = async (req: Parameters<typeof u.redact>[0]) => {
    const off = featuresOff(await store.settings());
    return Object.entries(DATASETS).filter(([, d]) => u.can(req, d.perm) && !(d.feature && off.includes(d.feature)));
  };

  return {
    action: "export",
    routes: {
      "GET export/datasets": async (req) => {
        u.need(req, "export");
        const rows = (await readable(req)).map(([key, d]) => ({ key, label: d.label }));
        return { rows, total: rows.length };
      },

      "GET export/csv": async (req, res, q) => {
        u.need(req, "export");
        const key = u.str(q.dataset);
        const d = key ? DATASETS[key] : undefined;
        if (!d) bad("Choose a dataset to download.");
        if (!(await readable(req)).some(([k]) => k === key)) bad("You do not have access to this.", 403);
        /* u.page caps at 500, which cut every download short without saying so.
           A file is whole or it is refused: one row past the cap is asked for
           to tell the two apart. */
        const rows = await scoped(req, key!, d, CSV_MAX + 1, { from: u.str(q.from) ?? undefined, to: u.str(q.to) ?? undefined });
        if (rows.length > CSV_MAX) {
          bad(d.dateCol
            ? `That is more than ${CSV_MAX.toLocaleString("en-GB")} rows. Download a shorter period: add from and to dates.`
            : `That is more than ${CSV_MAX.toLocaleString("en-GB")} rows, too many for one file.`, 413);
        }
        /* cost redaction runs on the gateway's way out, so strip here too for the raw body */
        const clean = u.redact(req, rows);
        res.headers["content-type"] = "text/csv; charset=utf-8";
        res.headers["content-disposition"] = `attachment; filename="${key}-${ctx.todayIso()}.csv"`;
        return { raw: toCsv(clean as Array<Record<string, unknown>>), headers: res.headers };
      },

      "GET export/all": async (req) => {
        u.need(req, "export");
        const out: Record<string, unknown> = { exportedAt: new Date().toISOString(), scope: req.user.scope };
        for (const [key, d] of await readable(req)) {
          out[key] = u.redact(req, await scoped(req, key, d, 2000));
        }
        return out;
      },
    },
  };
};
