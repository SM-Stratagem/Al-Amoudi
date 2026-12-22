/**
 * The MCP server: how an outside AI agent reads this business.
 *
 * It speaks JSON-RPC 2.0 over HTTP, which is what Claude Desktop, Claude
 * Code and the rest of the Model Context Protocol world expect. There is no
 * separate engine behind it: every tool call goes through the SAME gateway
 * the browser uses, as the person whose key was presented, so an agent can
 * never see a figure that person could not see on screen, and costs are
 * stripped for anyone without cost.view exactly as they are in the product.
 *
 * Read-only by construction: only GET routes are reachable from here.
 */
import { NextResponse, type NextRequest } from "next/server";
import { handle, allRoutes } from "@/server/gateway";
import { getCtx } from "@/server/ctx";
import { keyRateLimited, noteKeyUse, sessionFromApiKey } from "@/server/session";
import type { SessionUser } from "@/server/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROTOCOL = "2025-06-18";
const MAX_RESULT_CHARS = 60_000;

/** One line each for the routes worth reaching for first. */
const NOTES: Record<string, string> = {
  "today": "The Today screen: the headline figures for this person.",
  "owner/board": "The owner's daily sheet: sales by salesman, shop and company, purchases, stock in trade.",
  "insights/board": "21 worked insights across money, stock, customers, people and risk. ?theme=money|stock|customers|people|risk",
  "companies/overview": "Every trading company side by side: sales, margin, fill rate, headcount, 13 months of history.",
  "companies/list": "Every trading company and its brand colour.",
  "locations/list": "Every shop and depot.",
  "stock/overview": "Stock value, cover, and what is sitting still.",
  "stock/search": "Find stock lines. ?q= part or name, ?location=, ?limit=",
  "parts/list": "The catalogue. ?q=, ?class=, ?limit=",
  "reorder/sheet": "What to order, by supplier, with the reason for each line.",
  "replenishment/review": "The reorder plan waiting for approval.",
  "fill-rate/overview": "How often a counter request is met from the shelf.",
  "lost-sales/summary": "What was turned away at the counter, and why.",
  "ageing/overview": "Stock by age bucket and the E&O provision.",
  "shipments/list": "Shipments in flight, their mode and ETA.",
  "tracker/lead-times": "How long suppliers actually take, against what they promise.",
  "accounts/list": "Customer accounts: balance, credit limit, overdue.",
  "customers/scorecard": "Customers ranked by what they buy and how they pay.",
  "expected/customers": "Customers who should have ordered by now and have not.",
  "returns/cores": "Cores owed back by customers.",
  "salesmen/daily": "Each salesman's day: sales, lines, against target.",
  "salesmen/month": "Each salesman's month to date.",
  "hr/overview": "Headcount, attendance and leave at a glance.",
  "hr/trends": "Headcount, attendance and leave over time.",
  "map/points": "Every shop on the map with its sales, headcount and supply links.",
  "trends/explore": "Sales and stock over time, any cut.",
  "quality/score": "How trustworthy the figures are right now, and what is wrong.",
  "priority/lists": "The named priority lists and how many lines each holds.",
  "priority/list": "The lines on one priority list. ?list= its key.",
  "skus/track": "Several part numbers at once, shop by shop. ?parts= comma separated.",
};

const TOOLS = [
  {
    name: "whoami",
    description:
      "Who this key belongs to, what they are allowed to see, and today's date in the company's timezone. "
      + "Call this first: every other answer is bounded by it.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_routes",
    description:
      "List the data routes this system serves, with a note on what each holds. "
      + "Use it to find where a figure lives before reading it.",
    inputSchema: {
      type: "object",
      properties: { search: { type: "string", description: "Only routes whose path or note contains this." } },
      additionalProperties: false,
    },
  },
  {
    name: "read_data",
    description:
      "Read one route and return its JSON. Read-only. A route that refuses means this key's owner "
      + "is not allowed to see it — report that, do not look for another way in. "
      + "null in a figure means nobody recorded it; it does not mean zero.",
    inputSchema: {
      type: "object",
      properties: {
        route: { type: "string", description: 'The route path, e.g. "owner/board" or "stock/search".' },
        params: {
          type: "object",
          description: 'Query parameters, e.g. {"limit":"20","q":"brake"}.',
          additionalProperties: { type: "string" },
        },
      },
      required: ["route"],
      additionalProperties: false,
    },
  },
] as const;

/* ------------------------------------------------------------------ rpc  */

interface Rpc { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }

function ok(id: unknown, result: unknown) {
  return NextResponse.json({ jsonrpc: "2.0", id, result }, {
    headers: { "cache-control": "no-store" },
  });
}

function err(id: unknown, code: number, message: string) {
  return NextResponse.json({ jsonrpc: "2.0", id, error: { code, message } }, {
    status: 200, headers: { "cache-control": "no-store" },
  });
}

/** A tool answer. `isError` tells the model it failed without ending the run. */
function content(id: unknown, text: string, isError = false) {
  return ok(id, { content: [{ type: "text", text }], isError });
}

async function readOne(user: SessionUser, route: string, params: Record<string, string>) {
  const path = String(route).replace(/^\/+|\/+$/g, "").replace(/^api\/data\//, "");
  if (!path) return { error: "Name a route. Call list_routes to see what there is." };
  const out = await handle({
    method: "GET", path, query: params, body: null, user, headers: {},
  });
  if (out.status === 404) return { error: `No route "${path}". Call list_routes to see what there is.` };
  if (out.status === 403) {
    return { error: `Not allowed: ${(out.body as { error?: string })?.error ?? "this key's owner may not see that."}` };
  }
  if (out.status >= 400) return { error: (out.body as { error?: string })?.error ?? `That read failed (${out.status}).` };
  return out.body;
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.toLowerCase().startsWith("bearer ")) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Send a key: Authorization: Bearer <key>." } },
      { status: 401, headers: { "www-authenticate": 'Bearer realm="parts"' } },
    );
  }

  const ctx = await getCtx();
  ctx.store.invalidateSettings();
  const found = await sessionFromApiKey(ctx, auth.slice(7).trim());
  if (!found) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "That key is not valid, or it has been revoked." } },
      { status: 401 },
    );
  }
  const wait = keyRateLimited(found.keyId);
  if (wait > 0) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32029, message: `This key has made too many requests. Wait ${wait} seconds.` } },
      { status: 429, headers: { "retry-after": String(wait) } },
    );
  }
  const user = found.user;

  let rpc: Rpc;
  try { rpc = (await req.json()) as Rpc; }
  catch { return err(null, -32700, "We could not read that as JSON."); }

  const id = rpc.id ?? null;
  const method = String(rpc.method ?? "");

  /* A notification carries no id and wants no answer. */
  if (method.startsWith("notifications/")) return new NextResponse(null, { status: 202 });

  if (method === "initialize") {
    const asked = String((rpc.params?.protocolVersion as string) ?? "");
    const cfg = await ctx.store.settings();
    return ok(id, {
      protocolVersion: asked || PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: `${cfg["branding.companyName"] ?? "Parts"} control centre`,
        version: "1.0.0",
      },
      instructions:
        `Read-only access to the live data of ${cfg["branding.companyName"] ?? "this group"}, `
        + `as ${user.name} (${user.roleLabel}). Call whoami first, then list_routes to find a figure, `
        + "then read_data to read it. Never state a figure you have not read. "
        + "null means not recorded, never zero.",
    });
  }

  if (method === "ping") return ok(id, {});

  if (method === "tools/list") return ok(id, { tools: TOOLS });

  if (method === "tools/call") {
    const name = String(rpc.params?.name ?? "");
    const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
    void noteKeyUse(ctx, found.keyId, `MCP ${name}`);

    if (name === "whoami") {
      const cfg = await ctx.store.settings();
      return content(id, JSON.stringify({
        name: user.name,
        role: user.roleLabel,
        company: cfg["branding.companyName"] ?? null,
        today: ctx.todayIso(),
        currency: cfg["general.currency"] ?? "AED",
        canSee: {
          companies: user.scope.companies ?? "all",
          shops: user.scope.locations ?? "all",
          regions: user.scope.regions ?? "all",
          customers: user.scope.customers ?? "all",
        },
        costFigures: user.permissions.includes("cost.view")
          ? "visible"
          : "stripped from every answer — do not estimate them",
        permissions: user.permissions,
        access: found.scopes === "full" ? "read and write" : "read only",
      }, null, 2));
    }

    if (name === "list_routes") {
      const search = String(args.search ?? "").toLowerCase();
      const all = (await allRoutes())
        .filter((r) => r.route.startsWith("GET "))
        .map((r) => ({ route: r.route.slice(4), what: NOTES[r.route.slice(4)] ?? "" }))
        .sort((a, b) => a.route.localeCompare(b.route));
      const hits = search ? all.filter((r) => `${r.route} ${r.what}`.toLowerCase().includes(search)) : all;
      return content(id, JSON.stringify({ total: hits.length, routes: hits }, null, 2));
    }

    if (name === "read_data") {
      const params: Record<string, string> = {};
      const raw = args.params;
      if (raw && typeof raw === "object") {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) params[k] = String(v);
      } else if (typeof raw === "string" && raw.trim()) {
        try {
          for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) params[k] = String(v);
        } catch { /* no params rather than a wrong guess at them */ }
      }
      const out = await readOne(user, String(args.route ?? ""), params);
      const failed = Boolean((out as { error?: string })?.error);
      let text = JSON.stringify(out, null, 2);
      if (text.length > MAX_RESULT_CHARS) {
        text = `${text.slice(0, MAX_RESULT_CHARS)}\n… trimmed. Read it again with a smaller limit=.`;
      }
      return content(id, text, failed);
    }

    return content(id, `No tool called "${name}".`, true);
  }

  return err(id, -32601, `This server does not handle "${method}".`);
}

/** A GET here is somebody opening the URL in a browser. Say what it is. */
export async function GET() {
  return NextResponse.json({
    name: "Model Context Protocol endpoint",
    transport: "streamable-http",
    protocolVersion: PROTOCOL,
    how: "POST JSON-RPC 2.0 with an Authorization: Bearer <key> header. Make a key under Settings, AI agent access.",
    tools: TOOLS.map((t) => t.name),
  }, { status: 200 });
}
