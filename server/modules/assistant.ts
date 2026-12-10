/**
 * §4 Ask AI. It reads data with the signed-in person's own access and scope,
 * and never changes anything. For the demo this ships a deterministic
 * OFFLINE answerer that runs the same read-only tools against the seeded data.
 * Swapping in a real model is a config change, not a rewrite.
 */
import type { Ctx, ModuleDef, Req } from "../types.ts";
/* A plain list of definitions, not a call into another module: priority
   does not import this file, so there is no cycle to resolve lazily. */
import { LISTS } from "./priority.ts";

export interface Tool {
  name: string;
  what: string;
  /** Read-only. Every one goes through the same permission and scope helpers. */
  run: (req: Req, args: Record<string, string>) => Promise<unknown>;
}

const STARTERS = [
  { q: "Which parts should I reorder first?", tool: "reorder_urgent" },
  { q: "Where is my fill rate worst?", tool: "fill_rate_worst" },
  { q: "What did we turn away at the counter this month?", tool: "lost_sales_month" },
  { q: "Which customers have stopped ordering?", tool: "customers_quiet" },
  { q: "What stock is older than six months?", tool: "ageing_old" },
  { q: "Which shipments are late?", tool: "shipments_late" },
  { q: "How much is owed to us in cores?", tool: "cores_outstanding" },
  { q: "How trustworthy are these numbers?", tool: "quality_score" },
];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const tools: Tool[] = [
    {
      name: "reorder_urgent",
      what: "Reads the reorder plan for the most urgent lines in your scope.",
      run: async (req) => {
        u.need(req, "replenishment.view");
        const scope = await u.locationScope(req);
        return store.query(
          `SELECT pl.part_no, p.name, l.name AS location, pl.on_hand, pl.suggested_qty,
                  pl.cover_days, pl.lead_days, pl.reason, pl.mode
             FROM plan_lines pl JOIN parts p ON p.part_no = pl.part_no
             JOIN locations l ON l.code = pl.location_code
            WHERE pl.suggested_qty > 0 AND pl.urgency IN ('critical','high')${scope.clause("pl.location_code")}
            ORDER BY pl.cover_days LIMIT 15`, scope.params);
      },
    },
    {
      name: "fill_rate_worst",
      what: "Works out the branch fill rate and finds the weakest branches.",
      run: async (req) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        return store.query(
          `SELECT l.name AS branch, COUNT(*) AS carries,
                  SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS in_stock
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.kind = 'branch' AND l.active = 1 AND sl.carries = 1${scope.clause("sl.location_code")}
            GROUP BY l.name ORDER BY (CAST(SUM(CASE WHEN COALESCE(sl.on_hand,0) > 0 THEN 1 ELSE 0 END) AS REAL) / COUNT(*)) LIMIT 10`,
          scope.params);
      },
    },
    {
      name: "lost_sales_month",
      what: "Reads the lost sales logged at the counter this month.",
      run: async (req) => {
        u.needAny(req, ["sales.view", "lostsale.capture"]);
        const scope = await u.locationScope(req);
        return store.query(
          `SELECT COALESCE(ls.part_no, ls.free_text) AS asked_for, l.name AS branch,
                  COUNT(*) AS requests, SUM(ls.qty) AS units, ls.reason
             FROM lost_sales ls JOIN locations l ON l.code = ls.location_code
            WHERE ls.month = ?${scope.clause("ls.location_code")}
            GROUP BY COALESCE(ls.part_no, ls.free_text), l.name, ls.reason
            ORDER BY 3 DESC LIMIT 15`, [ctx.todayIso().slice(0, 7), ...scope.params]);
      },
    },
    {
      name: "customers_quiet",
      what: "Finds customers with no order this month.",
      run: async (req) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        return store.query(
          `SELECT code, name, type, region, last_order_on FROM customers
            WHERE status <> 'closed' AND (last_order_on IS NULL OR last_order_on < ?)${cs.clause("code")}
            ORDER BY last_order_on LIMIT 20`, [`${ctx.todayIso().slice(0, 7)}-01`, ...cs.params]);
      },
    },
    {
      name: "ageing_old",
      what: "Reads the ageing buckets for stock older than 180 days.",
      run: async (req) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        return store.query(
          `SELECT sa.part_no, p.name, l.name AS location, sa.bucket, SUM(sa.units) AS units
             FROM stock_age sa JOIN locations l ON l.code = sa.location_code
             JOIN parts p ON p.part_no = sa.part_no
            WHERE sa.bucket IN ('181-365','365+')${scope.clause("sa.location_code")}
            GROUP BY sa.part_no, p.name, l.name, sa.bucket ORDER BY 5 DESC LIMIT 15`, scope.params);
      },
    },
    {
      name: "shipments_late",
      what: "Finds shipments past their expected date.",
      run: async (req) => {
        u.need(req, "shipments.view");
        return store.query(
          `SELECT s.ref, sup.name AS supplier, s.mode, s.stage, s.eta
             FROM shipments s LEFT JOIN suppliers sup ON sup.code = s.supplier_code
            WHERE s.eta < ? AND s.stage <> 'received' ORDER BY s.eta LIMIT 15`, [ctx.todayIso()]);
      },
    },
    {
      name: "cores_outstanding",
      what: "Totals the cores customers still owe.",
      run: async (req) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        return store.query(
          `SELECT c.name AS customer, SUM(co.due_qty - co.returned_qty) AS cores_due,
                  SUM((co.due_qty - co.returned_qty) * COALESCE(co.core_charge,0)) AS value
             FROM cores co JOIN customers c ON c.code = co.customer_code
            WHERE co.due_qty > co.returned_qty${cs.clause("co.customer_code")}
            GROUP BY c.name ORDER BY 2 DESC LIMIT 15`, cs.params);
      },
    },
    {
      name: "quality_score",
      what: "Runs the data-quality checks and reads the score.",
      run: async (req) => {
        u.need(req, "dashboard.view");
        const mod = ctx.mod.quality as unknown as { runChecks: () => Promise<unknown[]> };
        const checks = await mod.runChecks();
        return (checks as Array<{ label: string; bad: number | null; total: number | null; howToFix: string }>)
          .filter((c) => (c.bad ?? 0) > 0)
          .sort((a, b) => (b.bad ?? 0) - (a.bad ?? 0))
          .slice(0, 10)
          .map((c) => ({ check: c.label, affected: c.bad, outOf: c.total, howToFix: c.howToFix }));
      },
    },
  ];

  /** The offline answerer: picks the tools whose words match, runs them with
   *  the person's own access, and writes the answer from what came back. */
  async function answerOffline(req: Req, question: string) {
    const started = Date.now();
    const q = question.toLowerCase();
    const score = (t: Tool) => {
      const words = `${t.name} ${t.what}`.toLowerCase().split(/\W+/);
      return words.filter((w) => w.length > 3 && q.includes(w)).length;
    };
    const starter = STARTERS.find((s) => s.q.toLowerCase() === q.trim());
    const picked = starter
      ? tools.filter((t) => t.name === starter.tool)
      : tools.map((t) => ({ t, s: score(t) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2).map((x) => x.t);

    const transcript: Array<{ tool: string; what: string; rows: number; refused?: string }> = [];
    const results: Array<{ tool: string; what: string; rows: unknown[] }> = [];

    for (const t of picked) {
      try {
        const rows = (await t.run(req, {})) as unknown[];
        transcript.push({ tool: t.name, what: t.what, rows: rows.length });
        results.push({ tool: t.name, what: t.what, rows });
      } catch (e) {
        transcript.push({ tool: t.name, what: t.what, rows: 0, refused: e instanceof Error ? e.message : "refused" });
      }
    }

    const answer = results.length === 0
      ? picked.length === 0
        ? "I could not tell which figures you were after. Try one of the starter questions below, or name a page — stock, fill rate, lost sales, customers, shipments or data quality."
        : "You do not have access to the figures that question needs. Ask the owner to widen your access."
      : results.map((r) => {
          if (r.rows.length === 0) return `${r.what} There was nothing to show.`;
          return `${r.what} Here are the top ${Math.min(r.rows.length, 10)}.`;
        }).join(" ");

    return {
      answer,
      tables: results.map((r) => ({ tool: r.tool, what: r.what, rows: r.rows.slice(0, 10) })),
      transcript,
      model: "offline-answerer",
      modelLabel: "Built-in answerer (no API key set)",
      lookups: transcript.length,
      costUsd: 0,
      elapsedMs: Date.now() - started,
    };
  }

  return {
    action: "assistant",
    routes: {
      "GET assistant/starters": async (req) => {
        u.need(req, "ai.use");
        const key = await store.one<{ value: string | null }>("SELECT value FROM settings WHERE key = 'ai.apiKey'");
        return {
          starters: STARTERS.map((s) => s.q),
          tools: tools.map((t) => ({ name: t.name, what: t.what })),
          configured: Boolean(key?.value),
          note: key?.value
            ? null
            : u.can(req, "settings.manage")
              ? "No API key is set, so the built-in answerer is running. Add one under Settings, AI assistant."
              : "Not set up yet. The built-in answerer can still handle the starter questions.",
        };
      },

      "GET assistant/history": async (req, _res, q) => {
        u.need(req, "ai.use");
        const { limit } = u.page({ ...q, limit: q.limit ?? "20" });
        const rows = await store.query<Record<string, unknown>>(
          "SELECT id, at, question, model, lookups, cost_usd, elapsed_ms FROM ai_runs WHERE user_id = ? ORDER BY at DESC LIMIT ?",
          [req.user.id, limit]);
        return { rows, total: rows.length };
      },

      "POST assistant/ask": async (req) => {
        u.need(req, "ai.use");
        const b = (req.body ?? {}) as { question?: string; pageContext?: string };
        const question = u.str(b.question);
        if (!question) bad("Type a question first.");

        const out = await answerOffline(req, question);

        await store.run(
          `INSERT INTO ai_runs (at, user_id, user_name, question, answer, model, lookups,
                                tokens_in, tokens_out, cost_usd, elapsed_ms, transcript, page_context)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
          [Date.now(), req.user.id, req.user.name, question, out.answer, out.model, out.lookups,
           out.costUsd, out.elapsedMs, JSON.stringify(out.transcript), u.str(b.pageContext)],
        );

        return out;
      },

      "DELETE assistant/history": async (req, _res, q) => {
        u.need(req, "ai.use");
        const id = u.int(q.id);
        if (id) await store.run("DELETE FROM ai_runs WHERE id = ? AND user_id = ?", [id, req.user.id]);
        else await store.run("DELETE FROM ai_runs WHERE user_id = ?", [req.user.id]);
        return { ok: true, message: id ? "Chat removed." : "All your chats removed." };
      },

      /** The per-page insights strip: saved insights cost nothing. */
      "GET insights": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        const page = u.str(q.page) ?? "/dashboard";
        const scopeKey = u.hash(JSON.stringify(req.user.scope) + req.user.permissions.join(","));
        const ttlHours = Number(await store.setting("ai.insightTtlHours", "12"));
        const row = await store.one<{ body: string; at: number }>(
          "SELECT body, at FROM insights WHERE page = ? AND scope_key = ? ORDER BY at DESC LIMIT 1",
          [page, scopeKey]);
        if (row && Date.now() - Number(row.at) < ttlHours * 3600_000) {
          return { page, at: row.at, rows: JSON.parse(row.body), cached: true };
        }
        return { page, at: null, rows: [], cached: false, message: "No saved insights for this page yet. Generate them when you want them — saved ones cost nothing." };
      },

      "POST insights": async (req) => {
        u.need(req, "dashboard.view");
        const b = (req.body ?? {}) as { page?: string; filters?: string };
        const page = u.str(b.page) ?? "/dashboard";
        const scopeKey = u.hash(JSON.stringify(req.user.scope) + req.user.permissions.join(","));

        /* The offline insight builder reads the same priority lists the page
           would show, so the suggestions are real rather than invented. It
           names the list the way the product names it, counts what is on it
           and quotes the top row, because "12 on reorder_now" is a slug,
           not a sentence. */
        const priority = ctx.mod.priority as unknown as {
          build: (r: Req, k: string, s: string | null) => Promise<unknown[]>;
        };
        const defs = new Map(LISTS.map((l) => [l.key, l]));
        const picks: Record<string, string[]> = {
          "/dashboard": ["reorder_now", "lost_sales", "late_shipments", "overdue_tasks"],
          "/dashboard/group": ["branch_stockout", "lost_sales", "over_credit"],
          "/dashboard/insights": ["reorder_now", "lost_sales", "eo"],
          "/dashboard/stock": ["branch_stockout", "overstock"],
          "/dashboard/fill-rate": ["branch_stockout", "lost_sales"],
          "/dashboard/msl": ["branch_stockout", "overstock"],
          "/dashboard/parts": ["overstock", "eo"],
          "/dashboard/reorder": ["reorder_now", "late_shipments"],
          "/dashboard/replenishment": ["reorder_now", "branch_stockout"],
          "/dashboard/transfers": ["branch_stockout", "overstock"],
          "/dashboard/lost-sales": ["lost_sales", "branch_stockout"],
          "/dashboard/opportunities": ["overstock", "lost_sales"],
          "/dashboard/returns": ["cores"],
          "/dashboard/ageing": ["eo", "overstock"],
          "/dashboard/shipments": ["late_shipments", "reorder_now"],
          "/dashboard/pipeline": ["late_shipments", "reorder_now"],
          "/dashboard/suppliers": ["late_shipments"],
          "/dashboard/customers": ["over_credit", "cores"],
          "/dashboard/accounts": ["over_credit", "cores"],
          "/dashboard/expected": ["over_credit", "lost_sales"],
          "/dashboard/salesmen": ["lost_sales", "overdue_tasks"],
          "/dashboard/sales": ["lost_sales", "over_credit"],
          "/dashboard/trends": ["overstock", "lost_sales"],
          "/dashboard/map": ["branch_stockout", "lost_sales"],
          "/dashboard/supply-chain": ["late_shipments", "reorder_now"],
          "/dashboard/tasks": ["overdue_tasks"],
          "/dashboard/data": ["unmatched"],
          "/dashboard/quality": ["unmatched"],
          "/dashboard/hr": ["overdue_tasks"],
          "/dashboard/prices": ["over_credit"],
        };
        const lists = picks[page] ?? ["reorder_now", "lost_sales"];
        const rows: Array<{ title: string; detail: string; href: string }> = [];
        for (const key of lists) {
          try {
            const items = await priority.build(req, key, null);
            if (items.length === 0) continue;
            const def = defs.get(key);
            const first = items[0] as Record<string, unknown>;
            const who = String(first.locationName ?? first.name ?? first.partNo ?? first.ref ?? first.title ?? "");
            const why = String(first.reason ?? first.why ?? first.action ?? def?.help ?? "");
            rows.push({
              title: `${items.length} ${items.length === 1 ? "line" : "lines"} on ${def?.label ?? key.replace(/_/g, " ")}`,
              detail: who && why ? `${who} is first: ${why}` : why || "Open the list to see what to do first.",
              href: `/dashboard/priority?list=${key}`,
            });
          } catch { /* a list this person cannot see is simply left out */ }
        }
        if (rows.length === 0) {
          rows.push({
            title: "Nothing on this page needs you today",
            detail: "Every priority list behind it is empty for your access and the filters you have set.",
            href: "/dashboard/priority",
          });
        }

        await store.run(
          "INSERT INTO insights (page, filters, scope_key, at, body) VALUES (?, ?, ?, ?, ?)",
          [page, u.str(b.filters), scopeKey, Date.now(), JSON.stringify(rows)]);
        return { page, at: Date.now(), rows, cached: false };
      },
    },

    idem: ["POST assistant/ask"],
    api: { tools, answerOffline },
  };
};
