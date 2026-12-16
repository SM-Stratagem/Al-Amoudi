/**
 * §16.3 rule 1 — dependency-free beyond the driver, no ORM, no query builder,
 * no migration framework.
 *
 * The brief specifies node:sqlite. The deployment target is Vercel with Neon
 * Postgres, where a bundled SQLite file is read-only and a lambda's writes
 * vanish. Both are therefore supported behind ONE async interface, and every
 * module writes SQL in the portable subset below.
 *
 * Portable subset (enforced by convention, checked by the guard test):
 *   - placeholders are `?`, translated to $1..$n for Postgres
 *   - COALESCE, not IFNULL;  substr(d,1,7), not strftime
 *   - ON CONFLICT (col) DO UPDATE SET x = excluded.x  (both)
 *   - booleans are 0/1 integers;  dates are ISO text;  timestamps epoch ms
 *   - no two-argument round(), no group_concat/string_agg — aggregate in JS
 */

export type Row = Record<string, unknown>;
export type Param = string | number | null | boolean | Uint8Array;

export interface Querier {
  query<T = Row>(sql: string, params?: Param[]): Promise<T[]>;
  one<T = Row>(sql: string, params?: Param[]): Promise<T | undefined>;
  run(sql: string, params?: Param[]): Promise<{ changes: number; lastId: number | null }>;
  exec(sql: string): Promise<void>;
}

/**
 * The database cannot be reached: it refused, timed out, or the file could
 * not be opened. Distinct from a query that is wrong, because the answer to
 * the person is different: "try again in a minute", not "something broke".
 * The route turns it into a JSON 503 with Retry-After, never a crash page.
 */
export class DbUnavailableError extends Error {
  code = "db_unavailable" as const;
  constructor(message = "The database is not answering. Try again in a minute.", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DbUnavailableError";
  }
}

/* The shapes a dead or unreachable database takes in each driver. A wrong
   column or a broken constraint is NOT here: those are bugs, and a bug must
   reach the error log as a 500 rather than hide behind "try again later". */
const UNAVAILABLE = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|fetch failed|socket hang up|Connection terminated|connection timeout|timeout exceeded when trying to connect|terminating connection|too many connections|unable to open database file|database is locked|SQLITE_CANTOPEN|SQLITE_BUSY|EACCES|EPERM|statement timeout|canceling statement due to statement timeout|The operation was aborted|aborted due to timeout|Couldn't connect|Server closed the connection|WebSocket/i;

export function isDbUnavailable(e: unknown): boolean {
  if (e instanceof DbUnavailableError) return true;
  if (!e || typeof e !== "object") return false;
  const err = e as { name?: string; message?: string; code?: string; cause?: unknown };
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  if (UNAVAILABLE.test(String(err.code ?? "")) || UNAVAILABLE.test(String(err.message ?? ""))) return true;
  return err.cause ? isDbUnavailable(err.cause) : false;
}

/** Re-throw a connection-shaped failure as DbUnavailableError; anything else as itself. */
function classify(e: unknown): never {
  if (e instanceof DbUnavailableError) throw e;
  if (isDbUnavailable(e)) throw new DbUnavailableError(undefined, { cause: e });
  throw e;
}

/* How long one statement may run before the request gives up on it. Under
   Vercel's 60 s function limit with room to spare, so a stuck query comes
   back as our own JSON 503 rather than the platform's HTML 504. */
export const STATEMENT_TIMEOUT_MS = 25_000;
/* How long to wait for a connection at all. A database that has not
   answered in five seconds is not going to; say so while the person is
   still looking at the screen. */
export const CONNECT_TIMEOUT_MS = 5_000;

export interface Store extends Querier {
  dialect: "sqlite" | "postgres";
  tx<T>(fn: (t: Querier) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/* ------------------------------------------------------------- dialect   */

/** Question-mark placeholders to numbered ones, skipping quoted strings. */
export function toPg(sql: string): string {
  let out = "";
  let n = 0;
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) {
      out += c;
      if (c === quote) {
        if (sql[i + 1] === quote) { out += sql[++i]; continue; }
        quote = null;
      }
      continue;
    }
    if (c === "'" || c === '"') { quote = c; out += c; continue; }
    if (c === "?") { n += 1; out += "$" + n; continue; }
    out += c;
  }
  return out;
}

/** Schema markers, so one schema.sql serves both engines. */
export function renderSchema(sql: string, dialect: "sqlite" | "postgres"): string {
  const pk = dialect === "sqlite" ? "INTEGER PRIMARY KEY AUTOINCREMENT" : "BIGSERIAL PRIMARY KEY";
  const num = dialect === "sqlite" ? "REAL" : "DOUBLE PRECISION";
  const int = dialect === "sqlite" ? "INTEGER" : "BIGINT";
  return sql
    .replace(/\{\{PK\}\}/g, pk)
    .replace(/\{\{NUM\}\}/g, num)
    .replace(/\{\{INT\}\}/g, int);
}

/* -------------------------------------------------------------- sqlite   */

async function openSqlite(file: string): Promise<Store> {
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdirSync } = await import("node:fs");
  const { dirname } = await import("node:path");

  let db: InstanceType<typeof DatabaseSync>;
  try {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 5000");
  } catch (e) {
    /* A file we cannot create or open is, to the person using the app, the
       same thing as a database server that does not answer. */
    throw new DbUnavailableError(undefined, { cause: e });
  }

  const norm = (params?: Param[]) =>
    (params ?? []).map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p)) as never[];

  /* A locked or vanished file is the database being unavailable, not a bug. */
  const guard = <T>(fn: () => T): T => { try { return fn(); } catch (e) { return classify(e); } };
  /* One connection serves every request in this process, so a transaction
     is one at a time: a second request's BEGIN while the first is between
     BEGIN and COMMIT would nest into it (and its ROLLBACK would undo both).
     Transactions queue on a lock; a write outside any transaction waits for
     the open one to finish rather than land inside it. A tx called from
     inside a tx (the same async flow) joins the outer one. */
  const { AsyncLocalStorage } = await import("node:async_hooks");
  let tail: Promise<void> = Promise.resolve();
  const acquire = (): Promise<() => void> => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const before = tail;
    tail = before.then(() => held);
    return before.then(() => release);
  };
  const inTx = new AsyncLocalStorage<true>();
  const outside = async <T>(fn: () => T): Promise<T> => {
    if (inTx.getStore()) return fn();
    const release = await acquire();
    try { return fn(); } finally { release(); }
  };

  const runRaw = (sql: string, params?: Param[]) => {
    const r = guard(() => db.prepare(sql).run(...norm(params)));
    return {
      changes: Number(r.changes ?? 0),
      lastId: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid),
    };
  };
  const q: Querier = {
    async query<T>(sql: string, params?: Param[]) {
      return guard(() => db.prepare(sql).all(...norm(params)) as T[]);
    },
    async one<T>(sql: string, params?: Param[]) {
      return guard(() => db.prepare(sql).get(...norm(params)) as T | undefined);
    },
    async run(sql: string, params?: Param[]) { return outside(() => runRaw(sql, params)); },
    async exec(sql: string) { await outside(() => guard(() => db.exec(sql))); },
  };

  return {
    ...q,
    dialect: "sqlite",
    async tx<T>(fn: (t: Querier) => Promise<T>): Promise<T> {
      if (inTx.getStore()) return fn(q);
      const release = await acquire();
      try {
        return await inTx.run(true, async () => {
          db.exec("BEGIN");
          try { const out = await fn(q); db.exec("COMMIT"); return out; }
          catch (e) { try { db.exec("ROLLBACK"); } catch { /* already unwound */ } throw e; }
        });
      } finally { release(); }
    },
    async close() { db.close(); },
  };
}

/* ------------------------------------------------------------- postgres  */

interface PgResult { rows: unknown[]; rowCount: number | null }
interface PgClient { query(text: string, values: unknown[]): Promise<PgResult>; release(): void }
interface PgPool {
  query(text: string, values: unknown[]): Promise<PgResult>;
  connect(): Promise<PgClient>;
  end(): Promise<void>;
}

async function openPostgres(url: string): Promise<Store> {
  const mod = await import("@neondatabase/serverless");
  const { Pool, neonConfig, types } = mod as unknown as {
    Pool: new (c: {
      connectionString: string; max?: number; idleTimeoutMillis?: number; connectionTimeoutMillis?: number;
    }) => PgPool;
    neonConfig: {
      webSocketConstructor?: unknown; poolQueryViaFetch?: boolean;
      fetchFunction?: (url: string, init?: RequestInit) => Promise<Response>;
    };
    types: { setTypeParser(oid: number, fn: (v: string) => unknown): void };
  };

  /* BIGINT (oid 20) and NUMERIC (oid 1700) arrive as STRINGS, because either
     can hold more than a JS number carries exactly. SQLite hands back
     numbers. That difference is not cosmetic: every {{INT}} column here is a
     count, a day or a pack size, and `leadDays + coverDays` on strings gives
     "1430" rather than 44 — a plan that silently orders a hundred thousand
     of something. Both backends must hand the same JS types to the same
     code, so parse them as numbers. Nothing here comes near 2^53; a row
     count that did would be a different problem. */
  types.setTypeParser(20, Number);
  types.setTypeParser(1700, Number);
  /* Node 22+ ships a global WebSocket, so no new dependency is needed. */
  const g = globalThis as { WebSocket?: unknown };
  if (!neonConfig.webSocketConstructor && typeof g.WebSocket !== "undefined") {
    neonConfig.webSocketConstructor = g.WebSocket;
  }
  /* On Vercel an invocation is short-lived and usually makes a handful of
     queries, so a fetch per query beats paying for a WebSocket handshake.
     Anywhere else — the seeder, scripts, the tests — one run makes hundreds
     of thousands of queries, and a connection per query exhausts the local
     ephemeral ports: the seed died at 217,455 movements with EADDRNOTAVAIL.
     Those use the pooled socket instead. */
  neonConfig.poolQueryViaFetch = Boolean(process.env.VERCEL);
  /* Local testing against a plain Postgres: the driver only speaks
     WebSocket, so a small bridge forwards it (see the parity test in
     server/guard.test.ts). Never set on a deployment. */
  const bridge = process.env.PF_PG_WS_PROXY;
  if (bridge && !process.env.VERCEL) {
    const c = neonConfig as unknown as {
      wsProxy?: (host: string, port: number | string) => string;
      useSecureWebSocket?: boolean; pipelineTLS?: boolean; pipelineConnect?: false | "password";
    };
    c.wsProxy = () => bridge;
    c.useSecureWebSocket = false;
    c.pipelineTLS = false;
    c.pipelineConnect = false;
  }
  /* The fetch path has no timeout of its own: a query to a Neon endpoint
     that is waking up, or not there, waited until Vercel killed the whole
     function and the person got the platform's HTML 504 page. A fetch that
     gives up after the statement timeout comes back to us as an error we
     can answer in JSON. (statement_timeout cannot go in the pool options
     instead: the driver quietly stops using fetch when it sees it.) */
  neonConfig.fetchFunction = (url: string, init?: RequestInit) => {
    const limit = AbortSignal.timeout(STATEMENT_TIMEOUT_MS);
    const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
    return fetch(url, { ...init, signal });
  };

  /* A serverless instance answers one request at a time, but the driver's
     default pool holds up to ten sockets and never gives them back. Multiply
     that by however many instances Vercel has warm and Neon's pooler starts
     queueing: the role harness saw one request in ~800 hang past 60s, a
     different route each run, while every one of them answered in under a
     second on its own. Two is enough for a request that opens a transaction
     while a query is in flight. */
  const pool = new Pool({
    connectionString: url, max: 2, idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });

  /* Every statement is raced against the timeout in JS as well. The fetch
     path aborts on its own; a WebSocket query has nothing that would, and a
     transaction's SET LOCAL below only bounds the server's half of it. */
  const timed = <T>(p: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new DbUnavailableError("The database took too long to answer. Try again in a minute.")),
        STATEMENT_TIMEOUT_MS + 2_000,
      );
    });
    return Promise.race([p, limit]).finally(() => clearTimeout(timer));
  };

  const wrap = (raw: (text: string, values: unknown[]) => Promise<PgResult>): Querier => {
    const exec = (text: string, values: unknown[]) => timed(raw(text, values)).catch(classify);
    return {
      async query<T>(sql: string, params?: Param[]) {
        const r = await exec(toPg(sql), params ?? []);
        return r.rows as T[];
      },
      async one<T>(sql: string, params?: Param[]) {
        const r = await exec(toPg(sql), params ?? []);
        return r.rows[0] as T | undefined;
      },
      async run(sql: string, params?: Param[]) {
        const r = await exec(toPg(sql), params ?? []);
        const first = r.rows[0] as Record<string, unknown> | undefined;
        const id = first && "id" in first ? Number(first.id) : null;
        return { changes: r.rowCount ?? 0, lastId: id };
      },
      async exec(sql: string) { await exec(sql, []); },
    };
  };

  const base = wrap((t, v) => pool.query(t, v));

  return {
    ...base,
    dialect: "postgres",
    async tx<T>(fn: (t: Querier) => Promise<T>): Promise<T> {
      const client = await timed(pool.connect()).catch(classify);
      const t = wrap((text, values) => client.query(text, values));
      try {
        await t.exec("BEGIN");
        /* Bounded on the server too, so a stuck transaction lets go of its
           locks instead of holding them until the connection dies. */
        await t.exec(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
        const out = await fn(t);
        await t.exec("COMMIT");
        return out;
      } catch (e) {
        try { await client.query("ROLLBACK", []); } catch { /* connection already gone */ }
        throw e;
      } finally {
        client.release();
      }
    },
    async close() { await pool.end(); },
  };
}

/* ------------------------------------------------------------- the open  */

export const DB_FILE = process.env.PF_DB_FILE ?? ".local/demo/company.db";

let cached: Promise<Store> | null = null;

/** One SQLite file per company (§16.3 rule 2), or the company's Neon database.
 *
 *  The open is cached for the life of the process, but a FAILED open is not:
 *  caching the rejected promise meant one Neon blip at a cold start broke
 *  every later request on that instance until Vercel recycled it, which on
 *  a long-lived instance is hours. A failure clears the cache, so the next
 *  request tries again. */
export function openStore(opts?: { url?: string; file?: string; fresh?: boolean }): Promise<Store> {
  if (!opts?.fresh && cached) return cached;
  const url = opts?.url ?? process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  const p = url ? openPostgres(url) : openSqlite(opts?.file ?? DB_FILE);
  if (!opts?.fresh) {
    cached = p;
    p.catch(() => { if (cached === p) cached = null; });
  }
  return p;
}

export function resetStoreCache(opts?: { close?: boolean }): void {
  const old = cached;
  cached = null;
  /* After a failed boot, let go of a half-working pool's sockets rather
     than leak one pool per retry. */
  if (old && opts?.close) void old.then((s) => s.close()).catch(() => {});
}

/* ---------------------------------------------------------- the migrate  */

export async function migrate(store: Store, schemaSql: string): Promise<void> {
  const rendered = renderSchema(schemaSql, store.dialect);
  for (const stmt of splitStatements(rendered)) {
    try {
      await store.exec(stmt);
    } catch (e) {
      /* This file is re-run on every boot, and CREATE ... IF NOT EXISTS
         carries the rest of it. ADD COLUMN is the one statement both engines
         accept without that guard, so a column that is already there means
         the migration has already run, not that anything is wrong. Every
         other failure still throws. */
      const isAddColumn = /^ALTER\s+TABLE\b[\s\S]*\bADD\s+COLUMN\b/i.test(stmt);
      const alreadyThere = /duplicate column|already exists/i.test(String((e as Error)?.message ?? ""));
      if (!isAddColumn || !alreadyThere) throw e;
    }
  }
  /* The one change SQL alone cannot make on both engines: users.email
     becomes optional, and every sign-in gets a username (server/identity.ts).
     Idempotent, so it is one read on every later boot. A failure is logged
     and the start carries on: everybody can still sign in by email, and the
     next start tries again. */
  const { migrateIdentity } = await import("./identity.ts");
  await migrateIdentity(store).catch((e) => {
    console.error(`[engine] could not bring sign-ins up to usernames: ${(e as Error)?.message ?? e}`);
  });
}

export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let lineComment = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (lineComment) { if (c === "\n") { lineComment = false; cur += c; } continue; }
    if (!quote && c === "-" && sql[i + 1] === "-") { lineComment = true; i += 1; continue; }
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    if (c === ";") { const s = cur.trim(); if (s) out.push(s); cur = ""; continue; }
    cur += c;
  }
  const last = cur.trim();
  if (last) out.push(last);
  return out;
}
