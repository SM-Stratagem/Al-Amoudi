/** §10 / §16.7 — the background jobs. Every one is listed on System status
 *  with its last run, duration and outcome. A job that has never run shows
 *  "not started", never a fake green tick.
 *
 *  The ones marked `runnable` have a real body below. startJobs() runs each at
 *  its own interval inside the one server process (Railway), and /admin →
 *  Maintenance can run any of them by hand. The rest are listed honestly as
 *  not started until something runs them.
 *
 *  ponytail: one in-process timer per job, so run ONE app instance. Two
 *  replicas would both run every job; add a pg advisory lock before scaling out. */
import type { Ctx } from "./types.ts";
import { logError } from "./errorlog.ts";
import { hrRecipients, notify } from "./people.ts";
import { pushPending } from "./messaging.ts";
import { legacyRecurringPeriod, recurringPeriod } from "./util.ts";

export interface JobDef { key: string; label: string; every: string; what: string; runnable?: boolean }

export const JOB_DEFS: JobDef[] = [
  { key: "email.queue", label: "Send the email queue", every: "30s", what: "Sends anything waiting to go out." },
  { key: "health", label: "Health checks and alerts", every: "1m", what: "Looks for anything broken and raises an alert." },
  { key: "plan.run", label: "Re-plan every hour", every: "60m", what: "Rebuilds the reorder plan from the latest stock and sales, even if nothing changed.", runnable: true },
  { key: "plan.leadtimes", label: "Keep plan lead times in step", every: "2m", what: "Re-reads the lead-time settings into the plan." },
  { key: "digest.check", label: "Daily digest check", every: "5m", what: "Decides whether today's digest is due." },
  { key: "backup.check", label: "Backup check", every: "10m", what: "Confirms the last backup finished." },
  { key: "followups", label: "Follow-up reminders", every: "15m", what: "Reminds account managers about due follow-ups." },
  { key: "recurring", label: "Recurring task rules", every: "15m", what: "Creates this period's task for each rule, once.", runnable: true },
  { key: "connector.sync", label: "Connector sync", every: "15m", what: "Pulls anything new from a connected source." },
  { key: "tasks.duesoon", label: "Due-soon tasks", every: "30m", what: "Tells people about tasks due shortly." },
  { key: "tasks.overdue", label: "Overdue tasks", every: "30m", what: "Tells people about tasks past their date." },
  { key: "tasks.auto", label: "Automatic tasks", every: "30m", what: "Raises tasks from priority lists, when switched on." },
  { key: "errors.retention", label: "Error retention", every: "daily", what: "Clears errors older than 30 days.", runnable: true },
  { key: "accounts.cleanup", label: "Account clean-up", every: "daily", what: "Ends sessions past their time, clears expired lockouts and old sign-in links.", runnable: true },
  { key: "idempotency.cleanup", label: "Retry-key clean-up", every: "daily", what: "Forgets the double-tap guard for actions older than a day.", runnable: true },
  { key: "people.visas", label: "Visa expiry reminders", every: "daily", what: "Tells HR about visas running out in 60, 30, 14 and 7 days, and those already out.", runnable: true },
  { key: "notifications.push", label: "Push notifications to devices", every: "daily", what: "Sends any notification from the last hour that has not reached the person's devices yet. Every saved change does this too.", runnable: true },
  { key: "messaging.cleanup", label: "Code and message clean-up", every: "daily", what: "Forgets one-time codes older than a day and message log rows older than 90 days.", runnable: true },
  { key: "kpi.snapshot", label: "KPI snapshot", every: "1h", what: "Records where each KPI stands today." },
  { key: "scorecard", label: "Monthly scorecard", every: "1h", what: "Sends the customer scorecard on its day." },
  { key: "feeds.cleanup", label: "Feed clean-up", every: "1h", what: "Prunes staged connector rows past retention." },
  { key: "uploads.cleanup", label: "Upload clean-up", every: "1h", what: "Removes part-finished uploads." },
  { key: "plan.prune", label: "Prune plan lines", every: "6h", what: "Drops plan lines for parts that no longer need one." },
  { key: "audit.prune", label: "Prune the activity log", every: "daily", what: "Removes rows older than 730 days.", runnable: true },
  { key: "integrity", label: "Integrity check", every: "daily", what: "Checks the database reads back cleanly.", runnable: true },
  { key: "heartbeat", label: "Heartbeat", every: "60s", what: "Pings the monitor, only when a URL is set.", runnable: true },
];

export const RUNNABLE_JOBS = JOB_DEFS.filter((j) => j.runnable).map((j) => j.key);

const DAY = 86_400_000;
export const ERROR_RETENTION_DAYS = 30;
const AUDIT_RETENTION_DAYS = 730;
const MESSAGE_LOG_DAYS = 90;
/* How far ahead HR hears about a visa, and how often after that. Each
   threshold is said once per person per expiry date, not every morning. */
const VISA_THRESHOLDS = [60, 30, 14, 7, 0];

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

type JobBody = (ctx: Ctx) => Promise<string>;

const BODIES: Record<string, JobBody> = {
  async "plan.run"(ctx) {
    await ctx.runPlan();
    const p = await ctx.getPlan();
    return `${plural(p.lines ?? 0, "plan line")} written.`;
  },

  async "recurring"({ store, todayIso, u }) {
    const today = todayIso();
    const rules = await store.query<{ id: number; title: string; cadence: string; assignee: number | null; priority: string | null; last_run_period: string | null }>(
      "SELECT id, title, cadence, assignee, priority, last_run_period FROM recurring_rules WHERE paused = 0");
    let made = 0;
    for (const r of rules) {
      /* same period key as the "run now" button in modules/tasks.ts */
      const period = recurringPeriod(r.cadence, today);
      if (r.last_run_period === period || r.last_run_period === legacyRecurringPeriod(r.cadence, today)) continue;
      await store.tx(async (t) => {
        await t.run(
          `INSERT INTO tasks (title, priority, status, due_on, assignee, created_by, created_at, updated_at, recurring_id, dedupe_key)
           VALUES (?, ?, 'todo', ?, ?, NULL, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
          [r.title, r.priority ?? "normal", u.addDays(today, 7), r.assignee, Date.now(), Date.now(), r.id, `recurring-${r.id}-${period}`]);
        await t.run("UPDATE recurring_rules SET last_run_period = ? WHERE id = ?", [period, r.id]);
      });
      made += 1;
    }
    return `${plural(made, "task")} created.`;
  },

  async "integrity"({ store }) {
    if (store.dialect === "sqlite") {
      const r = await store.one<{ integrity_check: string }>("PRAGMA integrity_check");
      if (r?.integrity_check !== "ok") throw new Error(`integrity_check said: ${r?.integrity_check}`);
    } else {
      await store.one("SELECT 1 AS ok");
    }
    return "The database reads back cleanly.";
  },

  async "heartbeat"() {
    const url = process.env.PF_HEARTBEAT_URL;
    if (!url) return "No monitor URL is set (PF_HEARTBEAT_URL), so nothing was pinged.";
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`monitor answered ${res.status}`);
    return "Pinged the monitor.";
  },

  async "errors.retention"(ctx) {
    const r = await ctx.store.run("DELETE FROM errors WHERE at < ?", [Date.now() - ERROR_RETENTION_DAYS * DAY]);
    return `${plural(r.changes, "error")} older than ${ERROR_RETENTION_DAYS} days cleared.`;
  },

  async "accounts.cleanup"(ctx) {
    const now = Date.now();
    const sessions = await ctx.store.run("DELETE FROM sessions WHERE expires_at < ?", [now]);
    const locks = await ctx.store.run(
      "UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE locked_until IS NOT NULL AND locked_until < ?", [now]);
    const links = await ctx.store.run(
      "DELETE FROM password_tokens WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)", [now - 30 * DAY, now - 30 * DAY]);
    await ctx.store.run("DELETE FROM auth_throttle WHERE window_start < ?", [now - DAY]);
    return `${plural(sessions.changes, "expired session")} ended, ${plural(locks.changes, "lockout")} cleared, ${plural(links.changes, "old sign-in link")} removed.`;
  },

  async "idempotency.cleanup"(ctx) {
    const r = await ctx.store.run("DELETE FROM idempotency WHERE at < ?", [Date.now() - DAY]);
    return `${plural(r.changes, "retry key")} older than a day forgotten.`;
  },

  async "audit.prune"(ctx) {
    const r = await ctx.store.run("DELETE FROM audit WHERE at < ?", [Date.now() - AUDIT_RETENTION_DAYS * DAY]);
    return `${plural(r.changes, "activity row")} older than ${AUDIT_RETENTION_DAYS} days removed.`;
  },

  async "notifications.push"(ctx) {
    const r = await pushPending(ctx);
    return r.notifications === 0
      ? "Nothing waiting to go to a device."
      : `${plural(r.notifications, "notification")} sent to ${plural(r.delivered, "device")}.`;
  },

  async "messaging.cleanup"(ctx) {
    const now = Date.now();
    const codes = await ctx.store.run("DELETE FROM otp_codes WHERE created_at < ?", [now - DAY]);
    const log = await ctx.store.run("DELETE FROM message_log WHERE at < ?", [now - MESSAGE_LOG_DAYS * DAY]);
    return `${plural(codes.changes, "old code")} and ${plural(log.changes, "message log row")} removed.`;
  },

  async "people.visas"(ctx) {
    const today = ctx.todayIso();
    const horizon = ctx.u.addDays(today, VISA_THRESHOLDS[0]);
    const rows = await ctx.store.query<{ code: string; name: string; company_code: string; visa_expires_on: string }>(
      `SELECT code, name, company_code, visa_expires_on FROM employees
        WHERE status <> 'left' AND visa_expires_on IS NOT NULL AND visa_expires_on <> '' AND visa_expires_on <= ?`,
      [horizon]);
    let told = 0;
    const hrBy = new Map<string, number[]>();
    for (const e of rows) {
      const expires = String(e.visa_expires_on).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) continue;
      const days = ctx.u.daysBetween(today, expires);
      const threshold = days < 0 ? 0 : VISA_THRESHOLDS.filter((t) => days <= t).pop() ?? null;
      if (threshold === null) continue;
      const company = String(e.company_code);
      if (!hrBy.has(company)) hrBy.set(company, await hrRecipients(ctx.store, company));
      const hr = hrBy.get(company) ?? [];
      /* Nobody to tell yet: leave it unmarked, so it is said once HR exists. */
      if (hr.length === 0) continue;
      const mark = `visa:${e.code}:${expires}:${threshold}`;
      /* The mark is taken first: a second run on the same day (the cron and
         a manual run) finds it and says nothing twice. */
      const took = await ctx.store.run(
        "INSERT INTO job_marks (key, at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING", [mark, Date.now()]);
      if (took.changes === 0) continue;
      const when = days < 0 ? `ran out on ${expires}` : days === 0 ? "runs out today" : `runs out in ${plural(days, "day")}, on ${expires}`;
      await notify(ctx.store, hr, {
        kind: "visa",
        title: `${e.name}'s visa ${days < 0 ? "has run out" : "is running out"}`,
        body: `The visa for ${e.name} (${e.code}) ${when}.`,
        linkKind: "employee", linkRef: String(e.code),
      });
      told++;
    }
    if (rows.length === 0) return `No visa on record runs out in the next ${VISA_THRESHOLDS[0]} days.`;
    return told === 0
      ? `Nothing new to tell HR. ${plural(rows.length, "visa")} inside ${VISA_THRESHOLDS[0]} days, already reported or with no HR to tell.`
      : `HR told about ${plural(told, "visa")} running out.`;
  },
};

export interface JobRun { key: string; label: string; outcome: "ok" | "failed"; detail: string; durationMs: number; at: number }

/** Run one job and record how it went, whatever happens. */
export async function runJob(ctx: Ctx, key: string, source: "cron" | "console" = "console"): Promise<JobRun> {
  const def = JOB_DEFS.find((j) => j.key === key);
  const body = BODIES[key];
  if (!def || !body) throw new Error(`No job called ${key}`);
  const started = Date.now();
  let outcome: JobRun["outcome"] = "ok";
  let detail: string;
  try {
    detail = await body(ctx);
  } catch (e) {
    outcome = "failed";
    detail = e instanceof Error ? e.message : String(e);
    await logError({
      route: `job ${key}`, message: detail, source: source === "cron" ? "cron" : "job",
      stack: e instanceof Error ? e.stack ?? null : null,
    }, ctx.store);
  }
  const durationMs = Date.now() - started;
  await ctx.store.run(
    `INSERT INTO jobs (key, label, every, last_run_at, duration_ms, outcome, detail) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET label = excluded.label, every = excluded.every, last_run_at = excluded.last_run_at,
       duration_ms = excluded.duration_ms, outcome = excluded.outcome, detail = excluded.detail`,
    [key, def.label, def.every, started, durationMs, outcome, `${detail.slice(0, 480)}${source === "cron" ? "" : " (run by hand)"}`],
  ).catch(() => {});
  return { key, label: def.label, outcome, detail, durationMs, at: started };
}

/** Every daily job, one after another. One failing does not stop the rest. */
export async function runDaily(ctx: Ctx, source: "cron" | "console" = "cron"): Promise<JobRun[]> {
  const out: JobRun[] = [];
  for (const key of RUNNABLE_JOBS) out.push(await runJob(ctx, key, source));
  return out;
}

export function everyMs(every: string): number {
  if (every === "daily") return DAY;
  const m = /^(\d+)(s|m|h)$/.exec(every);
  if (!m) throw new Error(`bad job interval: ${every}`);
  return Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[m[2] as "s" | "m" | "h"];
}

let scheduled = false;

/** Start every runnable job on its own interval. Safe to call twice. */
export function startJobs(ctx: Ctx): void {
  if (scheduled) return;
  scheduled = true;
  for (const def of JOB_DEFS) {
    if (!def.runnable) continue;
    let running = false; // a slow run is skipped, not stacked
    const tick = async () => {
      if (running) return;
      running = true;
      try { await runJob(ctx, def.key, "cron"); } finally { running = false; }
    };
    setInterval(tick, everyMs(def.every)).unref();
    setTimeout(tick, 5_000).unref(); // first run shortly after boot
  }
}
