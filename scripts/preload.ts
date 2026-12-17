/**
 * Runs before `next build`, so every deploy leaves its database ready:
 *
 *   1. the schema, brought up to date;
 *   2. the structure (server/structure.ts): the group, the four companies,
 *      their seven stores, the built-in roles, the connector and job rows.
 *
 * Nothing else. No business data and no sign-ins are written here: a new
 * database starts empty, its first owner is made at /setup, and data
 * arrives from Wisdom or the Data Centre.
 *
 * It writes to DATABASE_URL when there is one (Vercel sets it for the build),
 * else to the local database file if there is one. It never fails the build:
 * a database it cannot reach is reported, and the server does the same two
 * steps on its first start.
 *
 *   node --experimental-strip-types scripts/preload.ts
 */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
const localFile = process.env.PF_DB_FILE ?? join(root, ".local", "demo", "company.db");

if (process.env.PF_PRELOAD === "off") {
  console.log("Prepare database: off (PF_PRELOAD=off).");
} else if (!url && !existsSync(localFile)) {
  /* A build on a machine with no database must not create one as a side
     effect; the server makes it on its first start. */
  console.log("Prepare database: no DATABASE_URL and no local database file. Skipped.");
} else {
  try {
    const { migrate, openStore } = await import("../server/db.ts");
    const { ensureStructure } = await import("../server/structure.ts");
    const store = await openStore(url ? { url } : { file: localFile });
    try {
      await migrate(store, await readFile(join(root, "server", "schema.sql"), "utf8"));
      console.log(`Prepare database (${store.dialect}): schema up to date.`);
      await ensureStructure(store, { force: true, log: console.log });
    } finally {
      await store.close();
    }
  } catch (e) {
    console.warn(`Prepare database skipped: ${(e as Error).message}. The server will do it on its first start.`);
  }
}
