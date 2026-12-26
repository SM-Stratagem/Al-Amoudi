/**
 * /admin → Maintenance: the controls somebody needs when the site is in
 * trouble, or about to be worked on. One permission opens all of it,
 * platform.admin, which only the developer role holds.
 *
 * Every write here is audited under "maintenance.*" by the gateway, and the
 * console's own audit view reads those rows back, so what was done from
 * this page is visible on this page.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { tokenHash } from "../session.ts";
import { MAINTENANCE_KEY, readMaintenance } from "../maintenance-state.ts";
import { JOB_DEFS, RUNNABLE_JOBS, runDaily, runJob, ERROR_RETENTION_DAYS } from "../jobs.ts";
import * as V from "../validate.ts";
import { BACKUP_MARK, backupStatus, takeBackup } from "../backup.ts";
import { audit } from "../audit.ts";

const here = dirname(fileURLToPath(import.meta.url));

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const currentToken = (req: Req) => {
    const raw = req.headers["x-pf-session"];
    return raw ? tokenHash(raw) : null;
  };

  /** How long the database takes to answer the simplest question. */
  async function ping(): Promise<number> {
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      await store.one("SELECT 1 AS one");
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    return Math.round(times[1] * 10) / 10;
  }

  /** Tables the database holds, against the ones schema.sql asks for. */
  async function schemaCounts(): Promise<{ found: number; expected: number | null }> {
    const row = store.dialect === "postgres"
      ? await store.one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'")
      : await store.one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
    let expected: number | null = null;
    try {
      const sql = await readFile(join(here, "..", "schema.sql"), "utf8");
      expected = new Set([...sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/gi)].map((m) => m[1].toLowerCase())).size;
    } catch { /* not shipped with this build: say nothing rather than guess */ }
    return { found: Number(row?.n ?? 0), expected };
  }

  const env = (name: string) => Boolean(process.env[name]);

  return {
    action: "maintenance",
    routes: {
      "GET maintenance/health": async (req) => {
        u.need(req, "platform.admin");
        const now = Date.now();
        const latencyMs = await ping();
        const schema = await schemaCounts();
        const mode = readMaintenance(await store.settings());
        const count = async (sql: string, params: Array<string | number> = []) =>
          Number((await store.one<{ n: number }>(sql, params))?.n ?? 0);
        const production = process.env.NODE_ENV === "production";

        /* What would be wrong to leave as it is, in the order it matters. */
        const warnings: string[] = [];
        if (mode.on) warnings.push("Maintenance mode is on. Only platform administrators can change anything.");
        if (production && env("PF_DEMO_PASSWORD")) warnings.push(String(await store.setting("auth.demoSignIns", "1")) === "1"
          ? "Demo sign-ins are on: the sign-in page shows the demo sign-ins and their shared password to anyone. Switch them off in /admin → Settings → Security, or remove PF_DEMO_PASSWORD from the host's environment settings."
          : "PF_DEMO_PASSWORD is set in production. Demo sign-ins are switched off in Settings, but the demo sign-ins still use that password. Remove it from the host's environment settings when testing is over.");
        if (production && process.env.PF_DEMO_OPEN === "1") warnings.push("PF_DEMO_OPEN=1 in production lets signed-out visitors in. Remove it.");
        if (!env("PF_SECRET_KEY") && !env("NEXTAUTH_SECRET")) warnings.push("PF_SECRET_KEY is not set, so saved secrets do not survive a restart.");
        if (production && store.dialect === "sqlite") warnings.push("Production is running on a local file, not Postgres. Set DATABASE_URL.");
        const { schemaState } = await import("../db.ts");
        const version = await schemaState(store, await readFile(join(here, "..", "schema.sql"), "utf8"));
        if (version.ahead) warnings.push(`The database is on schema version ${version.database.version}, newer than this release's ${version.code.version}: an older release is running against it. It works, but anything the newer release added is ignored until it is deployed again.`);
        if (version.editedInPlace) warnings.push("schema.sql changed without a new statement. A column added inside an existing CREATE TABLE never reaches a database that already has the table: add it as an ALTER TABLE … ADD COLUMN at the end instead.");
        if (version.database.version === null) warnings.push("The database has no schema version recorded yet. Restart to let it migrate.");
        if (schema.expected !== null && schema.found < schema.expected) {
          warnings.push(`The database has ${schema.found} of the ${schema.expected} tables the code expects. Restart to let it migrate.`);
        }

        const lastDaily = await store.one<{ at: number | null }>(
          `SELECT MAX(last_run_at) AS at FROM jobs WHERE key IN (${RUNNABLE_JOBS.map(() => "?").join(",")})`, RUNNABLE_JOBS);
        const lastJobAt = lastDaily?.at === null || lastDaily?.at === undefined ? null : Number(lastDaily.at);
        if (lastJobAt === null || now - lastJobAt > 36 * 3600_000) {
          warnings.push(lastJobAt === null ? "The daily jobs have never run." : "The daily jobs have not run for more than a day and a half.");
        }

        return {
          ok: warnings.length === 0,
          db: { dialect: store.dialect, up: true, latencyMs, tables: schema.found, tablesExpected: schema.expected,
                schemaVersion: version.database.version, codeSchemaVersion: version.code.version, schemaAppliedAt: version.database.appliedAt },
          app: {
            env: process.env.RAILWAY_ENVIRONMENT_NAME ?? process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
            commit: (process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.VERCEL_GIT_COMMIT_SHA)?.slice(0, 7) ?? null,
            branch: process.env.RAILWAY_GIT_BRANCH ?? process.env.VERCEL_GIT_COMMIT_REF ?? null,
            region: process.env.RAILWAY_REPLICA_REGION ?? process.env.VERCEL_REGION ?? null,
            node: process.version,
            uptimeSec: Math.round(process.uptime()),
          },
          maintenance: mode,
          counts: {
            activeSessions: await count("SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?", [now]),
            lockedAccounts: await count("SELECT COUNT(*) AS n FROM users WHERE locked_until IS NOT NULL AND locked_until > ?", [now]),
            errors24h: await count("SELECT COUNT(*) AS n FROM errors WHERE at > ?", [now - 86_400_000]),
          },
          lastJobAt,
          warnings,
        };
      },

      "GET maintenance/mode": async (req) => {
        u.need(req, "platform.admin");
        return readMaintenance(await store.settings());
      },

      "PUT maintenance/mode": async (req) => {
        u.need(req, "platform.admin");
        const b = V.obj(req.body ?? {}, "The change");
        if (typeof b.on !== "boolean") bad("Say whether maintenance mode is on or off.");
        const message = V.optStr(b.message, "The message", { max: 300 });
        const value = { on: b.on, message: b.on ? message : null, at: Date.now(), by: req.user.name };
        await store.setSetting(MAINTENANCE_KEY, JSON.stringify(value), req.user);
        return {
          ...value,
          message: b.on
            ? "Maintenance mode is on. Everyone but platform administrators now sees the maintenance page."
            : "Maintenance mode is off. Everyone can work again.",
          notice: value.message,
        };
      },

      "GET maintenance/sessions": async (req) => {
        u.need(req, "platform.admin");
        const mine = currentToken(req);
        const rows = await store.query<{
          token: string; user_id: number; created_at: number; expires_at: number; device: string | null;
          last_used_at: number | null; ip: string | null; name: string | null; email: string | null; username: string | null; role: string | null;
        }>(
          `SELECT s.token, s.user_id, s.created_at, s.expires_at, s.device, s.last_used_at, s.ip, usr.name, usr.email, usr.username, usr.role
             FROM sessions s LEFT JOIN users usr ON usr.id = s.user_id
            WHERE s.expires_at > ? ORDER BY COALESCE(s.last_used_at, s.created_at) DESC LIMIT 500`, [Date.now()]);
        return {
          rows: rows.map((r) => ({
            /* The head of the stored hash: enough to name the session, of no
               use to sign in with. */
            id: String(r.token).slice(0, 12),
            userId: Number(r.user_id), name: r.name ?? "A removed person", username: r.username ?? null, email: r.email ?? null, role: r.role,
            device: r.device, ip: r.ip, createdAt: Number(r.created_at), lastSeenAt: r.last_used_at === null ? null : Number(r.last_used_at),
            expiresAt: Number(r.expires_at), current: r.token === mine,
          })),
          total: rows.length,
          empty: rows.length === 0 ? "Nobody is signed in." : null,
        };
      },

      "POST maintenance/sessions/revoke": async (req) => {
        u.need(req, "platform.admin");
        const b = V.obj(req.body ?? {}, "The request");
        const mine = currentToken(req);
        if (b.all === true) {
          /* Everyone else, never the person pressing the button: signing
             yourself out of the console you are using helps nobody. */
          const r = mine
            ? await store.run("DELETE FROM sessions WHERE token <> ?", [mine])
            : await store.run("DELETE FROM sessions WHERE user_id <> ?", [req.user.id]);
          return { ok: true, ended: r.changes, message: `${u.count(r.changes, "session")} ended. Your own is kept.` };
        }
        const id = V.optStr(b.id, "The session", { max: 64, pattern: /^[0-9a-f]{6,64}$/, patternHint: "Choose a session from the list." });
        if (!id) bad("Choose a session, or end every other one.");
        const rows = await store.query<{ token: string }>("SELECT token FROM sessions WHERE token LIKE ?", [`${id}%`]);
        if (rows.length === 0) bad("That session has already ended.", 404);
        if (rows.length > 1) bad("That matches more than one session. Reload the list and try again.", 409);
        if (rows[0].token === mine) bad("That is the session you are using. Sign out from the top bar instead.");
        await store.run("DELETE FROM sessions WHERE token = ?", [rows[0].token]);
        return { ok: true, ended: 1, message: "That session has ended. The person will be asked to sign in again." };
      },

      "GET maintenance/locked": async (req) => {
        u.need(req, "platform.admin");
        const now = Date.now();
        const rows = await store.query<{ id: number; name: string; email: string | null; username: string | null; role: string; failed_attempts: number; locked_until: number | null }>(
          `SELECT id, name, email, username, role, failed_attempts, locked_until FROM users
            WHERE (locked_until IS NOT NULL AND locked_until > ?) OR failed_attempts > 0
            ORDER BY locked_until DESC, failed_attempts DESC LIMIT 200`, [now]);
        return {
          rows: rows.map((r) => ({
            id: Number(r.id), name: r.name, username: r.username ?? null, email: r.email ?? null, role: r.role,
            failedAttempts: Number(r.failed_attempts ?? 0),
            lockedUntil: r.locked_until !== null && Number(r.locked_until) > now ? Number(r.locked_until) : null,
          })),
          total: rows.length,
          empty: rows.length === 0 ? "No account is locked, and nobody has a wrong attempt against them." : null,
        };
      },

      "POST maintenance/unlock": async (req) => {
        u.need(req, "platform.admin");
        const b = V.obj(req.body ?? {}, "The request");
        const id = V.num(b.userId, "The person", { min: 1, int: true });
        const who = await store.one<{ name: string }>("SELECT name FROM users WHERE id = ?", [id]);
        if (!who) bad("We could not find that person.", 404);
        await store.run("UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE id = ?", [id]);
        return { ok: true, message: `${who.name} can sign in again.` };
      },

      /* A copy of the whole database, kept somewhere other than Railway.
         Never through an API key: it holds every sign-in's password hash. */
      "GET maintenance/backup": async (req, res) => {
        u.need(req, "platform.admin");
        if (req.user.via?.startsWith("key")) bad("A backup is downloaded by a person signed in, not by a key.", 403);
        const copy = await takeBackup(store);
        const rows = Object.values(copy.tables).reduce((a, t) => a + t.length, 0);
        await store.run(
          "INSERT INTO job_marks (key, at) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET at = excluded.at", [BACKUP_MARK, Date.now()]);
        await audit(ctx, req, { action: "maintenance.backup", target: `${Object.keys(copy.tables).length} tables`, outcome: "ok", detail: { rows } });
        res.headers["content-type"] = "application/json; charset=utf-8";
        res.headers["content-disposition"] = `attachment; filename="backup-${ctx.todayIso()}.json"`;
        return { raw: JSON.stringify(copy), headers: res.headers };
      },

      "GET maintenance/backup/status": async (req) => {
        u.need(req, "platform.admin");
        return backupStatus(store, await u.num("security.backupRemindDays", 7));
      },

      "GET maintenance/jobs": async (req) => {
        u.need(req, "platform.admin");
        const rows = await store.query<{ key: string; last_run_at: number | null; duration_ms: number | null; outcome: string | null; detail: string | null }>(
          "SELECT key, last_run_at, duration_ms, outcome, detail FROM jobs");
        const by = new Map(rows.map((r) => [r.key, r]));
        return {
          rows: JOB_DEFS.filter((d) => d.runnable).map((d) => {
            const r = by.get(d.key);
            return {
              key: d.key, label: d.label, every: d.every, what: d.what,
              lastRunAt: r?.last_run_at ? Number(r.last_run_at) : null,
              durationMs: r?.duration_ms === null || r?.duration_ms === undefined ? null : Number(r.duration_ms),
              outcome: r?.last_run_at ? r.outcome ?? "ok" : "not_started",
              detail: r?.detail ?? null,
            };
          }),
          /* started by instrumentation.ts unless PF_JOBS=off */
          running: process.env.PF_JOBS !== "off",
        };
      },

      "POST maintenance/jobs/run": async (req) => {
        u.need(req, "platform.admin");
        const b = V.obj(req.body ?? {}, "The request");
        const key = V.str(b.key, "The job", { max: 60 });
        if (key === "all") {
          const runs = await runDaily(ctx, "console");
          const failed = runs.filter((r) => r.outcome === "failed").length;
          return { ok: failed === 0, runs, message: failed ? `${u.count(failed, "job")} failed. See the list.` : "Every daily job ran." };
        }
        if (!RUNNABLE_JOBS.includes(key)) bad("That job cannot be run from here.");
        const run = await runJob(ctx, key, "console");
        return { ok: run.outcome === "ok", runs: [run], message: run.outcome === "ok" ? `${run.label}: ${run.detail}` : `${run.label} failed: ${run.detail}` };
      },

      "GET maintenance/errors": async (req, _res, q) => {
        u.need(req, "platform.admin");
        const limit = Math.min(200, Math.max(1, u.int(q.limit) ?? 100));
        const route = V.optStr(q.route, "Route", { max: 200 });
        const rows = await store.query<Record<string, unknown>>(
          `SELECT e.id, e.at, e.route, e.message, e.status, e.request_id, e.stack, e.source, e.digest, usr.name AS user_name
             FROM errors e LEFT JOIN users usr ON usr.id = e.user_id
            WHERE e.route <> 'self-check'${route ? " AND e.route LIKE ?" : ""}
            ORDER BY e.at DESC LIMIT ?`, route ? [`%${route}%`, limit] : [limit]);
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM errors");
        return {
          rows: rows.map((r) => ({
            id: Number(r.id), at: Number(r.at), route: r.route, message: r.message, status: r.status === null ? null : Number(r.status),
            requestId: r.request_id ?? null, stack: r.stack ?? null, source: r.source ?? "api", digest: r.digest ?? null,
            userName: r.user_name ?? null,
          })),
          total: Number(total?.n ?? 0),
          retentionDays: ERROR_RETENTION_DAYS,
          empty: rows.length === 0 ? "Nothing has gone wrong since the log was last cleared." : null,
        };
      },

      "POST maintenance/errors/clear": async (req) => {
        u.need(req, "platform.admin");
        const b = V.obj(req.body ?? {}, "The request");
        /* The page asks first; the body says the page asked. A stray POST
           with an empty body clears nothing. */
        if (b.confirm !== true) bad("Confirm that you want to clear the error log.");
        const days = V.optNum(b.olderThanDays, "Older than", { min: 0, max: 3650, int: true });
        const r = days
          ? await store.run("DELETE FROM errors WHERE at < ?", [Date.now() - days * 86_400_000])
          : await store.run("DELETE FROM errors");
        return { ok: true, cleared: r.changes, message: `${u.count(r.changes, "error")} cleared from the log.` };
      },

      "GET maintenance/audit": async (req, _res, q) => {
        u.need(req, "platform.admin");
        const limit = Math.min(200, Math.max(1, u.int(q.limit) ?? 100));
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, at, user_name, role, action, target, detail, outcome, ip FROM audit
            WHERE action LIKE 'maintenance.%' OR action LIKE 'platform.%' OR action LIKE 'lifecycle.%'
            ORDER BY at DESC LIMIT ?`, [limit]);
        return {
          rows: rows.map((r) => ({
            id: Number(r.id), at: Number(r.at), name: r.user_name, role: r.role, action: r.action,
            target: r.target, outcome: r.outcome, ip: r.ip,
            detail: (() => { try { return r.detail ? JSON.parse(String(r.detail)) : null; } catch { return r.detail; } })(),
          })),
          total: rows.length,
          empty: rows.length === 0 ? "Nothing has been done from this console yet." : null,
        };
      },
    },

    idem: ["POST maintenance/sessions/revoke", "POST maintenance/errors/clear"],
  };
};
