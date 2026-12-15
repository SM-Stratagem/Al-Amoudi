/**
 * C1 — what happens when the database is not there.
 *
 * The database file is pointed at a path that cannot be created (its parent
 * is a plain file), so the open fails the way an unreachable Neon does: the
 * gateway must answer 503 with a sentence, and the failed open must not be
 * remembered, so that the moment the database is back the next request works.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pf-dbdown-"));
const blocker = join(dir, "blocked");
writeFileSync(blocker, "not a directory");
process.env.PF_DB_FILE = join(blocker, "company.db");
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const { handle } = await import("./gateway.ts");
const { getCtx } = await import("./ctx.ts");
const { ANONYMOUS } = await import("./session.ts");
const { isDbUnavailable } = await import("./db.ts");

test("C1. a database that is down is a 503 with a sentence, not a 500", async () => {
  const r = await handle({ method: "GET", path: "stock/overview", query: {}, body: undefined, user: ANONYMOUS, headers: {} });
  assert.equal(r.status, 503);
  assert.equal((r.body as { code?: string }).code, "db_unavailable");
  assert.match((r.body as { error: string }).error, /^The database is not answering/);
  assert.ok(r.headers["retry-after"]);
});

test("C1b. a failed open is not remembered: once the database is back, the next request works", async () => {
  await assert.rejects(getCtx(), (e) => isDbUnavailable(e));
  /* The database comes back. */
  rmSync(blocker);
  /* Within the short backoff the same failure is returned, without a retry
     storm against a database that is struggling... */
  await assert.rejects(getCtx(), (e) => isDbUnavailable(e));
  /* ...and after it, a fresh attempt succeeds. */
  await new Promise((r) => setTimeout(r, 2_100));
  const ctx = await getCtx();
  const one = await ctx.store.one<{ one: number }>("SELECT 1 AS one");
  assert.equal(Number(one?.one), 1);
});
