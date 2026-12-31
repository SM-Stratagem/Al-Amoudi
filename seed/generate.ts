/**
 * §12 — the synthetic dataset builder: the TEST FIXTURE, nothing more.
 *
 *   node --experimental-strip-types seed/generate.ts [--reset] [--small|--medium] [--seed N] [--file F]
 *
 * Made-up trading data, generated deterministically from a fixed seed, on
 * top of the real structure (server/structure.ts). No real customer,
 * supplier or person. The tests build a throwaway copy of it in the system's
 * temporary folder (server/test-db.ts); run by hand it writes to
 * .local/fixture/company.db, never to the database the app normally uses.
 *
 * It refuses to run where it could reach live data: in production, on
 * Vercel, and against Postgres unless --i-know-this-is-not-production is
 * given for a scratch database.
 */
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { rm } from "node:fs/promises";
import { Rng, addDays, companyToday, dayIso, daysInMonth, monthsEndingNow } from "./rng.ts";
import { GROUPS, buildCatalogue, buildSupersession, type SeedPart } from "./catalogue.ts";
import { REGIONS, buildFitment, buildNetwork, buildVehicles } from "./network.ts";
import { COMPANIES } from "./companies.ts";
import { buildCustomers, buildSuppliers } from "./customers.ts";
import { buildPeople, buildEmployees } from "./people.ts";
import { rangeFor, simulate } from "./demand.ts";
import { buildCtx } from "../server/ctx.ts";
import { openStore, type Param, type Querier } from "../server/db.ts";
import { SETTING_DEFAULTS } from "../server/settings-defaults.ts";
import { SITE_CODES, ensureStructure } from "../server/structure.ts";
import { usernameFromEmail } from "../server/identity.ts";

export interface Profile {
  key: string; parts: number; vehicles: number; fitment: number; chains: number;
  depots: number; branches: number; vans: number; customers: number; suppliers: number;
  months: number;
}

export const PROFILES: Record<string, Profile> = {
  full:   { key: "full",   parts: 3500, vehicles: 180, fitment: 45000, chains: 400, depots: 4, branches: 14, vans: 6, customers: 260, suppliers: 22, months: 24 },
  /* rich enough that every page has data to show, small enough to build fast */
  medium: { key: "medium", parts: 1100, vehicles: 90, fitment: 12000, chains: 140, depots: 3, branches: 8, vans: 3, customers: 120, suppliers: 14, months: 24 },
  small:  { key: "small",  parts: 400,  vehicles: 30,  fitment: 4000,  chains: 60,  depots: 2, branches: 4,  vans: 2, customers: 40,  suppliers: 8,  months: 24 },
};

/** Where `npm run seed` writes when nothing else is named. Deliberately not
 *  the app's own database file, so a reset can never delete real work. */
export const FIXTURE_FILE = ".local/fixture/company.db";
export const FIXTURE_PASSWORD_FILE = ".local/fixture/password.txt";
export const POSTGRES_FLAG = "--i-know-this-is-not-production";

/**
 * The fence around the generator. Production and Vercel are refused
 * outright; Postgres only with an explicit flag, because a Postgres URL in
 * this project is far more likely to be the live Neon database than a
 * scratch one, and --reset DROPs every table in it.
 */
export function refuseUnsafeTarget(url: string | undefined, allowPostgres: boolean): void {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    throw new Error("The data generator does not run in production or on Vercel. It writes made-up data.");
  }
  if (url && !allowPostgres) {
    throw new Error(
      `The data generator writes made-up data and refuses a Postgres database (DATABASE_URL is set). ` +
      `For a scratch database that holds nothing real, run it again with ${POSTGRES_FLAG}.`);
  }
}

/* ------------------------------------------------------------- bulk insert */

async function insertMany(
  q: Querier,
  table: string,
  columns: string[],
  rows: Param[][],
  chunk = 400,
): Promise<void> {
  if (rows.length === 0) return;
  const cols = columns.join(", ");
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const placeholders = slice.map(() => `(${columns.map(() => "?").join(",")})`).join(",");
    const flat: Param[] = [];
    for (const r of slice) for (const v of r) flat.push(v);
    await q.run(`INSERT INTO ${table} (${cols}) VALUES ${placeholders}`, flat);
  }
}

function hashPassword(password: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return { hash, salt };
}

/* ------------------------------------------------------------------ main  */

export async function generate(opts: {
  profile?: string;
  seed?: number;
  reset?: boolean;
  url?: string;
  file?: string;
  quiet?: boolean;
  password?: string;
  /** Only for a scratch Postgres. See refuseUnsafeTarget. */
  allowPostgres?: boolean;
}): Promise<{ password: string; profile: Profile; counts: Record<string, number> }> {
  const profile = PROFILES[opts.profile ?? "full"] ?? PROFILES.full;
  const seed = opts.seed ?? 1337;
  const rng = new Rng(seed);
  const log = (m: string) => { if (!opts.quiet) console.log(m); };
  const t0 = Date.now();

  /* Resolve the destination exactly as openStore does. Reading it only from
     opts meant that `DATABASE_URL=... seed --reset` deleted the local SQLite
     file it was not even writing to, and then skipped the TRUNCATE on the
     database it WAS writing to. Both halves of --reset went to the wrong
     place, and neither said so. */
  const url = opts.url ?? process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  refuseUnsafeTarget(url, Boolean(opts.allowPostgres));
  const file = opts.file ?? process.env.PF_DB_FILE ?? FIXTURE_FILE;

  if (opts.reset && !url) {
    for (const suffix of ["", "-wal", "-shm"]) {
      await rm(`${file}${suffix}`, { force: true });
    }
  }

  if (opts.reset && url) {
    /* DROP, not TRUNCATE. Truncating keeps the old column layout, so a
       schema change would never reach a database that already existed —
       exactly what the group restructure needed to do. This runs before
       buildCtx, whose migrate() then recreates everything from schema.sql. */
    log("Dropping the Neon tables...");
    const pre = await openStore({ url, fresh: true });
    const tables = await pre.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
    );
    for (const t of tables) await pre.exec(`DROP TABLE IF EXISTS "${t.tablename}" CASCADE`);
    await pre.close();
    log(`  dropped ${tables.length} tables`);
  }

  const ctx = await buildCtx({ url, file: url ? undefined : file, fresh: true });
  const store = ctx.store;

  const months = monthsEndingNow(profile.months);
  const today = companyToday();   // the company's today, not UTC's
  const counts: Record<string, number> = {};

  /* ---------------------------------------------------------- settings  */
  log("Settings...");
  const settingRows: Param[][] = Object.entries(SETTING_DEFAULTS).map(([k, v]) => [k, v, Date.now(), null]);
  await insertMany(store, "settings", ["key", "value", "updated_at", "updated_by"], settingRows);

  /* ------------------------------------------------------------ groups  */
  await insertMany(store, "part_groups",
    ["name", "production_days", "transit_days", "service_level", "ageing_days", "service_frequency"],
    GROUPS.map((g) => [g.name, g.productionDays, g.transitDays, g.serviceLevel, g.ageingDays, g.serviceFrequency]));

  /* ----------------------------------------------------------- network  */
  /* The group, the four companies, the seven stores, the roles, the
     connector and job rows: exactly what a real database starts with. */
  log("Structure...");
  await ensureStructure(store, { force: true });
  counts.companies = COMPANIES.length;

  /* What the fixture adds on top: the internal holds, and the honest
     imperfections buildNetwork gives the real stores (one untracked
     balance, one spreadsheet-fed branch, a report day each). */
  const locations = buildNetwork(rng, { depots: profile.depots, branches: profile.branches, vans: profile.vans });
  const quietMonth = months[Math.min(months.length - 1, 17)];
  const stopped = (l: (typeof locations)[number]) => l.stoppedReportingOn === "month18" ? `${quietMonth}-28` : null;
  await insertMany(store, "locations",
    ["code", "company_code", "name", "kind", "internal_kind", "region", "stated_region", "city", "lat", "lng", "currency",
     "timezone", "is_hub", "tracked_balance", "report_day", "opened_on", "supplies_from", "active",
     "source_stock", "source_sales", "source_returns", "allow_fallback", "stopped_reporting_on"],
    locations.filter((l) => !SITE_CODES.has(l.code)).map((l) => [
      l.code, l.companyCode, l.name, l.kind, l.internalKind, l.region, l.statedRegion, l.city, l.lat, l.lng, l.currency,
      l.timezone, l.isHub, l.trackedBalance, l.reportDay, l.openedOn, l.suppliesFrom, l.active,
      l.sourceStock, l.sourceSales, l.sourceReturns, 1, stopped(l),
    ]));
  for (const l of locations.filter((x) => SITE_CODES.has(x.code))) {
    await store.run(
      `UPDATE locations SET tracked_balance = ?, report_day = ?, source_stock = ?, source_sales = ?,
              source_returns = ?, stopped_reporting_on = ? WHERE code = ?`,
      [l.trackedBalance, l.reportDay, l.sourceStock, l.sourceSales, l.sourceReturns, stopped(l), l.code]);
  }
  counts.locations = locations.length;

  /* ---------------------------------------------------------- suppliers */
  const suppliers = buildSuppliers(rng, profile.suppliers);
  await insertMany(store, "suppliers",
    ["code", "name", "country", "usual_mode", "terms", "min_order_value", "currency", "contact_name", "contact_email", "active"],
    suppliers.map((s) => [s.code, s.name, s.country, s.usualMode, s.terms, s.minOrderValue, s.currency, s.contactName, s.contactEmail, 1]));
  counts.suppliers = suppliers.length;

  const ltRows: Param[][] = [];
  for (const s of suppliers) {
    for (const mode of ["sea", "air", "road"] as const) {
      const base = mode === "sea" ? 20 : mode === "air" ? 5 : 3;
      ltRows.push([
        s.code, mode,
        rng.chance(0.6) ? 40 + rng.int(-10, 20) : null,
        base + rng.int(-2, 8),
        mode === "sea" ? 0.9 : mode === "air" ? 4.5 : 1.4,
        rng.chance(0.3) ? "observed" : "configured",
      ]);
    }
  }
  await insertMany(store, "supplier_lead_times",
    ["supplier_code", "mode", "production_days", "transit_days", "freight_per_kg", "source"], ltRows);

  /* --------------------------------------------------------- catalogue  */
  log("Catalogue...");
  const parts = buildCatalogue(rng, profile.parts, suppliers.map((s) => s.code), months[0]);
  const supers = buildSupersession(rng, parts, profile.chains, months);
  const partIndex = new Map(parts.map((p) => [p.partNo, p]));
  await insertMany(store, "parts",
    ["part_no", "name", "part_group", "sub_group", "brand", "oem_refs", "barcode", "unit",
     "pack_inner", "pack_outer", "weight_kg", "volume_m3", "hazmat", "supplier_code",
     "list_price", "trade_price", "cost", "core_charge", "is_reman", "status", "superseded_by",
     "movement_class", "suggested_class", "launched_on", "obsoleted_on", "production_days", "created_at"],
    parts.map((p) => [
      p.partNo, p.name, p.group, p.subGroup, p.brand, p.oemRefs, p.barcode, p.unit,
      p.packInner, p.packOuter, p.weightKg, p.volumeM3, p.hazmat, p.supplierCode,
      p.listPrice, p.tradePrice, p.cost, p.coreCharge, p.isReman, p.status, p.supersededBy,
      null, null, p.launchedOn, p.obsoletedOn, p.productionDays, Date.now(),
    ]));
  counts.parts = parts.length;
  counts.supersessionChains = supers.chains;
  counts.supersessionLoops = supers.loops.length;

  /* ---------------------------------------------------------- vehicles  */
  log("Vehicles and fitment...");
  const vehicles = buildVehicles(rng, profile.vehicles);
  await insertMany(store, "vehicles",
    ["make", "model", "variant", "year_from", "year_to", "engine_code", "body_type", "fuel", "parc_count"],
    vehicles.map((v) => [v.make, v.model, v.variant, v.yearFrom, v.yearTo, v.engineCode, v.bodyType, v.fuel, v.parcCount]));
  counts.vehicles = vehicles.length;

  const vehicleIds = await store.query<{ id: number }>("SELECT id FROM vehicles ORDER BY id");
  const { rows: fitRows, perPart, noFitment } = buildFitment(rng, parts, vehicles, profile.fitment);
  await insertMany(store, "fitment", ["part_no", "vehicle_id"],
    fitRows.map((f) => [f.partNo, vehicleIds[f.vehicleIndex]?.id ?? vehicleIds[0].id]), 600);
  counts.fitment = fitRows.length;
  counts.partsWithoutFitment = noFitment.size;

  /* --------------------------------------------------------- customers  */
  log("Customers...");
  const branchCodes = locations.filter((l) => l.kind === "branch").map((l) => l.code);
  const depotCodes = locations.filter((l) => l.kind === "store").map((l) => l.code);
  const { customers, sites, contacts } = buildCustomers(rng, profile.customers, [...REGIONS], branchCodes, []);
  await insertMany(store, "customers",
    ["code", "name", "type", "tier", "region", "credit_limit", "credit_used", "overdue_value",
     "terms", "status", "consignment", "rebate_pct", "settlement_pct", "commission_pct",
     "created_at", "last_order_on", "source"],
    customers.map((c) => [
      c.code, c.name, c.type, c.tier, c.region, c.creditLimit, c.creditUsed, c.overdueValue,
      c.terms, c.status, c.consignment, c.rebatePct, c.settlementPct, c.commissionPct,
      Date.now(), null, "erp",
    ]));
  /* Customer sites get a point near the branch that serves them, scattered
     across the built-up area. Without one they vanish from the network map,
     and a map of six of our own shops and nothing else says nothing about
     where the trade actually is. Replaced wholesale the moment real
     addresses arrive. */
  const coordOf = new Map(locations.map((l) => [l.code, { lat: l.lat, lng: l.lng }]));
  const anchors = locations.filter((l) => l.lat !== null && l.lng !== null);
  await insertMany(store, "customer_sites",
    ["customer_code", "code", "name", "region", "city", "lat", "lng"],
    sites.map((s) => {
      const home = customers.find((c) => c.code === s.customerCode)?.homeBranch;
      const at = (home ? coordOf.get(home) : undefined)
        ?? (anchors.length ? { lat: anchors[0].lat, lng: anchors[0].lng } : { lat: null, lng: null });
      return [
        s.customerCode, s.code, s.name, s.region, s.city,
        at.lat === null ? null : Math.round((at.lat + rng.float(-0.085, 0.085)) * 1e5) / 1e5,
        at.lng === null ? null : Math.round((at.lng + rng.float(-0.11, 0.11)) * 1e5) / 1e5,
      ];
    }));
  await insertMany(store, "contacts", ["customer_code", "name", "role", "email", "phone", "is_primary"],
    contacts.map((c) => [c.customerCode, c.name, c.role, c.email, c.phone, c.isPrimary]));
  counts.customers = customers.length;
  counts.customerSites = sites.length;

  /* -------------------------------------------------------------- people */
  log("People...");
  const password = opts.password ?? `demo-${randomBytes(4).toString("hex")}`;
  const users = buildPeople(rng, [...REGIONS], branchCodes, depotCodes);
  for (const u of users) {
    const { hash, salt } = hashPassword(password);
    const r = await store.run(
      `INSERT INTO users (email, username, name, role, password_hash, password_salt, active, two_factor_enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
      /* Two-step is REQUIRED for some roles by setting, but never switched on
         without a secret: that would lock the fixture's accounts out.
         The Account page prompts those roles to set it up. */
      /* The demo signs in by username: the part of the address before the @. */
      [u.email, usernameFromEmail(u.email), u.name, u.role, hash, salt, 0, Date.now()],
    );
    const id = r.lastId ?? (await store.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [u.email]))?.id ?? 0;
    for (const s of u.scope) {
      await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, ?, ?)", [id, s.kind, s.value]);
    }
    /* An empty companyScope means the whole group; a non-empty one limits
       the person to those companies and everything underneath them. */
    for (const code of u.companyScope) {
      await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, ?, ?)", [id, "company", code]);
    }
  }
  counts.users = users.length;

  /* ------------------------------------------------------- employees, HR */
  log("Employees, attendance and leave...");
  const employees = buildEmployees(rng, today);
  await insertMany(store, "employees",
    ["code", "name", "company_code", "location_code", "role", "is_salesman", "started_on",
     "ended_on", "status", "monthly_target", "pay_band", "leave_days_year", "leave_days_taken",
     "visa_expires_on", "phone", "manager_code"],
    employees.map((e) => [
      e.code, e.name, e.companyCode, e.locationCode, e.role, e.isSalesman, e.startedOn,
      e.endedOn, e.status, e.monthlyTarget, e.payBand, e.leaveDaysYear, e.leaveDaysTaken,
      e.visaExpiresOn, e.phone, e.managerCode,
    ]));
  counts.employees = employees.length;
  counts.salesmen = employees.filter((e) => e.isSalesman === 1).length;

  /* attendance for the last eight weeks — enough to show a pattern without
     carrying a year of rows nobody reads */
  const attendanceRows: Param[][] = [];
  /* Eight weeks ending TODAY, inclusive — the HR screen's first panel is
     "who is in today", and a window that stopped at yesterday left it
     permanently empty. */
  const attFrom = addDays(today, -55);
  for (const e of employees.filter((x) => x.status !== "left")) {
    for (let d = 0; d <= 55; d++) {
      const date = addDays(attFrom, d);
      if (date > today) break;
      const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
      if (dow === 5) { attendanceRows.push([e.code, date, "off", null, null, null]); continue; }
      const roll = rng.float(0, 1);
      /* An absence rate of zero is not a clean operation, it is an
         unmarked register — and an HR screen that can never show one is
         not worth opening. */
      const status = roll > 0.985 ? "absent" : roll > 0.97 ? "sick" : roll > 0.94 ? "leave" : "present";
      const late = status === "present" && rng.chance(0.12) ? rng.int(5, 55) : 0;
      attendanceRows.push([
        e.code, date, status,
        status === "present" ? rng.float(7.5, 10.5) : null,
        status === "present" ? late : null,
        null,
      ]);
    }
  }
  await insertMany(store, "attendance",
    ["employee_code", "date", "status", "hours", "late_minutes", "note"], attendanceRows);
  counts.attendance = attendanceRows.length;

  /* A year of leave, not a quarter: the HR screen charts leave by month,
     and three months of it reads as a company that took no holiday until
     the autumn. Leave in the future is mostly already approved — that is
     what a roster is for — with a handful still waiting on a decision. */
  const leaveRows: Param[][] = [];
  let leaveN = 0;
  const leaveTakers = rng.shuffle(employees.filter((x) => x.status !== "left"));
  for (let i = 0; i < 84; i++) {
    const e = leaveTakers[i % leaveTakers.length];
    const from = addDays(today, rng.int(-340, 45));
    const days = rng.int(1, 12);
    const future = from > today;
    const status = future
      ? (rng.chance(0.65) ? "approved" : "requested")
      : (rng.chance(0.87) ? "approved" : "refused");
    const decided = status !== "requested";
    leaveRows.push([
      `LV-${String(++leaveN).padStart(4, "0")}`, e.code,
      rng.pick(["annual", "annual", "annual", "sick", "unpaid", "emergency"]),
      from, addDays(from, days - 1), days,
      status,
      addDays(from, -rng.int(3, 21)),
      decided ? addDays(from, -rng.int(1, 3)) : null,
      decided ? "HR Administrator" : null,
      null,
    ]);
  }
  await insertMany(store, "leave_requests",
    ["ref", "employee_code", "kind", "from_date", "to_date", "days", "status",
     "requested_on", "decided_on", "decided_by", "reason"], leaveRows);
  counts.leaveRequests = leaveRows.length;
  const userRows = await store.query<{ id: number; name: string; role: string }>("SELECT id, name, role FROM users ORDER BY id");
  const userByRole = new Map(userRows.map((u) => [u.role, u]));

  /* give customers an account manager */
  const salesUsers = userRows.filter((u) => u.role === "sales" || u.role === "branch");
  for (let i = 0; i < customers.length; i++) {
    await store.run("UPDATE customers SET owner_user = ? WHERE code = ?",
      [salesUsers[i % Math.max(1, salesUsers.length)]?.id ?? null, customers[i].code]);
  }

  /* ------------------------------------------------------- the simulation */
  log("Simulating 24 months of demand (this is the slow part)...");
  /* who is on each counter, for attributing a sale */
  const salesmenByLocation = new Map<string, string[]>();
  for (const e of employees.filter((x) => x.isSalesman === 1 && x.status !== "left")) {
    if (!e.locationCode) continue;
    const list = salesmenByLocation.get(e.locationCode) ?? [];
    list.push(e.code);
    salesmenByLocation.set(e.locationCode, list);
  }

  const range = rangeFor(parts, locations, rng);
  const sim = simulate({
    rng, parts, partIndex, locations, vehicles,
    salesmenByLocation,
    fitmentByPart: perPart, customers, months, range,
  });
  log(`  ${sim.movements.length.toLocaleString("en-GB")} movements, ${sim.lostSales.length.toLocaleString("en-GB")} recorded lost sales`);

  await insertMany(store, "movements",
    ["date", "month", "part_no", "location_code", "kind", "qty", "value", "cost_value",
     "customer_code", "salesman_code", "ref", "source", "return_kind"],
    sim.movements.map((m) => [m.date, m.month, m.partNo, m.locationCode, m.kind, m.qty, m.value,
      m.costValue, m.customerCode, m.salesmanCode, m.ref, m.source, m.returnKind]), 500);
  counts.movements = sim.movements.length;

  await insertMany(store, "stock_lines",
    ["part_no", "location_code", "on_hand", "on_order", "allocated", "counted_on",
     "last_demand_on", "last_receipt_on", "carries", "source", "as_of"],
    sim.stock.map((s) => [s.partNo, s.locationCode, s.onHand, s.onOrder, s.allocated, s.countedOn,
      s.lastDemandOn, s.lastReceiptOn, s.carries, s.source, s.asOf]), 500);
  counts.stockLines = sim.stock.length;

  const ageRows: Param[][] = [];
  for (const s of sim.stock) {
    for (const [bucket, units] of Object.entries(s.ageBuckets)) {
      if (units > 0) ageRows.push([s.partNo, s.locationCode, bucket, units, s.basis]);
    }
  }
  await insertMany(store, "stock_age", ["part_no", "location_code", "bucket", "units", "basis"], ageRows, 500);

  await insertMany(store, "lost_sales",
    ["date", "month", "part_no", "free_text", "location_code", "qty", "reason",
     "customer_code", "captured_name", "created_at"],
    sim.lostSales.map((l) => [l.date, l.month, l.partNo, l.freeText, l.locationCode, l.qty,
      l.reason, l.customerCode, l.capturedName, Date.now()]), 500);
  counts.lostSales = sim.lostSales.length;

  await insertMany(store, "cores",
    ["part_no", "customer_code", "location_code", "sold_on", "due_qty", "returned_qty", "core_charge", "returned_on"],
    sim.cores.map((c) => [c.partNo, c.customerCode, c.locationCode, c.soldOn, c.dueQty,
      c.returnedQty, c.coreCharge, c.returnedOn]), 500);
  counts.cores = sim.cores.length;


  /* -------------------------------------------------- monthly fact table */
  log("Aggregating monthly facts...");
  await store.exec(`
    INSERT INTO fact_month (month, part_no, location_code, hits, units, value, cost_value, receipts, returns_units)
    SELECT month, part_no, location_code,
           SUM(CASE WHEN kind IN ('sale','issue') THEN 1 ELSE 0 END),
           SUM(CASE WHEN kind IN ('sale','issue') THEN -qty ELSE 0 END),
           SUM(CASE WHEN kind IN ('sale','issue','return') THEN COALESCE(value, 0) ELSE 0 END),
           SUM(CASE WHEN kind IN ('sale','issue','return') THEN COALESCE(cost_value, 0) ELSE 0 END),
           SUM(CASE WHEN kind = 'receipt' THEN qty ELSE 0 END),
           SUM(CASE WHEN kind = 'return' THEN qty ELSE 0 END)
    FROM movements
    GROUP BY month, part_no, location_code`);
  const factCount = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM fact_month");
  counts.factMonth = Number(factCount?.n ?? 0);

  /* --------------------------------------------------- suggested classes */
  log("Movement classes...");
  const classMonths = months.slice(-12);
  const hitRows = await store.query<{ part_no: string; location_code: string; hits: number }>(
    `SELECT part_no, location_code, SUM(hits) AS hits FROM fact_month
      WHERE month >= ? GROUP BY part_no, location_code`, [classMonths[0]]);
  const byPart = new Map<string, number>();
  for (const r of hitRows) byPart.set(r.part_no, (byPart.get(r.part_no) ?? 0) + Number(r.hits));
  const sortedHits = [...byPart.entries()].sort((a, b) => b[1] - a[1]);
  const medianIdx = Math.floor(sortedHits.length / 2);
  const medianHits = sortedHits[medianIdx]?.[1] ?? 0;
  for (const p of parts) {
    const h = byPart.get(p.partNo) ?? 0;
    const cls = h <= 0 ? "N" : h >= 12 && h >= medianHits ? "A" : h >= 6 ? "B" : h >= 2 ? "C" : "D";
    /* a typed class on most parts, left blank on some so "use suggested" has work */
    const typed = rng.chance(0.78) ? (rng.chance(0.86) ? cls : rng.pick(["A", "B", "C", "D"])) : null;
    await store.run("UPDATE parts SET suggested_class = ?, movement_class = ? WHERE part_no = ?", [cls, typed, p.partNo]);
  }

  /* ------------------------------------------------------------ shipments */
  log("Shipments...");
  const shipRows: Param[][] = [];
  const shipLineRows: Param[][] = [];
  const stages = ["ordered", "production", "transit", "customs", "arriving", "received"];
  for (let i = 0; i < 70; i++) {
    const supplier = rng.pick(suppliers);
    const mode = rng.weighted([["sea", 70], ["air", 22], ["road", 8]]);
    const orderedOn = addDays(today, -rng.int(5, 190));
    const lead = mode === "sea" ? 65 : mode === "air" ? 48 : 46;
    const eta = addDays(orderedOn, lead + rng.int(-8, 22));
    const age = -Number(addDays(today, 0) < orderedOn);
    void age;
    const received = eta < today && rng.chance(0.65);
    const stage = received ? "received" : rng.pick(stages.slice(0, 5));
    shipRows.push([
      `PO-${String(5000 + i)}`, supplier.code, mode, stage,
      rng.chance(0.7) ? "CDC" : rng.pick(depotCodes),
      orderedOn, addDays(orderedOn, rng.int(30, 60)), eta,
      received ? eta : null,
      rng.chance(0.6) ? `MSKU${rng.int(1000000, 9999999)}` : null,
      rng.pick(["Maersk", "MSC", "CMA CGM", "Emirates SkyCargo", "DHL", "Aramex"]),
      rng.chance(0.7) ? `TRK${rng.int(100000, 999999)}` : null,
      rng.chance(0.75) ? Math.round(rng.float(1200, 42000)) : null,
      Date.now(), null,
    ]);
    const lineParts = rng.shuffle(parts).slice(0, rng.int(3, 24));
    for (const p of lineParts) {
      const qty = Math.max(p.packInner, rng.int(1, 40) * p.packInner);
      shipLineRows.push([
        `PO-${String(5000 + i)}`, p.partNo, qty,
        received ? qty : rng.chance(0.1) ? Math.floor(qty / 2) : 0,
        p.cost, p.productionDays ?? null,
      ]);
    }
  }
  /* a few shipments with no lines, no date or no mode — for the quality checks */
  shipRows.push([`PO-${5999}`, suppliers[0].code, "sea", "ordered", "CDC", null, null, null, null, null, null, null, null, Date.now(), "No order date on record"]);
  await insertMany(store, "shipments",
    ["ref", "supplier_code", "mode", "stage", "destination", "ordered_on", "ship_on", "eta",
     "received_on", "container", "carrier", "tracking", "freight_cost", "created_at", "notes"], shipRows);
  await insertMany(store, "shipment_lines",
    ["shipment_ref", "part_no", "qty", "received_qty", "unit_cost", "production_days"], shipLineRows, 400);
  counts.shipments = shipRows.length;

  /* ------------------------------------------------------------ transfers */
  const transferRows: Param[][] = [];
  const transferLineRows: Param[][] = [];
  for (let i = 0; i < 26; i++) {
    const [from, to] = rng.shuffle(branchCodes).slice(0, 2);
    if (!from || !to) break;
    const stage = rng.weighted([["requested", 20], ["agreed", 18], ["picked", 14], ["sent", 18], ["received", 30]]);
    const at = Date.now() - rng.int(1, 60) * 86_400_000;
    transferRows.push([
      `TR-${String(300 + i)}`, from, to, stage,
      rng.pick(["Branch is losing sales on this part", "Excess here, short there", "Customer waiting"]),
      at, userByRole.get("branch")?.id ?? null,
      stage === "requested" ? null : at + 3600_000,
      ["picked", "sent", "received"].includes(stage) ? at + 7200_000 : null,
      ["sent", "received"].includes(stage) ? at + 86400_000 : null,
      stage === "received" ? at + 172800_000 : null,
    ]);
    for (const p of rng.shuffle(parts).slice(0, rng.int(1, 4))) {
      const qty = rng.int(1, 12);
      transferLineRows.push([`TR-${String(300 + i)}`, p.partNo, qty, stage === "received" ? qty : 0]);
    }
  }
  await insertMany(store, "transfers",
    ["ref", "from_code", "to_code", "stage", "reason", "requested_at", "requested_by",
     "agreed_at", "picked_at", "sent_at", "received_at"], transferRows);
  await insertMany(store, "transfer_lines", ["transfer_ref", "part_no", "qty", "received_qty"], transferLineRows);
  counts.transfers = transferRows.length;

  /* ---------------------------------------------------------- MSL rules  */
  const mslRows: Param[][] = [];
  for (const r of REGIONS) mslRows.push(["region", r, null, null, null, null, null, 2, 10, "rule", Date.now()]);
  for (const b of branchCodes.slice(0, 8)) mslRows.push(["branch", null, b, null, null, null, null, 3, 20, "rule", Date.now()]);
  for (const g of GROUPS.slice(0, 10)) mslRows.push(["group", null, null, null, g.name, null, null, rng.int(1, 6), 30, "rule", Date.now()]);
  for (const c of ["A", "B", "C"]) mslRows.push(["class", null, null, null, null, c, null, c === "A" ? 8 : c === "B" ? 4 : 2, 40, "rule", Date.now()]);
  for (const p of rng.shuffle(parts).slice(0, 120)) mslRows.push(["part", null, null, null, null, null, p.partNo, rng.int(2, 20), 50, "rule", Date.now()]);
  await insertMany(store, "msl_rules",
    ["scope", "region", "location_code", "customer_code", "part_group", "movement_class",
     "part_no", "min_units", "precedence", "source", "updated_at"], mslRows);

  /* write the winning MSL onto the stock lines so "below minimum" is real */
  await store.exec(`
    UPDATE stock_lines SET min_shelf = (
      SELECT m.min_units FROM msl_rules m
       WHERE (m.scope = 'part' AND m.part_no = stock_lines.part_no)
          OR (m.scope = 'branch' AND m.location_code = stock_lines.location_code)
       ORDER BY m.precedence DESC LIMIT 1)`);

  /* ------------------------------------------------------------- prices  */
  const priceRows: Param[][] = [];
  for (const tier of ["A", "B", "C"]) {
    for (const g of GROUPS) {
      priceRows.push(["tier", tier, null, null, g.name, tier === "A" ? 22 : tier === "B" ? 15 : 8, null, 10, Date.now()]);
    }
  }
  for (const c of rng.shuffle(customers).slice(0, 40)) {
    priceRows.push(["customer", null, c.code, null, null, rng.int(5, 28), null, 20, Date.now()]);
  }
  await insertMany(store, "price_rules",
    ["scope", "tier", "customer_code", "part_no", "part_group", "discount_pct", "price", "precedence", "updated_at"], priceRows);

  /* ------------------------------------------------------------ budgets  */
  const budgetRows: Param[][] = [];
  const unitsByRegionMonth = await store.query<{ month: string; region: string; units: number; value: number }>(
    `SELECT f.month AS month, l.region AS region, SUM(f.units) AS units, SUM(f.value) AS value
       FROM fact_month f JOIN locations l ON l.code = f.location_code
      WHERE l.region IS NOT NULL GROUP BY f.month, l.region`);
  /* A budget is for the whole month. The month in progress only has its
     first days of actuals, so it is scaled up to a full month first —
     otherwise the budget is month-to-date, the pace maths pro-rates it a
     second time, and every row reads about twice on pace. */
  const thisMonth = today.slice(0, 7);
  const dayNow = Number(today.slice(8, 10));
  const daysNow = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  const fullMonth = (month: string, v: number) => (month === thisMonth ? (v * daysNow) / Math.max(1, dayNow) : v);
  for (const r of unitsByRegionMonth) {
    budgetRows.push([r.month, "region", r.region,
      Math.round(fullMonth(r.month, Number(r.units)) * rng.float(0.88, 1.15)),
      Math.round(fullMonth(r.month, Number(r.value)) * rng.float(0.88, 1.15)), Date.now(), null]);
  }
  /* Every company sits in the same region, so a region budget is the
     group's. Each company gets its own, which is what a company-scoped
     reader is compared against. */
  const byCompanyMonth = await store.query<{ month: string; company: string; units: number; value: number }>(
    `SELECT f.month AS month, l.company_code AS company, SUM(f.units) AS units, SUM(f.value) AS value
       FROM fact_month f JOIN locations l ON l.code = f.location_code
      WHERE l.company_code IS NOT NULL GROUP BY f.month, l.company_code`);
  for (const r of byCompanyMonth) {
    budgetRows.push([r.month, "company", r.company,
      Math.round(fullMonth(r.month, Number(r.units)) * rng.float(0.88, 1.15)),
      Math.round(fullMonth(r.month, Number(r.value)) * rng.float(0.88, 1.15)), Date.now(), null]);
  }
  await insertMany(store, "budgets", ["month", "dimension", "key", "units", "value", "updated_at", "updated_by"], budgetRows);

  /* --------------------------------------------------------------- feeds */
  log("Feeds, imports and quality gaps...");
  const feedRows: Param[][] = [];
  const sources = ["erp", "crm", "counter", "file", "shipments"];
  for (const source of sources) {
    for (const loc of locations.filter((l) => l.kind === "branch" || l.kind === "store")) {
      for (const month of months) {
        /* §12: one region with no data at all */
        if (loc.region === "Northern Emirates" && source !== "erp") { feedRows.push([source, loc.code, month, "not_started", null, null]); continue; }
        const stopped = loc.stoppedReportingOn === "month18" && month > quietMonth;
        const state = stopped ? "missing"
          : rng.chance(0.86) ? "received"
          : rng.chance(0.5) ? "late" : "missing";
        feedRows.push([source, loc.code, month, state,
          state === "received" || state === "late" ? dayIso(month, rng.int(1, 20)) : null,
          state === "received" || state === "late" ? rng.int(40, 4000) : null]);
      }
    }
  }
  await insertMany(store, "feeds", ["source", "location_code", "month", "state", "received_on", "rows_in"], feedRows, 500);
  counts.feeds = feedRows.length;

  /* ------------------------------------------------------------- imports */
  const importRows: Param[][] = [];
  for (let i = 0; i < 24; i++) {
    const at = Date.now() - rng.int(1, 300) * 86_400_000;
    const rowsIn = rng.int(80, 9000);
    const rejected = rng.chance(0.4) ? rng.int(1, 60) : 0;
    importRows.push([
      rng.pick(["sales", "stock", "fitment", "lost_sales", "prices", "msl", "cores", "customers"]),
      `${rng.pick(["branch-sales", "stock-snapshot", "fitment-master", "counter-lost", "price-list"])}-${rng.int(1, 99)}.csv`,
      createHash("sha256").update(`import-${i}`).digest("hex").slice(0, 16),
      at, userByRole.get("ops")?.id ?? null, "Demo Supply Chain",
      rowsIn, rowsIn - rejected, rejected,
      rng.chance(0.08) ? "undone" : "done",
      rng.chance(0.08) ? at + 3600_000 : null, null,
    ]);
  }
  await insertMany(store, "imports",
    ["kind", "filename", "fingerprint", "at", "by_user", "by_name", "rows_in",
     "rows_accepted", "rows_rejected", "state", "undone_at", "note"], importRows);

  const unmatchedRows: Param[][] = [];
  for (let i = 0; i < 58; i++) {
    const guess = rng.pick(parts);
    unmatchedRows.push([
      rng.pick(["erp", "crm", "file"]),
      `${rng.pick(["EXT", "WIS", "SUP"])}-${rng.int(10000, 99999)}`,
      `${rng.pick(["Oil filter", "Brake pad set", "Wiper blade", "Battery 70Ah", "Coolant 5L"])} (source description)`,
      rng.int(1, 300),
      rng.chance(0.7) ? guess.partNo : null,
      rng.chance(0.7) ? Math.round(rng.float(0.42, 0.97) * 100) / 100 : null,
      null, null, Date.now() - rng.int(1, 60) * 86_400_000,
    ]);
  }
  await insertMany(store, "unmatched_items",
    ["source", "external_code", "description", "units", "suggested_part", "confidence",
     "matched_part", "matched_at", "first_seen"], unmatchedRows);
  counts.unmatched = unmatchedRows.length;

  /* --------------------------------------------------------------- tasks */
  log("Tasks, KPIs and notifications...");
  const taskRows: Param[][] = [];
  for (let i = 0; i < 48; i++) {
    const assignee = rng.pick(userRows);
    const priority = rng.weighted([["urgent", 12], ["high", 26], ["normal", 44], ["low", 18]]);
    const dueIn = priority === "urgent" ? 1 : priority === "high" ? 3 : priority === "normal" ? 7 : 14;
    const createdAt = Date.now() - rng.int(0, 40) * 86_400_000;
    const status = rng.weighted([["todo", 40], ["in_progress", 22], ["done", 34], ["cancelled", 4]]);
    const p = rng.pick(parts);
    taskRows.push([
      rng.pick([
        `Reorder ${p.partNo} before it runs out`,
        `Check why ${rng.pick(branchCodes)} has not reported`,
        `Chase overdue credit note from ${rng.pick(suppliers).name}`,
        `Review excess stock at ${rng.pick(depotCodes)}`,
        `Call ${rng.pick(customers).name} about their drop in orders`,
        `Match the unmatched items from last week's file`,
        `Set a minimum shelf stock for ${p.group}`,
      ]),
      rng.pick(["It came up on a priority list.", "A customer asked twice this week.", "The figures moved more than expected."]),
      null, priority, status,
      addDays(today, rng.int(-12, dueIn)),
      assignee.id, userByRole.get("ops")?.id ?? null,
      createdAt, createdAt, status === "done" ? createdAt + 86_400_000 : null,
      "part", p.partNo, p.partNo,
      rng.chance(0.4) ? rng.pick(["reorder_now", "late_shipments", "lost_sales"]) : null,
      `seed-task-${i}`, null,
    ]);
  }
  await insertMany(store, "tasks",
    ["title", "why", "details", "priority", "status", "due_on", "assignee", "created_by",
     "created_at", "updated_at", "completed_at", "link_kind", "link_ref", "link_label",
     "source_list", "dedupe_key", "recurring_id"], taskRows);
  counts.tasks = taskRows.length;

  await insertMany(store, "recurring_rules", ["title", "cadence", "assignee", "priority", "paused", "last_run_period", "created_at"], [
    ["Weekly reorder review", "weekly", userByRole.get("ops")?.id ?? null, "normal", 0, null, Date.now()],
    ["Monthly E&O review", "monthly", userByRole.get("finance")?.id ?? null, "normal", 0, null, Date.now()],
    ["Weekly branch fill-rate check", "weekly", userByRole.get("branch")?.id ?? null, "high", 1, null, Date.now()],
  ]);

  const { ROLE_KPIS, KPI_DEFS } = await import("../lib/sx/constants.ts");
  /* KPIs are given out here and measured by the product, from the data
     above, the first time somebody looks (server/kpimeasure.ts). The seeder
     used to write random snapshots instead, which every KPI card then read
     back as though they had been measured. */
  const kpiRows: Param[][] = [];
  for (const u of userRows) {
    for (const key of ROLE_KPIS[u.role] ?? []) {
      const def = KPI_DEFS.find((d) => d.key === key);
      kpiRows.push([key, u.id, def?.target ?? null, Date.now()]);
    }
  }
  await insertMany(store, "kpis", ["kpi_key", "user_id", "target", "created_at"], kpiRows);

  const notifRows: Param[][] = [];
  for (let i = 0; i < 26; i++) {
    const u = rng.pick(userRows);
    notifRows.push([
      u.id, Date.now() - rng.int(0, 14) * 86_400_000,
      rng.pick(["assigned", "comment", "completed", "due_soon", "overdue", "kpi", "order_approved"]),
      rng.pick(["A task was assigned to you", "Your KPI moved off target", "An order was approved", "A task is due tomorrow"]),
      null, "task", String(rng.int(1, 48)), rng.chance(0.55) ? Date.now() : null,
    ]);
  }
  await insertMany(store, "notifications",
    ["user_id", "at", "kind", "title", "body", "link_kind", "link_ref", "read_at"], notifRows);

  /* The connector and job rows came with the structure. The fixture only
     marks the file connector as used, as it would be after an upload. */
  await store.run("UPDATE connectors SET last_run_at = ? WHERE key = 'file'", [Date.now() - 2 * 86_400_000]);

  /* ------------------------------------------------------------- audit  */
  const auditRows: Param[][] = [];
  for (let i = 0; i < 160; i++) {
    const u = rng.pick(userRows);
    auditRows.push([
      Date.now() - rng.int(0, 60) * 86_400_000, u.id, u.name, u.role, null,
      rng.pick(["tasks.create", "tasks.complete", "reorder.approve", "settings.update", "parts.classes.apply",
        "lostsales.capture", "shipments.receive", "transfer.request", "import.undo", "users.invite"]),
      rng.pick(["task:12", "PO-5012", "C1042", "FL-01042", "BR03"]), null, "ok",
    ]);
  }
  await insertMany(store, "audit",
    ["at", "user_id", "user_name", "role", "via", "action", "target", "detail", "outcome"], auditRows);

  /* ---------------------------------------------- activities on customers */
  const actRows: Param[][] = [];
  for (const c of rng.shuffle(customers).slice(0, Math.min(140, customers.length))) {
    for (let i = 0; i < rng.int(1, 5); i++) {
      actRows.push([c.code, Date.now() - rng.int(1, 200) * 86_400_000,
        rng.pick(["call", "visit", "email", "quote", "complaint"]),
        rng.pick(["Discussed the next order", "Asked about a part we do not range", "Chased an overdue invoice", "Visited the workshop"]),
        rng.pick(salesUsers)?.id ?? null, rng.pick(salesUsers)?.name ?? null, "crm"]);
    }
  }
  await insertMany(store, "activities", ["customer_code", "at", "kind", "note", "by_user", "by_name", "source"], actRows, 400);

  /* A target set before the demand was simulated is a number out of thin
     air, and it showed: one salesman was reading 413% of target while his
     neighbour read 42%. A real target is last month's run rate with
     something asked on top, so it is set here, from what each of them
     actually sold. */
  {
    const prevMonth = months[months.length - 2];
    const byPerson = await store.query<{ salesman_code: string; v: number | null }>(
      `SELECT salesman_code, SUM(COALESCE(value,0)) AS v FROM movements
        WHERE kind IN ('sale','return') AND month = ? AND salesman_code IS NOT NULL
        GROUP BY salesman_code`, [prevMonth]);
    for (const r of byPerson) {
      const base = Number(r.v ?? 0);
      if (base <= 0) continue;
      const asked = base * rng.float(0.94, 1.16);
      const target = Math.max(25_000, Math.round(asked / 5_000) * 5_000);
      await store.run("UPDATE employees SET monthly_target = ? WHERE code = ? AND is_salesman = 1",
        [target, r.salesman_code]);
    }
    /* anybody who sold nothing last month keeps no target rather than a
       made-up one: "no target on record" is a true statement */
    await store.run(
      `UPDATE employees SET monthly_target = NULL
        WHERE is_salesman = 1 AND code NOT IN (
          SELECT DISTINCT salesman_code FROM movements
           WHERE kind IN ('sale','return') AND month = ? AND salesman_code IS NOT NULL)`,
      [prevMonth]);
  }

  /* last order date from the real movements */
  await store.exec(`
    UPDATE customers SET last_order_on = (
      SELECT MAX(m.date) FROM movements m
       WHERE m.customer_code = customers.code AND m.kind IN ('sale','issue'))`);

  /* ------------------------------------------- Al Amoudi's own files */
  /* When Al Amoudi's exports are in data/ (never committed), their two shops
     are loaded from them, which clears what was generated for them, so the
     tests exercise the readers on real files. Only here: no database loads
     them by itself. */
  if (process.env.PF_PRELOAD !== "off") log("Al Amoudi's own files...");
  const { preloadAmoudi } = await import("../server/preload.ts");
  if (process.env.PF_PRELOAD !== "off") counts.amoudiPreload = (await preloadAmoudi(store, { log, force: true })) === "loaded" ? 1 : 0;

  /* ------------------------------------------------------------ the plan */
  log("Running the reorder plan...");
  const { runPlan } = await import("../server/plan.ts");
  await runPlan(ctx);
  const planCount = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM plan_lines");
  counts.planLines = Number(planCount?.n ?? 0);

  /* ------------------------------------------------- staff self-service */
  log("Staff sign-ins...");
  const { seedStaff } = await import("./staff.ts");
  counts.staffLogins = await seedStaff(store, password, today);

  log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  /* This run opened its own connection (fresh), so closing it touches
     nothing anybody else holds. */
  await store.close();
  return { password, profile, counts };
}

/* --------------------------------------------------------------- the CLI */

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "\u0000");
if (isMain) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => argv.includes(`--${n}`);
  const value = (n: string) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const profile = flag("small") ? "small" : flag("medium") ? "medium" : value("profile") ?? "full";
  const file = value("file") ?? process.env.PF_DB_FILE ?? FIXTURE_FILE;
  let out: Awaited<ReturnType<typeof generate>>;
  try {
    out = await generate({
      profile,
      seed: value("seed") ? Number(value("seed")) : undefined,
      reset: flag("reset"),
      file,
      password: process.env.PF_FIXTURE_PASSWORD,
      allowPostgres: argv.includes(POSTGRES_FLAG),
    });
  } catch (e) {
    console.error(`\n${(e as Error).message}`);
    process.exit(1);
  }
  if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { dirname, join } = await import("node:path");
    await mkdir(dirname(file), { recursive: true });
    const pwFile = file === FIXTURE_FILE ? FIXTURE_PASSWORD_FILE : join(dirname(file), "password.txt");
    await writeFile(pwFile, out.password, { mode: 0o600 });
    console.log(`\nWritten to ${file}. Every made-up sign-in uses the password in ${pwFile}.`);
    console.log(`Run the app on it with: PF_DB_FILE=${file} npm run dev`);
  }
  console.log("\nCounts:");
  for (const [k, v] of Object.entries(out.counts)) console.log(`  ${k.padEnd(22)} ${v.toLocaleString("en-GB")}`);
}

export { addDays, daysInMonth };
