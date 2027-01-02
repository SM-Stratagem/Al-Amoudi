/**
 * The structure every database starts with, and the one call that puts it there.
 *
 * "Structure" is what has to exist before anybody can sign in or load a
 * file: the group, its four trading companies, their seven stores, the
 * built-in roles, the connector rows and the job rows. None of it is
 * business data. Parts, stock, sales, customers, people and everything else
 * arrive later, from Wisdom or from the Data Centre, and a cleared database
 * keeps this and nothing more (server/wipe.ts).
 *
 * ensureStructure() runs at every build (scripts/preload.ts) and at every
 * server start (server/ctx.ts). It only ever ADDS what is missing: a company
 * renamed, a store moved or a role edited on screen is never put back. It
 * keeps a fingerprint of this file's lists in settings, so on a normal cold
 * start it is one read, and it runs again by itself when a release changes
 * the lists.
 *
 * The synthetic data generator (seed/generate.ts) uses the same lists, so
 * the test fixture and a real database cannot disagree about the stores.
 */
import { createHash } from "node:crypto";
import type { Querier, Store } from "./db.ts";
import { ROLE_PERMISSIONS, ROLE_REVOKED, ROLES } from "../lib/sx/constants.ts";
import { JOB_DEFS } from "./jobs.ts";

/* ------------------------------------------------------------ companies */

export interface StructureCompany {
  code: string; name: string; shortName: string;
  parentCode: string | null; kind: "group" | "company";
  brand: string; brandInk: string; brandDeep: string;
  /** null until the artwork arrives; the screens draw the name instead. */
  logoUrl: string | null; markUrl: string | null;
  tradeLicence: string | null; vatTrn: string | null;
  sortOrder: number;
}

export const GROUP_CODE = "ESSAY";
export const GROUP_NAME = "ESSAY Group (Retail Division)";

/* Four trading companies under the group. The group is a row too, with
   parent null, so a brand, a logo and a scope hang off it like any other.

   Colours are read off the supplied artwork (see public/brands). They are
   defaults: Settings → Branding edits them per company, and the contrast
   gate (scripts/check-contrast.mjs) checks every one of them. */
export const COMPANIES: StructureCompany[] = [
  {
    code: "ESSAY", name: "ESSAY Group (Retail Division)", shortName: "ESSAY Group",
    parentCode: null, kind: "group",
    /* the coral red of the ESSAY wordmark */
    brand: "#DA3B36", brandInk: "#FFFFFF", brandDeep: "#A8241F",
    logoUrl: "/brands/essay.png", markUrl: "/brands/essay-mark.png",
    tradeLicence: null, vatTrn: null, sortOrder: 0,
  },
  {
    code: "RDS", name: "Road Stars Auto Spare Parts Trading L.L.C.", shortName: "Road Stars",
    parentCode: "ESSAY", kind: "company",
    /* the navy of the star, which keeps it apart from the three reds */
    brand: "#2E2481", brandInk: "#FFFFFF", brandDeep: "#231B63",
    logoUrl: "/brands/roadstars.png", markUrl: "/brands/roadstars-mark.png",
    tradeLicence: "DED-RDS-104882", vatTrn: "100412887600003", sortOrder: 1,
  },
  {
    code: "MZY", name: "Al Mazaya Auto Spare Parts LLC", shortName: "Al Mazaya",
    parentCode: "ESSAY", kind: "company",
    /* black on the house yellow, exactly as the sign reads */
    brand: "#FDDE09", brandInk: "#17170A", brandDeep: "#6B5B02",
    logoUrl: "/brands/mazaya.png", markUrl: "/brands/mazaya-mark.png",
    tradeLicence: "DED-MZY-221904", vatTrn: "100553219400003", sortOrder: 2,
  },
  {
    code: "ALA", name: "Al Amoudi Auto Spare Parts LLC", shortName: "Al Amoudi",
    parentCode: "ESSAY", kind: "company",
    brand: "#076633", brandInk: "#FFED00", brandDeep: "#005C2C",
    logoUrl: "/brands/alamoudi.png", markUrl: "/brands/alamoudi-mark.png",
    tradeLicence: "DED-ALA-098117", vatTrn: "100228861100003", sortOrder: 3,
  },
  {
    code: "MRS", name: "MARS Auto Parts Trading LLC", shortName: "MARS",
    parentCode: "ESSAY", kind: "company",
    brand: "#D8261C", brandInk: "#FFFFFF", brandDeep: "#9E1912",
    logoUrl: "/brands/mars.png", markUrl: "/brands/mars-mark.png",
    tradeLicence: "DED-MRS-331276", vatTrn: "100771336200003", sortOrder: 4,
  },
];

export const TRADING_COMPANIES = COMPANIES.filter((c) => c.kind === "company");

/* --------------------------------------------------------------- stores */

/** A company's main store is kind `store`; a branch is kind `branch` and
 *  hangs off it through `suppliesFrom`. The screens say "Main store" and
 *  "Branch"; the stored values stay as they are. */
export interface StructureSite {
  code: string; companyCode: string; name: string; kind: "store" | "branch";
  city: string; region: string; lat: number; lng: number;
  suppliesFrom: string | null; openedOn: string; isHub: number;
}

/* All seven trade in Sharjah. The areas and coordinates are a starting
   point, not a claim: Settings → Locations edits every one of them without
   a deployment, which is how the real addresses get in. */
export const SITES: StructureSite[] = [
  { code: "RDS-01", companyCode: "RDS", name: "Road Stars — Industrial Area", kind: "store",
    city: "Industrial Area 4", region: "Sharjah", lat: 25.3240, lng: 55.4033,
    suppliesFrom: null, openedOn: "2012-04-01", isHub: 1 },
  { code: "RDS-BR", companyCode: "RDS", name: "Road Stars — Al Saja'a branch", kind: "branch",
    city: "Al Saja'a", region: "Sharjah", lat: 25.3326, lng: 55.5931,
    suppliesFrom: "RDS-01", openedOn: "2017-09-01", isHub: 0 },

  { code: "MZY-01", companyCode: "MZY", name: "Al Mazaya — Industrial Area", kind: "store",
    city: "Industrial Area 11", region: "Sharjah", lat: 25.3102, lng: 55.4318,
    suppliesFrom: null, openedOn: "2014-02-01", isHub: 1 },
  { code: "MZY-BR", companyCode: "MZY", name: "Al Mazaya — Al Nahda branch", kind: "branch",
    city: "Al Nahda", region: "Sharjah", lat: 25.3043, lng: 55.3719,
    suppliesFrom: "MZY-01", openedOn: "2019-11-01", isHub: 0 },

  { code: "ALA-01", companyCode: "ALA", name: "Al Amoudi — Industrial Area", kind: "store",
    city: "Industrial Area 6", region: "Sharjah", lat: 25.3187, lng: 55.4109,
    suppliesFrom: null, openedOn: "2011-06-01", isHub: 1 },
  /* AMD-B on the group's daily sheet. The area is a placeholder; the branch
     is not: it has had a salesman on that sheet for years. */
  { code: "ALA-BR", companyCode: "ALA", name: "Al Amoudi — Industrial Area 10 branch", kind: "branch",
    city: "Industrial Area 10", region: "Sharjah", lat: 25.3284, lng: 55.4471,
    suppliesFrom: "ALA-01", openedOn: "2018-05-01", isHub: 0 },

  { code: "MRS-01", companyCode: "MRS", name: "MARS — Industrial Area", kind: "store",
    city: "Industrial Area 2", region: "Sharjah", lat: 25.3355, lng: 55.3924,
    suppliesFrom: null, openedOn: "2016-03-01", isHub: 1 },
];

export const COMPANY_CODES: ReadonlySet<string> = new Set(COMPANIES.map((c) => c.code));
export const SITE_CODES: ReadonlySet<string> = new Set(SITES.map((s) => s.code));

/* ----------------------------------------------------------- connectors */

/** The rows the Data Centre and the connector page expect to find. Wisdom 9
 *  is the group's ERP; nothing pulls from it until it is configured. */
export const CONNECTORS: Array<{ key: string; label: string; enabled: number; status: string; reason: string | null }> = [
  { key: "wisdom", label: "Wisdom 9 ERP (Versatile)", enabled: 0, status: "unconfigured",
    reason: "Wisdom 9 has no API: it is Visual Basic over SQL. Waiting on a read-only database account and a data dictionary." },
  { key: "einvoice", label: "UAE e-invoicing (PINT AE)", enabled: 0, status: "unconfigured",
    reason: "Wisdom handles e-invoicing; its invoices and their e-invoicing status are read with the Wisdom feed." },
  { key: "file", label: "Excel / CSV imports", enabled: 1, status: "connected", reason: null },
];

/* ---------------------------------------------------------------- roles */

type Log = (line: string) => void;

/**
 * Give the built-in roles any permission a release added, so a deploy
 * brings a new permission without a manual step. Additive: it never takes a
 * permission away (`exact` makes a role match the code, removals included).
 * Roles an administrator made are untouched.
 */
export async function syncRoles(store: Querier, o: { exact?: boolean; log?: Log } = {}): Promise<number> {
  const log = o.log ?? (() => {});
  let changed = 0;
  for (const r of ROLES) {
    const want: string[] = [...(ROLE_PERMISSIONS[r.key] ?? [])];
    const have = await store.one<{ permissions: string }>("SELECT permissions FROM roles WHERE key = ?", [r.key]);
    if (!have) {
      await store.run(
        "INSERT INTO roles (key, label, built_in, permissions) VALUES (?, ?, 1, ?) ON CONFLICT (key) DO NOTHING",
        [r.key, r.label, want.join(",")]);
      log(`  + ${r.key.padEnd(12)} added with ${want.length} permissions`);
      changed++;
      continue;
    }
    const before = new Set((have.permissions ?? "").split(",").filter(Boolean));
    const gained = want.filter((p) => !before.has(p));
    const lost = o.exact ? [...before].filter((p) => !want.includes(p)) : [];
    if (gained.length === 0 && lost.length === 0) {
      log(`  = ${r.key.padEnd(12)} up to date`);
      continue;
    }
    const next = o.exact ? want : [...before, ...gained];
    await store.run("UPDATE roles SET permissions = ? WHERE key = ?", [next.join(","), r.key]);
    log(`  ~ ${r.key.padEnd(12)}${gained.length ? ` +${gained.join(" +")}` : ""}${lost.length ? ` -${lost.join(" -")}` : ""}`);
    changed++;
  }
  /* Removals a release named (ROLE_REVOKED), once per database: the mark in
     settings is what lets an administrator give one back and keep it. */
  for (const [role, perms] of Object.entries(ROLE_REVOKED)) {
    for (const p of perms) {
      const mark = `roles.revoked.${role}.${p}`;
      if (await store.one("SELECT key FROM settings WHERE key = ?", [mark])) continue;
      const have = await store.one<{ permissions: string }>("SELECT permissions FROM roles WHERE key = ?", [role]);
      const list = (have?.permissions ?? "").split(",").filter(Boolean);
      if (list.includes(p)) {
        await store.run("UPDATE roles SET permissions = ? WHERE key = ?", [list.filter((x) => x !== p).join(","), role]);
        log(`  ~ ${role.padEnd(12)} -${p}`);
        changed++;
      }
      await store.run("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING",
        [mark, "done", Date.now()]);
    }
  }
  return changed;
}

/* ---------------------------------------------------------- the ensure */

/** Internal; not one of the settings the Settings page lists. */
export const STRUCTURE_FLAG = "_structure.version";

/** Changes whenever the lists above, the jobs or the built-in roles change,
 *  so a release that adds a store or a permission is applied on its own. */
export function structureFingerprint(): string {
  return createHash("sha256").update(JSON.stringify({
    v: 2,
    companies: COMPANIES.map((c) => c.code),
    sites: SITES.map((s) => s.code),
    connectors: CONNECTORS.map((c) => c.key),
    jobs: JOB_DEFS.map((j) => j.key),
    roles: ROLES.map((r) => [r.key, [...(ROLE_PERMISSIONS[r.key] ?? [])].sort()]),
    revoked: ROLE_REVOKED,
  })).digest("hex").slice(0, 16);
}

export interface EnsureOutcome {
  ran: boolean;
  added: { companies: number; locations: number; connectors: number; jobs: number; roles: number };
  removed: { companies: number; locations: number };
}

/**
 * Put in whatever part of the structure is missing. Idempotent and safe to
 * run on every start: inserts use ON CONFLICT DO NOTHING, so nothing an
 * administrator changed is ever overwritten. `force` skips the fingerprint
 * check (the build always forces; a server start does not).
 */
export async function ensureStructure(store: Store, o: { force?: boolean; log?: Log } = {}): Promise<EnsureOutcome> {
  const log = o.log ?? (() => {});
  const fingerprint = structureFingerprint();
  const out: EnsureOutcome = {
    ran: false,
    added: { companies: 0, locations: 0, connectors: 0, jobs: 0, roles: 0 },
    removed: { companies: 0, locations: 0 },
  };
  if (!o.force) {
    const have = await store.one<{ value: string | null }>("SELECT value FROM settings WHERE key = ?", [STRUCTURE_FLAG]);
    if (have?.value === fingerprint) return out;
  }
  out.ran = true;
  const now = Date.now();

  await store.tx(async (t) => {
    for (const c of COMPANIES) {
      const r = await t.run(
        `INSERT INTO companies (code, name, short_name, parent_code, kind, brand, brand_ink, brand_deep,
                                logo_url, mark_url, currency, timezone, trade_licence, vat_trn, active, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AED', 'Asia/Dubai', ?, ?, 1, ?)
         ON CONFLICT (code) DO NOTHING`,
        [c.code, c.name, c.shortName, c.parentCode, c.kind, c.brand, c.brandInk, c.brandDeep,
         c.logoUrl, c.markUrl, c.tradeLicence, c.vatTrn, c.sortOrder]);
      out.added.companies += r.changes;
    }

    /* A store whose company row was deleted on purpose is not brought back
       under a company that no longer exists. */
    for (const s of SITES) {
      const r = await t.run(
        `INSERT INTO locations (code, company_code, name, kind, region, city, lat, lng, currency, timezone,
                                is_hub, tracked_balance, report_day, opened_on, supplies_from, active,
                                source_stock, source_sales, source_returns, allow_fallback)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'AED', 'Asia/Dubai', ?, 1, NULL, ?, ?, 1, 'erp', 'erp', 'erp', 1)
         ON CONFLICT (code) DO NOTHING`,
        [s.code, s.companyCode, s.name, s.kind, s.region, s.city, s.lat, s.lng,
         s.isHub, s.openedOn, s.suppliesFrom]);
      out.added.locations += r.changes;
    }

    for (const c of CONNECTORS) {
      const r = await t.run(
        `INSERT INTO connectors (key, label, enabled, status, last_run_at, last_reason, write_enabled, config)
         VALUES (?, ?, ?, ?, NULL, ?, 0, NULL) ON CONFLICT (key) DO NOTHING`,
        [c.key, c.label, c.enabled, c.status, c.reason]);
      out.added.connectors += r.changes;
    }

    /* Nothing has run yet, so nothing claims to have. */
    for (const j of JOB_DEFS) {
      const r = await t.run(
        `INSERT INTO jobs (key, label, every, last_run_at, duration_ms, outcome)
         VALUES (?, ?, ?, NULL, NULL, NULL) ON CONFLICT (key) DO NOTHING`,
        [j.key, j.label, j.every]);
      out.added.jobs += r.changes;
    }

    out.added.roles = await syncRoles(t);

    /* Budgets was part of Ordering until it got its own switch. Written once,
       so it starts where Ordering stood and is its own from then on. */
    await t.run(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ('feature.budgets', COALESCE((SELECT value FROM settings WHERE key = 'feature.ordering'), '1'), ?)
       ON CONFLICT (key) DO NOTHING`, [now]);

    /* A database made before the demo was taken out still carries the DEMO
       name, which would turn the demo banner and shortcuts back on. */
    await t.run(
      "UPDATE settings SET value = ?, updated_at = ? WHERE key = 'branding.companyName' AND UPPER(value) LIKE 'DEMO%'",
      [GROUP_NAME, now]);
    await t.run(
      "UPDATE companies SET name = ? WHERE code = ? AND UPPER(name) LIKE 'DEMO%'",
      [GROUP_NAME, GROUP_CODE]);

    out.removed = await retireEmptyStructure(t);

    await t.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [STRUCTURE_FLAG, fingerprint, now]);
  });

  const a = out.added;
  log(`  structure: +${a.companies} companies, +${a.locations} stores, +${a.connectors} connectors, +${a.jobs} jobs, ${a.roles} roles changed`
    + (out.removed.companies || out.removed.locations
      ? `; removed ${out.removed.companies} retired companies and ${out.removed.locations} of their locations` : ""));
  return out;
}

/* Business tables that name a store. A retired company is only removed
   while none of them holds a row for it: its history is not thrown away by
   a deploy. A wipe (server/wipe.ts) clears those rows first, after which the
   retired company goes too. */
const BY_LOCATION = ["movements", "stock_lines", "fact_month", "employees"] as const;

/**
 * Companies that are no longer part of the group (a branch that closed, say) and every
 * location under them, removed once nothing is recorded against them, with
 * the access rows that named them. Locations an administrator added under a
 * current company are not touched here.
 */
export async function retireEmptyStructure(t: Querier): Promise<{ companies: number; locations: number }> {
  const retired = (await t.query<{ code: string }>("SELECT code FROM companies"))
    .map((r) => r.code).filter((code) => !COMPANY_CODES.has(code));
  let companies = 0, locations = 0;
  for (const code of retired) {
    const locs = (await t.query<{ code: string }>("SELECT code FROM locations WHERE company_code = ?", [code]))
      .map((r) => r.code);
    let used = false;
    for (const table of BY_LOCATION) {
      if (locs.length === 0) break;
      const hit = await t.one(
        `SELECT 1 AS x FROM ${table} WHERE location_code IN (${locs.map(() => "?").join(",")}) LIMIT 1`, locs);
      if (hit) { used = true; break; }
    }
    if (!used && await t.one("SELECT 1 AS x FROM employees WHERE company_code = ? LIMIT 1", [code])) used = true;
    if (used) continue;
    if (locs.length) {
      const marks = locs.map(() => "?").join(",");
      await t.run(`DELETE FROM location_networks WHERE location_code IN (${marks})`, locs);
      await dropScopeValues(t, "location", locs);
      locations += (await t.run(`DELETE FROM locations WHERE code IN (${marks})`, locs)).changes;
    }
    await dropScopeValues(t, "company", [code]);
    companies += (await t.run("DELETE FROM companies WHERE code = ?", [code])).changes;
  }
  return { companies, locations };
}

/**
 * Remove access rows that name a company or a location that is going away.
 *
 * An empty scope means "the whole group", so simply deleting the rows would
 * WIDEN the access of anybody held to that company alone: an account held
 * to it would wake up seeing everything. Such a person is switched off
 * instead and keeps the rows, which now name nothing and so show nothing
 * even if somebody switches them back on; an administrator decides what
 * they should see. Everybody else just loses the value that went. Returns
 * how many people were switched off.
 */
export async function dropScopeValues(t: Querier, kind: "company" | "location", values: string[]): Promise<number> {
  if (values.length === 0) return 0;
  const marks = values.map(() => "?").join(",");
  const held = await t.query<{ user_id: number }>(
    `SELECT DISTINCT user_id FROM user_scope WHERE kind = ? AND value IN (${marks})`, [kind, ...values]);
  let switchedOff = 0;
  for (const { user_id } of held) {
    const rest = await t.one(
      `SELECT 1 AS x FROM user_scope WHERE user_id = ? AND kind = ? AND value NOT IN (${marks}) LIMIT 1`,
      [user_id, kind, ...values]);
    if (rest) {
      await t.run(`DELETE FROM user_scope WHERE user_id = ? AND kind = ? AND value IN (${marks})`, [user_id, kind, ...values]);
    } else {
      switchedOff += (await t.run("UPDATE users SET active = 0 WHERE id = ? AND active = 1", [user_id])).changes;
      await t.run("DELETE FROM sessions WHERE user_id = ?", [user_id]);
    }
  }
  return switchedOff;
}
