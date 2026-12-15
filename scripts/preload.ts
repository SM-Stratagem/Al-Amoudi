/**
 * Runs before `next build`, so every deploy leaves its database ready:
 *
 *   1. the schema, brought up to date;
 *   2. the built-in roles given any permission this release added;
 *   3. Al Amoudi's own files (seed/amoudi/) loaded, once per database;
 *   4. the demo staff sign-ins, when PF_DEMO_PASSWORD is set.
 *
 * It writes to DATABASE_URL when there is one (Vercel sets it for the build),
 * else to the local demo file. It never fails the build: a database it cannot
 * reach is reported, and the server loads the files on its first start instead.
 *
 *   node --experimental-strip-types scripts/preload.ts
 */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;

if (process.env.PF_PRELOAD === "off") {
  console.log("Preload: off (PF_PRELOAD=off).");
} else if (!url && !existsSync(join(root, ".local", "demo"))) {
  console.log("Preload: no database to load into (no DATABASE_URL, no local demo). Skipped.");
} else {
  try {
    const { migrate, openStore } = await import("../server/db.ts");
    const { preloadAmoudi, syncRoles } = await import("../server/preload.ts");
    const store = await openStore(url ? { url } : undefined);
    try {
      await migrate(store, await readFile(join(root, "server", "schema.sql"), "utf8"));
      console.log(`Preload into ${store.dialect}:`);
      await syncRoles(store, { log: (l) => { if (!l.includes(" = ")) console.log(l); } });
      const t0 = Date.now();
      const out = await preloadAmoudi(store, { dir: join(root, "seed", "amoudi"), log: console.log });
      console.log(`  Al Amoudi's files: ${out} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
      if (process.env.PF_DEMO_PASSWORD) {
        const { seedStaff } = await import("../seed/staff.ts");
        const { companyToday } = await import("../seed/rng.ts");
        const made = await seedStaff(store, process.env.PF_DEMO_PASSWORD, companyToday());
        if (made) console.log(`  ${made} demo staff sign-ins made.`);
      }
    } finally {
      await store.close();
    }
  } catch (e) {
    console.warn(`Preload skipped: ${(e as Error).message}. The server will try on its first start.`);
  }
}
