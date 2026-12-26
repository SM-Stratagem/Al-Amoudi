/**
 * §16.3 rule 1 — dependency-free beyond the driver, no ORM, no query builder,
 * no migration framework.
 *
 * The brief specifies node:sqlite. The deployment target is Railway with
 * Postgres, where the container filesystem is ephemeral and a SQLite file
 * would vanish on redeploy. Both are therefore supported behind ONE async interface, and every
 * module writes SQL in the portable subset below.
 *
 * Portable subset (enforced by convention, checked by the guard test):
 *   - placeholders are `?`, translated to $1..$n for Postgres
 *   - COALESCE, not IFNULL;  substr(d,1,7), not strftime
 *   - ON CONFLICT (col) DO UPDATE SET x = excluded.x  (both)
 *   - booleans are 0/1 integers;  dates are ISO text;  timestamps epoch ms
 *   - no two-argument round(), no group_concat/string_agg — aggregate in JS
 */

import { createHash } from "node:crypto";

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
  /** The driver handle (node:sqlite DatabaseSync or pg Pool), so Better Auth shares this connection. */
  raw: unknown;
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
    raw: db,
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
  on(event: "error", fn: (e: Error) => void): unknown;
}

async function openPostgres(url: string): Promise<Store> {
  /* Plain `pg` over TCP: Railway runs this as one long-lived process next to
     its Postgres service, so there is no serverless driver, no WebSocket and
     no per-query fetch. */
  const mod = await import("pg");
  const pg = ((mod as { default?: unknown }).default ?? mod) as unknown as {
    Pool: new (c: {
      connectionString: string; max?: number; idleTimeoutMillis?: number; connectionTimeoutMillis?: number;
      statement_timeout?: number;
    }) => PgPool;
    types: { setTypeParser(oid: number, fn: (v: string) => unknown): void };
  };
  const { Pool, types } = pg;

  /* BIGINT (oid 20) and NUMERIC (oid 1700) arrive as STRINGS, because either
     can hold more than a JS number carries exactly. SQLite hands back
     numbers. That difference is not cosmetic: every {{INT}} column here is a
     count, a day or a pack size, and `leadDays + coverDays` on strings gives
     "1430" rather than 44. Both backends must hand the same JS types to the
     same code, so parse them as numbers. */
  types.setTypeParser(20, Number);
  types.setTypeParser(1700, Number);

  /* One app instance keeps one pool for the life of the process. */
  const pool = new Pool({
    connectionString: url, max: 10, idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    /* The server stops a statement too, not just the JS race below: a query
       left running after its caller gave up held one of the ten slots. */
    statement_timeout: STATEMENT_TIMEOUT_MS,
  });
  /* An idle connection the server drops (a restart, a failover) is reported
     on the pool. With no listener that is an uncaught 'error' that kills any
     process outside Next: the standalone engine, the scripts. The pool has
     already discarded the client; the next query opens a fresh one. */
  pool.on("error", (e) => console.error(`[db] idle connection lost: ${e.message}`));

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
    raw: pool,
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

/** The version of schema.sql: how many statements it has (the file only grows), and a fingerprint of its text. */
export function schemaVersion(schemaSql: string): { version: number; hash: string } {
  /* the statements, not the text: a comment edited is not a schema change */
  const statements = splitStatements(schemaSql).map((x) => x.replace(/\s+/g, " "));
  return {
    version: statements.length,
    hash: createHash("sha256").update(statements.join(";\n")).digest("hex").slice(0, 16),
  };
}

export interface SchemaState {
  code: { version: number; hash: string };
  database: { version: number | null; hash: string | null; appliedAt: number | null };
  /** The database was brought up by a newer release than this code: a rollback. */
  ahead: boolean;
  /** Same version, different text: the file was edited instead of added to. */
  editedInPlace: boolean;
}

/** What the database says it is on, against what this code is. Never throws. */
export async function schemaState(store: Querier, schemaSql: string): Promise<SchemaState> {
  const code = schemaVersion(schemaSql);
  let rows: Array<{ key: string; value: string; updated_at: number }> = [];
  try { rows = await store.query("SELECT key, value, updated_at FROM schema_meta"); } catch { /* not made yet */ }
  const get = (k: string) => rows.find((r) => r.key === k);
  const v = get("schema.version");
  const database = {
    version: v ? Number(v.value) : null,
    hash: get("schema.hash")?.value ?? null,
    appliedAt: v ? Number(v.updated_at) : null,
  };
  return {
    code, database,
    ahead: database.version !== null && database.version > code.version,
    editedInPlace: database.version === code.version && database.hash !== null && database.hash !== code.hash,
  };
}

export async function migrate(store: Store, schemaSql: string): Promise<void> {
  const before = await schemaState(store, schemaSql);
  if (before.ahead) {
    console.warn(`[db] the database is on schema version ${before.database.version}, newer than this code's ${before.code.version}. An older release is running against it.`);
  }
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
  /* Recorded after every statement has run, and never moved backwards: an
     older release starting against a newer database leaves the record alone. */
  /* an older copy of the schema (scripts, tests) may not make the table yet */
  if (!before.ahead && /\bschema_meta\b/.test(schemaSql)) {
    const now = Date.now();
    for (const [key, value] of [["schema.version", String(before.code.version)], ["schema.hash", before.code.hash]]) {
      await store.run(
        `INSERT INTO schema_meta (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [key, value, now]);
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
