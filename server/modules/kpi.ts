/** §7 KPIs that can be given to a person, with now vs target and their history.
 *
 *  Every figure here is measured (server/kpimeasure.ts) as the person it
 *  belongs to. Rows the seeder wrote carry no source and are never read. */
import type { Ctx, ModuleDef, SessionUser } from "../types.ts";
import { KPI_DEFS, ROLE_KPIS } from "../../lib/sx/constants.ts";
import { recordKpi } from "../kpimeasure.ts";
import { userToSession } from "../session.ts";

/** A reading older than this is measured again when somebody looks. */
const FRESH_MS = 60 * 60 * 1000;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  interface Latest { date: string; value: number | null; source: string; reason: string | null; measured_at: number | null }

  async function latest(key: string, userId: number): Promise<Latest | undefined> {
    return store.one<Latest>(
      `SELECT date, value, source, reason, measured_at FROM kpi_snapshots
        WHERE kpi_key = ? AND user_id = ? AND source IS NOT NULL ORDER BY date DESC LIMIT 1`,
      [key, userId],
    );
  }

  /** Measure this person's KPIs that have not been measured in the last hour. */
  async function refresh(user: SessionUser, keys: string[], force = false): Promise<number> {
    let measured = 0;
    for (const key of keys) {
      if (!force) {
        const row = await store.one<{ at: number | null }>(
          "SELECT MAX(measured_at) AS at FROM kpi_snapshots WHERE kpi_key = ? AND user_id = ? AND source IS NOT NULL",
          [key, user.id]);
        if (row?.at && Date.now() - Number(row.at) < FRESH_MS) continue;
      }
      await recordKpi(ctx, user, key);
      measured++;
    }
    return measured;
  }

  function statusOf(better: string, value: number | null, target: number | null, margin: number) {
    /* "neither" is a figure to read, not to drive, so it is never painted
       good or bad — even if somebody has put a target on it. */
    if (value === null || target === null || better === "neither") return "unknown";
    return better === "higher"
      ? value >= target ? "good" : value >= target * (1 - margin) ? "warn" : "bad"
      : value <= target ? "good" : value <= target * (1 + margin) ? "warn" : "bad";
  }

  return {
    action: "kpi",
    routes: {
      "GET kpi/mine": async (req) => {
        u.need(req, "tasks.work");
        const rows = await store.query<{ kpi_key: string; target: number | null }>(
          "SELECT kpi_key, target FROM kpis WHERE user_id = ?", [req.user.id]);
        await refresh(req.user, rows.map((r) => r.kpi_key));
        const cfg = await store.settings();
        const margin = Number(cfg["tasks.kpiAtRiskPct"] ?? 10) / 100;

        const out = [];
        for (const r of rows) {
          const def = KPI_DEFS.find((d) => d.key === r.kpi_key);
          const last = await latest(r.kpi_key, req.user.id);
          const value = last?.value === null || last?.value === undefined ? null : Number(last.value);
          const history = await store.query<{ date: string; value: number | null }>(
            `SELECT date, value FROM kpi_snapshots
              WHERE kpi_key = ? AND user_id = ? AND source IS NOT NULL ORDER BY date`, [r.kpi_key, req.user.id]);
          const target = r.target === null ? null : Number(r.target);
          const better = def?.better ?? "higher";
          out.push({
            key: r.kpi_key, label: def?.label ?? r.kpi_key, unit: def?.unit ?? "count",
            help: def?.help ?? null,
            better, value, target, status: statusOf(better, value, target, margin),
            reason: value !== null ? null : last?.reason ?? "This KPI has not been measured yet.",
            /* the day the figure describes, and where it was read from */
            asOf: last?.date ?? null,
            source: last?.source ?? null,
            measuredAt: last?.measured_at === null || last?.measured_at === undefined ? null : Number(last.measured_at),
            /* A missing reading stays missing: Number(null) is 0, and a zero
               drawn in the chart is a figure nobody measured. */
            history: history.map((h) => ({ date: h.date, value: h.value === null ? null : Number(h.value) })),
          });
        }
        const dates = out.map((k) => k.asOf).filter((d): d is string => !!d).sort();
        return { rows: out, total: out.length, asOf: dates[0] ?? null, source: "computed" };
      },

      "GET kpi/overview": async (req) => {
        u.needAny(req, ["tasks.viewall", "users.manage"]);
        const rows = await store.query<{ kpi_key: string; user_id: number; target: number | null; name: string; role: string }>(
          `SELECT k.kpi_key, k.user_id, k.target, usr.name, usr.role
             FROM kpis k JOIN users usr ON usr.id = k.user_id WHERE usr.active = 1 ORDER BY usr.name`)
          .then(async (all) => {
            const reach = await u.peopleInReach(req);
            return reach === null ? all : all.filter((r) => reach.has(Number(r.user_id)));
          });
        const cfg = await store.settings();
        const margin = Number(cfg["tasks.kpiAtRiskPct"] ?? 10) / 100;
        const out = [];
        for (const r of rows) {
          const def = KPI_DEFS.find((d) => d.key === r.kpi_key);
          const last = await latest(r.kpi_key, r.user_id);
          const value = last?.value === null || last?.value === undefined ? null : Number(last.value);
          const target = r.target === null ? null : Number(r.target);
          const better = def?.better ?? "higher";
          out.push({
            userId: r.user_id, name: r.name, role: r.role,
            key: r.kpi_key, label: def?.label ?? r.kpi_key, unit: def?.unit ?? "count",
            better, value, target, status: statusOf(better, value, target, margin),
            reason: value !== null ? null : last?.reason ?? "Not measured yet — it is measured when they next look, or with Measure now.",
            asOf: last?.date ?? null,
          });
        }
        const lastRun = await store.one<{ last_run_at: number | null; outcome: string | null }>(
          "SELECT last_run_at, outcome FROM jobs WHERE key = 'kpi.snapshot'");
        return {
          rows: out, total: out.length, definitions: KPI_DEFS,
          lastMeasuredAt: lastRun?.last_run_at === null || lastRun?.last_run_at === undefined ? null : Number(lastRun.last_run_at),
          asOf: ctx.todayIso(), source: "computed",
        };
      },

      /* The "KPI snapshot" job, run on demand. There is no scheduler on a
         serverless deployment, so this — and every KPI card being opened —
         is what keeps the figures current; the job row records the run
         honestly rather than a seeded tick. */
      "POST kpi/measure": async (req) => {
        u.need(req, "users.manage");
        const started = Date.now();
        const people = await store.query<{ id: number; email: string | null; username: string | null; name: string; role: string; active: number; two_factor_enabled: number }>(
          `SELECT DISTINCT usr.id, usr.email, usr.username, usr.name, usr.role, usr.active, usr.two_factor_enabled
             FROM users usr JOIN kpis k ON k.user_id = usr.id WHERE usr.active = 1`)
          .then(async (all) => {
            const reach = await u.peopleInReach(req);
            return reach === null ? all : all.filter((p) => reach.has(Number(p.id)));
          });
        let measured = 0;
        let failed = 0;
        for (const p of people) {
          const keys = (await store.query<{ kpi_key: string }>("SELECT kpi_key FROM kpis WHERE user_id = ?", [p.id]))
            .map((k) => k.kpi_key);
          try {
            measured += await refresh(await userToSession(ctx, p), keys, true);
          } catch {
            failed++;
          }
        }
        await store.run(
          `INSERT INTO jobs (key, label, every, last_run_at, duration_ms, outcome) VALUES ('kpi.snapshot', 'KPI snapshot', '1h', ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET last_run_at = excluded.last_run_at, duration_ms = excluded.duration_ms, outcome = excluded.outcome`,
          [Date.now(), Date.now() - started, failed === 0 ? "ok" : "failed"]);
        return {
          ok: failed === 0, measured, people: people.length,
          message: `${measured} KPIs measured for ${people.length} people`
            + (failed ? `; ${failed} could not be measured.` : "."),
        };
      },

      "POST kpi/assign": async (req) => {
        u.need(req, "tasks.assign");
        const b = (req.body ?? {}) as { userId?: unknown; key?: string; target?: unknown };
        const userId = u.int(b.userId);
        const key = u.str(b.key);
        if (!userId || !key) bad("Choose a person and a KPI.");
        const def = KPI_DEFS.find((d) => d.key === key);
        if (!def) bad("That is not a KPI we know.");
        /* A target is a number or nothing. "x" used to be stored as text on
           SQLite and failed as a 500 on Postgres. */
        const rawTarget = b.target === undefined || b.target === null || b.target === "" ? null : Number(b.target);
        if (rawTarget !== null && (!Number.isFinite(rawTarget) || Math.abs(rawTarget) > 1e12)) bad("A target must be a number.");
        const person = await store.one<{ id: number; role: string }>("SELECT id, role FROM users WHERE id = ? AND active = 1", [userId]);
        if (!person) bad("We do not know that person, or their sign-in is switched off.", 404);
        if (!(await u.personInReach(req, userId))) bad("That person can see places outside your own access, so you cannot set their KPIs.", 403);
        /* A target says one end of the figure is the good end. On a "neither"
           measure neither end is, so the target would drive nothing and sit on
           the card contradicting the help beside it. */
        if (def.better === "neither" && rawTarget !== null) {
          bad(`${def.label} is a figure to read, not one to drive: neither up nor down is good on its own, so it takes no target.`);
        }
        await store.run(
          `INSERT INTO kpis (kpi_key, user_id, target, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (kpi_key, user_id) DO UPDATE SET target = excluded.target`,
          [key, userId, rawTarget, Date.now()],
        );
        return { ok: true, message: "KPI assigned." };
      },

      "POST kpi/standard": async (req) => {
        u.need(req, "users.manage");
        const reach = await u.peopleInReach(req);
        const users = (await store.query<{ id: number; role: string }>("SELECT id, role FROM users WHERE active = 1"))
          .filter((usr) => reach === null || reach.has(Number(usr.id)));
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
        if (!(await u.personInReach(req, userId))) bad("That person can see places outside your own access, so you cannot set their KPIs.", 403);
        await store.run("DELETE FROM kpis WHERE user_id = ? AND kpi_key = ?", [userId, key]);
        return { ok: true, message: "KPI removed." };
      },
    },

    idem: ["POST kpi/assign", "POST kpi/standard", "POST kpi/measure"],
  };
};
