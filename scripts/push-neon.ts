/* Writes the made-up test fixture into a SCRATCH Postgres database: a Neon
 * branch made for testing, never the live one.
 *
 *   node --env-file-if-exists=.env.neon --experimental-strip-types \
 *        scripts/push-neon.ts --i-know-this-is-not-production [--reset] [--small|--full]
 *
 * It refuses without that flag, in production and on Vercel, because the
 * Postgres URL in this project is normally the live database and --reset
 * DROPs every table in it. A live database is never seeded: it starts
 * empty, gets its first owner at /setup and its data from Wisdom. */

import { generate, PROFILES, POSTGRES_FLAG, refuseUnsafeTarget } from "../seed/generate.ts";
import { openStore, resetStoreCache } from "../server/db.ts";

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);

const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Point it at a scratch Postgres database.");
  process.exit(1);
}
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.error(`DATABASE_URL does not look like a Postgres URL: ${url.slice(0, 24)}...`);
  process.exit(1);
}
try {
  refuseUnsafeTarget(url, argv.includes(POSTGRES_FLAG));
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

const profile = flag("full") ? "full" : flag("small") ? "small" : "medium";
const host = url.replace(/^.*@/, "").replace(/\/.*$/, "");

console.log(`Seeding ${host} with the ${profile} profile (${PROFILES[profile].parts} parts).`);
if (flag("reset")) console.log("--reset given: every table will be dropped first.");
console.log("This writes over a network and takes a few minutes. Leave it running.\n");

const out = await generate({
  profile,
  reset: flag("reset"),
  url,
  password: process.env.PF_FIXTURE_PASSWORD,
  allowPostgres: true,
});

console.log("\nCounts:");
for (const [k, v] of Object.entries(out.counts)) {
  console.log(`  ${k.padEnd(22)} ${v.toLocaleString("en-GB")}`);
}

/* Read it back through a fresh connection. A seeder that reports success
   against a transaction it never committed is the failure worth catching. */
resetStoreCache();
const store = await openStore({ url, fresh: true });
const check = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM movements");
await store.close();
console.log(`\nRead back from ${host}: ${Number(check?.n ?? 0).toLocaleString("en-GB")} movements.`);

console.log(`\nEvery made-up sign-in uses the password ${process.env.PF_FIXTURE_PASSWORD ? "in PF_FIXTURE_PASSWORD" : out.password}.`);
