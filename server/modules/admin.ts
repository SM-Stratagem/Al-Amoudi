/** §6 System status — engine, jobs, data, backups, errors, AI usage. */
import type { Ctx, ModuleDef } from "../types.ts";
import { JOB_DEFS } from "../jobs.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "admin",
    routes: {
      "GET admin/status": async (req) => {
        u.need(req, "audit.view");
        const plan = await ctx.getPlan();
        const jobs = await store.query<{ key: string; label: string; every: string; last_run_at: number | null; duration_ms: number | null; outcome: string | null; detail: string | null }>(
          "SELECT key, label, every, last_run_at, duration_ms, outcome, detail FROM jobs");
        const jobBy = new Map(jobs.map((j) => [j.key, j]));
        const errors = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM errors WHERE at > ?", [Date.now() - 72 * 3600_000]);
        const sessions = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?", [Date.now()]);
        const counts: Record<string, number> = {};
        for (const t of ["parts", "movements", "stock_lines", "lost_sales", "plan_lines", "customers", "locations", "fact_month"]) {
          counts[t] = Number((await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))?.n ?? 0);
        }
        const connectors = await store.query<Record<string, unknown>>(
          "SELECT key, label, enabled, status, last_run_at, last_reason FROM connectors");

        return {
          engine: {
            dialect: store.dialect,
            node: process.version,
            uptimeSec: Math.round(process.uptime()),
            planRunAt: plan.at, planLines: plan.lines,
          },
          jobs: JOB_DEFS.map((d) => {
            const j = jobBy.get(d.key);
            return {
              key: d.key, label: d.label, every: d.every, what: d.what,
              lastRunAt: j?.last_run_at ?? null,
              durationMs: j?.duration_ms ?? null,
              /* a job that has never run shows "not started", never a fake tick */
              outcome: j?.last_run_at ? j.outcome ?? "ok" : "not_started",
              detail: j?.detail ?? null,
            };
          }),
          data: counts,
          errors72h: Number(errors?.n ?? 0),
          activeSessions: Number(sessions?.n ?? 0),
          connectors: connectors.map((c) => ({
            key: c.key, label: c.label, enabled: Number(c.enabled) === 1,
            status: c.status, lastRunAt: c.last_run_at, lastReason: c.last_reason,
          })),
          backups: await (async () => {
            const { backupStatus } = await import("../backup.ts");
            const b = await backupStatus(store, await u.num("security.backupRemindDays", 7));
            return {
              ...b,
              note: b.lastAt === null
                ? "No copy has been downloaded yet. Railway keeps its own backups; the platform administrator downloads a second copy in /admin, Maintenance."
                : `A copy was last downloaded ${Math.floor((Date.now() - b.lastAt) / 86_400_000)} days ago. Railway keeps its own backups as well.`,
            };
          })(),
          asOf: ctx.todayIso(), source: "computed",
        };
      },

      "GET admin/errors": async (req, _res, q) => {
        /* A raw 500 message can carry SQL, a table name or a driver's text.
           That is the developer's to read, not every manager's. */
        u.need(req, "platform.admin");
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          "SELECT id, at, route, message, status FROM errors WHERE at > ? ORDER BY at DESC, id DESC LIMIT ? OFFSET ?",
          [Date.now() - 72 * 3600_000, limit, offset]);
        const total = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM errors WHERE at > ?", [Date.now() - 72 * 3600_000]);
        return {
          rows, total: Number(total?.n ?? 0),
          empty: rows.length === 0 ? "Nothing has gone wrong in the last 72 hours." : null,
        };
      },

      "GET admin/uploads": async (req, _res, q) => {
        u.need(req, "audit.view");
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, kind, filename, at, by_name, rows_in, rows_accepted, rows_rejected, state, note
             FROM imports ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`, [limit, offset]);
        /* The note is where an import says what it could not do — a
           truncated export, a column the file did not carry. Leaving it out
           of the payload made every caveat invisible the moment it was
           written, which is the same as not writing it. */
        return { rows, total: rows.length };
      },

      "GET admin/ai-usage": async (req, _res, q) => {
        u.needAny(req, ["audit.view", "settings.manage"]);
        const { limit, offset } = u.page(q);
        const month = new Date().toISOString().slice(0, 7);
        const since = new Date(`${month}-01T00:00:00Z`).getTime();
        const totals = await store.one<{ runs: number; cost: number; tin: number; tout: number }>(
          `SELECT COUNT(*) AS runs, SUM(COALESCE(cost_usd,0)) AS cost,
                  SUM(COALESCE(tokens_in,0)) AS tin, SUM(COALESCE(tokens_out,0)) AS tout
             FROM ai_runs WHERE at >= ?`, [since]);
        const byPerson = await store.query<{ user_name: string | null; model: string | null; runs: number; cost: number }>(
          `SELECT user_name, model, COUNT(*) AS runs, SUM(COALESCE(cost_usd,0)) AS cost
             FROM ai_runs WHERE at >= ? GROUP BY user_name, model ORDER BY 4 DESC`, [since]);
        const runs = await store.query<Record<string, unknown>>(
          `SELECT id, at, user_name, question, model, lookups, cost_usd, elapsed_ms
             FROM ai_runs ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`, [limit, offset]);
        const cap = Number(await store.setting("ai.monthlyCapUsd", "0"));
        return {
          month,
          runs: Number(totals?.runs ?? 0),
          costUsd: Number(totals?.cost ?? 0),
          capUsd: cap || null,
          capNote: cap ? null : "No monthly cap is set, so spending is not limited.",
          tokensIn: Number(totals?.tin ?? 0),
          tokensOut: Number(totals?.tout ?? 0),
          byPerson: byPerson.map((p) => ({ name: p.user_name, model: p.model, runs: Number(p.runs), costUsd: Number(p.cost) })),
          recent: runs.map((r) => ({
            id: r.id, at: r.at, name: r.user_name, question: r.question, model: r.model,
            lookups: r.lookups, costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
            elapsedMs: r.elapsed_ms,
          })),
          empty: Number(totals?.runs ?? 0) === 0 ? "Nobody has asked the assistant anything this month." : null,
        };
      },

      "GET admin/ai-run": async (req, _res, q) => {
        u.needAny(req, ["audit.view", "settings.manage"]);
        const id = u.int(q.id);
        if (!id) bad("Choose a run first.");
        const r = await store.one<Record<string, unknown>>("SELECT * FROM ai_runs WHERE id = ?", [id]);
        if (!r) bad("We could not find that run.", 404);
        return {
          id: r.id, at: r.at, name: r.user_name, question: r.question, answer: r.answer,
          model: r.model, lookups: r.lookups, elapsedMs: r.elapsed_ms,
          transcript: r.transcript ? JSON.parse(String(r.transcript)) : [],
        };
      },

      "POST admin/self-check": async (req) => {
        u.need(req, "audit.view");
        const started = Date.now();
        const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
        try {
          const n = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM parts");
          checks.push({ name: "Database reads", ok: true, detail: `${Number(n?.n ?? 0)} parts on record.` });
        } catch {
          checks.push({ name: "Database reads", ok: false, detail: "The database did not answer a read." });
        }
        try {
          await store.run("INSERT INTO errors (at, route, message, status) VALUES (?, 'self-check', 'self-check write', 200)");
          await store.run("DELETE FROM errors WHERE route = 'self-check'");
          checks.push({ name: "Database writes", ok: true, detail: "A test row was written and removed." });
        } catch {
          checks.push({ name: "Database writes", ok: false, detail: "The database did not accept a test write." });
        }
        const plan = await ctx.getPlan();
        checks.push({
          name: "Reorder plan", ok: plan.at !== null,
          detail: plan.at ? `Last ran with ${plan.lines} lines.` : "The plan has never run.",
        });
        const stale = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM stock_lines WHERE as_of < ?", [u.addDays(ctx.todayIso(), -45)]);
        checks.push({
          name: "Stock freshness", ok: Number(stale?.n ?? 0) === 0,
          detail: `${Number(stale?.n ?? 0)} stock lines are more than 45 days old.`,
        });
        await store.run(
          `INSERT INTO jobs (key, label, every, last_run_at, duration_ms, outcome) VALUES ('selfcheck', 'Self-check', 'manual', ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET last_run_at = excluded.last_run_at, duration_ms = excluded.duration_ms, outcome = excluded.outcome`,
          [Date.now(), Date.now() - started, checks.every((c) => c.ok) ? "ok" : "failed"],
        );
        return { checks, ok: checks.every((c) => c.ok), elapsedMs: Date.now() - started };
      },
    },

    /* Not idempotent on purpose: a health check answered from a stored
       result would say "fine" about a database that has since gone down. */
  };
};
