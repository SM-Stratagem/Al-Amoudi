/**
 * Clear every piece of business data, and keep the structure.
 *
 * Every table in schema.sql is in exactly one class below, and a guard test
 * (server/wipe.test.ts) fails the moment a table is added without one, so a
 * new table can never be forgotten by the clear or cleared by mistake:
 *
 *   structure  kept: what has to exist before anybody can sign in or load a
 *              file (companies, stores, roles, people's sign-ins, settings,
 *              connector and job rows, store networks)
 *   business   cleared: everything the business recorded or that was made
 *              from it (parts, stock, sales, customers, suppliers, employees,
 *              attendance, leave, KPIs, imports, tasks, notifications...)
 *   log        kept: the audit trail, setting history and sign-in records.
 *              The error log is the one exception and is cleared, because
 *              its messages can quote the data that is going.
 *
 * The clear is ONE transaction on both databases: it all happens or none
 * of it does. It writes an audit row inside that transaction, so a clear
 * that committed is always on the record.
 *
 * There are no foreign keys in schema.sql today. The order below is
 * children before parents all the same, so that one added later fails
 * loudly (and rolls everything back) rather than half-clearing.
 */
import type { Querier, Store } from "./db.ts";
import { COMPANY_CODES, SITE_CODES, dropScopeValues } from "./structure.ts";

export type TableClass = "structure" | "business" | "log";

/** Business tables, in the order they are cleared: children first. */
export const BUSINESS_TABLES = [
  "sku_list_items", "sku_lists",
  "task_comments", "task_events", "tasks", "recurring_rules",
  "shipment_lines", "shipments", "transfer_lines", "transfers",
  "reorder_drafts", "approvals", "plan_lines", "plan_runs",
  "sales_report_lines", "sales_reports",
  "kpi_tracker_defects", "kpi_tracker_periods", "kpi_tracker_months", "kpi_snapshots", "kpis",
  "clock_events", "attendance", "leave_requests", "doc_requests", "employee_documents", "employee_warnings", "employee_checklist", "employees",
  "activities", "contacts", "customer_sites", "customers",
  "fitment", "vehicles",
  "supplier_lead_times", "suppliers",
  "stock_age", "stock_lines", "fact_month", "movements",
  "lost_sales", "cores", "price_history", "price_rules", "msl_rules", "budgets", "running_costs",
  "ingest_batches", "connector_cursors", "ingest_store_sync", "ingest_control",
  "feeds", "unmatched_items", "corrections", "imports", "staged_rows", "connector_runs",
  "quality_acks", "notifications", "insights", "ai_runs",
  "mail_attachments", "mail_messages",
  "parts", "part_groups",
] as const;

export const STRUCTURE_TABLES = [
  "companies", "locations", "roles", "users", "user_scope", "settings",
  "connectors", "connector_mappings", "jobs", "location_networks", "api_keys", "dashboard_prefs",
  /* a person's devices, like their sign-in: kept */
  "push_subscriptions",
  /* which version of schema.sql the database is on */
  "schema_meta",
  /* a person's mail address, like their sign-in: kept */
  "mail_boxes",
  /* the training videos' links */
  "training_videos",
  /* the company's calendar of public holidays */
  "public_holidays",
] as const;

export const LOG_TABLES = [
  "audit", "setting_history", "sessions", "recovery_codes", "password_tokens", "idempotency", "errors",
  "auth_throttle", "job_marks", "message_log", "otp_codes", "email_outbox",
] as const;

/** Log tables that are cleared all the same. */
const CLEARED_LOGS = ["errors", "email_outbox"] as const;

export const TABLE_CLASS: Record<string, TableClass> = Object.fromEntries([
  ...BUSINESS_TABLES.map((t) => [t, "business"]),
  ...STRUCTURE_TABLES.map((t) => [t, "structure"]),
  ...LOG_TABLES.map((t) => [t, "log"]),
]);

/** Every table schema.sql creates, in the order it creates them. */
export function tablesInSchema(schemaSql: string): string[] {
  const out: string[] = [];
  for (const m of schemaSql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([A-Za-z_][A-Za-z0-9_]*)"?/gi)) {
    out.push(m[1].toLowerCase());
  }
  return out;
}

/** Tables in the schema that no class names. Empty is the only safe answer. */
export function unclassifiedTables(schemaSql: string): string[] {
  return tablesInSchema(schemaSql).filter((t) => !(t in TABLE_CLASS));
}

/** The example network the test fixture gives its shops: a documentation
 *  address range, so it can never be a real shop's. */
const FIXTURE_NETWORK = "203.0.113.0/28";

/** Settings flags that describe data rather than configure the product. */
const DATA_FLAGS = ["_preload.amoudi"];

export interface TableCount { table: string; rows: number }

async function existingTables(q: Querier, dialect: Store["dialect"]): Promise<Set<string>> {
  const rows = dialect === "postgres"
    ? await q.query<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()")
    : await q.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
  return new Set(rows.map((r) => String(r.name).toLowerCase()));
}

async function count(q: Querier, sql: string, params: Array<string | number> = []): Promise<number> {
  const r = await q.one<{ n: number }>(sql, params);
  return Number(r?.n ?? 0);
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

/** What a clear would take away, counted now. Reads only. */
async function measure(q: Querier, dialect: Store["dialect"]): Promise<{
  tables: TableCount[]; cleared: string[]; retiredCompanies: string[]; retiredLocations: string[];
}> {
  const present = await existingTables(q, dialect);
  const cleared = [...BUSINESS_TABLES, ...CLEARED_LOGS].filter((t) => present.has(t));
  const tables: TableCount[] = [];
  for (const t of cleared) tables.push({ table: t, rows: await count(q, `SELECT COUNT(*) AS n FROM ${t}`) });

  /* The structure keeps the group's own companies, their seven stores and
     any store or branch an administrator added under one of them. A company
     that is not the group's (one that left it) goes with everything under
     it, and so does every other kind of location: internal holds and vans
     are made from the data, not typed in. */
  const companies = (await q.query<{ code: string }>("SELECT code FROM companies"))
    .map((r) => r.code).filter((c) => !COMPANY_CODES.has(c));
  const locations = (await q.query<{ code: string; company_code: string; kind: string }>(
    "SELECT code, company_code, kind FROM locations"))
    .filter((l) => !SITE_CODES.has(l.code)
      && (!COMPANY_CODES.has(l.company_code) || (l.kind !== "store" && l.kind !== "branch")))
    .map((l) => l.code);
  if (companies.length) tables.push({ table: "companies", rows: companies.length });
  if (locations.length) tables.push({ table: "locations", rows: locations.length });
  return { tables, cleared, retiredCompanies: companies, retiredLocations: locations };
}

export interface WipePreview {
  tables: TableCount[];
  totalRows: number;
  keepsStructure: string[];
}

export async function wipePreview(store: Store): Promise<WipePreview> {
  const m = await measure(store, store.dialect);
  return {
    tables: m.tables,
    totalRows: m.tables.reduce((a, t) => a + t.rows, 0),
    keepsStructure: [...STRUCTURE_TABLES, ...LOG_TABLES.filter((t) => !(CLEARED_LOGS as readonly string[]).includes(t))],
  };
}

export interface WipeActor { id: number; name: string; role: string; ip: string | null }

export interface WipeResult {
  cleared: TableCount[];
  totalRows: number;
  at: number;
  removedLogins: number;
  switchedOff: number;
}

/**
 * Clear all business data in one transaction.
 *
 * `keepUserIds` are never removed (the person doing it, at least).
 * `removeOtherLogins` also removes every other sign-in, with its access
 * rows, keys, sessions, recovery codes and password links: the made-up
 * accounts a demonstration database carried.
 */
export async function wipeBusinessData(store: Store, o: {
  keepUserIds: number[];
  removeOtherLogins: boolean;
  actor: WipeActor;
}): Promise<WipeResult> {
  if (o.removeOtherLogins && o.keepUserIds.length === 0) {
    throw new Error("Removing every other sign-in needs at least one sign-in to keep.");
  }
  const at = Date.now();

  const result = await store.tx(async (t) => {
    const m = await measure(t, store.dialect);

    /* Postgres: one TRUNCATE, transactional there and far quicker than
       DELETE on a quarter of a million movements. Deliberately without
       CASCADE: CASCADE would also empty any kept table that a foreign key
       added later points from, users included. Without it, such a key makes
       the statement fail and the whole clear roll back, which is the safe
       way to find out. */
    if (store.dialect === "postgres") {
      if (m.cleared.length) await t.exec(`TRUNCATE TABLE ${m.cleared.join(", ")} RESTART IDENTITY`);
    } else {
      for (const table of m.cleared) await t.run(`DELETE FROM ${table}`);
      /* Ids start again from 1, as they do after RESTART IDENTITY. */
      if (await t.one("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")) {
        await t.run(`DELETE FROM sqlite_sequence WHERE name IN (${marks(m.cleared.length)})`, m.cleared);
      }
    }

    /* The structure, tidied of what pointed at the data. */
    await t.run("UPDATE users SET employee_code = NULL WHERE employee_code IS NOT NULL");
    await t.run("DELETE FROM user_scope WHERE kind = 'customer'");
    await t.run(`DELETE FROM settings WHERE key IN (${marks(DATA_FLAGS.length)})`, DATA_FLAGS);
    await t.run("DELETE FROM location_networks WHERE address = ?", [FIXTURE_NETWORK]);
    await t.run("UPDATE connectors SET last_run_at = NULL");

    let switchedOff = 0;
    if (m.retiredLocations.length) {
      const codes = m.retiredLocations;
      await t.run(`DELETE FROM location_networks WHERE location_code IN (${marks(codes.length)})`, codes);
      switchedOff += await dropScopeValues(t, "location", codes);
      await t.run(`DELETE FROM locations WHERE code IN (${marks(codes.length)})`, codes);
    }
    if (m.retiredCompanies.length) {
      const codes = m.retiredCompanies;
      switchedOff += await dropScopeValues(t, "company", codes);
      await t.run(`DELETE FROM companies WHERE code IN (${marks(codes.length)})`, codes);
    }

    let removedLogins = 0;
    if (o.removeOtherLogins) {
      const keep = o.keepUserIds;
      const not = `NOT IN (${marks(keep.length)})`;
      for (const table of ["user_scope", "api_keys", "sessions", "recovery_codes", "password_tokens", "dashboard_prefs"]) {
        await t.run(`DELETE FROM ${table} WHERE user_id ${not}`, keep);
      }
      removedLogins = (await t.run(`DELETE FROM users WHERE id ${not}`, keep)).changes;
    }

    const totalRows = m.tables.reduce((a, x) => a + x.rows, 0);
    await t.run(
      `INSERT INTO audit (at, user_id, user_name, role, via, company_code, action, target, detail, outcome, ip)
       VALUES (?, ?, ?, ?, NULL, NULL, 'lifecycle.wipe.cleared', 'all business data', ?, 'ok', ?)`,
      [at, o.actor.id, o.actor.name, o.actor.role,
       JSON.stringify({
         totalRows, removedLogins, switchedOff,
         tables: Object.fromEntries(m.tables.filter((x) => x.rows > 0).map((x) => [x.table, x.rows])),
       }),
       o.actor.ip]);
    return { cleared: m.tables, totalRows, at, removedLogins, switchedOff };
  });

  /* Give the space back. Outside the transaction (SQLite refuses it inside
     one), and only worth doing on a local file; a failure here loses
     nothing, the clear has already committed. */
  if (store.dialect === "sqlite") await store.exec("VACUUM").catch(() => {});
  return result;
}
