/** §10 / §16.7 — the background jobs. Every one is listed on System status
 *  with its last run, duration and outcome. A job that has never run shows
 *  "not started", never a fake green tick.
 *
 *  The ones marked `runnable` have a real body below. startJobs() runs each at
 *  its own interval inside the one server process (Railway), and /admin →
 *  Maintenance can run any of them by hand. The rest say what they wait on
 *  and show as not started.
 *
 *  Every instance keeps its own timers, and each tick first claims its
 *  interval in job_marks (claimSlot), so with two or more instances a job
 *  still runs once per interval. */
import type { Ctx } from "./types.ts";
import { logError } from "./errorlog.ts";
import { auditAnon } from "./audit.ts";
import { HR, hrRecipients, leaveLeft, leaveYearStart, notify, TZ } from "./people.ts";
import { pushPending } from "./messaging.ts";
import { purgeStaged } from "./ingest.ts";
import { measureEveryone } from "./kpimeasure.ts";
import { backupStatus } from "./backup.ts";
import { featuresOff, jobOff } from "../lib/domain/features.ts";
import { esc, mailConfig, queueMail, sendQueue } from "./mailer.ts";
import type { SessionUser } from "./types.ts";
import { legacyRecurringPeriod, recurringPeriod } from "./util.ts";

export interface JobDef { key: string; label: string; every: string; what: string; runnable?: boolean }

export const JOB_DEFS: JobDef[] = [
  { key: "plan.run", label: "Re-plan every hour", every: "60m", what: "Rebuilds the reorder plan from the latest stock, sales and lead-time settings, and drops lines no longer needed.", runnable: true },
  { key: "recurring", label: "Recurring task rules", every: "15m", what: "Creates this period's task for each rule, once.", runnable: true },
  { key: "tasks.duesoon", label: "Due-soon tasks", every: "30m", what: "Tells people about their tasks due today or tomorrow, once per task.", runnable: true },
  { key: "tasks.overdue", label: "Overdue tasks", every: "30m", what: "Tells people about their tasks past their date, once per task.", runnable: true },
  { key: "followups", label: "Follow-up reminders", every: "15m", what: "Reminds account managers about customer follow-ups that are due, once per date.", runnable: true },
  { key: "kpi.snapshot", label: "KPI snapshot", every: "1h", what: "Records where each KPI stands today.", runnable: true },
  { key: "health", label: "Health checks and alerts", every: "5m", what: "Tells the platform administrators about new errors and failed jobs, at most once an hour.", runnable: true },
  { key: "batches.stuck", label: "Interrupted batches", every: "15m", what: "Marks a Wisdom batch or run left running by a restart as failed, so it shows and can be sent again.", runnable: true },
  { key: "tasks.auto", label: "Automatic tasks", every: "30m", what: "When switched on in Settings, raises a task for each serious row on a store's priority list and gives it to that store's manager.", runnable: true },
  { key: "feed.watch", label: "Quiet feeds", every: "1h", what: "Tells the people who manage data, once a day, about a shop Wisdom has stopped sending sales for, and about rows waiting in quarantine.", runnable: true },
  { key: "feeds.cleanup", label: "Feed clean-up", every: "1h", what: "Drops staged Wisdom rows published more than 14 days ago.", runnable: true },
  { key: "errors.retention", label: "Error retention", every: "daily", what: "Clears errors older than 30 days.", runnable: true },
  { key: "accounts.cleanup", label: "Account clean-up", every: "daily", what: "Ends sessions past their time, clears expired lockouts and old sign-in links.", runnable: true },
  { key: "idempotency.cleanup", label: "Retry-key clean-up", every: "daily", what: "Forgets the double-tap guard for actions older than a day.", runnable: true },
  { key: "people.visas", label: "Visa expiry reminders", every: "daily", what: "Tells HR about visas running out in 60, 30, 14 and 7 days, and those already out.", runnable: true },
  { key: "people.documents", label: "Paper expiry reminders", every: "daily", what: "Tells HR about a passport, Emirates ID, labour card, insurance or contract running out in 60, 30, 14 and 7 days, and those already out.", runnable: true },
  { key: "people.absent", label: "No-shows", every: "1h", what: "When switched on in Settings, marks absent somebody who uses check-in and did not check in yesterday, unless it was their day off, a holiday or leave.", runnable: true },
  { key: "people.networks", label: "Store network clean-up", every: "daily", what: "Removes a store network nobody has checked in from for the days set in Settings, and tells that company's HR.", runnable: true },
  { key: "people.leaveyear", label: "Leave year", every: "daily", what: "On each person's work anniversary, carries unused annual leave (up to the setting) into a fresh year.", runnable: true },
  { key: "notifications.push", label: "Push notifications to devices", every: "daily", what: "Sends any notification from the last hour that has not reached the person's devices yet. Every saved change does this too.", runnable: true },
  { key: "messaging.cleanup", label: "Code and message clean-up", every: "daily", what: "Forgets one-time codes older than a day, message log rows older than 90 days and reminder marks older than 180 days.", runnable: true },
  { key: "audit.prune", label: "Prune the activity log", every: "daily", what: "Removes rows older than 730 days.", runnable: true },
  { key: "backup.check", label: "Backup reminder", every: "daily", what: "Reminds the platform administrators, once a day, when no backup has been downloaded for the days set in Settings.", runnable: true },
  { key: "integrity", label: "Integrity check", every: "daily", what: "Checks the database reads back cleanly.", runnable: true },
  { key: "heartbeat", label: "Heartbeat", every: "60s", what: "Pings the monitor, only when a URL is set.", runnable: true },
  { key: "email.queue", label: "Send the email queue", every: "30s", what: "Sends queued email the way Settings → Email says, within the hourly limit, retrying on the backoff.", runnable: true },
  { key: "digest.check", label: "Daily digest", every: "5m", what: "At the hour in Settings, emails each person with an email address their open tasks and unread notifications.", runnable: true },
  { key: "scorecard", label: "Monthly scorecard", every: "1h", what: "When switched on, emails each customer's primary contact what they bought last month, on the day in Settings.", runnable: true },
];

export const RUNNABLE_JOBS = JOB_DEFS.filter((j) => j.runnable).map((j) => j.key);

const DAY = 86_400_000;
export const ERROR_RETENTION_DAYS = 30;
const AUDIT_RETENTION_DAYS = 730;
const MESSAGE_LOG_DAYS = 90;
const MARK_DAYS = 180;
/* The priority lists whose rows belong to one store, and how to read the
   store off a row. The rest (shipments, customers, unmatched codes, tasks)
   have no store manager to give a task to. */
const STORE_LISTS: Record<string, (row: Record<string, unknown>) => unknown> = {
  reorder_now: (r) => r.locationCode, lost_sales: (r) => r.locationCode,
  overstock: (r) => r.locationCode, eo: (r) => r.locationCode, branch_stockout: (r) => r.code,
};
const SEVERITY_RANK: Record<string, number> = { medium: 1, high: 2, critical: 3 };
/* The lists are built as somebody who sees every store, with no request behind it. */
const SYSTEM: SessionUser = {
  id: 0, name: "Automatic tasks", email: null, username: null, phone: null, mustChangePassword: false,
  role: "system", roleLabel: "System", permissions: [],
  scope: { companies: null, regions: null, locations: null, customers: null }, via: null,
};
/* A batch still "running" after this was cut off by a restart. Same window
   ingest.ts allows before it lets the batch be sent again. */
const STUCK_MS = 10 * 60_000;

/** Take a once-only mark. False when it was already taken, so a reminder is
 *  said once whether the timer or a person runs the job. */
async function once(ctx: Ctx, key: string): Promise<boolean> {
  return (await ctx.store.run("INSERT INTO job_marks (key, at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING", [key, Date.now()])).changes > 0;
}

/** Tell each assignee about their open tasks matching `where`, once per task and due date. */
async function remindTasks(ctx: Ctx, mark: string, where: string, params: string[], title: (t: string) => string): Promise<number> {
  const rows = await ctx.store.query<{ id: number; title: string; due_on: string; assignee: number }>(
    `SELECT id, title, due_on, assignee FROM tasks
      WHERE assignee IS NOT NULL AND status NOT IN ('done', 'cancelled') AND ${where}`, params);
  let told = 0;
  for (const t of rows) {
    if (!(await once(ctx, `${mark}:${t.id}:${t.due_on}`))) continue;
    await notify(ctx.store, [Number(t.assignee)], {
      kind: "task", title: title(String(t.due_on)), body: t.title, linkKind: "task", linkRef: String(t.id),
    });
    told++;
  }
  return told;
}
/* How far ahead HR hears about a visa, and how often after that. Each
   threshold is said once per person per expiry date, not every morning. */
/** Days before a paper runs out that HR is told, from Settings; 0 (run out) always. */
const thresholds = () => [...HR.reminderDays, 0];

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

type JobBody = (ctx: Ctx) => Promise<string>;

/** The time of day where the business is, as HH:MM. */
const localTime = (at = new Date()) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

const BODIES: Record<string, JobBody> = {
  async "email.queue"(ctx) { return sendQueue(ctx); },

  async "digest.check"(ctx) {
    const cfg = await mailConfig(ctx);
    if (!cfg.enabled || cfg.missing.length) return "Email is not set up (Settings → Email), so no digest.";
    if (!(await ctx.u.flag("email.digestEnabled", true))) return "The daily digest is switched off in Settings → Email.";
    const raw = (await ctx.store.setting("email.digestHour", "07:00")).trim().padStart(5, "0");
    const at = /^\d{2}:\d{2}$/.test(raw) ? raw : "07:00";
    const now = localTime();
    if (now < at) return `Goes at ${at}; it is ${now}.`;
    const today = ctx.todayIso();
    if (!(await once(ctx, `digest:${today}`))) return "Already sent today.";
    const limit = Math.max(1, await ctx.u.num("email.digestTasks", 15));
    const people = await ctx.store.query<{ id: number; name: string; email: string }>(
      "SELECT id, name, email FROM users WHERE active = 1 AND email IS NOT NULL AND email <> ''");
    const tasksOn = !featuresOff(await ctx.store.settings()).includes("tasks");
    let queued = 0;
    for (const p of people) {
      const open = !tasksOn ? [] : await ctx.store.query<{ title: string; due_on: string | null }>(
        `SELECT title, due_on FROM tasks WHERE assignee = ? AND status NOT IN ('done', 'cancelled')
          ORDER BY CASE WHEN due_on IS NULL THEN 1 ELSE 0 END, due_on, id`, [p.id]);
      const unread = Number((await ctx.store.one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", [p.id]))?.n ?? 0);
      if (open.length === 0 && unread === 0) continue;
      const overdue = open.filter((t) => t.due_on && t.due_on < today).length;
      const line = (t: { title: string; due_on: string | null }) =>
        `${t.title}${t.due_on ? ` (due ${t.due_on}${t.due_on < today ? ", overdue" : ""})` : ""}`;
      const shown = open.slice(0, limit);
      const more = open.length - shown.length;
      const link = cfg.appAddress ? `${cfg.appAddress}/dashboard${tasksOn ? "/tasks" : ""}` : "";
      const head = open.length ? `You have ${plural(open.length, "open task")}${overdue ? `, ${overdue} overdue` : ""}:` : tasksOn ? "You have no open tasks." : "";
      const tail = unread ? `You have ${plural(unread, "unread notification")}.` : "";
      const text = [`Good morning, ${p.name}.`, "", head, ...shown.map((t) => `- ${line(t)}`),
        ...(more > 0 ? [`and ${more} more.`] : []), "", tail, link ? `${tasksOn ? "Open your tasks" : "Open ESSAY"}: ${link}` : ""]
        .filter((l, i, all) => l !== "" || all[i - 1] !== "").join("\n").trim();
      const html = `<p>Good morning, ${esc(p.name)}.</p>${head ? `<p>${esc(head)}</p>` : ""}`
        + (shown.length ? `<ul>${shown.map((t) => `<li>${esc(line(t))}</li>`).join("")}</ul>` : "")
        + (more > 0 ? `<p>and ${more} more.</p>` : "") + (tail ? `<p>${esc(tail)}</p>` : "")
        + (link ? `<p><a href="${esc(link)}">${tasksOn ? "Open your tasks" : "Open ESSAY"}</a></p>` : "");
      const subject = open.length ? `Your day: ${plural(open.length, "open task")}${overdue ? `, ${overdue} overdue` : ""}` : `Your day: ${plural(unread, "unread notification")}`;
      if (await queueMail(ctx.store, { kind: "digest", dedupe: `digest:${p.id}:${today}`, to: p.email, subject, text, html })) queued++;
    }
    return `${plural(queued, "digest")} queued.`;
  },

  async "scorecard"(ctx) {
    if (!(await ctx.u.flag("outreach.scorecardEnabled", false))) return "The monthly scorecard is switched off in Settings → Customer outreach.";
    const cfg = await mailConfig(ctx);
    if (!cfg.enabled || cfg.missing.length) return "Email is not set up (Settings → Email), so no scorecard.";
    const today = ctx.todayIso();
    const day = Math.min(28, Math.max(1, await ctx.u.num("outreach.scorecardDay", 5)));
    if (Number(today.slice(8, 10)) < day) return `Goes on day ${day} of the month.`;
    const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
    const month = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    const lastYear = `${Number(month.slice(0, 4)) - 1}${month.slice(4)}`;
    const nameOf = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    const monthName = nameOf(month);
    if (!(await once(ctx, `scorecard:${month}`))) return `${monthName}'s scorecard is already sent.`;

    const contacts = await ctx.store.query<{ code: string; name: string; contact: string; email: string }>(
      `SELECT c.code, c.name, ct.name AS contact, ct.email FROM customers c
         JOIN contacts ct ON ct.customer_code = c.code AND ct.is_primary = 1
        WHERE c.status = 'active' AND ct.email IS NOT NULL AND ct.email <> ''`);
    const sums = new Map<string, { value: number; lines: number; parts: number }>();
    for (const r of await ctx.store.query<{ customer_code: string; month: string; value: number; lines: number; parts: number }>(
      `SELECT customer_code, month, SUM(COALESCE(value, 0)) AS value, COUNT(*) AS lines, COUNT(DISTINCT part_no) AS parts
         FROM movements WHERE kind IN ('sale', 'issue') AND month IN (?, ?) AND customer_code IS NOT NULL
        GROUP BY customer_code, month`, [month, lastYear])) {
      sums.set(`${r.customer_code}|${r.month}`, { value: Number(r.value), lines: Number(r.lines), parts: Number(r.parts) });
    }
    const top = new Map<string, Array<{ part: string; name: string; value: number }>>();
    for (const r of await ctx.store.query<{ customer_code: string; part_no: string; name: string | null; value: number }>(
      `SELECT m.customer_code, m.part_no, p.name, SUM(COALESCE(m.value, 0)) AS value
         FROM movements m LEFT JOIN parts p ON p.part_no = m.part_no
        WHERE m.kind IN ('sale', 'issue') AND m.month = ? AND m.customer_code IS NOT NULL
        GROUP BY m.customer_code, m.part_no, p.name`, [month])) {
      const list = top.get(r.customer_code) ?? [];
      list.push({ part: r.part_no, name: r.name ?? "", value: Number(r.value) });
      top.set(r.customer_code, list);
    }
    const aed = (n: number) => `AED ${Math.round(n).toLocaleString("en-GB")}`;
    const signOff = (await ctx.store.setting("email.senderName", "")).trim();
    let queued = 0;
    for (const c of contacts) {
      const now = sums.get(`${c.code}|${month}`);
      if (!now || now.value <= 0) continue;
      const before = sums.get(`${c.code}|${lastYear}`);
      const best = (top.get(c.code) ?? []).sort((a, b) => b.value - a.value).slice(0, 5);
      const vs = before && before.value > 0
        ? `In ${nameOf(lastYear)} it was ${aed(before.value)}.`
        : "";
      const head = `In ${monthName}, ${c.name} bought ${aed(now.value)} from us: ${plural(now.lines, "line")} across ${plural(now.parts, "part")}.`;
      const bestLines = best.map((b) => `${b.part}${b.name ? ` ${b.name}` : ""}: ${aed(b.value)}`);
      const text = [`Dear ${c.contact},`, "", head, vs, "", ...(best.length ? ["What you bought most:", ...bestLines.map((l) => `- ${l}`), ""] : []),
        "Thank you for your business.", signOff].filter((l, i, all) => l !== "" || all[i - 1] !== "").join("\n").trim();
      const html = `<p>Dear ${esc(c.contact)},</p><p>${esc(head)}${vs ? ` ${esc(vs)}` : ""}</p>`
        + (best.length ? `<p>What you bought most:</p><ul>${bestLines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "")
        + `<p>Thank you for your business.${signOff ? `<br>${esc(signOff)}` : ""}</p>`;
      if (await queueMail(ctx.store, { kind: "scorecard", dedupe: `scorecard:${c.code}:${month}`, to: c.email, subject: `Your purchases in ${monthName}`, text, html })) queued++;
    }
    return `${monthName}: ${plural(queued, "scorecard")} queued.`;
  },

  async "tasks.duesoon"(ctx) {
    const today = ctx.todayIso();
    const tomorrow = ctx.u.addDays(today, 1);
    const n = await remindTasks(ctx, "duesoon", "due_on IN (?, ?)", [today, tomorrow],
      (due) => due === today ? "A task of yours is due today" : "A task of yours is due tomorrow");
    return `${plural(n, "reminder")} about tasks due soon sent.`;
  },

  async "tasks.overdue"(ctx) {
    const n = await remindTasks(ctx, "overdue", "due_on < ?", [ctx.todayIso()], (due) => `A task of yours was due on ${due}`);
    return `${plural(n, "reminder")} about overdue tasks sent.`;
  },

  async "followups"(ctx) {
    if (!(await ctx.u.flag("outreach.followupReminders", true))) return "Follow-up reminders are switched off in Settings.";
    const rows = await ctx.store.query<{ code: string; name: string; next_followup_on: string; owner_user: number }>(
      `SELECT code, name, next_followup_on, owner_user FROM customers
        WHERE owner_user IS NOT NULL AND status = 'active' AND next_followup_on IS NOT NULL AND next_followup_on <= ?`,
      [ctx.todayIso()]);
    let told = 0;
    for (const c of rows) {
      const due = String(c.next_followup_on).slice(0, 10);
      if (!(await once(ctx, `followup:${c.code}:${due}`))) continue;
      await notify(ctx.store, [Number(c.owner_user)], {
        kind: "followup", title: `Follow up with ${c.name}`, body: `The follow-up was due on ${due}.`,
        linkKind: "customer", linkRef: String(c.code),
      });
      told++;
    }
    return `${plural(told, "follow-up reminder")} sent.`;
  },

  async "kpi.snapshot"(ctx) {
    const r = await measureEveryone(ctx);
    const msg = `${plural(r.measured, "KPI")} measured for ${plural(r.people, "person", "people")}`;
    if (r.failed) throw new Error(`${msg}; ${plural(r.failed, "person", "people")} could not be measured.`);
    return `${msg}.`;
  },

  async "health"(ctx) {
    const since = Date.now() - 60 * 60_000;
    const errors = Number((await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM errors WHERE at >= ?", [since]))?.n ?? 0);
    const failed = (await ctx.store.query<{ label: string }>(
      "SELECT label FROM jobs WHERE outcome = 'failed' AND last_run_at >= ? AND key <> 'health'", [since])).map((j) => j.label);
    if (errors === 0 && failed.length === 0) return "Nothing wrong in the last hour.";
    const what = [errors ? `${plural(errors, "error")} in the last hour` : null, failed.length ? `failed: ${failed.join(", ")}` : null]
      .filter(Boolean).join("; ");
    if (!(await once(ctx, `health:${new Date().toISOString().slice(0, 13)}`))) return `${what}. Already reported this hour.`;
    const admins = (await ctx.store.query<{ id: number }>(
      `SELECT usr.id FROM users usr JOIN roles r ON r.key = usr.role
        WHERE usr.active = 1 AND (',' || r.permissions || ',') LIKE '%,platform.admin,%'`)).map((a) => Number(a.id));
    if (admins.length === 0) return `${what}. No platform administrator to tell.`;
    await notify(ctx.store, admins, { kind: "health", title: "Something needs a look", body: `${what}.`, linkKind: "url", linkRef: "/admin" });
    return `${what}. Told ${plural(admins.length, "administrator")}.`;
  },

  async "feed.watch"(ctx) {
    const hours = await ctx.u.num("ingest.staleHours", 36);
    const now = Date.now();
    /* Only shops Wisdom has sent sales for: a shop still loaded by file is not "quiet". */
    const quiet = await ctx.store.query<{ location_code: string; name: string; last_at: number; last_date: string | null }>(
      `SELECT s.location_code, l.name, s.last_at, s.last_date FROM ingest_store_sync s JOIN locations l ON l.code = s.location_code
        WHERE s.connector = 'wisdom' AND s.kind = 'sales' AND l.active = 1 AND s.last_at < ?`, [now - hours * 3_600_000]);
    const held = Number((await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM staged_rows WHERE state = 'quarantined'"))?.n ?? 0);
    if (quiet.length === 0 && held === 0) return "Every shop Wisdom feeds is up to date, and nothing is held.";
    const what = [
      quiet.length ? `No sales from Wisdom for more than ${hours} hours: ${quiet.map((q) => `${q.name}${q.last_date ? ` (last ${q.last_date})` : ""}`).join(", ")}` : null,
      held ? `${plural(held, "row")} waiting in quarantine` : null,
    ].filter(Boolean).join(". ");
    /* once a day, and again only when the list of quiet shops changes */
    if (!(await once(ctx, `feed:${ctx.todayIso()}:${quiet.map((q) => q.location_code).sort().join(",")}:${held > 0 ? "held" : ""}`))) return `${what}. Already reported today.`;
    const people = (await ctx.store.query<{ id: number }>(
      `SELECT usr.id FROM users usr JOIN roles r ON r.key = usr.role
        WHERE usr.active = 1 AND (',' || r.permissions || ',') LIKE '%,data.manage,%'`)).map((a) => Number(a.id));
    if (people.length === 0) return `${what}. Nobody manages data to tell.`;
    await notify(ctx.store, people, { kind: "data", title: quiet.length ? "A shop's figures have stopped arriving" : "Rows are waiting in quarantine", body: `${what}.`, linkKind: "url", linkRef: "/dashboard/data" });
    return `${what}. Told ${plural(people.length, "person", "people")}.`;
  },

  async "batches.stuck"(ctx) {
    const before = Date.now() - STUCK_MS;
    const batches = await ctx.store.run(
      "UPDATE ingest_batches SET state = 'failed', result = NULL WHERE state = 'running' AND received_at < ?", [before]);
    const runs = await ctx.store.run(
      `UPDATE connector_runs SET outcome = 'failed', finished_at = ?, reason = 'Cut off by a restart before it finished. Send the batch again.'
        WHERE outcome = 'running' AND started_at < ?`, [Date.now(), before]);
    return `${plural(batches.changes, "batch", "batches")} and ${plural(runs.changes, "run")} left running marked failed.`;
  },


  async "tasks.auto"(ctx) {
    if (!(await ctx.u.flag("tasks.autoFromPriority", false))) return "Automatic tasks are switched off in Settings.";
    const cfg = await ctx.store.settings();
    const min = SEVERITY_RANK[cfg["tasks.autoMinSeverity"] ?? "critical"] ?? 3;
    const repeatMs = Math.max(1, Number(cfg["tasks.autoRepeatDays"] ?? 7) || 7) * DAY;
    const today = ctx.todayIso();
    /* A store's manager: an employee there with the manager role, still
       working, whose sign-in is on. The longest-standing sign-in wins a tie. */
    const managers = new Map<string, number>();
    for (const m of await ctx.store.query<{ location_code: string; id: number }>(
      `SELECT e.location_code, usr.id FROM employees e JOIN users usr ON usr.employee_code = e.code
        WHERE e.role = 'manager' AND e.status <> 'left' AND e.location_code IS NOT NULL AND usr.active = 1
        ORDER BY usr.id`)) {
      if (!managers.has(String(m.location_code))) managers.set(String(m.location_code), Number(m.id));
    }
    const build = ctx.mod.priority.build as (req: unknown, key: string, q: string | null) => Promise<Array<Record<string, unknown>>>;
    let made = 0, unassigned = 0;
    for (const [list, storeOf] of Object.entries(STORE_LISTS)) {
      const rows = await build({ method: "GET", path: "priority/list", query: {}, body: null, user: SYSTEM, headers: {} }, list, null);
      for (const row of rows) {
        const severity = String(row.severity ?? "medium");
        if ((SEVERITY_RANK[severity] ?? 0) < min) continue;
        /* The same key the Create task button uses, so a task made by hand
           counts; an automatic one adds the day, so the issue can come back. */
        const base = `priority:${list}:${String(row.id)}`;
        const like = `${base.replace(/[\\%_]/g, (c) => `\\${c}`)}:%`;
        const earlier = await ctx.store.one<{ open: number; last: number | null }>(
          `SELECT SUM(CASE WHEN status NOT IN ('done', 'cancelled') THEN 1 ELSE 0 END) AS open, MAX(created_at) AS last
             FROM tasks WHERE dedupe_key = ? OR dedupe_key LIKE ? ESCAPE '\\'`, [base, like]);
        if (Number(earlier?.open ?? 0) > 0) continue;
        if (earlier?.last && Date.now() - Number(earlier.last) < repeatMs) continue;
        const where = String(storeOf(row) ?? "");
        const assignee = managers.get(where) ?? null;
        const priority = severity === "critical" ? "urgent" : severity === "high" ? "high" : "normal";
        const dueKey = { urgent: "tasks.dueUrgentDays", high: "tasks.dueHighDays", normal: "tasks.dueNormalDays" }[priority];
        const label = String(row.partNo ?? row.name ?? row.key ?? row.id);
        const title = `${label}: ${String(row.locationName ?? row.name ?? where)}`.slice(0, 200);
        const r = await ctx.store.run(
          `INSERT INTO tasks (title, why, priority, status, due_on, assignee, created_by, created_at, updated_at,
                              link_kind, link_ref, link_label, source_list, dedupe_key)
           VALUES (?, ?, ?, 'todo', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING${ctx.store.dialect === "postgres" ? " RETURNING id" : ""}`,
          [title, `Raised automatically from the "${list.replace(/_/g, " ")}" priority list.`, priority,
           ctx.u.addDays(today, Number(cfg[dueKey] ?? 7) || 7), assignee, Date.now(), Date.now(),
           row.partNo ? "part" : row.code ? "location" : row.key ? "lostsale" : null,
           String(row.partNo ?? row.code ?? row.key ?? "") || null, label,
           list, `${base}:${today}`]);
        if (!r.changes) continue;
        made++;
        if (assignee === null) { unassigned++; continue; }
        await notify(ctx.store, [assignee], {
          kind: "assigned", title: "A task was assigned to you", body: title, linkKind: "task", linkRef: String(r.lastId ?? ""),
        });
      }
    }
    return `${plural(made, "task")} raised${unassigned ? `, ${plural(unassigned, "task")} left unassigned because the store has no manager with a sign-in` : ""}.`;
  },
  async "backup.check"(ctx) {
    const s = await backupStatus(ctx.store, await ctx.u.num("security.backupRemindDays", 7));
    const when = s.lastAt === null ? "No backup has ever been downloaded" : `The latest backup was downloaded on ${new Date(s.lastAt).toISOString().slice(0, 10)}`;
    if (!s.overdue) return `${when}, inside ${plural(s.remindDays, "day")}.`;
    if (!(await once(ctx, `backup.remind:${ctx.todayIso()}`))) return `${when}. Already reminded today.`;
    const admins = (await ctx.store.query<{ id: number }>(
      `SELECT usr.id FROM users usr JOIN roles r ON r.key = usr.role
        WHERE usr.active = 1 AND (',' || r.permissions || ',') LIKE '%,platform.admin,%'`)).map((a) => Number(a.id));
    if (admins.length === 0) return `${when}. No platform administrator to remind.`;
    await notify(ctx.store, admins, {
      kind: "health", title: "Time to download a backup",
      body: `${when}. Railway keeps its own; take a copy to keep somewhere else: /admin → Maintenance → Download a backup.`,
      linkKind: "url", linkRef: "/admin?tab=maintenance",
    });
    return `${when}. Reminded ${plural(admins.length, "administrator")}.`;
  },

  async "feeds.cleanup"(ctx) {
    return `${plural(await purgeStaged(ctx.store), "staged row")} older than 14 days dropped.`;
  },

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
    /* slot: rows hold an interval number, not a time (claimSlot), and are one per job. */
    const marks = await ctx.store.run("DELETE FROM job_marks WHERE at < ? AND key NOT LIKE 'slot:%'", [now - MARK_DAYS * DAY]);
    const mail = await ctx.store.run("DELETE FROM email_outbox WHERE COALESCE(sent_at, failed_at) < ?", [now - MESSAGE_LOG_DAYS * DAY]);
    return `${plural(codes.changes, "old code")}, ${plural(log.changes, "message log row")}, ${plural(mail.changes, "old email")} and ${plural(marks.changes, "old reminder mark")} removed.`;
  },

  async "people.networks"(ctx) {
    const days = Math.max(0, await ctx.u.num("people.networkExpiryDays", 60));
    if (days === 0) return "Store networks are kept until somebody removes them (Settings, People).";
    const before = Date.now() - days * DAY;
    const old = await ctx.store.query<{ id: number; location_code: string; address: string; label: string | null; company_code: string; name: string; seen: number }>(
      `SELECT n.id, n.location_code, n.address, n.label, l.company_code, l.name, COALESCE(n.last_matched_at, n.added_at) AS seen
         FROM location_networks n JOIN locations l ON l.code = n.location_code
        WHERE COALESCE(n.last_matched_at, n.added_at) < ?`, [before]);
    for (const n of old) {
      /* only the row read, in case somebody checked in from it this minute */
      const gone = await ctx.store.run(
        "DELETE FROM location_networks WHERE id = ? AND COALESCE(last_matched_at, added_at) < ?", [n.id, before]);
      if (!gone.changes) continue;
      const last = new Date(Number(n.seen)).toISOString().slice(0, 10);
      await auditAnon(ctx, "people.network.expired", `${n.location_code} ${n.address}`, "ok", { label: n.label, lastUsed: last, days });
      await notify(ctx.store, await hrRecipients(ctx.store, String(n.company_code)), {
        kind: "people", title: `A store network for ${n.name} was removed`,
        body: `${n.label ? `${n.label} (${n.address})` : n.address}: nobody had checked in from it since ${last}. If staff there cannot check in, register the shop's network again.`,
        linkKind: "url", linkRef: "/dashboard/people/networks",
      });
    }
    return old.length === 0 ? `No store network has gone ${plural(days, "day")} without a check-in.` : `${plural(old.length, "store network")} unused for ${plural(days, "day")} removed.`;
  },

  async "people.leaveyear"(ctx) {
    const today = ctx.todayIso();
    const cap = Math.max(0, await ctx.u.num("people.leaveCarryMaxDays", 15));
    const rows = await ctx.store.query<{ code: string; started_on: string | null; leave_days_year: number | null; leave_days_taken: number | null; leave_days_carried: number | null; leave_year_from: string | null }>(
      `SELECT code, started_on, leave_days_year, leave_days_taken, leave_days_carried, leave_year_from FROM employees
        WHERE status <> 'left' AND leave_days_year IS NOT NULL`);
    let started = 0, rolled = 0;
    for (const e of rows) {
      /* No start date on file (the sales report gives none): their leave year
         is the calendar year, so "taken" still starts again each 1 January. */
      const from = e.started_on ? leaveYearStart(String(e.started_on), today) : `${today.slice(0, 4)}-01-01`;
      if (!from || e.leave_year_from === from) continue;
      /* First time seen: note where this year began and touch nothing, so
         switching this on mid-year does not wipe what people have taken. */
      /* A start date HR corrected moves the anniversary by less than a year:
         follow it, but it is not a new year and nothing rolls. */
      if (e.leave_year_from === null || ctx.u.daysBetween(e.leave_year_from, from) < 360) {
        await ctx.store.run("UPDATE employees SET leave_year_from = ? WHERE code = ?", [from, e.code]);
        started++;
        continue;
      }
      /* ponytail: one roll however many anniversaries were missed, and leave
         already approved for days in the new year stays counted in the old one. */
      const carry = Math.min(cap, Math.max(0, leaveLeft(e) ?? 0));
      const took = await ctx.store.run(
        "UPDATE employees SET leave_days_carried = ?, leave_days_taken = 0, leave_year_from = ? WHERE code = ? AND leave_year_from = ?",
        [carry, from, e.code, e.leave_year_from]);
      rolled += took.changes;
    }
    return `${plural(rolled, "person", "people")} started a new leave year${started ? `; ${plural(started, "leave year")} noted for the first time` : ""}.`;
  },

  /* Every dated paper on an employee's file (server/modules/hrfile.ts). A visa
     on file is left to people.visas, which reads the same date. */
  async "people.documents"(ctx) {
    const today = ctx.todayIso();
    const rows = await ctx.store.query<{ id: number; kind: string; expires_on: string; code: string; name: string; company_code: string }>(
      `SELECT d.id, d.kind, d.expires_on, e.code, e.name, e.company_code FROM employee_documents d JOIN employees e ON e.code = d.employee_code
        WHERE e.status <> 'left' AND d.kind <> 'visa' AND d.expires_on IS NOT NULL AND d.expires_on <> '' AND d.expires_on <= ?`,
      [ctx.u.addDays(today, thresholds()[0])]);
    const { DOCUMENT_KINDS } = await import("./people.ts");
    const hrBy = new Map<string, number[]>();
    let told = 0;
    for (const d of rows) {
      const expires = String(d.expires_on).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) continue;
      const days = ctx.u.daysBetween(today, expires);
      const threshold = days < 0 ? 0 : thresholds().filter((t) => days <= t).pop() ?? null;
      if (threshold === null) continue;
      if (!hrBy.has(d.company_code)) hrBy.set(d.company_code, await hrRecipients(ctx.store, d.company_code));
      const hr = hrBy.get(d.company_code) ?? [];
      if (hr.length === 0) continue;
      const took = await ctx.store.run("INSERT INTO job_marks (key, at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING", [`paper:${d.id}:${expires}:${threshold}`, Date.now()]);
      if (took.changes === 0) continue;
      const label = DOCUMENT_KINDS.find((k) => k.key === d.kind)?.label ?? "paper";
      const when = days < 0 ? `ran out on ${expires}` : days === 0 ? "runs out today" : `runs out in ${plural(days, "day")}, on ${expires}`;
      await notify(ctx.store, hr, {
        kind: "visa", title: `${d.name}: ${label.toLowerCase()} ${days < 0 ? "has run out" : "is running out"}`,
        body: `The ${label.toLowerCase()} for ${d.name} (${d.code}) ${when}.`, linkKind: "employee", linkRef: d.code,
      });
      told++;
    }
    return rows.length === 0 ? `No paper on file runs out in the next ${thresholds()[0]} days.`
      : told === 0 ? `Nothing new to tell HR. ${plural(rows.length, "paper")} inside ${thresholds()[0]} days, already reported or with no HR to tell.`
        : `HR told about ${plural(told, "paper")} running out.`;
  },

  /* Yesterday, once it is over: whoever uses check-in, was expected in and
     left no trace is absent. Off by default (Settings → People and check-in). */
  async "people.absent"(ctx) {
    if ((await ctx.store.setting("people.autoAbsent", "0")) !== "1") return "Switched off in Settings → People and check-in.";
    const day = ctx.u.addDays(ctx.todayIso(), -1);
    if (!(await once(ctx, `absent:${day}`))) return `${day} has already been done.`;
    const { isWorkingDay } = await import("./people.ts");
    const weeklyOff = String(await ctx.store.setting("people.weeklyOff", "sun") ?? "sun");
    const holidays = new Set((await ctx.store.query<{ date: string }>("SELECT date FROM public_holidays WHERE date = ?", [day])).map((h) => h.date));
    if (holidays.has(day)) return `${day} was a public holiday: nobody is absent.`;
    /* only people who have ever checked in: somebody not on check-in yet is not a no-show */
    const people = await ctx.store.query<{ code: string; weekly_off: string | null }>(
      `SELECT e.code, e.weekly_off FROM employees e
        WHERE e.status = 'active' AND (e.started_on IS NULL OR e.started_on <= ?)
          AND EXISTS (SELECT 1 FROM clock_events k WHERE k.employee_code = e.code)
          AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.employee_code = e.code AND a.date = ?)
          AND NOT EXISTS (SELECT 1 FROM leave_requests l WHERE l.employee_code = e.code AND l.status = 'approved' AND l.from_date <= ? AND l.to_date >= ?)`,
      [day, day, day, day]);
    let marked = 0;
    for (const p of people) {
      if (!isWorkingDay(day, { weeklyOff, own: p.weekly_off, holidays })) continue;
      const r = await ctx.store.run(
        "INSERT INTO attendance (employee_code, date, status, hours, late_minutes, note) VALUES (?, ?, 'absent', NULL, NULL, 'No check-in') ON CONFLICT (employee_code, date) DO NOTHING",
        [p.code, day]);
      marked += r.changes;
    }
    return `${plural(marked, "person", "people")} marked absent for ${day}.`;
  },

  async "people.visas"(ctx) {
    const today = ctx.todayIso();
    const horizon = ctx.u.addDays(today, thresholds()[0]);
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
      const threshold = days < 0 ? 0 : thresholds().filter((t) => days <= t).pop() ?? null;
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
    if (rows.length === 0) return `No visa on record runs out in the next ${thresholds()[0]} days.`;
    return told === 0
      ? `Nothing new to tell HR. ${plural(rows.length, "visa")} inside ${thresholds()[0]} days, already reported or with no HR to tell.`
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
  try { (await import("./people.ts")).applyHrSettings(await ctx.store.settings()); } catch { /* the job says what is wrong itself */ }
  let detail: string;
  try {
    const off = jobOff(key, featuresOff(await ctx.store.settings()));
    detail = off ? `${off.label} is switched off in /admin → Features, so this did not run.` : await body(ctx);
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

/** Claim this interval's run of a job for this instance. One row per job
 *  holds the last interval claimed; only the first instance to move it on
 *  runs. Each interval holds exactly one tick of every instance's timer. */
export async function claimSlot(ctx: Ctx, key: string, every: string, now = Date.now()): Promise<boolean> {
  const slot = Math.floor(now / everyMs(every));
  const r = await ctx.store.run(
    `INSERT INTO job_marks (key, at) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET at = excluded.at WHERE job_marks.at < excluded.at`,
    [`slot:${key}`, slot]);
  return r.changes > 0;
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
      try {
        if (await claimSlot(ctx, def.key, def.every)) await runJob(ctx, def.key, "cron");
      } catch (e) {
        await logError({ route: `job ${def.key}`, message: e instanceof Error ? e.message : String(e), source: "cron" }, ctx.store).catch(() => {});
      } finally { running = false; }
    };
    setInterval(tick, everyMs(def.every)).unref();
    setTimeout(tick, 5_000).unref(); // first run shortly after boot
  }
}
