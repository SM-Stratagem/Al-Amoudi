/* Put a backup from /admin → Maintenance → Download a backup back into a
 * database.
 *
 *   DATABASE_URL=postgresql://... node --experimental-strip-types scripts/restore-backup.ts backup.json
 *
 * Restore into a NEW, empty database (a fresh Railway Postgres service, or a
 * local file with PF_DB_FILE): it refuses one anybody can sign in to, unless
 * --replace-everything is given, because every table in the copy is emptied
 * and refilled. It all happens in one transaction or not at all. */
import { readFile } from "node:fs/promises";
import { getCtx } from "../server/ctx.ts";
import { restoreBackup } from "../server/backup.ts";

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("Name the backup file: scripts/restore-backup.ts backup-2026-12-27.json [--replace-everything]");
  process.exit(1);
}
const ctx = await getCtx();
const target = process.env.DATABASE_URL ? process.env.DATABASE_URL.replace(/^.*@/, "").replace(/\/.*$/, "") : `the local file (${process.env.PF_DB_FILE ?? ".local/demo/company.db"})`;
console.log(`Restoring ${file} into ${target}.`);
try {
  const counts = await restoreBackup(ctx.store, JSON.parse(await readFile(file, "utf8")), { replace: argv.includes("--replace-everything") });
  const rows = Object.values(counts).reduce((a, n) => a + n, 0);
  console.log(`Done: ${Object.keys(counts).length} tables, ${rows.toLocaleString("en-GB")} rows.`);
} catch (e) {
  console.error(`Nothing was changed. ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await ctx.store.close();
}
