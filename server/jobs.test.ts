import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCtx } from "./ctx.ts";
import { HANDLERS, JOB_DEFS, runJob, everyMs } from "./jobs.ts";

const def = (key: string) => JOB_DEFS.find((d) => d.key === key)!;

test("every scheduled job has a definition with a parseable interval", () => {
  for (const key of Object.keys(HANDLERS)) assert.ok(everyMs(def(key).every) > 0, key);
});

test("accounts.cleanup ends expired sessions and clears elapsed lockouts only", async () => {
  const ctx = await buildCtx({ file: ":memory:", fresh: true });
  const { store } = ctx;
  const now = Date.now();
  await store.run("INSERT INTO users (email, name, role, created_at, failed_attempts, locked_until) VALUES ('a@x', 'A', 'owner', ?, 5, ?)", [now, now - 1000]);
  await store.run("INSERT INTO users (email, name, role, created_at, failed_attempts, locked_until) VALUES ('b@x', 'B', 'owner', ?, 5, ?)", [now, now + 60_000]);
  const c = await (await ctx.auth()).$context;
  const user = await c.internalAdapter.createUser({ email: "a@x", name: "A", emailVerified: true }, undefined as never);
  await c.internalAdapter.createSession(user.id, false, { token: "old", expiresAt: new Date(now - 1000) }, true);
  await c.internalAdapter.createSession(user.id, false, { token: "new", expiresAt: new Date(now + 60_000) }, true);

  await runJob(ctx, def("accounts.cleanup"));

  const s = await store.query<{ token: string }>("SELECT token FROM session");
  assert.deepEqual(s.map((r) => r.token), ["new"]);
  const a = await store.one<{ failed_attempts: number; locked_until: number | null }>("SELECT failed_attempts, locked_until FROM users WHERE email = 'a@x'");
  const b = await store.one<{ failed_attempts: number }>("SELECT failed_attempts FROM users WHERE email = 'b@x'");
  assert.equal(a?.locked_until, null);
  assert.equal(a?.failed_attempts, 0);
  assert.equal(b?.failed_attempts, 5, "a lockout still running is left alone");
  const j = await store.one<{ outcome: string; last_run_at: number }>("SELECT outcome, last_run_at FROM jobs WHERE key = 'accounts.cleanup'");
  assert.equal(j?.outcome, "ok");
  assert.ok(j!.last_run_at >= now);
});

test("a failing job is recorded as failed, and does not throw", async () => {
  const ctx = await buildCtx({ file: ":memory:", fresh: true });
  HANDLERS["integrity"] = async () => { throw new Error("boom"); };
  await runJob(ctx, def("integrity"));
  const j = await ctx.store.one<{ outcome: string }>("SELECT outcome FROM jobs WHERE key = 'integrity'");
  assert.equal(j?.outcome, "failed");
});

test("heartbeat records nothing when no URL is set", async () => {
  const ctx = await buildCtx({ file: ":memory:", fresh: true });
  delete process.env.PF_HEARTBEAT_URL;
  await runJob(ctx, def("heartbeat"));
  assert.equal(await ctx.store.one("SELECT 1 FROM jobs WHERE key = 'heartbeat'"), undefined);
});

test("plan.run re-plans and is recorded on the jobs table", async () => {
  const ctx = await buildCtx({ file: ":memory:", fresh: true });
  await runJob(ctx, def("plan.run"));
  const j = await ctx.store.one<{ outcome: string }>("SELECT outcome FROM jobs WHERE key = 'plan.run'");
  assert.equal(j?.outcome, "ok");
});
