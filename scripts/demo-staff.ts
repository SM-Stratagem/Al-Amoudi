/**
 * Give an existing database the demo staff sign-ins (seed/staff.ts) without
 * re-seeding it. Needs PF_DEMO_PASSWORD, the password they will sign in with.
 *
 *   node --env-file-if-exists=.env.local --experimental-strip-types scripts/demo-staff.ts [--neon]
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openStore } from "../server/db.ts";
import { seedStaff } from "../seed/staff.ts";
import { companyToday } from "../seed/rng.ts";

const toNeon = process.argv.includes("--neon");
const url = toNeon ? (process.env.DATABASE_URL ?? process.env.POSTGRES_URL) : undefined;
if (toNeon && !url) throw new Error("--neon needs DATABASE_URL (it lives in .env.neon)");
const password = process.env.PF_DEMO_PASSWORD;
if (!password) throw new Error("Set PF_DEMO_PASSWORD: the staff sign in with it.");

const store = await openStore(url ? { url } : undefined);
const here = dirname(fileURLToPath(import.meta.url));
await migrate(store, await readFile(join(here, "..", "server", "schema.sql"), "utf8"));
const made = await seedStaff(store, password, companyToday());
console.log(made ? `${made} staff sign-ins made: staff1@essaygroup.ae (Road Stars), staff2@essaygroup.ae (Mazaya).` : "The staff sign-ins already exist.");
await store.close();
