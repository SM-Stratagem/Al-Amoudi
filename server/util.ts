/**
 * §16.4 — `u` carries the cross-cutting rules so no module reimplements them.
 * The engine is the authority on permissions, scope and cost redaction; the
 * dashboard only hides things for tidiness.
 */
import { createHash } from "node:crypto";
import type { AsOfFeed, LocationScope, Req, StoreApi, Util } from "./types.ts";
import { HttpError } from "./types.ts";

/** §7 — the fields nobody without cost.view may ever RECEIVE. */
/* The group itself: picking it means "everything you may see". */
export const GROUP_CODE = "ESSAY";

/** ?stores= on any request: which kind of store to narrow to. The words are
 *  the ones the business uses; the values are what locations.kind holds. */
export const STORE_FILTER: Record<string, "store" | "branch"> = { main: "store", branch: "branch" };

export const COST_FIELDS = new Set([
  "cost", "unitCost", "costValue", "landedCost",
  "margin", "marginPct", "netMargin",
  "stockValue", "valueAtCost",
  "provision", "provisionValue",
  "totalCost", "orderCost", "freightCost",
  "costOfSales", "purchaseCost",
]);

/** The period a recurring task belongs to: the month ("2026-03"), or for a
 *  weekly rule the ISO week ("2026-W09", Monday to Sunday). Days 29-31 used
 *  to be a fifth "week" of their month, so a task made on the 29th was
 *  followed by another on the 1st. */
export function recurringPeriod(cadence: string, today: string): string {
  if (cadence !== "weekly") return today.slice(0, 7);
  const d = new Date(`${today.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7)); // the Thursday of this week
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
/** The key the code used before recurringPeriod: a rule run earlier this
 *  week under it has already made this week's task. */
export function legacyRecurringPeriod(cadence: string, today: string): string {
  return cadence === "weekly" ? `${today.slice(0, 7)}-W${Math.ceil(Number(today.slice(8, 10)) / 7)}` : today.slice(0, 7);
}

/** The stores a set of scope rows reaches; null when it reaches everything.
 *  A company limit reaches that company's stores; a store or region limit
 *  narrows it, never widens it. One rule for people and for the actor. */
export function locationsReached(
  rows: Array<{ kind: string; value: string }>,
  all: Array<{ code: string; company_code: string; region: string | null }>,
): Set<string> | null {
  const of = (k: string) => rows.filter((r) => r.kind === k).map((r) => r.value);
  const companies = of("company"), regions = of("region"), locations = of("location");
  if (companies.length === 0 && regions.length === 0 && locations.length === 0) return null;
  const fromCompany = companies.length ? new Set(all.filter((l) => companies.includes(l.company_code)).map((l) => l.code)) : null;
  const narrower = new Set<string>(locations);
  for (const l of all) if (l.region && regions.includes(l.region)) narrower.add(l.code);
  return fromCompany === null ? narrower
    : narrower.size === 0 ? fromCompany
    : new Set([...narrower].filter((c) => fromCompany.has(c)));
}

export function bad(message: string, status = 400): never {
  throw new HttpError(message, status);
}

const EMPTY_SCOPE: LocationScope = {
  codes: null,
  clause: () => "",
  params: [],
};

function inScope(codes: string[]): LocationScope {
  return {
    codes,
    clause: (col: string) =>
      codes.length === 0 ? ` AND 1 = 0` : ` AND ${col} IN (${codes.map(() => "?").join(",")})`,
    params: codes,
  };
}

/** "1 line", "4 lines". lib/sx/format.ts has the same helper for the browser;
 *  a module may not import from there, so this is its twin. */
function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

/**
 * Where each feed's date actually lives.
 *
 * A figure is as fresh as the feed it was read from, never as fresh as the
 * clock. Stamping a panel `todayIso()` told Al Amoudi "as of 14 Dec · ERP ·
 * Up to date" on thirty pages, on the same screen as a company page saying
 * their feed stopped on 31 October.
 *
 * `col` is the column each table is scoped by, so the answer is this
 * reader's own date and never the latest anywhere in the group. `fact_month`
 * is rolled up from the same movement lines by the import, so it is dated by
 * them — and a month carries no day of its own to be dated by.
 */
const AS_OF_FEEDS: Record<AsOfFeed, { sql: string; col: string | null; epoch?: true }> = {
  stock_lines: { sql: "SELECT MAX(as_of) AS d FROM stock_lines WHERE 1 = 1", col: "location_code" },
  movements: { sql: "SELECT MAX(date) AS d FROM movements WHERE 1 = 1", col: "location_code" },
  fact_month: { sql: "SELECT MAX(date) AS d FROM movements WHERE 1 = 1", col: "location_code" },
  lost_sales: { sql: "SELECT MAX(date) AS d FROM lost_sales WHERE 1 = 1", col: "location_code" },
  shipments: { sql: "SELECT MAX(created_at) AS d FROM shipments WHERE 1 = 1", col: "destination", epoch: true },
  /* One plan run covers every location it planned, so its date is not scoped. */
  plan: { sql: "SELECT MAX(finished_at) AS d FROM plan_runs WHERE 1 = 1", col: null, epoch: true },
};

export function makeUtil(store: StoreApi, today: (at?: Date) => string): Util {
  const linkHref = (kind: string, ref: string): string => {
    const e = encodeURIComponent(ref);
    switch (kind) {
      case "part": return `/dashboard/parts/${e}`;
      case "customer": return `/dashboard/customers/${e}`;
      case "shipment": return `/dashboard/shipments/${e}`;
      case "transfer": return `/dashboard/transfers?id=${e}`;
      case "task": return `/dashboard/tasks?id=${e}`;
      case "location": return `/dashboard/locations?code=${e}`;
      case "supplier": return `/dashboard/suppliers/${e}`;
      case "salesman": return `/dashboard/salesmen/${e}`;
      case "import": return `/dashboard/data?tab=history&id=${e}`;
      case "lostsale": return `/dashboard/lost-sales?partNo=${e}`;
      case "check": return `/dashboard/quality?check=${e}`;
      case "leave": return `/dashboard/people/requests?ref=${e}`;
      case "paper": return `/dashboard/people/requests?tab=papers&ref=${e}`;
      case "checkins": return `/dashboard/people/attendance?date=${e}`;
      case "my-leave": return `/dashboard/me?tab=leave&ref=${e}`;
      case "my-paper": return `/dashboard/me?tab=papers&ref=${e}`;
      case "my-day": return `/dashboard/me?tab=time`;
      case "user": return `/dashboard/team?user=${e}`;
      /* a path on this site, kept as it is (server/messaging.ts notifyUser) */
      case "url": return ref.startsWith("/") && !ref.startsWith("//") && !ref.includes("\\") ? ref : "/dashboard";
      default: return `/dashboard`;
    }
  };

  /** What this person may see, narrowed by the company switcher only. */
  async function companyLocationScope(req: Req): Promise<LocationScope> {
    const { regions, locations } = req.user.scope;
    let companies = req.user.scope.companies;

    /* A ?company= on the request narrows the view to one company — the
       switcher in the top bar. It can only ever narrow: a person who may
       see two companies cannot ask for a third, and asking for one they
       do not hold leaves them with nothing rather than with everything. */
    const picked = (req.query?.company ?? "").trim();
    if (picked && picked !== GROUP_CODE) {
      companies = companies === null || companies.length === 0
        ? [picked]
        : companies.filter((c) => c === picked);
      if (companies.length === 0) return inScope([]);
    }

    const companyLimited = companies !== null && companies.length > 0;
    if (regions === null && locations === null && !companyLimited) return EMPTY_SCOPE;

    /* A company limit stands on its own: it reaches every location that
       company owns. Where somebody has BOTH a company limit and a location
       or region limit, the narrower one wins — the limits intersect, they
       never add up, or a second limit would widen access rather than
       narrow it. */
    const fromCompany = new Set<string>();
    if (companies && companies.length > 0) {
      const list = companies;
      const rows = await store.query<{ code: string }>(
        `SELECT code FROM locations WHERE company_code IN (${list.map(() => "?").join(",")})`,
        list,
      );
      for (const r of rows) fromCompany.add(r.code);
    }

    const narrower = new Set<string>(locations ?? []);
    if (regions && regions.length > 0) {
      const rows = await store.query<{ code: string }>(
        `SELECT code FROM locations WHERE region IN (${regions.map(() => "?").join(",")})`,
        regions,
      );
      for (const r of rows) narrower.add(r.code);
    }

    if (!companyLimited) return inScope([...narrower]);
    if (narrower.size === 0) return inScope([...fromCompany]);
    return inScope([...narrower].filter((c) => fromCompany.has(c)));
  }

  const u: Util = {
    /* ----------------------------------------------------- permissions */
    can(req, perm) {
      return req.user.permissions.includes(perm);
    },
    need(req, perm) {
      if (!req.user.permissions.includes(perm)) {
        throw new HttpError("You do not have access to this.", 403, true);
      }
    },
    needAny(req, perms) {
      if (!perms.some((p) => req.user.permissions.includes(p))) {
        throw new HttpError("You do not have access to this.", 403, true);
      }
    },

    /* ----------------------------------------------------------- scope */
    scopeOf(req) { return req.user.scope; },

    regionScope(req) {
      const r = req.user.scope.regions;
      return r === null ? EMPTY_SCOPE : inScope(r);
    },

    /** Which companies this person may see. null means all of them. */
    async companyScope(req) {
      const { companies, regions, locations } = req.user.scope;
      if (companies !== null && companies.length > 0) return [...companies];
      if (regions === null && locations === null) return null;
      /* Limited by store or region only: the companies that own those
         stores. null here used to mean "every company", so a one-store
         account could import into the shared catalogue or export the
         whole group's audit trail. */
      const reach = new Set<string>(locations ?? []);
      if (regions && regions.length > 0) {
        const rows = await store.query<{ code: string }>(
          `SELECT code FROM locations WHERE region IN (${regions.map(() => "?").join(",")})`, regions);
        for (const r of rows) reach.add(r.code);
      }
      if (reach.size === 0) return [];
      const owners = await store.query<{ company_code: string }>(
        `SELECT DISTINCT company_code FROM locations WHERE code IN (${[...reach].map(() => "?").join(",")})`, [...reach]);
      return owners.map((r) => r.company_code).filter(Boolean);
    },

    async wholeCompanies(req) {
      const mine = await this.companyScope(req);
      const seen = (await this.locationScope(req)).codes;
      if (mine === null || seen === null) return mine;
      const all = await store.query<{ code: string; company_code: string }>("SELECT code, company_code FROM locations WHERE active = 1");
      return mine.filter((c) => all.every((l) => l.company_code !== c || seen.includes(l.code)));
    },

    async locationScope(req) {
      const base = await companyLocationScope(req);

      /* ?location=CODE narrows to one store and ?stores=main|branch to one
         kind of store — the Main / Branch / All filter on the sales pages.
         Like ?company= they can only ever narrow: the store is looked for
         INSIDE what this person may already see, so asking for somebody
         else's store leaves them with nothing rather than with it. A code
         that is not a store at all is a mistake worth saying out loud. */
      const loc = (req.query?.location ?? "").trim();
      const stores = (req.query?.stores ?? "").trim();
      if (!loc && !stores) return base;

      let sql = "SELECT code FROM locations WHERE 1 = 1";
      const params: string[] = [];
      if (loc) {
        if (loc.length > 40 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(loc)) {
          bad("That is not a store code we can read.");
        }
        const known = await store.one<{ code: string }>("SELECT code FROM locations WHERE code = ?", [loc]);
        if (!known) bad(`We do not know a store with the code ${loc}.`);
        sql += " AND code = ?";
        params.push(loc);
      }
      if (stores) {
        const kind = STORE_FILTER[stores];
        if (!kind) bad("Choose main, branch, or leave the store filter off.");
        sql += " AND kind = ?";
        params.push(kind);
      }
      const rows = await store.query<{ code: string }>(sql + base.clause("code"), [...params, ...base.params]);
      return inScope(rows.map((r) => r.code));
    },

    async customerScope(req) {
      const { regions, customers } = req.user.scope;

      /* A company limit has to reach customers as well. They carry no company
         of their own, so the only honest answer is who that company has
         actually traded with; without this, somebody held to one company
         reads every sister company's customer list, terms and credit. */
      const loc = await u.locationScope(req);
      const fromCompany = loc.codes === null
        ? null
        : loc.codes.length === 0
          ? []
          : (await store.query<{ code: string }>(
              `SELECT DISTINCT customer_code AS code FROM movements
                WHERE customer_code IS NOT NULL${loc.clause("location_code")}`, loc.params,
            )).map((r) => r.code);

      if (regions === null && customers === null) {
        return fromCompany === null ? EMPTY_SCOPE : inScope(fromCompany);
      }

      const codes = new Set<string>(customers ?? []);
      if (regions && regions.length > 0) {
        const rows = await store.query<{ code: string }>(
          `SELECT code FROM customers WHERE region IN (${regions.map(() => "?").join(",")})`,
          regions,
        );
        for (const r of rows) codes.add(r.code);
      }
      /* Two limits intersect, they never add up: a second one must narrow. */
      return inScope(fromCompany === null ? [...codes] : [...codes].filter((c) => fromCompany.includes(c)));
    },

    async customerVisible(req, code) {
      if (!code) return true;
      const s = await u.customerScope(req);
      return s.codes === null || s.codes.includes(code);
    },

    async depotVisible(req, code) {
      if (!code) return true;
      const s = await u.locationScope(req);
      return s.codes === null || s.codes.includes(code);
    },

    async peopleInReach(req) {
      const mine = await companyLocationScope(req);
      if (mine.codes === null) return null;
      const reach = new Set(mine.codes);
      const all = await store.query<{ code: string; company_code: string; region: string | null }>(
        "SELECT code, company_code, region FROM locations");
      const rows = await store.query<{ user_id: number; kind: string; value: string }>(
        "SELECT user_id, kind, value FROM user_scope WHERE kind IN ('company', 'region', 'location')");
      const byUser = new Map<number, Array<{ kind: string; value: string }>>();
      for (const r of rows) {
        const id = Number(r.user_id);
        byUser.set(id, [...(byUser.get(id) ?? []), r]);
      }
      /* Somebody with no limit sees everything, so is never inside a limited reach. */
      const out = new Set<number>();
      for (const [id, theirs] of byUser) {
        const locs = locationsReached(theirs, all);
        if (locs !== null && [...locs].every((l) => reach.has(l))) out.add(id);
      }
      return out;
    },

    async personInReach(req, userId) {
      const people = await u.peopleInReach(req);
      return people === null || people.has(userId);
    },

    /* ------------------------------------------------------- redaction */
    redact<T>(req: Req, out: T): T {
      if (req.user.permissions.includes("cost.view")) return out;
      return strip(out) as T;
    },

    /* -------------------------------------------------------- settings */
    settings() { return store.settings(); },
    async num(key, fallback) {
      const v = await store.setting(key, "");
      const n = Number(v);
      return v === "" || !Number.isFinite(n) ? fallback : n;
    },
    async flag(key, fallback) {
      const v = await store.setting(key, "");
      if (v === "") return fallback;
      return v === "1" || v === "true" || v === "on";
    },

    /* ------------------------------------------------------------ misc */
    count,
    link(kind, ref, label) { return { kind, ref, label, href: linkHref(kind, ref) }; },

    int(v, fallback = null) {
      if (v === undefined || v === null || v === "") return fallback;
      const n = Number(v);
      return Number.isFinite(n) ? Math.trunc(n) : fallback;
    },
    str(v, fallback = null) {
      if (v === undefined || v === null) return fallback;
      const s = String(v).trim();
      return s === "" ? fallback : s;
    },
    page(q) {
      const limit = Math.min(500, Math.max(1, Number(q.limit) || 50));
      const offset = Math.max(0, Number(q.offset) || 0);
      return { limit, offset };
    },
    hash(s) { return createHash("sha256").update(s).digest("hex"); },

    /* ------------------------------------------------------------ as of */
    async asOf(req, ...feeds) {
      const needsScope = feeds.some((f) => AS_OF_FEEDS[f].col !== null);
      const scope = needsScope ? await u.locationScope(req) : null;

      let oldest: string | null = null;
      for (const name of feeds) {
        const feed = AS_OF_FEEDS[name];
        const scoped = feed.col !== null && scope !== null;
        const row = await store.one<{ d: string | number | null }>(
          feed.sql + (scoped ? scope.clause(feed.col as string) : ""),
          scoped ? scope.params : [],
        );
        const raw = row?.d ?? null;
        if (raw === null) continue;
        /* The company's day, not UTC's — a plan that finished at 1am Dubai
           time is today's plan, and toISOString() would date it yesterday. */
        const date = feed.epoch ? today(new Date(Number(raw))) : String(raw).slice(0, 10);
        /* The oldest wins. A counter sheet filed this morning must not be
           allowed to vouch for sales figures that stop in October. */
        if (oldest === null || date < oldest) oldest = date;
      }
      return oldest;
    },

    /* "Recent demand" was always the last n calendar months. With figures that
       stop earlier (a ledger to June, a feed gone quiet) that window is empty,
       and every cover, dead-stock and transfer verdict had no demand behind
       it. The window ends where the data does. A rate over it divides by
       demandSpan's divisor, not by n: the last month may be only part run. */
    async demandMonths(n) {
      const cur = today().slice(0, 7);
      const row = await store.one<{ m: string | null }>("SELECT MAX(month) AS m FROM fact_month WHERE units > 0");
      const end = row?.m && row.m < cur ? row.m : cur;
      const [y, mo] = end.split("-").map(Number);
      const out: string[] = [];
      for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(y, mo - 1 - i, 1)).toISOString().slice(0, 7));
      return out;
    },

    /* Two days of January counted as a whole month made demand look as if it
       had collapsed. The last month counts for the share of it the data
       covers, which keeps this month's sales in the window.
       ponytail: calendar days, and an older month ending within 3 days of its
       last counts as whole (weekend, holiday); use trading days if that bites. */
    async demandSpan(n) {
      const months = await u.demandMonths(n);
      const end = months[months.length - 1];
      const now = today();
      const running = end === now.slice(0, 7);
      const [y, mo] = end.split("-").map(Number);
      const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      const row = await store.one<{ d: string | null }>(
        "SELECT MAX(date) AS d FROM movements WHERE month = ? AND date <= ?", [end, now]);
      const last = row?.d ? Number(String(row.d).slice(8, 10)) : running ? Number(now.slice(8, 10)) : days;
      const covered = !running && last >= days - 3 ? 1 : last / days;
      return { months, divisor: n - 1 + covered, partial: covered < 1 ? end : null };
    },

    monthsBack(n) {
      /* From the business's own today (Dubai), not the UTC clock: from 00:00
         to 04:00 on the 1st they are different months. */
      const out: string[] = [];
      const [y, mo] = today().split("-").map(Number);
      for (let i = n - 1; i >= 0; i--) {
        const m = new Date(Date.UTC(y, mo - 1 - i, 1));
        out.push(m.toISOString().slice(0, 7));
      }
      return out;
    },
    monthOf(iso) { return iso.slice(0, 7); },
    addDays(iso, days) {
      const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    },
    daysBetween(a, b) {
      const da = new Date(`${a.slice(0, 10)}T00:00:00Z`).getTime();
      const db = new Date(`${b.slice(0, 10)}T00:00:00Z`).getTime();
      return Math.round((db - da) / 86_400_000);
    },
  };

  return u;
}

/** Deep strip. Arrays and nested objects included — a page never sees a cost. */
function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (value && typeof value === "object" && !(value instanceof Date) && !ArrayBuffer.isView(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (COST_FIELDS.has(k)) continue;
      out[k] = strip(v);
    }
    return out;
  }
  return value;
}

export { strip as stripCostFields };
