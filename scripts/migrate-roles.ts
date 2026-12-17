/**
 * Bring a live database up to the roles and permissions in the code.
 *
 * Every build and every server start already ADDS what a release brought
 * (server/structure.ts). This is for the one thing they never do: --exact,
 * which also takes away a permission the code no longer gives. It never
 * makes a sign-in; the first owner comes from /setup.
 *
 *   node --env-file-if-exists=.env.local --env-file-if-exists=.env.neon \
 *        --experimental-strip-types scripts/migrate-roles.ts [--exact]
 *
 * Roles can be changed in Team & access, so by default this only ADDS the
 * permissions the code gives a built-in role and the database lacks; it
 * never takes away what an administrator chose to keep. --exact makes every
 * built-in role match the code, removals included. Roles an administrator
 * made are never touched.
 */
import { migrate, openStore } from "../server/db.ts";
import { syncRoles } from "../server/structure.ts";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL ?? null;
const store = await openStore(url ? { url } : undefined);
console.log(`Connected: ${store.dialect}${url ? "" : " (local file)"}`);

/* Any table the release added — api_keys, for one — arrives here. */
const here = dirname(fileURLToPath(import.meta.url));
await migrate(store, await readFile(join(here, "..", "server", "schema.sql"), "utf8"));
console.log("Schema is up to date.");

/* ------------------------------------------------------------- roles --- */

const exact = process.argv.includes("--exact");
const changed = await syncRoles(store, { exact, log: console.log });

console.log(changed === 0 ? "\nNothing to change." : `\n${changed} change${changed === 1 ? "" : "s"} written.`);
await store.close();
