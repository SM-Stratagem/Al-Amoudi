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
  mkdirSync(dirname(file), { recursive: true });

  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");

  const norm = (params?: Param[]) =>
    (params ?? []).map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p)) as never[];

  const q: Querier = {
    async query<T>(sql: string, params?: Param[]) {
      return db.prepare(sql).all(...norm(params)) as T[];
    },
    async one<T>(sql: string, params?: Param[]) {
      return db.prepare(sql).get(...norm(params)) as T | undefined;
    },
    async run(sql: string, params?: Param[]) {
      const r = db.prepare(sql).run(...norm(params));
      return {
        changes: Number(r.changes ?? 0),
        lastId: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid),
      };
    },
    async exec(sql: string) { db.exec(sql); },
  };

  let depth = 0;
  return {
    ...q,
    dialect: "sqlite",
    async tx<T>(fn: (t: Querier) => Promise<T>): Promise<T> {
      if (depth > 0) { depth += 1; try { return await fn(q); } finally { depth -= 1; } }
      depth = 1;
      db.exec("BEGIN");
      try { const out = await fn(q); db.exec("COMMIT"); return out; }
      catch (e) { try { db.exec("ROLLBACK"); } catch { /* already unwound */ } throw e; }
      finally { depth = 0; }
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
    Pool: new (c: { connectionString: string; max?: number; idleTimeoutMillis?: number }) => PgPool;
    neonConfig: { webSocketConstructor?: unknown; poolQueryViaFetch?: boolean };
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

  /* A serverless instance answers one request at a time, but the driver's
     default pool holds up to ten sockets and never gives them back. Multiply
     that by however many instances Vercel has warm and Neon's pooler starts
     queueing: the role harness saw one request in ~800 hang past 60s, a
     different route each run, while every one of them answered in under a
     second on its own. Two is enough for a request that opens a transaction
     while a query is in flight. */
  const pool = new Pool({ connectionString: url, max: 2, idleTimeoutMillis: 10_000 });

  const wrap = (exec: (text: string, values: unknown[]) => Promise<PgResult>): Querier => ({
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
  });

  const base = wrap((t, v) => pool.query(t, v));

  return {
    ...base,
    dialect: "postgres",
    async tx<T>(fn: (t: Querier) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      const t = wrap((text, values) => client.query(text, values));
      try {
        await client.query("BEGIN", []);
        const out = await fn(t);
        await client.query("COMMIT", []);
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

/** One SQLite file per company (§16.3 rule 2), or the company's Neon database. */
export function openStore(opts?: { url?: string; file?: string; fresh?: boolean }): Promise<Store> {
  if (!opts?.fresh && cached) return cached;
  const url = opts?.url ?? process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  const p = url ? openPostgres(url) : openSqlite(opts?.file ?? DB_FILE);
  if (!opts?.fresh) cached = p;
  return p;
}

export function resetStoreCache(): void { cached = null; }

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
