/** The engine's own types. Nothing here imports from app/, components/ or lib/sx. */
import type { Store } from "./db.ts";

export interface SessionUser {
  id: number;
  name: string;
  /** Optional: most staff have none. Never shown as "null". */
  email: string | null;
  /** What they sign in with. null only for a sign-in made before usernames
   *  existed, until the next start gives it one. */
  username: string | null;
  /** E.164, like +971501234567. Sign-in codes will be sent here. */
  phone: string | null;
  /** An administrator gave them a temporary password: they choose their own
   *  before they can do anything else. */
  mustChangePassword: boolean;
  role: string;
  roleLabel: string;
  permissions: string[];
  /* null on any axis means "no limit on that axis". A company limit is the
     broad one: it reaches every location and every figure underneath. */
  scope: {
    companies: string[] | null;
    regions: string[] | null;
    locations: string[] | null;
    customers: string[] | null;
  };
  /** "<role> via <app>" when an external assistant is acting as this person. */
  via: string | null;
}

export interface Req {
  method: string;
  /** The exact route path, with no leading slash: "stock/search". */
  path: string;
  query: Record<string, string>;
  body: unknown;
  user: SessionUser;
  headers: Record<string, string>;
}

export interface Res {
  status: number;
  headers: Record<string, string>;
}

export type Handler = (req: Req, res: Res, q: Record<string, string>) => Promise<unknown> | unknown;

export interface ModuleDef {
  routes: Record<string, Handler>;
  /** Audit prefix for writes in this module. */
  action?: string;
  /** Routes that honour an idempotency key. */
  idem?: string[];
  jobs?: Array<{ every: string; key: string; label: string; run: () => Promise<void> | void }>;
  /** What OTHER modules may call, and the constants they may read.
   *  Resolved lazily at call time, never at import (§16.4). */
  api?: Record<string, unknown>;
}

export interface Ctx {
  store: StoreApi;
  u: Util;
  bad: (msg: string, status?: number) => never;
  todayIso: (at?: Date) => string;
  markDirty: () => void;
  runPlan: () => Promise<void>;
  getPlan: () => Promise<{ runId: number | null; at: number | null; lines: number | null }>;
  /** Another module's `api`, resolved at call time so there is no import cycle. */
  mod: Record<string, Record<string, unknown>>;
  CFG: Readonly<Record<string, string>>;
}

export interface StoreApi extends Store {
  setting<T = string>(key: string, fallback?: T): Promise<T>;
  setSetting(key: string, value: string | number | boolean | null, by?: { id: number; name: string }): Promise<void>;
  settings(): Promise<Record<string, string>>;
  /** Drop the settings cache. Called once at the start of every request, so
   *  the cache lasts one request rather than the life of the process. */
  invalidateSettings(): void;
  partByNo(partNo: string): Promise<Record<string, unknown> | undefined>;
  customerByCode(code: string): Promise<Record<string, unknown> | undefined>;
  locationByCode(code: string): Promise<Record<string, unknown> | undefined>;
}

/** The feeds a figure can be read from, each named by the table it comes out
 *  of. `plan` is the reorder plan's last run; the rest are dated rows. */
export type AsOfFeed =
  | "stock_lines" | "movements" | "fact_month" | "lost_sales" | "shipments" | "plan";

export interface LocationScope {
  /** null means "everything". */
  codes: string[] | null;
  /** "" when unscoped, else " AND <col> IN (?,?,?)". */
  clause(col: string): string;
  params: string[];
}

export interface Util {
  /** "1 line", "4 lines" — the engine writes sentences people read, and
   *  "1 lines have no cost on record" makes a reader doubt the number. */
  count(n: number, one: string, many?: string): string;
  need(req: Req, perm: string): void;
  needAny(req: Req, perms: string[]): void;
  can(req: Req, perm: string): boolean;

  scopeOf(req: Req): SessionUser["scope"];
  /** The companies this person may see, or null for all of them. */
  companyScope(req: Req): Promise<string[] | null>;
  /** The companies this person sees every shop of; null means all. For figures kept for a company as a whole. */
  wholeCompanies(req: Req): Promise<string[] | null>;
  locationScope(req: Req): Promise<LocationScope>;
  customerScope(req: Req): Promise<LocationScope>;
  regionScope(req: Req): LocationScope;
  customerVisible(req: Req, code: string | null | undefined): Promise<boolean>;
  depotVisible(req: Req, code: string | null | undefined): Promise<boolean>;
  /** The sign-ins whose own reach sits inside this person's; null when they see everyone. */
  peopleInReach(req: Req): Promise<Set<number> | null>;
  personInReach(req: Req, userId: number): Promise<boolean>;

  /** Strips cost, margin, stockValue, provision for anyone without cost.view. */
  redact<T>(req: Req, out: T): T;

  settings(): Promise<Record<string, string>>;
  num(key: string, fallback: number): Promise<number>;
  flag(key: string, fallback: boolean): Promise<boolean>;

  link(kind: string, ref: string, label: string): { kind: string; ref: string; label: string; href: string };

  int(v: unknown, fallback?: number | null): number | null;
  str(v: unknown, fallback?: string | null): string | null;
  page(q: Record<string, string>): { limit: number; offset: number };
  hash(s: string): string;

  /** The real date the named feeds run to, inside this reader's scope — the
   *  date a figure read from them is actually true as of. Where more than one
   *  is named the OLDEST wins, because a panel is only as true as its stalest
   *  feed. null when none of them has sent anything this reader can see. */
  asOf(req: Req, ...feeds: [AsOfFeed, ...AsOfFeed[]]): Promise<string | null>;

  monthsBack(n: number): string[];
  /** The last n months of demand: ending this month, or at the latest month any sale is held for when the data stops earlier. */
  demandMonths(n: number): Promise<string[]>;
  /** The same window, with what to divide its total by for a monthly rate, and its last month if that is only part run. */
  demandSpan(n: number): Promise<{ months: string[]; divisor: number; partial: string | null }>;
  monthOf(iso: string): string;
  addDays(iso: string, days: number): string;
  daysBetween(a: string, b: string): number;
}

export class HttpError extends Error {
  status: number;
  /** Set when the refusal is "this needs a permission", so the gateway can
   *  tell a signed-out reader to sign in, rather than turning every 403 —
   *  a wrong setup token, a wrong password — into a sign-in prompt. */
  needsPermission: boolean;
  constructor(message: string, status = 400, needsPermission = false) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.needsPermission = needsPermission;
  }
}
