import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCtx } from "./ctx.ts";
import { JOB_DEFS, RUNNABLE_JOBS, runJob, everyMs, claimSlot } from "./jobs.ts";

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

test("every job that does not run says what it waits on", () => {
  for (const d of JOB_DEFS.filter((j) => !j.runnable)) assert.match(d.what, /^Waits on /, d.key);
});

test("task, follow-up and health reminders are said once, to the right person", async () => {
  const ctx = await buildCtx();
  const { store } = ctx;
  const now = Date.now();
  const today = ctx.todayIso();
  const user = async (email: string, role: string) =>
    (await store.run("INSERT INTO users (email, name, role, active, created_at) VALUES (?, ?, ?, 1, ?)", [email, email, role, now])).lastId!;
  const sam = await user("sam@jobs.invalid", "ops");
  const dev = await user("dev@jobs.invalid", "developer");
  const task = (title: string, due: string, status = "todo") => store.run(
    "INSERT INTO tasks (title, status, due_on, assignee, created_at) VALUES (?, ?, ?, ?, ?)", [title, status, due, sam, now]);
  await task("due today", today);
  await task("due next week", ctx.u.addDays(today, 7));
  await task("late", ctx.u.addDays(today, -3));
  await task("late but done", ctx.u.addDays(today, -3), "done");
  await store.run(
    "INSERT INTO customers (code, name, type, owner_user, status, next_followup_on) VALUES ('JOB-C1', 'Garage One', 'garage', ?, 'active', ?)",
    [sam, ctx.u.addDays(today, -1)]);
  const notes = async (id: number) => (await store.query<{ title: string }>("SELECT title FROM notifications WHERE user_id = ? ORDER BY id", [id])).map((n) => n.title);

  for (let i = 0; i < 2; i++) {
    for (const key of ["tasks.duesoon", "tasks.overdue", "followups"]) assert.equal((await runJob(ctx, key)).outcome, "ok", key);
  }
  assert.deepEqual(await notes(sam), [
    "A task of yours is due today",
    `A task of yours was due on ${ctx.u.addDays(today, -3)}`,
    "Follow up with Garage One",
  ], "one of each, however often the jobs run; nothing for next week's or a done task");

  await store.run("INSERT INTO errors (at, route, message) VALUES (?, 'GET x', 'boom')", [now]);
  assert.match((await runJob(ctx, "health")).detail, /^1 error in the last hour\. Told \d+ administrators?\./);
  assert.match((await runJob(ctx, "health")).detail, /Already reported/);
  assert.deepEqual(await notes(dev), ["Something needs a look"]);
});

test("a Wisdom batch left running by a restart is marked failed, a live one is left alone", async () => {
  const ctx = await buildCtx();
  const { store } = ctx;
  const old = Date.now() - 60 * 60_000;
  await store.run(
    "INSERT INTO ingest_batches (connector, batch_id, kind, body_hash, received_at, state) VALUES ('wisdom', 'stuck-1', 'sales', 'h', ?, 'running'), ('wisdom', 'live-1', 'sales', 'h', ?, 'running')",
    [old, Date.now()]);
  assert.equal((await runJob(ctx, "batches.stuck")).outcome, "ok");
  const state = async (id: string) => (await store.one<{ s: string }>("SELECT state AS s FROM ingest_batches WHERE batch_id = ?", [id]))?.s;
  assert.equal(await state("stuck-1"), "failed");
  assert.equal(await state("live-1"), "running");
});

test("automatic tasks go to the store's manager, once per issue, and come back only after the repeat days", async () => {
  const ctx = await buildCtx();
  const { store } = ctx;
  const now = Date.now();
  const today = ctx.todayIso();
  const setting = async (key: string, value: string) => {
    await store.run("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, value, now]);
    store.invalidateSettings();
  };
  const [a, b] = (await store.query<{ code: string; company_code: string }>(
    "SELECT code, company_code FROM locations WHERE kind IN ('store', 'branch') ORDER BY code LIMIT 2"));
  assert.ok(a && b, "the structure has stores");

  await store.run("INSERT INTO employees (code, name, company_code, location_code, role) VALUES ('AUTO-M1', 'Mona', ?, ?, 'manager')", [a.company_code, a.code]);
  const mona = (await store.run(
    "INSERT INTO users (email, name, role, active, created_at, employee_code) VALUES ('mona@auto.invalid', 'Mona', 'ops', 1, ?, 'AUTO-M1')", [now])).lastId!;
  const lose = async (part: string, where: string, times: number) => {
    for (let i = 0; i < times; i++) {
      await store.run("INSERT INTO lost_sales (date, month, part_no, location_code, qty, reason) VALUES (?, ?, ?, ?, 1, 'no_stock')",
        [today, today.slice(0, 7), part, where]);
    }
  };
  await lose("AUTO-P1", a.code, 6);   // critical, store with a manager
  await lose("AUTO-P2", b.code, 6);   // critical, store with nobody
  await lose("AUTO-P3", a.code, 3);   // only high: under the default minimum
  const ours = () => store.query<{ id: number; link_ref: string; assignee: number | null; status: string }>(
    "SELECT id, link_ref, assignee, status FROM tasks WHERE source_list = 'lost_sales' AND link_ref LIKE 'AUTO-P%' ORDER BY link_ref, id");

  assert.match((await runJob(ctx, "tasks.auto")).detail, /switched off/);
  assert.equal((await ours()).length, 0, "nothing while it is off");

  await setting("tasks.autoFromPriority", "1");
  const first = await runJob(ctx, "tasks.auto");
  assert.equal(first.outcome, "ok", first.detail);
  assert.deepEqual((await ours()).map((t) => [t.link_ref, t.assignee]), [["AUTO-P1", mona], ["AUTO-P2", null]]);
  assert.match(first.detail, /left unassigned because the store has no manager/);
  assert.equal((await store.query("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'assigned' AND body LIKE 'AUTO-P1:%'", [mona])).length, 1, "Mona is told once");

  await runJob(ctx, "tasks.auto");
  assert.equal((await ours()).length, 2, "an open task holds the issue");

  const p1 = (await ours())[0];
  await store.run("UPDATE tasks SET status = 'done' WHERE id = ?", [p1.id]);
  await runJob(ctx, "tasks.auto");
  assert.equal((await ours()).length, 2, "done, but inside the repeat days");

  /* as if it had been raised eight days ago: its time and the day in its key */
  await store.run("UPDATE tasks SET created_at = ?, dedupe_key = REPLACE(dedupe_key, ?, ?) WHERE id = ?",
    [now - 8 * 86_400_000, `:${today}`, `:${ctx.u.addDays(today, -8)}`, p1.id]);
  await runJob(ctx, "tasks.auto");
  assert.deepEqual((await ours()).map((t) => t.link_ref), ["AUTO-P1", "AUTO-P1", "AUTO-P2"], "back after the repeat days");
});

test("a store network nobody has checked in from for the set days is removed and logged; recent ones stay; 0 keeps them", async () => {
  const ctx = await buildCtx();
  const { store } = ctx;
  const now = Date.now(), DAY = 86_400_000;
  const shop = (await store.one<{ code: string }>("SELECT code FROM locations WHERE kind IN ('store','branch') ORDER BY code LIMIT 1"))!.code;
  const add = (address: string, addedDaysAgo: number, matchedDaysAgo: number | null) => store.run(
    "INSERT INTO location_networks (location_code, address, label, added_at, last_matched_at) VALUES (?, ?, 'Shop Wi-Fi', ?, ?)",
    [shop, address, now - addedDaysAgo * DAY, matchedDaysAgo === null ? null : now - matchedDaysAgo * DAY]);
  await add("198.51.100.10", 90, null);     // added long ago, never used
  await add("198.51.100.11", 90, 70);       // used, but not for 70 days
  await add("198.51.100.12", 90, 3);        // used this week
  await add("198.51.100.13", 5, null);      // new, not used yet
  const left = async () => (await store.query<{ address: string }>(
    "SELECT address FROM location_networks WHERE address LIKE '198.51.100.%' ORDER BY address")).map((r) => r.address);
  const setDays = async (v: string) => {
    await store.run("INSERT INTO settings (key, value, updated_at) VALUES ('people.networkExpiryDays', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [v, now]);
    store.invalidateSettings();
  };

  await setDays("0");
  assert.match((await runJob(ctx, "people.networks")).detail, /kept until somebody removes them/);
  assert.equal((await left()).length, 4, "0 keeps every network");

  await setDays("60");
  const run = await runJob(ctx, "people.networks");
  assert.equal(run.outcome, "ok", run.detail);
  assert.deepEqual(await left(), ["198.51.100.12", "198.51.100.13"], "the two unused for 60 days go");
  assert.equal((await store.query("SELECT 1 FROM audit WHERE action = 'people.network.expired' AND target LIKE ?", [`${shop} 198.51.100.1%`])).length, 2, "each removal is on the record");
});

test("two instances run a job once per interval, and one plan at a time", async () => {
  const ctx = await buildCtx();
  const t0 = 1_800_000_000_000 - (1_800_000_000_000 % 900_000); // the start of a 15-minute interval
  assert.equal(await claimSlot(ctx, "x.test", "15m", t0 + 1_000), true, "the first instance takes the interval");
  assert.equal(await claimSlot(ctx, "x.test", "15m", t0 + 600_000), false, "the second, later in it, does not");
  assert.equal(await claimSlot(ctx, "x.test", "15m", t0 + 900_000), true, "the next interval is free again");

  const runs = async () => Number((await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM plan_runs"))?.n);
  const before = await runs();
  await ctx.store.run("INSERT INTO job_marks (key, at) VALUES ('lock:plan', ?)", [Date.now() + 60_000]);
  await ctx.runPlan();
  assert.equal(await runs(), before, "another instance holds the plan, so this one does not start");
  await ctx.store.run("UPDATE job_marks SET at = ? WHERE key = 'lock:plan'", [Date.now() - 1]);
  await ctx.runPlan();
  assert.equal(await runs(), before + 1, "an expired lease is taken over");
  assert.ok(!(await ctx.store.one("SELECT key FROM job_marks WHERE key = 'lock:plan'")), "and released after the run");
});
