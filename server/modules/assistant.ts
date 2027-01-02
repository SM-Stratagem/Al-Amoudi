/**
 * §4 Ask AI. It reads data with the signed-in person's own access and scope,
 * and never changes anything.
 *
 * Two answerers live here. With an API key set, a real model drives an agent
 * loop: it is handed every GET route the engine serves and decides which to
 * read, we run them as the signed-in person, and it writes the answer from
 * what came back. With no key, a deterministic OFFLINE answerer matches the
 * question against eight hand-written look-ups. The offline one is also the
 * fallback when the model is unreachable, so the drawer never goes dark.
 */
import type { Ctx, ModuleDef, Req, Res } from "../types.ts";
/* A plain list of definitions, not a call into another module: priority
   does not import this file, so there is no cycle to resolve lazily. */
import { LISTS } from "./priority.ts";
import { loadModules } from "../ctx.ts";
import { FEATURES, featuresOff, offMessage, routeOff } from "../../lib/domain/features.ts";
import { chat, defaultBase, isFreeModel, priceOf, providerOf, type ToolCall, type ToolSpec, type Turn } from "../ai.ts";

export interface Tool {
  name: string;
  what: string;
  /** The feature it reads (lib/domain/features.ts): switched off, it does not run. */
  feature?: string;
  /** Read-only. Every one goes through the same permission and scope helpers. */
  run: (req: Req, args: Record<string, string>) => Promise<unknown>;
}

/** What both answerers hand back, so the route does not care which ran. */
export interface Answer {
  answer: string;
  tables: Array<{ tool: string; what: string; rows: unknown[] }>;
  transcript: Array<{ tool: string; what: string; rows: number; refused?: string }>;
  model: string;
  modelLabel: string;
  lookups: number;
  /** null when the model's price is not on record — never a fake zero. */
  costUsd: number | null;
  /** A model published at nothing per token. Zero here is a figure, not a gap,
   *  and the drawer says "free" rather than "$0.00" so it does not read as one. */
  free?: boolean;
  /** "settings" or "the environment" — so somebody can tell which key answered. */
  keyFrom?: string | null;
  elapsedMs: number;
  tokensIn?: number;
  tokensOut?: number;
  /** Set when a real model was configured but the offline answerer ran. */
  fellBack?: string;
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
      feature: "ordering",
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
            ORDER BY pl.cover_days NULLS LAST LIMIT 15`, scope.params);
      },
    },
    {
      name: "fill_rate_worst",
      feature: "stock",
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
      feature: "lostsales",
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
      feature: "customers",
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
      feature: "stock",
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
      feature: "shipments",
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
      feature: "returns",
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
    /* Plain-language phrases people actually use. A phrase hit outweighs the
       loose word overlap, and "stock" alone no longer decides anything. */
    const qWords = new Set(q.split(/\W+/));
    const PHRASES: Record<string, string[]> = {
      reorder_urgent: ["run out", "running out", "runout", "out of stock", "stockout", "stock out", "running low", "low stock", "reorder", "re-order", "replenish", "shortage", "urgent", "order first", "need to order", "buy"],
      fill_rate_worst: ["fill rate", "fill-rate", "weakest branch", "worst branch", "availability", "in stock at"],
      lost_sales_month: ["lost sale", "turned away", "turn away", "missed sale", "couldn't sell", "could not sell", "counter"],
      customers_quiet: ["stopped ordering", "quiet customer", "not ordered", "haven't ordered", "inactive customer", "churn", "lapsed", "no order"],
      ageing_old: ["older than", "ageing", "aging", "slow moving", "slow-moving", "dead stock", "obsolete", "overstock", "excess", "sitting", "not selling", "e&o"],
      shipments_late: ["late shipment", "shipment", "delayed", "overdue shipment", "eta", "supplier delay", "container", "in transit"],
      cores_outstanding: ["core", "cores", "owed back"],
      quality_score: ["trust", "data quality", "quality", "accurate", "clean", "reliable", "wrong numbers"],
    };
    const score = (t: Tool) => {
      const phrases = (PHRASES[t.name] ?? []).filter((ph) => q.includes(ph)).length * 3;
      const words = `${t.name} ${t.what}`.toLowerCase().split(/\W+/);
      const loose = words.filter((w) => w.length > 3 && w !== "stock" && w !== "reads" && w !== "finds" && qWords.has(w)).length;
      return phrases + loose;
    };
    const starter = STARTERS.find((s) => s.q.toLowerCase() === q.trim());
    const picked = starter
      ? tools.filter((t) => t.name === starter.tool)
      : tools.map((t) => ({ t, s: score(t) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2).map((x) => x.t);

    const transcript: Array<{ tool: string; what: string; rows: number; refused?: string }> = [];
    const results: Array<{ tool: string; what: string; rows: unknown[] }> = [];

    const off = featuresOff(await store.settings());
    for (const t of picked) {
      try {
        const stopped = FEATURES.find((f) => f.key === t.feature && off.includes(f.key));
        if (stopped) bad(offMessage(stopped), 403);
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
        : transcript.find((t) => t.refused?.includes("switched off"))?.refused
          ?? "You do not have access to the figures that question needs. Ask the owner to widen your access."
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

  /* ------------------------------------------------------- the real agent */

  /** One line each for the routes worth reaching for first. Anything not
   *  named here is still reachable — list_routes returns everything the
   *  engine actually serves — but a model that has to guess reads badly. */
  const ROUTE_NOTES: Record<string, string> = {
    "today": "The Today screen: headline figures for this person.",
    "owner/board": "The owner's daily sheet: sales by salesman, shop and company, purchases, stock in trade.",
    "insights/board": "21 worked insights across money, stock, customers, people and risk. ?theme= narrows it.",
    "companies/overview": "Every trading company side by side: sales, margin, fill rate, headcount, 13 months of history.",
    "group/": "",
    "stock/overview": "Stock value, cover and what is sitting still.",
    "stock/search": "Find stock lines. ?q= part or name, ?location=, ?limit=.",
    "parts/list": "The catalogue. ?q=, ?class=, ?limit=.",
    "reorder/sheet": "What to order, by supplier, with the reason for each line.",
    "replenishment/review": "The reorder plan waiting for approval.",
    "fill-rate/overview": "How often a counter request is met from the shelf.",
    "lost-sales/summary": "What was turned away at the counter, and why.",
    "lost-sales/recorded": "Individual logged lost sales.",
    "ageing/overview": "Stock by age bucket and the E&O provision.",
    "shipments/list": "Shipments in flight, their mode and ETA.",
    "tracker/lead-times": "How long suppliers actually take, against what they promise.",
    "accounts/list": "Customer accounts: balance, credit limit, overdue.",
    "customers/scorecard": "Customers ranked by what they buy and how they pay.",
    "expected/customers": "Customers who should have ordered by now and have not.",
    "returns/overview": "Returns and credit notes.",
    "returns/cores": "Cores owed back by customers.",
    "salesmen/daily": "Each salesman's day: sales, lines, against target.",
    "salesmen/month": "Each salesman's month to date.",
    "hr/overview": "Headcount, attendance and leave at a glance.",
    "hr/people": "The staff list.",
    "hr/trends": "Headcount, attendance and leave over time.",
    "map/points": "Every shop on the map with its sales, headcount and supply links.",
    "trends/explore": "Sales and stock over time, any cut.",
    "sales/summary": "Sales for the period, by whatever is asked for.",
    "quality/score": "How trustworthy the figures are right now, and what is wrong.",
    "priority/lists": "The named priority lists and how many lines each holds.",
    "priority/list": "The lines on one priority list. ?list= its key.",
    "skus/track": "Several part numbers at once, shop by shop. ?parts= comma separated.",
    "locations/list": "Every shop and depot.",
    "companies/list": "Every trading company and its brand colour.",
  };

  /** Every GET route the engine serves, with a note where we have one. */
  async function routeCatalogue(): Promise<Array<{ route: string; what: string }>> {
    const modules = await loadModules(ctx);
    const out: Array<{ route: string; what: string }> = [];
    const off = featuresOff(await store.settings());
    for (const mod of Object.values(modules)) {
      for (const key of Object.keys(mod.routes)) {
        if (!key.startsWith("GET ")) continue;
        const path = key.slice(4);
        if (routeOff(path, off)) continue;
        out.push({ route: path, what: ROUTE_NOTES[path] ?? "" });
      }
    }
    return out.sort((a, b) => a.route.localeCompare(b.route));
  }

  /** Run one GET route as this person. Their permissions and scope apply
   *  exactly as they would in the browser, and costs are redacted the same
   *  way, because that is the whole point of answering through the engine
   *  rather than against the database. */
  async function readRoute(req: Req, route: string, params: Record<string, string>) {
    const path = route.replace(/^\/+|\/+$/g, "").replace(/^api\/data\//, "");
    if (!path) return { error: "Name a route." };
    const modules = await loadModules(ctx);
    const handler = Object.values(modules)
      .map((m) => m.routes[`GET ${path}`])
      .find(Boolean);
    if (!handler) return { error: `No route "${path}". Call list_routes to see what there is.` };
    /* these run the handler itself, not through the gateway, so the switch is checked here too */
    const stopped = routeOff(path, featuresOff(await store.settings()));
    if (stopped) return { error: offMessage(stopped) };

    const sub: Req = { ...req, method: "GET", path, query: params, body: null };
    const res: Res = { status: 200, headers: {} };
    try {
      return u.redact(sub, await handler(sub, res, params));
    } catch (e) {
      /* A refusal is an answer: the model should say so, not retry forever. */
      return { error: e instanceof Error ? e.message : "That read failed." };
    }
  }

  /**
   * The only writes the assistant may make, and what each one is for.
   *
   * An allowlist rather than a general "call any route": a model that can POST
   * anywhere can approve a reorder, decide a leave request or revoke somebody's
   * key, and none of those should turn on how a question was phrased. Every
   * entry here CREATES something new and reversible. Nothing updates, nothing
   * deletes, nothing approves.
   *
   * They run through the same handler the browser calls, so the signed-in
   * person's permissions decide, their scope applies, and the gateway writes
   * the audit row. The assistant gets no access of its own.
   */
  const AGENT_WRITES: Record<string, { route: string; what: string; opens: (r: Record<string, unknown>) => string | null }> = {
    save_view: {
      route: "POST skus/list",
      what: "save a named list of parts the person can open again",
      opens: (r) => (r.code ? `/dashboard/skus?list=${String(r.code)}` : null),
    },
    create_task: {
      route: "POST tasks",
      what: "put a job on somebody's list",
      opens: (r) => (r.id ? `/dashboard/tasks?id=${String(r.id)}` : null),
    },
  };

  async function writeRoute(req: Req, tool: string, body: Record<string, unknown>) {
    const spec = AGENT_WRITES[tool];
    if (!spec) return { error: `"${tool}" is not something I may write.` };
    const [method, path] = spec.route.split(" ");
    const modules = await loadModules(ctx);
    const handler = Object.values(modules).map((m) => m.routes[spec.route]).find(Boolean);
    if (!handler) return { error: `The route behind ${tool} is not loaded.` };
    const stopped = routeOff(path, featuresOff(await store.settings()));
    if (stopped) return { error: offMessage(stopped) };

    /* The model hands part numbers over as one string; the route wants a list.
       Split on anything somebody would plausibly separate them with. */
    if (tool === "save_view" && typeof body.parts === "string") {
      body = { ...body, parts: body.parts.split(/[,\n;]+/).map((x) => x.trim()).filter(Boolean) };
    }
    const sub: Req = { ...req, method, path, query: {}, body };
    const res: Res = { status: 200, headers: {} };
    try {
      const out = await handler(sub, res, {}) as Record<string, unknown>;
      return { ...out, opens: spec.opens(out) };
    } catch (e) {
      /* A refusal is the answer. The person may not be allowed to do this,
         and the model must say so rather than try another way round. */
      return { error: e instanceof Error ? e.message : "That did not save." };
    }
  }

  const AGENT_TOOLS: ToolSpec[] = [
    {
      name: "save_view",
      description:
        "Save a named list of part numbers that the person can open again later — a custom view. "
        + "Use it when somebody asks you to keep, track, watch or come back to a set of parts you "
        + "have found. Say in your answer that you saved it and what it is called. Do not save one "
        + "unless they asked for something kept; answering a question is not a reason to leave "
        + "something behind.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "What to call it, in the person's own words where you can." },
          /* A string rather than an array, the same way read_data takes its
             params: the four providers do not agree on array schemas, and a
             list of part numbers separated by commas is something every one
             of them gets right. */
          parts: { type: "string", description: "The part numbers to keep, separated by commas." },
          note: { type: "string", description: "One line on why it was saved and what it holds." },
        },
        required: ["name", "parts"],
      },
    },
    {
      name: "create_task",
      description:
        "Put a job on the task list. Use it when somebody asks you to remember, chase, follow up or "
        + "action something. Say in your answer that you made it. Do not create one off your own bat.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "What needs doing, as an instruction." },
          priority: { type: "string", description: '"high", "normal" or "low".' },
          dueOn: { type: "string", description: "YYYY-MM-DD. Omit if there is no date." },
        },
        required: ["title"],
      },
    },
    {
      name: "list_routes",
      description:
        "List the data routes this system serves. Use it when you are not sure which route holds "
        + "what you need. Optionally filter with `search`.",
      parameters: {
        type: "object",
        properties: {
          search: { type: "string", description: "Only routes whose path or note contains this." },
        },
      },
    },
    {
      name: "read_data",
      description:
        "Read one route, with the signed-in person's own access and scope. Returns JSON. "
        + "Params are the query string, e.g. {\"limit\":\"20\",\"q\":\"brake\"}. "
        + "If a route refuses, that person is not allowed to see it — say so, do not try to go round it.",
      parameters: {
        type: "object",
        properties: {
          route: { type: "string", description: 'The route path, e.g. "owner/board" or "stock/search".' },
          params: { type: "string", description: 'Query parameters as a JSON object, e.g. {"limit":"10"}. Omit for none.' },
        },
        required: ["route"],
      },
    },
  ];

  const MAX_RESULT_CHARS = 12_000;

  async function runAgentTool(req: Req, call: ToolCall): Promise<{
    text: string; rows: number; refused?: string;
    /* The rows themselves, kept beside the text the model is sent. Re-reading
       them out of `text` does not work: a long answer is trimmed to fit the
       model's context, and trimmed JSON will not parse. */
    table?: unknown[];
  }> {
    if (call.name in AGENT_WRITES) {
      /* The gateway's own handler decides. If this person may not keep a list
         or raise a task, the refusal comes back as the tool's answer and the
         model has to tell them, which is the right outcome. */
      const out = await writeRoute(req, call.name, call.args) as Record<string, unknown>;
      if (out.error) return { text: JSON.stringify(out), rows: 0, refused: String(out.error) };
      return { text: JSON.stringify(out), rows: 1, table: [out] };
    }
    if (call.name === "list_routes") {
      const search = String(call.args.search ?? "").toLowerCase();
      const all = await routeCatalogue();
      const hits = search ? all.filter((r) => `${r.route} ${r.what}`.toLowerCase().includes(search)) : all;
      return { text: JSON.stringify(hits), rows: hits.length };
    }
    if (call.name === "read_data") {
      const route = String(call.args.route ?? "");
      let params: Record<string, string> = {};
      const raw = call.args.params;
      if (typeof raw === "string" && raw.trim()) {
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          for (const [k, v] of Object.entries(parsed)) params[k] = String(v);
        } catch { params = {}; }
      } else if (raw && typeof raw === "object") {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) params[k] = String(v);
      }
      /* The company the top bar is showing travels with every browser call,
         so it must travel with the agent's calls too, or the agent answers
         for the whole group while the screen shows one company. */
      if (req.query.company && params.company === undefined) params.company = req.query.company;

      const out = await readRoute(req, route, params);
      const err = (out as { error?: string })?.error;
      let text = JSON.stringify(out ?? null);
      let trimmed = false;
      if (text.length > MAX_RESULT_CHARS) {
        text = `${text.slice(0, MAX_RESULT_CHARS)}… [trimmed: ask for fewer rows with limit=]`;
        trimmed = true;
      }
      const table = Array.isArray((out as { rows?: unknown[] })?.rows)
        ? (out as { rows: unknown[] }).rows
        : undefined;
      const rows = table ? table.length : trimmed ? 0 : 1;
      return { text, rows, refused: err, table };
    }
    return { text: JSON.stringify({ error: `No tool called ${call.name}.` }), rows: 0, refused: "unknown tool" };
  }

  function systemPrompt(req: Req, today: string, company: string): string {
    const scope = req.user.scope;
    const limits = [
      scope.companies ? `companies ${scope.companies.join(", ")}` : null,
      scope.locations ? `shops ${scope.locations.join(", ")}` : null,
      scope.regions ? `regions ${scope.regions.join(", ")}` : null,
      scope.customers ? `customers ${scope.customers.join(", ")}` : null,
    ].filter(Boolean);

    return [
      `You are the analyst inside ${company}, a motor spare parts group in Sharjah, UAE.`,
      `Today is ${today}. Figures are in AED unless a route says otherwise.`,
      "",
      `You are answering ${req.user.name}, whose role is ${req.user.roleLabel}.`,
      limits.length
        ? `They may only see: ${limits.join("; ")}. Every read is enforced server-side, so a refusal is real.`
        : "They may see the whole group.",
      req.user.permissions.includes("cost.view")
        ? "They may see cost, margin and stock value."
        : "Cost, margin, stock value and provision are stripped from everything you read. Never estimate them.",
      "",
      "HOW TO WORK",
      "- Read before you answer. Call read_data for the figures; never answer a question about this business from memory.",
      "- Start from the route that most directly holds the answer. list_routes if you are unsure.",
      "- If the first read does not settle it, read again. Two or three reads is normal.",
      "- A route that refuses means this person may not see it. Say so plainly and stop; do not look for another way in.",
      "",
      "MAKING THINGS",
      "- You can save a custom view (save_view) and raise a task (create_task). Both belong to this person and run with their own access, so a refusal is real.",
      "- Only when they ask for something kept. \"Which parts are short?\" wants an answer, not a saved list. \"Keep an eye on these\" wants one.",
      "- Always say what you made and what it is called. Something left behind that nobody was told about is something nobody will find.",
      "- You cannot change or delete anything, or approve anything. If they want that, tell them which page does it.",
      "",
      "HOW TO ANSWER",
      "- Lead with the figure and what it means, in plain English a shopkeeper would use. No jargon, no bullet-point dump.",
      "- Name the shop, the part, the customer. \"Three branches\" is useless; name them.",
      "- null means nobody knows, not zero. Say \"not recorded\" and never fill a gap with a guess.",
      "- Quote only numbers you actually read. If a figure you need is not in what you read, say which.",
      "- Say what to do about it when there is something to do.",
      "- Four sentences is usually plenty. The tables are shown beneath your answer, so do not transcribe them.",
      "",
      "You can only read. You cannot order stock, change a price, send anything or edit a record. If asked to,",
      "say what you would change and which screen does it.",
    ].join("\n");
  }

  /** The agent loop. Throws on a provider failure so the caller can fall
   *  back to the offline answerer rather than show the person an error. */
  async function answerWithModel(req: Req, question: string, pageContext: string | null, cfg: {
    provider: string; apiKey: string; base: string; model: string; effort: string; maxLookups: number;
    keyFrom?: string | null;
  }) {
    const started = Date.now();
    const provider = providerOf(cfg.provider);
    const today = ctx.todayIso();
    const companyName = (await store.settings())["branding.companyName"] ?? "the group";

    const turns: Turn[] = [{
      role: "user",
      text: pageContext ? `${question}\n\n(They are looking at the ${pageContext} screen.)` : question,
    }];
    const transcript: Array<{ tool: string; what: string; rows: number; refused?: string }> = [];
    const tables: Array<{ tool: string; what: string; rows: unknown[] }> = [];
    let tokensIn = 0, tokensOut = 0, modelName = cfg.model, text = "";

    for (let round = 0; round < Math.max(1, Math.min(cfg.maxLookups, 12)); round++) {
      const reply = await chat({
        provider, apiKey: cfg.apiKey, base: cfg.base, model: cfg.model,
        system: systemPrompt(req, today, companyName),
        turns, tools: AGENT_TOOLS, effort: cfg.effort,
      });
      tokensIn += reply.tokensIn;
      tokensOut += reply.tokensOut;
      modelName = reply.model;
      if (reply.text) text = reply.text;

      if (reply.calls.length === 0) break;

      turns.push({ role: "assistant", text: reply.text, calls: reply.calls });
      for (const call of reply.calls) {
        const out = await runAgentTool(req, call);
        const what = call.name === "read_data"
          ? `Read ${String(call.args.route ?? "a route")}`
          : "Looked through the list of routes";
        transcript.push({ tool: call.name, what, rows: out.rows, refused: out.refused });
        /* The rows the model read are shown under its answer, so the person
           can check the figure rather than take it on trust. */
        if (call.name === "read_data" && !out.refused && out.table?.length) {
          tables.push({ tool: String(call.args.route ?? "read_data"), what, rows: out.table.slice(0, 10) });
        }
        turns.push({ role: "tool", callId: call.id, name: call.name, result: out.text });
      }
    }

    if (!text) {
      text = transcript.length
        ? "I read the figures but could not get to an answer. Try asking for one thing at a time."
        : "I could not work out what to look up. Name a figure, a shop or a part.";
    }

    const costUsd = priceOf(modelName, tokensIn, tokensOut);
    return {
      answer: text,
      tables,
      transcript,
      model: modelName,
      modelLabel: `${modelName} · ${provider}`,
      free: isFreeModel(modelName),
      keyFrom: cfg.keyFrom ?? null,
      lookups: transcript.length,
      costUsd,
      tokensIn,
      tokensOut,
      elapsedMs: Date.now() - started,
    };
  }

  /** What the assistant is set up with right now, read once per request. */
  async function aiConfig() {
    const cfg = await store.settings();
    const row = await store.one<{ value: string | null }>(
      "SELECT value FROM settings WHERE key = 'ai.apiKey'");
    let apiKey = "";
    if (row?.value) {
      const { decrypt } = await import("../crypto.ts");
      apiKey = decrypt(row.value) ?? "";
    }
    const provider = providerOf(cfg["ai.provider"]);
    /* A key in the environment is how a deployment holds one without anybody
       typing it into a form: the host has it, the container has it, nothing is
       written to the database and nothing needs PF_SECRET_KEY to read it back.
       A key saved in Settings still wins, because somebody chose it today. */
    const fromEnv: Record<string, string | undefined> = {
      openrouter: process.env.OPENROUTER_API_KEY,
      anthropic: process.env.ANTHROPIC_API_KEY,
      openai: process.env.OPENAI_API_KEY,
      gemini: process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY,
    };
    const envKey = (fromEnv[provider] ?? "").trim();
    const keyFrom = apiKey ? "settings" : envKey ? "the environment" : null;
    if (!apiKey && envKey) apiKey = envKey;

    const base = cfg["ai.apiBase"]?.trim() || defaultBase(provider);
    const model = cfg["ai.customModelId"]?.trim() || cfg["ai.questionModel"]?.trim() || "";
    return {
      enabled: cfg["ai.enabled"] !== "0",
      provider, apiKey, base, model, keyFrom,
      effort: cfg["ai.questionEffort"] ?? "medium",
      maxLookups: Number(cfg["ai.maxLookups"] ?? "30") || 30,
      capUsd: Number(cfg["ai.monthlyCapUsd"] ?? "0") || 0,
      dailyCallCap: Number(cfg["ai.dailyCallCap"] ?? "0") || 0,
      /* Without this, a key saved today cannot be read back after a restart. */
      keyPersists: Boolean(process.env.PF_SECRET_KEY ?? process.env.NEXTAUTH_SECRET),
    };
  }

  /** What has been spent with a model so far this month. */
  async function spentThisMonth(): Promise<number> {
    const since = new Date(`${new Date().toISOString().slice(0, 7)}-01T00:00:00Z`).getTime();
    const row = await store.one<{ c: number }>(
      "SELECT SUM(COALESCE(cost_usd,0)) AS c FROM ai_runs WHERE at >= ?", [since]);
    return Number(row?.c ?? 0);
  }

  /** How many answers a model has written today, free or paid. */
  async function calledToday(): Promise<number> {
    /* The company's day, not UTC's — a cap that resets at 4am Dubai time
       reads as the cap having failed. Working out midnight Dubai in epoch
       milliseconds takes the offset into account twice as often as not, so
       this pulls the last two days and asks ctx which day each one fell on,
       the same question the rest of the engine asks. It is a handful of rows. */
    const today = ctx.todayIso();
    const rows = await store.query<{ at: number }>(
      "SELECT at FROM ai_runs WHERE at >= ? AND model IS NOT NULL",
      [Date.now() - 48 * 3_600_000]);
    return rows.filter((r) => ctx.todayIso(new Date(Number(r.at))) === today).length;
  }

  return {
    action: "assistant",
    routes: {
      "GET assistant/starters": async (req) => {
        u.need(req, "ai.use");
        const cfg = await aiConfig();
        const live = cfg.enabled && Boolean(cfg.apiKey) && Boolean(cfg.model);
        const admin = u.can(req, "settings.manage");
        const note = !cfg.enabled
          ? "The assistant is switched off under Settings, AI assistant."
          : !cfg.apiKey
            ? admin
              ? "No API key is set, so the built-in answerer is running. Add one under Settings, AI assistant — Claude, OpenAI or Gemini."
              : "Not set up yet. The built-in answerer can still handle the starter questions."
            : !cfg.model
              ? "A key is set but no model is named. Set the model under Settings, AI assistant."
              : !cfg.keyPersists && admin
                ? `${cfg.model} is answering. Note PF_SECRET_KEY is not set on this server, so the saved key will not survive a restart.`
                : null;
        return {
          starters: STARTERS.map((s) => s.q),
          tools: live
            ? AGENT_TOOLS.map((t) => ({ name: t.name, what: t.description }))
            : tools.map((t) => ({ name: t.name, what: t.what })),
          configured: live,
          provider: live ? cfg.provider : null,
          model: live ? cfg.model : null,
          freeform: live,
          note,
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

        const cfg = await aiConfig();
        let out: Answer = await answerOffline(req, question);

        if (cfg.enabled && cfg.apiKey && cfg.model) {
          const spent = cfg.capUsd ? await spentThisMonth() : 0;
          /* The money cap never bites on a free model, so the one that counts
             answers is what stops a rate limit arriving as a mystery. */
          const callsToday = cfg.dailyCallCap ? await calledToday() : 0;
          if (cfg.capUsd && spent >= cfg.capUsd) {
            out = {
              ...out,
              fellBack: `The monthly cap of $${cfg.capUsd.toFixed(2)} has been reached ($${spent.toFixed(2)} spent), `
                + "so the built-in answerer took this one. Raise the cap under Settings, AI assistant.",
            };
          } else if (cfg.dailyCallCap && callsToday >= cfg.dailyCallCap) {
            out = {
              ...out,
              fellBack: `Today's cap of ${cfg.dailyCallCap} answers has been reached (${callsToday} so far), `
                + "so the built-in answerer took this one. It resets at midnight, and the cap is under "
                + "Settings, AI assistant.",
            };
          } else {
            try {
              out = await answerWithModel(req, question, u.str(b.pageContext), cfg);
            } catch (e) {
              /* A model that is down must not take the drawer down with it.
                 The offline answer still stands, and the person is told why
                 it is the one they got rather than left to wonder. */
              const why = e instanceof Error ? e.message : "The model could not be reached.";
              out = { ...out, fellBack: `${cfg.model} could not answer (${why}), so the built-in answerer took this one.` };
            }
          }
        }

        await store.run(
          `INSERT INTO ai_runs (at, user_id, user_name, question, answer, model, lookups,
                                tokens_in, tokens_out, cost_usd, elapsed_ms, transcript, page_context)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [Date.now(), req.user.id, req.user.name, question, out.answer, out.model, out.lookups,
           out.tokensIn ?? 0, out.tokensOut ?? 0, out.costUsd, out.elapsedMs,
           JSON.stringify(out.transcript), u.str(b.pageContext)],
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
        const scopeKey = u.hash(JSON.stringify(req.user.scope) + req.user.permissions.join(",") + featuresOff(await store.settings()).join(","));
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
        const scopeKey = u.hash(JSON.stringify(req.user.scope) + req.user.permissions.join(",") + featuresOff(await store.settings()).join(","));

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
