/**
 * The tests' own database: a throwaway SQLite file in the system's temporary
 * folder, built from the synthetic fixture (seed/generate.ts, small profile).
 *
 * Import it FIRST in any test that reaches the database:
 *
 *   import "./test-db.ts";
 *
 * It points PF_DB_FILE at the temporary file before server/db.ts is loaded,
 * so getCtx(), buildCtx() and the gateway all use it. The tests used to read
 * and write .local/demo/company.db, so clearing the real local database
 * broke them, and a test that wrote a lost sale wrote it into whatever was
 * there. It refuses to run at all when a Postgres URL is set: a test must
 * never be one mistyped variable away from a live database.
 *
 * Building the fixture takes several seconds and `node --test` runs each
 * file in its own process, so it is built once into a cache keyed by the
 * code that makes it, and every process gets its own copy of that. A change
 * to the schema, the generator or any server code builds a fresh one.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.DATABASE_URL || process.env.POSTGRES_URL) {
  throw new Error(
    "The tests refuse to run with DATABASE_URL or POSTGRES_URL set. They build their own " +
    "throwaway database; unset the variable and run them again.");
}

const dir = mkdtempSync(join(tmpdir(), "pf-test-"));
export const TEST_DB_FILE = join(dir, "fixture.db");
/** Every made-up sign-in in the fixture uses this password. */
export const TEST_PASSWORD = "fixture-password-0001";

/* Synchronously, before the first await: test files import their other
   modules after this one, and server/db.ts reads PF_DB_FILE as it loads. */
process.env.PF_DB_FILE = TEST_DB_FILE;
process.on("exit", () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });

const { DB_FILE } = await import("./db.ts");
if (DB_FILE !== TEST_DB_FILE) {
  throw new Error("server/db.ts was loaded before server/test-db.ts. Import ./test-db.ts first in the test file.");
}

/* ----------------------------------------------------- the shared cache */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Everything the fixture is made from: the schema, the generator and its
 *  Excel files, and the server and shared code it runs. Tests excluded. */
function fixtureKey(): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (!e.name.endsWith(".test.ts")) { h.update(p.slice(root.length)); h.update(readFileSync(p)); }
    }
  };
  for (const d of ["server", "seed", join("lib", "sx"), join("lib", "domain")]) {
    if (existsSync(join(root, d))) walk(join(root, d));
  }
  return h.digest("hex").slice(0, 20);
}

async function build(file: string): Promise<void> {
  const { generate } = await import("../seed/generate.ts");
  await generate({ profile: "small", reset: true, file, quiet: true, password: TEST_PASSWORD });
  /* generate() closes its connection, which folds the WAL back in; a WAL
     left behind would mean a copy without its last writes. */
  if (existsSync(`${file}-wal`) && statSync(`${file}-wal`).size > 0) {
    throw new Error("The fixture was left with an unfinished write-ahead log.");
  }
}

/* One cache per checkout, so two working copies never tidy away each
   other's fixture. */
const cacheDir = join(tmpdir(), "pf-test-fixture", createHash("sha256").update(root).digest("hex").slice(0, 12));
mkdirSync(cacheDir, { recursive: true });
const template = join(cacheDir, `${fixtureKey()}.db`);
const lock = `${template}.lock`;

if (!existsSync(template)) {
  let mine = false;
  try { mkdirSync(lock); mine = true; } catch { /* another process is building it */ }
  if (!mine) {
    /* A builder that died leaves its lock; after two minutes it is ignored. */
    const started = Date.now();
    while (!existsSync(template) && Date.now() - started < 120_000) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  if (!existsSync(template)) {
    const part = `${template}.${process.pid}.part`;
    try {
      await build(part);
      renameSync(part, template);
      for (const f of readdirSync(cacheDir)) {
        if (f.endsWith(".db") && join(cacheDir, f) !== template) rmSync(join(cacheDir, f), { force: true });
      }
    } finally {
      for (const s of ["", "-wal", "-shm"]) rmSync(`${part}${s}`, { force: true });
      if (mine) rmSync(lock, { recursive: true, force: true });
    }
  }
}
copyFileSync(template, TEST_DB_FILE);
