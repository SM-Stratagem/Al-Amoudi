/** §10 The activity log, locked accounts and operations health. */
import type { Ctx, ModuleDef } from "../types.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  return {
    action: "audit",
    routes: {
      "GET audit/log": async (req, _res, q) => {
        u.need(req, "audit.view");
        const { limit, offset } = u.page(q);
        const where: string[] = [];
        const params: Array<string | number> = [];
        for (const [key, col] of [["action", "action"], ["user", "user_name"], ["outcome", "outcome"], ["forCompany", "company_code"]] as const) {
          const v = u.str(q[key]);
          if (v) { where.push(`${col} = ?`); params.push(v); }
        }
        const from = u.str(q.from);
        if (from) { where.push("at >= ?"); params.push(new Date(`${from}T00:00:00Z`).getTime()); }
        const search = u.str(q.q);
        if (search) { where.push("(LOWER(action) LIKE ? OR LOWER(COALESCE(target,'')) LIKE ?)"); params.push(`%${search.toLowerCase()}%`, `%${search.toLowerCase()}%`); }
        const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, at, user_name, role, via, company_code, action, target, detail, outcome, ip FROM audit ${clause}
            ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM audit ${clause}`, params);
        const actions = await store.query<{ action: string; n: number }>(
          "SELECT action, COUNT(*) AS n FROM audit GROUP BY action ORDER BY 2 DESC LIMIT 60");
        return {
          rows: rows.map((r) => ({
            id: r.id, at: r.at, userName: r.user_name, role: r.role, via: r.via,
            companyCode: r.company_code ?? null,
            action: r.action, target: r.target, outcome: r.outcome, ip: r.ip ?? null,
            detail: r.detail ? JSON.parse(String(r.detail)) : null,
          })),
          total: Number(total?.n ?? 0),
          actions: actions.map((a) => ({ value: a.action, label: a.action, count: Number(a.n) })),
          companies: (await store.query<{ company_code: string | null; n: number }>(
            "SELECT company_code, COUNT(*) AS n FROM audit WHERE company_code IS NOT NULL GROUP BY company_code ORDER BY 2 DESC"))
            .map((c) => ({ value: c.company_code, label: c.company_code, count: Number(c.n) })),
        };
      },

      "GET audit/locked": async (req) => {
        u.needAny(req, ["audit.view", "users.manage"]);
        const rows = await store.query<Record<string, unknown>>(
          "SELECT id, name, username, email, role, failed_attempts, locked_until FROM users WHERE locked_until IS NOT NULL AND locked_until > ?",
          [Date.now()]);
        return {
          rows: rows.map((r) => ({
            id: r.id, name: r.name, username: r.username ?? null, email: r.email ?? null, role: r.role,
            failedAttempts: Number(r.failed_attempts ?? 0), lockedUntil: r.locked_until,
          })),
          total: rows.length,
          empty: rows.length === 0 ? "Nobody is locked out." : null,
        };
      },

      "GET audit/health": async (req) => {
        u.need(req, "audit.view");
        const since = Date.now() - 7 * 86_400_000;
        const byDay = await store.query<{ d: string; n: number }>(
          `SELECT substr(at_date, 1, 10) AS d, COUNT(*) AS n FROM (
             SELECT id, at, CAST(at AS TEXT) AS at_date FROM audit WHERE at > ?
           ) x GROUP BY substr(at_date, 1, 10)`, [since]);
        void byDay;
        const writes = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE at > ?", [since]);
        const refused = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE at > ? AND outcome = 'refused'", [since]);
        const failed = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE at > ? AND outcome = 'failed'", [since]);
        const { backupStatus } = await import("../backup.ts");
        return {
          last7Days: { writes: Number(writes?.n ?? 0), refused: Number(refused?.n ?? 0), failed: Number(failed?.n ?? 0) },
          backup: await backupStatus(store, await u.num("security.backupRemindDays", 7)),
          asOf: ctx.todayIso(), source: "computed",
        };
      },
    },
  };
};
