/* One command to see the thing: `npm run demo`.
 *
 * Seeds a local SQLite demo if there is not one already, then starts the dev
 * server and prints the sign-in details. Pass --reset to rebuild the data. */

import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const DB = process.env.PF_DB_FILE ?? ".local/demo/company.db";
const PASSWORD_FILE = ".local/demo/password.txt";

const exists = async (p) => { try { await access(p); return true; } catch { return false; } };

const run = (cmd, args) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: "inherit", shell: false });
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });

if (process.env.DATABASE_URL) {
  console.log("DATABASE_URL is set, so this will run against Neon, not the local file.");
  console.log("Unset it to use the local SQLite demo.\n");
} else if (flag("reset") || !(await exists(DB))) {
  /* generate.ts defaults to the full profile, so "full" means passing no flag. */
  const profile = flag("full") ? [] : flag("small") ? ["--small"] : ["--medium"];
  console.log(`No demo database at ${DB}. Building one (${profile[0]?.slice(2) ?? "full"})...\n`);
  await run("node", ["--experimental-strip-types", "seed/generate.ts", ...profile, "--reset"]);
} else {
  console.log(`Using the demo database already at ${DB}. Pass --reset to rebuild it.\n`);
}

if (await exists(PASSWORD_FILE)) {
  const pw = (await readFile(PASSWORD_FILE, "utf8")).trim();
  console.log("\n  Sign in at http://localhost:3000 with any of the demo people.");
  console.log(`  Password: ${pw}`);
  console.log("  The sign-in page lists the roles; owner@ sees everything.\n");
}

await run("npm", ["run", "dev"]);
