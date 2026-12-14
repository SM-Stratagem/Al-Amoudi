/** §7 KPIs that can be given to a person, with now vs target and a 180-day chart. */
import type { Ctx, ModuleDef } from "../types.ts";
import { KPI_DEFS, ROLE_KPIS } from "../../lib/sx/constants.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  async function currentValue(key: string, userId: number): Promise<number | null> {
    const row = await store.one<{ value: number }>(
      "SELECT value FROM kpi_snapshots WHERE kpi_key = ? AND user_id = ? ORDER BY date DESC LIMIT 1",
      [key, userId],
    );
    return row?.value === null || row?.value === undefined ? null : Number(row.value);
  }

  return {
    action: "kpi",
    routes: {
      "GET kpi/mine": async (req) => {
        u.need(req, "tasks.work");
        const rows = await store.query<{ kpi_key: string; target: number | null }>(
          "SELECT kpi_key, target FROM kpis WHERE user_id = ?", [req.user.id]);
        const cfg = await store.settings();
        const margin = Number(cfg["tasks.kpiAtRiskPct"] ?? 10) / 100;

        const out = [];
        for (const r of rows) {
          const def = KPI_DEFS.find((d) => d.key === r.kpi_key);
          const value = await currentValue(r.kpi_key, req.user.id);
          const history = await store.query<{ date: string; value: number | null }>(
            "SELECT date, value FROM kpi_snapshots WHERE kpi_key = ? AND user_id = ? ORDER BY date", [r.kpi_key, req.user.id]);
          const target = r.target === null ? null : Number(r.target);
          const better = def?.better ?? "higher";
          /* "neither" is a figure to read, not to drive, so it is never
             painted good or bad — even if somebody has put a target on it. */
          const status = value === null || target === null || better === "neither" ? "unknown"
            : better === "higher"
              ? value >= target ? "good" : value >= target * (1 - margin) ? "warn" : "bad"
              : value <= target ? "good" : value <= target * (1 + margin) ? "warn" : "bad";
          out.push({
            key: r.kpi_key, label: def?.label ?? r.kpi_key, unit: def?.unit ?? "count",
            help: def?.help ?? null,
            better, value, target, status,
            /* A reading that was taken and carries no figure is not the same
               as no reading at all, and sends somebody looking somewhere else. */
            reason: value !== null ? null
              : history.length === 0 ? "No snapshot has been taken for this KPI yet."
              : "The last reading taken for this KPI carries no figure.",
            /* A missing reading stays missing: Number(null) is 0, and a zero
               drawn in the chart is a figure nobody measured. */
            history: history.map((h) => ({ date: h.date, value: h.value === null ? null : Number(h.value) })),
          });
        }
        return { rows: out, total: out.length, asOf: ctx.todayIso(), source: "computed" };
      },

      "GET kpi/overview": async (req) => {
        u.needAny(req, ["tasks.viewall", "users.manage"]);
        const rows = await store.query<{ kpi_key: string; user_id: number; target: number | null; name: string; role: string }>(
          `SELECT k.kpi_key, k.user_id, k.target, usr.name, usr.role
             FROM kpis k JOIN users usr ON usr.id = k.user_id WHERE usr.active = 1 ORDER BY usr.name`);
        const out = [];
        for (const r of rows) {
          const def = KPI_DEFS.find((d) => d.key === r.kpi_key);
          const value = await currentValue(r.kpi_key, r.user_id);
          out.push({
            userId: r.user_id, name: r.name, role: r.role,
            key: r.kpi_key, label: def?.label ?? r.kpi_key, unit: def?.unit ?? "count",
            better: def?.better ?? "higher",
            value, target: r.target === null ? null : Number(r.target),
          });
        }
        return { rows: out, total: out.length, definitions: KPI_DEFS, asOf: ctx.todayIso(), source: "computed" };
      },

      "POST kpi/assign": async (req) => {
        u.need(req, "tasks.assign");
        const b = (req.body ?? {}) as { userId?: number; key?: string; target?: number | null };
        const userId = u.int(b.userId);
        const key = u.str(b.key);
        if (!userId || !key) bad("Choose a person and a KPI.");
        const def = KPI_DEFS.find((d) => d.key === key);
        if (!def) bad("That is not a KPI we know.");
        /* A target says one end of the figure is the good end. On a "neither"
           measure neither end is, so the target would drive nothing and sit on
           the card contradicting the help beside it. */
        if (def.better === "neither" && b.target !== null && b.target !== undefined) {
          bad(`${def.label} is a figure to read, not one to drive: neither up nor down is good on its own, so it takes no target.`);
        }
        await store.run(
          `INSERT INTO kpis (kpi_key, user_id, target, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (kpi_key, user_id) DO UPDATE SET target = excluded.target`,
          [key, userId, b.target ?? null, Date.now()],
        );
        return { ok: true, message: "KPI assigned." };
      },

      "POST kpi/standard": async (req) => {
        u.need(req, "users.manage");
        const users = await store.query<{ id: number; role: string }>("SELECT id, role FROM users WHERE active = 1");
        let added = 0;
        for (const usr of users) {
          for (const key of ROLE_KPIS[usr.role] ?? []) {
            const def = KPI_DEFS.find((d) => d.key === key);
            const r = await store.run(
              `INSERT INTO kpis (kpi_key, user_id, target, created_at) VALUES (?, ?, ?, ?)
               ON CONFLICT (kpi_key, user_id) DO NOTHING`,
              [key, usr.id, def?.target ?? null, Date.now()],
            );
            added += r.changes;
          }
        }
        return { ok: true, added, message: `${added} KPIs given out. Anyone who already had theirs was left alone.` };
      },

      "DELETE kpi/assign": async (req, _res, q) => {
        u.need(req, "tasks.assign");
        const userId = u.int(q.userId), key = u.str(q.key);
        if (!userId || !key) bad("Choose a person and a KPI.");
        await store.run("DELETE FROM kpis WHERE user_id = ? AND kpi_key = ?", [userId, key]);
        return { ok: true, message: "KPI removed." };
      },
    },

    idem: ["POST kpi/assign", "POST kpi/standard"],
  };
};
