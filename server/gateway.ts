/**
 * §2 — the single data gateway. It dispatches to a module in server/modules/.
 * Swapping this dispatch table for an HTTP proxy to a real engine is the one
 * file that has to change for §16.2 option B.
 */
import { getCtx, loadModules } from "./ctx.ts";
import { audit, withIdempotency } from "./audit.ts";
import { applyHrSettings } from "./people.ts";
import { isDbUnavailable } from "./db.ts";
import { logError } from "./errorlog.ts";
import { FEATURES, featuresOff, offMessage, routeOff } from "../lib/domain/features.ts";
import { DEFAULT_MAINTENANCE_MESSAGE, readMaintenance } from "./maintenance-state.ts";
import { HttpError, type Ctx, type Handler, type ModuleDef, type Req, type Res, type SessionUser } from "./types.ts";

export interface GatewayResult {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

/** Routes are exact: "METHOD path". No path parameters — use ?id=, ?code=. */
function findRoute(
  modules: Record<string, ReturnType<typeof Object>>,
  method: string,
  path: string,
): { handler: Handler; moduleName: string; routeKey: string; action?: string; idem: boolean } | null {
  for (const [moduleName, mod] of Object.entries(modules as Record<string, {
    routes: Record<string, Handler>; action?: string; idem?: string[];
  }>)) {
    const key = `${method} ${path}`;
    if (mod.routes[key]) {
      return {
        handler: mod.routes[key],
        moduleName,
        routeKey: key,
        action: mod.action,
        idem: (mod.idem ?? []).includes(key),
      };
    }
  }
  return null;
}

/* Writes that stay open while the site is in maintenance: signing in and
   out (an administrator has to be able to get in to switch it off), and
   your own password. Everything else that changes data waits. */
const OPEN_IN_MAINTENANCE = new Set(["account"]);
/* First-run setup (stream A's lifecycle/setup) must work with no session and
   in maintenance mode: it is how a fresh deployment gets its first account. */
const OPEN_ROUTES_IN_MAINTENANCE = new Set(["lifecycle/setup"]);

/* Somebody signed in with a temporary password an administrator typed may
   only choose their own, sign out, and read who they are, until they have.
   The pages send them to /change-password; this is the half that holds for
   anything else that asks. */
const OPEN_BEFORE_PASSWORD_CHANGE = new Set(["me", "branding"]);
export const MUST_CHANGE_PASSWORD_MESSAGE = "Choose your own password before you carry on.";

export const DB_DOWN_MESSAGE = "The database is not answering. Try again in a minute.";

function dbDown(): GatewayResult {
  return {
    status: 503,
    body: { error: DB_DOWN_MESSAGE, code: "db_unavailable" },
    headers: { "retry-after": "30" },
  };
}

export async function handle(opts: {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  user: SessionUser;
  headers: Record<string, string>;
}): Promise<GatewayResult> {
  const path = opts.path.replace(/^\/+|\/+$/g, "");
  const method = opts.method.toUpperCase();
  const requestId = opts.headers["x-request-id"] ?? null;

  let ctx: Ctx;
  let modules: Record<string, ModuleDef>;
  try {
    ctx = await getCtx();
    /* One request, one settings read. Anything saved by another instance is
       visible here immediately, which is what makes a save look like a save. */
    ctx.store.invalidateSettings();
    modules = await loadModules(ctx);
    /* the company's own HR lists (leave kinds, papers, reminder days) */
    applyHrSettings(await ctx.store.settings());
  } catch (e) {
    await logError({
      route: `${method} ${path}`, message: e instanceof Error ? e.message : String(e),
      status: isDbUnavailable(e) ? 503 : 500, userId: opts.user.id || null, requestId,
      stack: e instanceof Error ? e.stack ?? null : null,
    }, null);
    if (isDbUnavailable(e)) return dbDown();
    return failure(requestId);
  }

  const found = findRoute(modules, method, path);
  if (!found) {
    return { status: 404, body: { error: "We could not find that." }, headers: {} };
  }

  const req: Req = {
    method, path, query: opts.query, body: opts.body,
    user: opts.user, headers: opts.headers,
  };
  const res: Res = { status: 200, headers: {} };

  const isWrite = method !== "GET";
  const idemKey = opts.headers["idempotency-key"] ?? null;
  const actionName = `${found.action}.${path.split("/").slice(1).join(".") || method.toLowerCase()}`;

  if (opts.user.mustChangePassword && !opts.user.via
      && found.moduleName !== "account" && !OPEN_BEFORE_PASSWORD_CHANGE.has(path)) {
    return { status: 403, body: { error: MUST_CHANGE_PASSWORD_MESSAGE, code: "change-password" }, headers: {} };
  }

  try {
    /* A feature switched off in /admin → Features. Checked here, so it holds
       for a page already open, an old link, a phone and an outside agent
       alike. An agent's key stops with the agents switch, except on
       ingest/*, which is how Wisdom's reader sends the figures. */
    const off = featuresOff(await ctx.store.settings());
    const stopped = routeOff(path, off)
      ?? (opts.user.via && off.includes("agents") && !path.startsWith("ingest/") ? FEATURES.find((f) => f.key === "agents")! : null);
    if (stopped) return { status: 403, body: { error: offMessage(stopped), code: "feature-off" }, headers: {} };

    /* Maintenance: reads carry on (the console and anyone still on a page
       need them), writes from anyone but the platform's administrators wait.
       The dashboard layout sends people to /maintenance as well; this is
       the half that holds for a page already open. */
    if (isWrite && !OPEN_IN_MAINTENANCE.has(found.moduleName) && !OPEN_ROUTES_IN_MAINTENANCE.has(path) && !opts.user.permissions.includes("platform.admin")) {
      const m = readMaintenance(await ctx.store.settings());
      if (m.on) {
        return {
          status: 503,
          body: { error: m.message || DEFAULT_MAINTENANCE_MESSAGE, code: "maintenance" },
          headers: { "retry-after": "120" },
        };
      }
    }

    const run = async () => found.handler(req, res, opts.query);
    const body = isWrite && found.idem
      ? await withIdempotency(ctx, idemKey, found.routeKey, run, opts.user.id)
      : await run();

    if (isWrite && found.action) {
      /* The write has already committed. An audit row that cannot be
         written is logged loudly, but it must not turn a saved change into
         "Something went wrong": the person would try again and do it twice. */
      await audit(ctx, req, {
        action: actionName,
        target: subjectOf(opts.query, opts.body, found.moduleName),
        detail: summariseBody(opts.body, found.moduleName),
      }).catch((e) => logError({
        route: found.routeKey, message: `audit write failed after a committed change: ${e instanceof Error ? e.message : e}`,
        userId: opts.user.id || null, requestId, stack: e instanceof Error ? e.stack ?? null : null,
      }, null));
    }

    /* cost redaction is the LAST thing that touches a response */
    return { status: res.status, body: ctx.u.redact(req, body), headers: res.headers };
  } catch (e) {
    if (e instanceof HttpError) {
      if (isWrite && found.action) {
        await audit(ctx, req, {
          action: actionName,
          target: subjectOf(opts.query, opts.body, found.moduleName),
          outcome: e.status === 403 ? "refused" : "failed",
          detail: { message: e.message },
        }).catch(() => {});
      }
      /* Nobody is signed in (the session ran out, or was never there) and
         the route wanted somebody: that is "sign in", not "no access". The
         code lets the browser send them to the sign-in page once, and back
         here afterwards. */
      if (e.status === 403 && e.needsPermission && opts.user.id === 0) {
        return { status: 401, body: { error: "Your session has ended. Sign in again to carry on.", code: "signin" }, headers: {} };
      }
      return { status: e.status, body: { error: e.message }, headers: {} };
    }
    const message = e instanceof Error ? e.message : "unknown";
    const unavailable = isDbUnavailable(e);
    await logError({
      route: `${method} ${path}`, message, status: unavailable ? 503 : 500,
      userId: opts.user.id || null, requestId,
      stack: e instanceof Error ? e.stack ?? null : null,
    }, unavailable ? null : ctx.store);
    if (unavailable) return dbDown();
    return failure(requestId);
  }
}

function failure(requestId: string | null): GatewayResult {
  return {
    status: 500,
    body: {
      error: requestId
        ? `Something went wrong at our end. Try again. If it keeps happening, quote reference ${requestId}.`
        : "Something went wrong at our end. Try again.",
      requestId,
    },
    headers: {},
  };
}

/* The names this product gives a write's subject, taken from the handlers that
   read them: partNo on a part, ref on a shipment or transfer, employeeCode on
   an attendance mark, key on a setting or a quality check, id on a task. Most
   specific first, so a line carrying both a part and a branch is filed under
   the part. The list is an allowlist, which is what keeps a password, a token
   or an API key out of the column: a name that is not on it is never read. */
const SUBJECT_KEYS = [
  "partNo", "part_no", "ref", "employeeCode", "supplierCode", "customerCode",
  "locationCode", "companyCode", "code", "username", "email", "key", "id",
] as const;

/* account/* is the one place where those names do not name anybody. Its `code`
   is a one-time two-step code and its `id` is the start of a session token,
   and neither belongs in a column every manager can read. Sign-in already
   records its own subject — auditAnon writes the email — so nothing is lost. */
const PRIVATE_BODIES = new Set(["account"]);

function firstSubject(source: Record<string, unknown>): string | null {
  for (const k of SUBJECT_KEYS) {
    const v = source[k];
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 120);
  }
  return null;
}

/** What the write was done TO. Most of this product's writes name their
 *  subject in the body — PUT parts/one carries partNo, PUT transfers carries
 *  ref — so reading the query alone left the column null for all of them and
 *  made filtering the log by it a search that matched nothing. A body with no
 *  identifying name still records null: a target of "{}" is worse than none. */
function subjectOf(
  query: Record<string, string>,
  body: unknown,
  moduleName: string,
): string | null {
  const fromQuery = firstSubject(query);
  if (fromQuery) return fromQuery;
  if (PRIVATE_BODIES.has(moduleName)) return null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  return firstSubject(body as Record<string, unknown>);
}

/* account/* keeps its credentials under names that no secret-sounding word
   catches: on a password change `current` and `next` ARE the old and the new
   password, `code` is a one-time two-step code, and `id` is the head of a
   session token. Everyone with audit.view reads this log, so on those routes
   the four are dropped from the detail as well as from the target. What is
   left is what a manager actually needs — whose account it was, which device,
   and whether two-step went on or off. */
const PRIVATE_FIELDS = /^(code|current|next|id)$/i;

/* A person's email is theirs: the log says that they sent one, never to whom or what. */
const MAIL_FIELDS = /^(to|cc|subject|text)$/i;

/* Why somebody was warned, was ill or was refused is between them and HR;
   the log is read by people with no HR access at all. */
const HR_MODULES = new Set(["hr", "hrfile", "people"]);
const HR_FIELDS = /^(reason|expected|note|why|purpose)$/i;

/* Salaries are a running cost: the log says whose, which and when, never how much. */
const COST_FIELDS = /^(budget|spent|note)$/i;

function summariseBody(body: unknown, moduleName: string): unknown {
  if (!body || typeof body !== "object") return body ?? null;
  const isPrivate = PRIVATE_BODIES.has(moduleName);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (/pass|secret|token|key/i.test(k)) continue;      // never log a secret
    if (isPrivate && PRIVATE_FIELDS.test(k)) continue;   // nor one under another name
    if (moduleName === "mail" && MAIL_FIELDS.test(k)) continue;
    if (HR_MODULES.has(moduleName) && HR_FIELDS.test(k)) continue;
    if (moduleName === "budgets" && COST_FIELDS.test(k)) continue;
    if (v instanceof Uint8Array) { out[k] = `${v.byteLength} bytes`; continue; }  // a file, not a field
    out[k] = typeof v === "string" && v.length > 120 ? `${v.slice(0, 120)}...` : v;
  }
  return out;
}

/** Every route the engine serves, for the guard test and System status. */
export async function allRoutes(): Promise<Array<{ module: string; route: string; action?: string }>> {
  const ctx = await getCtx();
  const modules = await loadModules(ctx);
  const out: Array<{ module: string; route: string; action?: string }> = [];
  for (const [name, mod] of Object.entries(modules)) {
    for (const route of Object.keys(mod.routes)) out.push({ module: name, route, action: mod.action });
  }
  return out;
}
