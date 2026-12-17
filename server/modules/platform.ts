/**
 * The developer console, and the keys an outside AI agent connects with.
 *
 * Two audiences, one module, because they share a question: what is this
 * deployment actually doing right now? The console answers it for whoever
 * builds the thing; the keys let an assistant ask the same engine the same
 * questions as the person who made the key, and never more.
 *
 * Nothing here reaches past the engine. Every figure is read from the same
 * store every screen reads, so the console cannot disagree with the product.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Ctx, ModuleDef } from "../types.ts";
import { PROVIDERS, providerOf, defaultBase } from "../ai.ts";
import { PERMISSIONS, ROLE_PERMISSIONS } from "../../lib/sx/constants.ts";

const KEY_PREFIX = "pf_live_";

export function hashKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** Is a secret actually set, without ever saying what it is. */
  const envSet = (name: string) => Boolean(process.env[name]);

  return {
    action: "platform",
    routes: {
      /* ------------------------------------------------- developer console */

      "GET platform/overview": async (req) => {
        u.need(req, "platform.admin");
        const plan = await ctx.getPlan();
        const now = Date.now();

        const errors = await store.query<{ at: number; route: string; message: string; status: number }>(
          "SELECT at, route, message, status FROM errors ORDER BY at DESC LIMIT 20");
        const errors24 = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM errors WHERE at > ?", [now - 24 * 3600_000]);
        const errors7d = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM errors WHERE at > ?", [now - 7 * 24 * 3600_000]);

        /* The routes that have broken most often. A list of 500s in time
           order tells you what broke last; this tells you what keeps
           breaking, which is the one worth a morning. */
        const worst = await store.query<{ route: string; n: number; last_at: number; message: string }>(
          `SELECT route, COUNT(*) AS n, MAX(at) AS last_at, MAX(message) AS message
             FROM errors WHERE at > ? GROUP BY route ORDER BY 2 DESC LIMIT 8`,
          [now - 7 * 24 * 3600_000]);

        const counts: Record<string, number> = {};
        for (const t of ["users", "sessions", "api_keys", "parts", "movements", "stock_lines",
                         "locations", "customers", "ai_runs", "audit", "errors"]) {
          counts[t] = Number((await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))?.n ?? 0);
        }

        const cfg = await store.settings();
        const keyRow = await store.one<{ value: string | null }>(
          "SELECT value FROM settings WHERE key = 'ai.apiKey'");
        const provider = providerOf(cfg["ai.provider"]);

        /* Secrets: present or absent, never the value. PF_SECRET_KEY is the
           one that silently breaks things — without it every saved secret is
           encrypted with a key that dies with the process, so an API key
           saved today reads back as nothing tomorrow. */
        const secrets = [
          { name: "PF_SECRET_KEY", set: envSet("PF_SECRET_KEY") || envSet("NEXTAUTH_SECRET"),
            why: "Encrypts saved secrets at rest. Without it a saved API key is lost on the next restart." },
          { name: "DATABASE_URL", set: envSet("DATABASE_URL") || envSet("POSTGRES_URL"),
            why: "The Postgres connection. Without it the engine falls back to a local file." },
          { name: "PF_DEMO_PASSWORD", set: envSet("PF_DEMO_PASSWORD"),
            why: "The shared password for the demo accounts." },
          { name: "PF_DEMO_OPEN", set: envSet("PF_DEMO_OPEN"),
            why: "When 1, a signed-out visitor may look around as the demo viewer." },
        ];

        const users = await store.query<{ role: string; n: number; active: number }>(
          "SELECT role, COUNT(*) AS n, SUM(active) AS active FROM users GROUP BY role");

        return {
          engine: {
            dialect: store.dialect,
            node: process.version,
            env: process.env.NODE_ENV ?? "development",
            region: process.env.RAILWAY_REPLICA_REGION ?? null,
            commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
            branch: process.env.RAILWAY_GIT_BRANCH ?? null,
            uptimeSec: Math.round(process.uptime()),
            timezone: process.env.PF_TIMEZONE ?? "Asia/Dubai",
            today: ctx.todayIso(),
            planRunAt: plan.at,
            planLines: plan.lines,
          },
          secrets,
          ai: {
            enabled: cfg["ai.enabled"] !== "0",
            provider,
            providerLabel: PROVIDERS.find((p) => p.value === provider)?.label ?? provider,
            model: cfg["ai.customModelId"]?.trim() || cfg["ai.questionModel"] || null,
            base: cfg["ai.apiBase"]?.trim() || defaultBase(provider),
            keySet: Boolean(keyRow?.value),
            keyReadable: Boolean(keyRow?.value) && (envSet("PF_SECRET_KEY") || envSet("NEXTAUTH_SECRET")),
            capUsd: Number(cfg["ai.monthlyCapUsd"] ?? "0") || null,
          },
          errors: {
            last24h: Number(errors24?.n ?? 0),
            last7d: Number(errors7d?.n ?? 0),
            recent: errors,
            worst: worst.map((w) => ({
              route: w.route, count: Number(w.n), lastAt: Number(w.last_at), message: w.message,
            })),
            empty: errors.length === 0 ? "Nothing has gone wrong since the log was last cleared." : null,
          },
          data: counts,
          users: users.map((r) => ({ role: r.role, total: Number(r.n), active: Number(r.active ?? 0) })),
          asOf: ctx.todayIso(),
        };
      },

      "DELETE platform/errors": async (req, _res, q) => {
        u.need(req, "platform.admin");
        const before = u.int(q.before);
        const n = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM errors");
        await store.run(before ? "DELETE FROM errors WHERE at < ?" : "DELETE FROM errors", before ? [before] : []);
        return { ok: true, message: `${u.count(Number(n?.n ?? 0), "error", "errors")} cleared from the log.` };
      },

      /** Every route the engine serves. The console lists it, and it is what
       *  an agent is told about, so there is one answer and not two. */
      "GET platform/routes": async (req) => {
        u.needAny(req, ["platform.admin", "agent.connect"]);
        const { loadModules } = await import("../ctx.ts");
        const modules = await loadModules(ctx);
        const rows: Array<{ module: string; method: string; path: string; writes: boolean }> = [];
        for (const [name, mod] of Object.entries(modules)) {
          for (const key of Object.keys(mod.routes)) {
            const [method, ...rest] = key.split(" ");
            rows.push({ module: name, method, path: rest.join(" "), writes: method !== "GET" });
          }
        }
        rows.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
        return {
          rows,
          total: rows.length,
          reads: rows.filter((r) => !r.writes).length,
          writes: rows.filter((r) => r.writes).length,
        };
      },

      /** The permission matrix, read from the one definition the whole
       *  product shares — so the console cannot drift from the server. */
      "GET platform/roles": async (req) => {
        u.need(req, "platform.admin");
        const stored = await store.query<{ key: string; label: string; permissions: string; built_in: number }>(
          "SELECT key, label, permissions, built_in FROM roles");
        return {
          permissions: [...PERMISSIONS],
          rows: stored.map((r) => {
            const have = r.permissions.split(",").filter(Boolean);
            const expected = ROLE_PERMISSIONS[r.key] ?? null;
            return {
              key: r.key, label: r.label, builtIn: Number(r.built_in) === 1,
              permissions: have,
              /* A built-in role whose stored permissions no longer match the
                 code has been edited, or the database predates a release.
                 Either way the console should say so rather than look tidy. */
              drift: expected && [...expected].sort().join(",") !== [...have].sort().join(",")
                ? "Stored permissions differ from the code. Re-seed or edit the role."
                : null,
            };
          }),
          total: stored.length,
        };
      },

      /* --------------------------------------------------------- API keys */

      "GET keys/list": async (req) => {
        u.need(req, "agent.connect");
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, name, prefix, scopes, created_at, created_by_name, expires_at,
                  last_used_at, last_used_route, uses, revoked_at
             FROM api_keys WHERE user_id = ? ORDER BY created_at DESC`, [req.user.id]);
        return {
          rows: rows.map((r) => ({
            id: r.id, name: r.name, prefix: r.prefix, scopes: r.scopes,
            createdAt: r.created_at, createdBy: r.created_by_name,
            expiresAt: r.expires_at, lastUsedAt: r.last_used_at, lastRoute: r.last_used_route,
            uses: Number(r.uses ?? 0),
            revokedAt: r.revoked_at,
            state: r.revoked_at ? "revoked"
              : r.expires_at && Number(r.expires_at) < Date.now() ? "expired"
              : "live",
          })),
          total: rows.length,
          /* What a key is worth, said once, where it is handed out. */
          carries: {
            role: req.user.roleLabel,
            permissions: req.user.permissions.length,
            scope: req.user.scope,
          },
          empty: rows.length === 0
            ? "No keys yet. Make one to connect an AI agent to this data."
            : null,
        };
      },

      "POST keys/create": async (req) => {
        u.need(req, "agent.connect");
        const b = (req.body ?? {}) as { name?: string; scopes?: string; days?: number };
        const name = u.str(b.name);
        if (!name) bad("Give the key a name, so you know what to revoke later.");
        const live = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL", [req.user.id]);
        if (Number(live?.n ?? 0) >= 10) bad("You already have ten live keys. Revoke one first.");

        const scopes = b.scopes === "full" ? "full" : "read";
        const days = u.int(b.days) ?? 0;
        const token = `${KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
        await store.run(
          `INSERT INTO api_keys (user_id, name, prefix, token_hash, scopes, created_at, created_by_name, expires_at, uses)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
          [req.user.id, name, token.slice(0, KEY_PREFIX.length + 6), hashKey(token), scopes,
           Date.now(), req.user.name, days > 0 ? Date.now() + days * 86_400_000 : null],
        );
        return {
          ok: true,
          /* The one and only time the key is readable. It is not stored. */
          token,
          scopes,
          message: "Copy this key now. It is not stored and cannot be shown again.",
        };
      },

      "POST keys/revoke": async (req) => {
        u.need(req, "agent.connect");
        const b = (req.body ?? {}) as { id?: number };
        const id = u.int(b.id);
        if (!id) bad("Choose a key first.");
        const row = await store.one<{ id: number; name: string }>(
          "SELECT id, name FROM api_keys WHERE id = ? AND user_id = ?", [id, req.user.id]);
        if (!row) bad("We could not find that key.", 404);
        await store.run("UPDATE api_keys SET revoked_at = ? WHERE id = ?", [Date.now(), id]);
        return { ok: true, message: `"${row.name}" will not work again. Anything using it stops now.` };
      },

      /** Everything an agent needs to connect, in the shape its own setup
       *  wants. The key itself is never in here — it is shown once, at the
       *  moment it is made, and nowhere else. */
      "GET agent/manifest": async (req, _res, q) => {
        u.need(req, "agent.connect");
        /* The address the browser actually reached us on, so the command we
           hand over works when it is pasted. Behind a proxy the scheme is in
           x-forwarded-proto; a bare localhost host is http, and printing
           https there gives somebody a command that cannot connect. */
        const host = req.headers["host"] ?? "localhost:3000";
        const proto = req.headers["x-forwarded-proto"]?.split(",")[0]
          ?? (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ? "http" : "https");
        const origin = (u.str(q.origin) ?? "").replace(/\/+$/, "")
          || (req.headers["origin"] ?? `${proto}://${host}`).replace(/\/+$/, "");
        const cfg = await store.settings();
        const company = cfg["branding.companyName"] ?? "the group";
        return {
          company,
          mcpUrl: `${origin}/api/mcp`,
          apiUrl: `${origin}/api/data`,
          transport: "streamable-http",
          auth: { header: "Authorization", value: "Bearer <your key>" },
          /* Ready to paste. A setup that needs assembling is a setup that
             gets assembled wrong. */
          claudeDesktopConfig: {
            mcpServers: {
              [company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "parts"]: {
                type: "http",
                url: `${origin}/api/mcp`,
                headers: { Authorization: "Bearer <your key>" },
              },
            },
          },
          claudeCodeCommand:
            `claude mcp add --transport http parts ${origin}/api/mcp --header "Authorization: Bearer <your key>"`,
          curlExample:
            `curl -H "Authorization: Bearer <your key>" ${origin}/api/data/owner/board`,
          carries: {
            name: req.user.name,
            role: req.user.roleLabel,
            note: "A key sees exactly what you see — no more. Revoke it and the agent stops.",
          },
        };
      },
    },

    idem: ["POST keys/create"],
    api: { hashKey },
  };
};
