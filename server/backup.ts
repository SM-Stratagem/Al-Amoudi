/**
 * A copy of the whole database as one file, and the way back from it.
 *
 * Railway's own volume backups are the first line (the Postgres service's
 * Backups tab). They go when the volume goes, so this is the second: a
 * logical copy the platform administrator downloads and keeps somewhere
 * else. It holds every table schema.sql makes except what only lives for a
 * sign-in (sessions, reset links, one-time codes, recovery codes, retry
 * keys, throttles). Passwords are scrypt hashes and stored credentials stay
 * encrypted with PF_SECRET_KEY, so the file is only as readable as the
 * database was; it still names real people and must be kept like one.
 *
 * ponytail: the copy is built in memory as one JSON string. Past a few
 * hundred thousand rows, stream it table by table.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Querier, Store } from "./db.ts";
import { tablesInSchema } from "./wipe.ts";

export const BACKUP_FORMAT = "essay-control-center-backup";
export const BACKUP_VERSION = 1;
/** Rows that only matter to a live sign-in, or that a restore must not bring back. */
export const NOT_BACKED_UP = ["sessions", "password_tokens", "otp_codes", "recovery_codes", "idempotency", "auth_throttle"];
/** The job_marks key the latest copy is recorded under. */
export const BACKUP_MARK = "backup.taken";

export interface Backup {
  format: string; version: number; createdAt: string; dialect: string;
  tables: Record<string, Array<Record<string, unknown>>>;
}

const here = dirname(fileURLToPath(import.meta.url));
async function schemaSql(): Promise<string> { return readFile(join(here, "schema.sql"), "utf8"); }

/** Every table a copy holds, in the order schema.sql makes them. */
export async function backedUpTables(): Promise<string[]> {
  return tablesInSchema(await schemaSql()).filter((t) => !NOT_BACKED_UP.includes(t));
}

/** Tables whose id is generated, so Postgres's counter is moved past the restored ids. */
async function serialTables(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const m of (await schemaSql()).matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-z_0-9]+)\s*\(\s*id\s+\{\{PK\}\}/gi)) out.add(m[1].toLowerCase());
  return out;
}

export async function takeBackup(store: Store): Promise<Backup> {
  const tables: Backup["tables"] = {};
  for (const t of await backedUpTables()) tables[t] = await store.query<Record<string, unknown>>(`SELECT * FROM ${t}`);
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: new Date().toISOString(), dialect: store.dialect, tables };
}

/** Is this a copy this product made? Says what is wrong when it is not. */
export function checkBackup(data: unknown): Backup {
  const b = data as Partial<Backup> | null;
  if (!b || typeof b !== "object" || b.format !== BACKUP_FORMAT) throw new Error("This is not a backup this product made.");
  if (b.version !== BACKUP_VERSION) throw new Error(`This backup is version ${String(b.version)}; this product reads version ${BACKUP_VERSION}.`);
  if (!b.tables || typeof b.tables !== "object") throw new Error("This backup has no tables in it.");
  return b as Backup;
}

/**
 * Put a copy back: every table in it is emptied and refilled, in one
 * transaction, so a restore that fails leaves the database as it was.
 * Refuses a database anybody can sign in to unless `replace` says so.
 */
export async function restoreBackup(store: Store, data: unknown, o: { replace?: boolean } = {}): Promise<Record<string, number>> {
  const b = checkBackup(data);
  const known = new Set(await backedUpTables());
  const unknown = Object.keys(b.tables).filter((t) => !known.has(t));
  if (unknown.length) throw new Error(`This backup has tables this version does not know: ${unknown.join(", ")}.`);
  if (!o.replace) {
    const users = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM users");
    if (Number(users?.n ?? 0) > 0) throw new Error("This database already has sign-ins. Restore into a new, empty database, or say --replace-everything.");
  }
  const serial = await serialTables();
  const counts: Record<string, number> = {};
  await store.tx(async (t) => {
    for (const [table, rows] of Object.entries(b.tables)) {
      await t.run(`DELETE FROM ${table}`);
      await insertAll(t, table, rows);
      counts[table] = rows.length;
      if (store.dialect === "postgres" && serial.has(table)) {
        await t.one(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM ${table}`);
      }
    }
  });
  return counts;
}

async function insertAll(t: Querier, table: string, rows: Array<Record<string, unknown>>): Promise<void> {
  if (rows.length === 0) return;
  const cols = Object.keys(rows[0]);
  if (cols.some((c) => !/^[a-z_][a-z0-9_]*$/i.test(c))) throw new Error(`A column name in ${table} is not one this product makes.`);
  /* under both engines' limit on values in one statement */
  const per = Math.max(1, Math.min(500, Math.floor(30_000 / cols.length)));
  for (let i = 0; i < rows.length; i += per) {
    const slice = rows.slice(i, i + per);
    await t.run(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES ${slice.map(() => `(${cols.map(() => "?").join(", ")})`).join(", ")}`,
      slice.flatMap((r) => cols.map((c) => (r[c] ?? null) as never)));
  }
}

/** When the latest copy was taken, and whether it is overdue. */
export async function backupStatus(store: Querier, remindDays: number): Promise<{ lastAt: number | null; overdue: boolean; remindDays: number }> {
  const mark = await store.one<{ at: number }>("SELECT at FROM job_marks WHERE key = ?", [BACKUP_MARK]);
  const lastAt = mark ? Number(mark.at) : null;
  return { lastAt, overdue: lastAt === null || Date.now() - lastAt > remindDays * 86_400_000, remindDays };
}
