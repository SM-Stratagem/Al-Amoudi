/**
 * Bring a live database up to the roles and permissions in the code, without
 * re-seeding it.
 *
 * A release that adds a permission or a role changes two things the seed
 * normally writes once: the `roles` rows, and who exists in `users`. Dropping
 * and regenerating the whole database to deliver that is the wrong trade on
 * anything but a demo — it throws away everything typed in since. This writes
 * only those two, and says what it changed.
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
import { hashPassword } from "../server/session.ts";
import { ROLE_PERMISSIONS, ROLES } from "../lib/sx/constants.ts";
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
let changed = 0;
for (const r of ROLES) {
  const want = (ROLE_PERMISSIONS[r.key] ?? []).join(",");
  const have = await store.one<{ permissions: string }>(
    "SELECT permissions FROM roles WHERE key = ?", [r.key]);
  if (!have) {
    await store.run(
      "INSERT INTO roles (key, label, built_in, permissions) VALUES (?, ?, 1, ?)",
      [r.key, r.label, want]);
    console.log(`  + ${r.key.padEnd(12)} added with ${want.split(",").length} permissions`);
    changed++;
    continue;
  }
  if (have.permissions === want) {
    console.log(`  = ${r.key.padEnd(12)} already matches the code`);
    continue;
  }
  const before = new Set(have.permissions.split(",").filter(Boolean));
  const after = new Set(want.split(",").filter(Boolean));
  const gained = [...after].filter((p) => !before.has(p));
  const lost = exact ? [...before].filter((p) => !after.has(p)) : [];
  if (gained.length === 0 && lost.length === 0) {
    console.log(`  = ${r.key.padEnd(12)} has everything the code gives it (changed by hand; --exact to reset)`);
    continue;
  }
  const next = exact ? want : [...before, ...gained].join(",");
  await store.run("UPDATE roles SET permissions = ? WHERE key = ?", [next, r.key]);
  console.log(`  ~ ${r.key.padEnd(12)}${gained.length ? ` +${gained.join(" +")}` : ""}${lost.length ? ` -${lost.join(" -")}` : ""}`);
  changed++;
}

/* ------------------------------------------------------------- users --- */

const password = process.env.PF_DEMO_PASSWORD;
const DEVELOPER = { email: "developer@sm-stratagem.com", name: "Platform Developer", role: "developer" };

const exists = await store.one<{ id: number; role: string }>(
  "SELECT id, role FROM users WHERE email = ?", [DEVELOPER.email]);

if (exists) {
  if (exists.role !== DEVELOPER.role) {
    await store.run("UPDATE users SET role = ? WHERE id = ?", [DEVELOPER.role, exists.id]);
    console.log(`  ~ ${DEVELOPER.email} moved to the ${DEVELOPER.role} role`);
    changed++;
  } else {
    console.log(`  = ${DEVELOPER.email} already exists`);
  }
} else if (!password) {
  /* No password, no account: an account with no way in is worse than none,
     because it looks finished. */
  console.log(`  ! ${DEVELOPER.email} NOT created — set PF_DEMO_PASSWORD and run this again.`);
} else {
  const { hash, salt } = hashPassword(password);
  await store.run(
    `INSERT INTO users (email, name, role, password_hash, password_salt, active,
                        two_factor_enabled, failed_attempts, ai_app_access, created_at)
     VALUES (?, ?, ?, ?, ?, 1, 0, 0, 0, ?)`,
    [DEVELOPER.email, DEVELOPER.name, DEVELOPER.role, hash, salt, Date.now()]);
  console.log(`  + ${DEVELOPER.email} created as ${DEVELOPER.role}, no scope limits`);
  changed++;
}

console.log(changed === 0 ? "\nNothing to change." : `\n${changed} change${changed === 1 ? "" : "s"} written.`);
await store.close();
