import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openStore } from "./db.ts";
import { syncRoles } from "./structure.ts";

/* A permission a release takes away reaches a database that already has the
   role, once — and an administrator who gives it back keeps it. Runs on its
   own temporary file, never on the demo database or DATABASE_URL. */
test("a revoked permission is taken from an existing role once, and can be given back", { skip: Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL) }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "roles-"));
  try {
    const store = await openStore({ file: join(dir, "t.db"), fresh: true });
    await migrate(store, readFileSync(join(process.cwd(), "server", "schema.sql"), "utf8"));
    const hrPerms = async () => ((await store.one<{ permissions: string }>(
      "SELECT permissions FROM roles WHERE key = ?", ["hr"]))?.permissions ?? "").split(",");

    /* A database seeded before the change: HR still holds the overview. */
    await store.run("INSERT INTO roles (key, label, built_in, permissions) VALUES (?, ?, 1, ?)",
      ["hr", "HR", "dashboard.view,hr.view,hr.manage,tasks.work,tasks.assign,export,self.service"]);
    await syncRoles(store);
    assert.ok(!(await hrPerms()).includes("dashboard.view"), "the overview is taken from HR");
    assert.ok((await hrPerms()).includes("hr.view"), "nothing else is taken");

    /* An administrator gives it back on purpose; the next sync leaves it. */
    await store.run("UPDATE roles SET permissions = ? WHERE key = ?", [[...(await hrPerms()), "dashboard.view"].join(","), "hr"]);
    await syncRoles(store);
    assert.ok((await hrPerms()).includes("dashboard.view"), "a permission given back is kept");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
