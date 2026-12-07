/* Seeds the hosted demo's Neon database.
 *
 *   npm run seed:neon              -- medium profile, keeps what is there
 *   npm run seed:neon -- --reset   -- truncates every table first
 *   npm run seed:neon -- --full    -- the big dataset (slow over a network)
 *
 * The one thing this adds over `npm run seed` is refusing to run when
 * DATABASE_URL is missing. Without that check the seeder silently writes a
 * local SQLite file and reports success, and you find out days later that the
 * deployed demo was never seeded. */

import { generate, PROFILES } from "../seed/generate.ts";
import { openStore, resetStoreCache } from "../server/db.ts";

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);

const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
if (!url) {
  console.error(
    "DATABASE_URL is not set.\n\n" +
      "Put the Neon connection string in .env.local (it is git-ignored):\n" +
      '  DATABASE_URL="postgresql://user:pass@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require"\n\n' +
      "Vercel writes the same variable into the project when you link the Neon\n" +
      "integration; `vercel env pull .env.local` copies it down.",
  );
  process.exit(1);
}
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.error(`DATABASE_URL does not look like a Postgres URL: ${url.slice(0, 24)}...`);
  process.exit(1);
}

const profile = flag("full") ? "full" : flag("small") ? "small" : "medium";
const host = url.replace(/^.*@/, "").replace(/\/.*$/, "");

console.log(`Seeding ${host} with the ${profile} profile (${PROFILES[profile].parts} parts).`);
if (flag("reset")) console.log("--reset given: every table will be truncated first.");
console.log("This writes over a network and takes a few minutes. Leave it running.\n");

const out = await generate({
  profile,
  reset: flag("reset"),
  url,
  password: process.env.PF_DEMO_PASSWORD,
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

if (!process.env.PF_DEMO_PASSWORD) {
  console.log(
    `\nThe demo password was generated: ${out.password}\n` +
      "Set PF_DEMO_PASSWORD in Vercel to the same value and re-run this, or the\n" +
      "deployed sign-in page will show a password nobody can use.",
  );
} else {
  console.log("\nDemo password taken from PF_DEMO_PASSWORD. Set the same value in Vercel.");
}
