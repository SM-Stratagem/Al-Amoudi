/** §10 / §16.7 — the background jobs. Every one is listed on System status
 *  with its last run, duration and outcome. A job that has never run shows
 *  "not started", never a fake green tick. */

export interface JobDef { key: string; label: string; every: string; what: string }

export const JOB_DEFS: JobDef[] = [
  { key: "email.queue", label: "Send the email queue", every: "30s", what: "Sends anything waiting to go out." },
  { key: "health", label: "Health checks and alerts", every: "1m", what: "Looks for anything broken and raises an alert." },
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
