/**
 * §2 — the single data gateway. It dispatches to a module in server/modules/.
 * Swapping this dispatch table for an HTTP proxy to a real engine is the one
 * file that has to change for §16.2 option B.
 */
import { getCtx, loadModules } from "./ctx.ts";
import { audit, withIdempotency } from "./audit.ts";
import { HttpError, type Handler, type Req, type Res, type SessionUser } from "./types.ts";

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

export async function handle(opts: {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  user: SessionUser;
  headers: Record<string, string>;
}): Promise<GatewayResult> {
  const ctx = await getCtx();
  /* One request, one settings read. Anything saved by another instance is
     visible here immediately, which is what makes a save look like a save. */
  ctx.store.invalidateSettings();
  const modules = await loadModules(ctx);
  const path = opts.path.replace(/^\/+|\/+$/g, "");
  const method = opts.method.toUpperCase();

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

  try {
    const run = async () => found.handler(req, res, opts.query);
    const body = isWrite && found.idem
      ? await withIdempotency(ctx, idemKey, found.routeKey, run)
      : await run();

    if (isWrite && found.action) {
      await audit(ctx, req, {
        action: `${found.action}.${path.split("/").slice(1).join(".") || method.toLowerCase()}`,
        target: opts.query.id ?? opts.query.code ?? opts.query.ref ?? opts.query.partNo ?? null,
        detail: summariseBody(opts.body),
      });
    }

    /* cost redaction is the LAST thing that touches a response */
    return { status: res.status, body: ctx.u.redact(req, body), headers: res.headers };
  } catch (e) {
    if (e instanceof HttpError) {
      if (isWrite && found.action) {
        await audit(ctx, req, {
          action: `${found.action}.${path.split("/").slice(1).join(".") || method.toLowerCase()}`,
          target: opts.query.id ?? null,
          outcome: e.status === 403 ? "refused" : "failed",
          detail: { message: e.message },
        }).catch(() => {});
      }
      return { status: e.status, body: { error: e.message }, headers: {} };
    }
    const message = e instanceof Error ? e.message : "unknown";
    await ctx.store.run(
      "INSERT INTO errors (at, route, message, status) VALUES (?, ?, ?, ?)",
      [Date.now(), `${method} ${path}`, message, 500],
    ).catch(() => {});
    if (process.env.NODE_ENV !== "production") console.error(`[engine] ${method} ${path}:`, e);
    return { status: 500, body: { error: "Something went wrong at our end. Try again." }, headers: {} };
  }
}

function summariseBody(body: unknown): unknown {
  if (!body || typeof body !== "object") return body ?? null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (/pass|secret|token|key/i.test(k)) continue;      // never log a secret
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
