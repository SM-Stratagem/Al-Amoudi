/** §10 / §16.7 — the background jobs. Every one is listed on System status
 *  with its last run, duration and outcome. A job that has never run shows
 *  "not started", never a fake green tick. */

export interface JobDef { key: string; label: string; every: string; what: string }

export const JOB_DEFS: JobDef[] = [
  { key: "email.queue", label: "Send the email queue", every: "30s", what: "Sends anything waiting to go out." },
  { key: "health", label: "Health checks and alerts", every: "1m", what: "Looks for anything broken and raises an alert." },
  { key: "plan.run", label: "Re-plan every hour", every: "60m", what: "Rebuilds the reorder plan from the latest stock and sales, even if nothing changed." },
  { key: "plan.leadtimes", label: "Keep plan lead times in step", every: "2m", what: "Re-reads the lead-time settings into the plan." },
  { key: "digest.check", label: "Daily digest check", every: "5m", what: "Decides whether today's digest is due." },
  { key: "backup.check", label: "Backup check", every: "10m", what: "Confirms the last backup finished." },
  { key: "followups", label: "Follow-up reminders", every: "15m", what: "Reminds account managers about due follow-ups." },
  { key: "recurring", label: "Recurring task rules", every: "15m", what: "Creates this period's task for each rule, once." },
  { key: "connector.sync", label: "Connector sync", every: "15m", what: "Pulls anything new from a connected source." },
  { key: "tasks.duesoon", label: "Due-soon tasks", every: "30m", what: "Tells people about tasks due shortly." },
  { key: "tasks.overdue", label: "Overdue tasks", every: "30m", what: "Tells people about tasks past their date." },
  { key: "tasks.auto", label: "Automatic tasks", every: "30m", what: "Raises tasks from priority lists, when switched on." },
  { key: "errors.retention", label: "Error retention", every: "30m", what: "Clears errors older than the retention window." },
  { key: "accounts.cleanup", label: "Account clean-up", every: "1h", what: "Ends sessions past their time and clears lockouts." },
  { key: "kpi.snapshot", label: "KPI snapshot", every: "1h", what: "Records where each KPI stands today." },
  { key: "scorecard", label: "Monthly scorecard", every: "1h", what: "Sends the customer scorecard on its day." },
  { key: "feeds.cleanup", label: "Feed clean-up", every: "1h", what: "Prunes staged connector rows past retention." },
  { key: "uploads.cleanup", label: "Upload clean-up", every: "1h", what: "Removes part-finished uploads." },
  { key: "plan.prune", label: "Prune plan lines", every: "6h", what: "Drops plan lines for parts that no longer need one." },
  { key: "audit.prune", label: "Prune the activity log", every: "daily", what: "Removes rows older than 730 days." },
  { key: "integrity", label: "Integrity check", every: "daily", what: "Checks the database reads back cleanly." },
  { key: "heartbeat", label: "Heartbeat", every: "60s", what: "Pings the monitor, only when a URL is set." },
];

/* ---------------------------------------------------------------- runner
 *
 * Only jobs with real work behind them are scheduled. The rest stay "not
 * started" on System status, which is the truth: no email queue, digest,
 * backup or connector runner exists yet to call.
 *
 * ponytail: one in-process timer per job, so run ONE app instance. Two
 * replicas would both run every job; add a pg advisory lock before scaling out. */

import type { Ctx } from "./types.ts";

const DAY = 86_400_000;

/** A handler returns a short note, or null to skip recording (nothing to do and nothing configured). */
type Handler = (ctx: Ctx) => Promise<string | null>;

export const HANDLERS: Record<string, Handler> = {
  "accounts.cleanup": async (ctx) => {
    const { store } = ctx;
    const now = Date.now();
    await ctx.auth(); // makes sure Better Auth's tables exist
    const s = await store.run('DELETE FROM session WHERE "expiresAt" < ?', [new Date(now).toISOString()]);
    const l = await store.run(
      "UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE locked_until IS NOT NULL AND locked_until < ?", [now]);
    return `${s.changes} sessions ended, ${l.changes} lockouts cleared`;
  },

  "plan.run": async (ctx) => {
    await ctx.runPlan();
    const p = await ctx.getPlan();
    return `${p.lines ?? 0} plan lines`;
  },

  "errors.retention": async ({ store }) => {
    const r = await store.run("DELETE FROM errors WHERE at < ?", [Date.now() - 30 * DAY]);
    return `${r.changes} errors cleared`;
  },

  "audit.prune": async ({ store }) => {
    const r = await store.run("DELETE FROM audit WHERE at < ?", [Date.now() - 730 * DAY]);
    return `${r.changes} rows removed`;
  },

  "recurring": async ({ store, todayIso, u }) => {
    const today = todayIso();
    const rules = await store.query<{ id: number; title: string; cadence: string; assignee: number | null; priority: string | null; last_run_period: string | null }>(
      "SELECT id, title, cadence, assignee, priority, last_run_period FROM recurring_rules WHERE paused = 0");
    let made = 0;
    for (const r of rules) {
      /* same period key as the "run now" button in modules/tasks.ts */
      const period = r.cadence === "weekly" ? `${today.slice(0, 7)}-W${Math.ceil(Number(today.slice(8, 10)) / 7)}` : today.slice(0, 7);
      if (r.last_run_period === period) continue;
      await store.tx(async (t) => {
        await t.run(
          `INSERT INTO tasks (title, priority, status, due_on, assignee, created_by, created_at, updated_at, recurring_id, dedupe_key)
           VALUES (?, ?, 'todo', ?, ?, NULL, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
          [r.title, r.priority ?? "normal", u.addDays(today, 7), r.assignee, Date.now(), Date.now(), r.id, `recurring-${r.id}-${period}`]);
        await t.run("UPDATE recurring_rules SET last_run_period = ? WHERE id = ?", [period, r.id]);
      });
      made += 1;
    }
    return `${made} tasks created`;
  },

  "integrity": async ({ store }) => {
    if (store.dialect === "sqlite") {
      const r = await store.one<{ integrity_check: string }>("PRAGMA integrity_check");
      if (r?.integrity_check !== "ok") throw new Error(`integrity_check said: ${r?.integrity_check}`);
    } else {
      await store.one("SELECT 1 AS ok");
    }
    return "reads back cleanly";
  },

  "heartbeat": async () => {
    const url = process.env.PF_HEARTBEAT_URL;
    if (!url) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`monitor answered ${res.status}`);
    return "pinged";
  },
};

export function everyMs(every: string): number {
  if (every === "daily") return DAY;
  const m = /^(\d+)(s|m|h)$/.exec(every);
  if (!m) throw new Error(`bad job interval: ${every}`);
  return Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[m[2] as "s" | "m" | "h"];
}

/** Run one job now and record it on the jobs table. Never throws. */
export async function runJob(ctx: Ctx, def: JobDef): Promise<void> {
  const handler = HANDLERS[def.key];
  if (!handler) return;
  const started = Date.now();
  let outcome = "ok";
  try {
    const note = await handler(ctx);
    if (note === null) return;
  } catch (e) {
    outcome = "failed";
    console.error(`[jobs] ${def.key} failed:`, e instanceof Error ? e.message : e);
  }
  try {
    await ctx.store.run(
      `INSERT INTO jobs (key, label, every, last_run_at, duration_ms, outcome) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET last_run_at = excluded.last_run_at, duration_ms = excluded.duration_ms, outcome = excluded.outcome`,
      [def.key, def.label, def.every, started, Date.now() - started, outcome]);
  } catch (e) {
    console.error(`[jobs] could not record ${def.key}:`, e instanceof Error ? e.message : e);
  }
}

let started = false;

/** Start every job that has a handler. Safe to call twice. Returns a stop function. */
export function startJobs(ctx: Ctx): () => void {
  if (started) return () => {};
  started = true;
  const timers: ReturnType<typeof setInterval>[] = [];
  for (const def of JOB_DEFS) {
    if (!HANDLERS[def.key]) continue;
    let running = false; // a slow run is skipped, not stacked
    const tick = async () => {
      if (running) return;
      running = true;
      try { await runJob(ctx, def); } finally { running = false; }
    };
    const t = setInterval(tick, everyMs(def.every));
    t.unref();
    timers.push(t);
    setTimeout(tick, 5_000).unref(); // first run shortly after boot
  }
  return () => { timers.forEach(clearInterval); started = false; };
}
