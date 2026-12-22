import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCtx } from "./ctx.ts";
import { JOB_DEFS, RUNNABLE_JOBS, runJob, everyMs } from "./jobs.ts";

test("every runnable job has a parseable interval", () => {
  assert.ok(RUNNABLE_JOBS.length > 0);
  for (const key of RUNNABLE_JOBS) assert.ok(everyMs(JOB_DEFS.find((d) => d.key === key)!.every) > 0, key);
});

test("accounts.cleanup ends expired sessions and clears elapsed lockouts only", async () => {
  const ctx = await buildCtx();
  const { store } = ctx;
  const now = Date.now();
  await store.run("INSERT INTO users (email, name, role, created_at, failed_attempts, locked_until) VALUES ('a@x', 'A', 'owner', ?, 5, ?)", [now, now - 1000]);
  await store.run("INSERT INTO users (email, name, role, created_at, failed_attempts, locked_until) VALUES ('b@x', 'B', 'owner', ?, 5, ?)", [now, now + 60_000]);
  await store.run("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES ('old', 1, ?, ?)", [now, now - 1]);
  await store.run("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES ('new', 1, ?, ?)", [now, now + 60_000]);

  const run = await runJob(ctx, "accounts.cleanup");
  assert.equal(run.outcome, "ok");

  assert.deepEqual((await store.query<{ token: string }>("SELECT token FROM sessions")).map((r) => r.token), ["new"]);
  const a = await store.one<{ failed_attempts: number; locked_until: number | null }>("SELECT failed_attempts, locked_until FROM users WHERE email = 'a@x'");
  const b = await store.one<{ failed_attempts: number }>("SELECT failed_attempts FROM users WHERE email = 'b@x'");
  assert.equal(a?.locked_until, null);
  assert.equal(a?.failed_attempts, 0);
  assert.equal(b?.failed_attempts, 5, "a lockout still running is left alone");
});

test("plan.run re-plans and is recorded on the jobs table", async () => {
  const ctx = await buildCtx();
  const run = await runJob(ctx, "plan.run");
  assert.equal(run.outcome, "ok");
  const j = await ctx.store.one<{ outcome: string }>("SELECT outcome FROM jobs WHERE key = 'plan.run'");
  assert.equal(j?.outcome, "ok");
});

test("heartbeat says plainly that it did nothing when no monitor URL is set", async () => {
  const ctx = await buildCtx();
  delete process.env.PF_HEARTBEAT_URL;
  const run = await runJob(ctx, "heartbeat");
  assert.match(run.detail, /No monitor URL/);
});

test("a weekly rule's period is the ISO week, so the 29th and the 1st are the same week when they are", async () => {
  const { recurringPeriod } = await import("./util.ts");
  for (const [day, week] of [["2026-01-01", "2026-W01"], ["2027-01-03", "2026-W53"], ["2027-01-04", "2027-W01"],
    ["2024-12-30", "2025-W01"], ["2026-03-29", "2026-W13"], ["2026-03-30", "2026-W14"]]) {
    assert.equal(recurringPeriod("weekly", day), week, day);
  }
  assert.equal(recurringPeriod("weekly", "2026-05-31"), recurringPeriod("weekly", "2026-05-29"), "Fri 29th and Sun 31st: one week");
  assert.equal(recurringPeriod("monthly", "2026-05-31"), "2026-05");
});
