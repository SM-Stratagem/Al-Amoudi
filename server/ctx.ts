/**
 * The engine's context. §16.4 — modules are handed this and return JSON;
 * they never import from app/, components/ or lib/sx, and must run from a
 * plain Node script with Next.js absent.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { migrate, openStore, resetStoreCache, type Param, type Store } from "./db.ts";
import { makeUtil, bad } from "./util.ts";
import { SETTING_DEFAULTS } from "./settings-defaults.ts";
import type { Ctx, ModuleDef, StoreApi } from "./types.ts";

const here = dirname(fileURLToPath(import.meta.url));

let ctxPromise: Promise<Ctx> | null = null;

/* The company's today, not UTC's.
 *
 * toISOString() is UTC, and Al Amoudi trades in the UAE at UTC+4, so between
 * midnight and 4am local the app believed it was still yesterday: "as of"
 * dates, the Today panels, a lost sale logged at 1am, the plan's run date.
 * en-CA formats as YYYY-MM-DD, which is the shape the rest of the code
 * expects. PF_TIMEZONE overrides it for a company somewhere else. */
export const TIMEZONE = process.env.PF_TIMEZONE ?? "Asia/Dubai";

export function todayIso(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(at);
}

async function buildStoreApi(store: Store): Promise<StoreApi> {
  let cache: Record<string, string> | null = null;

  const api: StoreApi = {
    ...store,
    tx: store.tx.bind(store),
    close: store.close.bind(store),

    /* Settings are read many times while answering one request — by every
       u.need(), every scope, every threshold — so they are cached. The cache
       is dropped at the start of each request (see gateway.handle), NOT left
       to live as long as the process: on a serverless host there are many
       processes, and a save made by one of them must be visible to the rest
       on the very next request. A process-long cache meant a saved setting
       read back as its old value from any instance that happened to be warm,
       which looks exactly like a save that did not save. */
    async settings() {
      if (cache) return cache;
      const rows = await store.query<{ key: string; value: string | null }>(
        "SELECT key, value FROM settings",
      );
      const out: Record<string, string> = { ...SETTING_DEFAULTS };
      for (const r of rows) if (r.value !== null) out[r.key] = r.value;
      cache = out;
      return out;
    },

    async setting<T = string>(key: string, fallback?: T): Promise<T> {
      const all = await api.settings();
      const v = all[key];
      if (v === undefined || v === null) return (fallback ?? ("" as unknown as T)) as T;
      return v as unknown as T;
    },

    async setSetting(key, value, by) {
      const all = await api.settings();
      const old = all[key] ?? null;
      const next = value === null ? null : String(value);
      const now = Date.now();
      await store.run(
        `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        [key, next, now, by?.id ?? null],
      );
      await store.run(
        `INSERT INTO setting_history (key, old_value, new_value, at, by_user, by_name) VALUES (?, ?, ?, ?, ?, ?)`,
        [key, old, next, now, by?.id ?? null, by?.name ?? null],
      );
      cache = null;
    },

    invalidateSettings() { cache = null; },

    async partByNo(partNo) {
      return store.one("SELECT * FROM parts WHERE part_no = ?", [partNo]);
    },
    async customerByCode(code) {
      return store.one("SELECT * FROM customers WHERE code = ?", [code]);
    },
    async locationByCode(code) {
      return store.one("SELECT * FROM locations WHERE code = ?", [code]);
    },
  };
  return api;
}

/* ---------------------------------------------------------- the plan worker */

let dirtyTimer: ReturnType<typeof setTimeout> | null = null;

export async function buildCtx(opts?: { url?: string; file?: string; fresh?: boolean }): Promise<Ctx> {
  const store = await openStore(opts);
  const schema = await readFile(join(here, "schema.sql"), "utf8");
  await migrate(store, schema);
  const api = await buildStoreApi(store);
  const u = makeUtil(api, todayIso);

  const ctx: Ctx = {
    store: api,
    u,
    bad,
    todayIso,
    markDirty() {
      /* §16.6 — re-plan 20 s after new data arrives; repeats coalesce. */
      if (dirtyTimer) clearTimeout(dirtyTimer);
      dirtyTimer = setTimeout(() => { void ctx.runPlan().catch(() => {}); }, 20_000);
      if (typeof dirtyTimer === "object" && "unref" in dirtyTimer) dirtyTimer.unref();
    },
    async runPlan() {
      const { runPlan } = await import("./plan.ts");
      await runPlan(ctx);
    },
    async getPlan() {
      const row = await api.one<{ id: number; finished_at: number | null; lines_written: number | null }>(
        "SELECT id, finished_at, lines_written FROM plan_runs ORDER BY id DESC LIMIT 1",
      );
      return { runId: row?.id ?? null, at: row?.finished_at ?? null, lines: row?.lines_written ?? null };
    },
    mod: new Proxy({}, {
      get(_t, name: string) {
        return new Proxy({}, {
          get(_t2, fn: string) {
            /* resolved at CALL time, never at load time — no import cycles */
            return async (...args: unknown[]) => {
              const mods = await loadModules(ctx);
              const m = mods[name];
              const target = m?.api?.[fn];
              if (typeof target !== "function") bad(`No such engine call: ${name}.${fn}`, 500);
              return (target as (...a: unknown[]) => unknown)(...args);
            };
          },
        });
      },
    }) as Ctx["mod"],
    CFG: Object.freeze({ ...SETTING_DEFAULTS }),
  };

  /* The structure every database needs: companies, stores, roles, connector
     and job rows (server/structure.ts). Normally the deploy's build has done
     it and this is one read. Never business data: nothing loads by itself.
     A failure here is logged, not fatal: the app still answers, and the
     next start tries again because the fingerprint was not written. */
  if (!opts?.fresh) {
    const { ensureStructure } = await import("./structure.ts");
    await ensureStructure(store).catch((e) => {
      console.error(`[engine] could not prepare the structure: ${(e as Error).message}`);
    });
  }

  return ctx;
}

/* A failed boot is remembered only long enough to stop a stampede: while
   the database is down, every request would otherwise start its own cold
   start (open, migrate) and wait out its own timeout. Within the back-off
   window the request fails at once with the same answer; after it, the
   next request tries again. The window doubles while failures continue and
   tops out at fifteen seconds, so recovery is noticed within that. */
let lastFailure: { at: number; error: unknown; wait: number } | null = null;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 15_000;

export function getCtx(): Promise<Ctx> {
  if (ctxPromise) return ctxPromise;
  if (lastFailure && Date.now() - lastFailure.at < lastFailure.wait) {
    return Promise.reject(lastFailure.error);
  }
  const p = buildCtx().then(
    (ctx) => { lastFailure = null; return ctx; },
    (e) => {
      /* Never keep a rejected promise: that is what used to break an
         instance for good after one bad cold start. */
      if (ctxPromise === p) ctxPromise = null;
      moduleCache = null;
      resetStoreCache({ close: true });
      const wait = lastFailure ? Math.min(BACKOFF_MAX_MS, lastFailure.wait * 2) : BACKOFF_MIN_MS;
      lastFailure = { at: Date.now(), error: e, wait };
      throw e;
    },
  );
  ctxPromise = p;
  return p;
}

export function resetCtx(): void { ctxPromise = null; moduleCache = null; lastFailure = null; }

/* ------------------------------------------------------------- registry */

let moduleCache: Record<string, ModuleDef> | null = null;

export async function loadModules(ctx: Ctx): Promise<Record<string, ModuleDef>> {
  if (moduleCache) return moduleCache;
  const { MODULES } = await import("./modules/index.ts");
  const out: Record<string, ModuleDef> = {};
  for (const [name, factory] of Object.entries(MODULES)) {
    out[name] = factory(ctx);
  }
  moduleCache = out;
  return out;
}

export type { Param };
