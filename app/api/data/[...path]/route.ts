/**
 * §2 — the ONE gateway route. Pages never call fetch directly and never
 * import from server/; they go through lib/sx/api.ts, which comes here.
 */
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { handle } from "@/server/gateway";
import { getCtx } from "@/server/ctx";
import { ANONYMOUS, sessionFromToken, userToSession } from "@/server/session";
import type { SessionUser } from "@/server/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 20 * 1024 * 1024;
export const SESSION_COOKIE = "pf_session";

async function currentUser(req: NextRequest): Promise<SessionUser> {
  const ctx = await getCtx();
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value ?? null;
  const fromToken = await sessionFromToken(ctx, token);
  if (fromToken) return fromToken;

  /* Demo mode only: a signed-out visitor may look around as the demo viewer,
     never as an admin, and the banner says the data is made up. */
  if (process.env.PF_DEMO_OPEN === "1") {
    const row = await ctx.store.one<{
      id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number;
    }>("SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?",
      ["viewer@demo.partscontrol.app"]);
    if (row) return userToSession(ctx, row);
  }
  void req;
  return ANONYMOUS;
}

async function run(req: NextRequest, path: string[]) {
  const url = new URL(req.url);
  let body: unknown;

  if (req.method !== "GET" && req.method !== "HEAD") {
    const length = Number(req.headers.get("content-length") ?? 0);
    if (length > MAX_BODY) {
      return NextResponse.json({ error: "That file is too big. The limit is 20 MB." }, { status: 413 });
    }
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("application/json")) {
      try { body = await req.json(); }
      catch { return NextResponse.json({ error: "We could not read what was sent." }, { status: 400 }); }
    } else if (type.includes("application/octet-stream")) {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > MAX_BODY) {
        return NextResponse.json({ error: "That file is too big. The limit is 20 MB." }, { status: 413 });
      }
      body = { filename: decodeURIComponent(req.headers.get("x-filename") ?? "upload"), bytes: buf.byteLength };
    }
  }

  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });

  const out = await handle({
    method: req.method,
    path: path.join("/"),
    query: Object.fromEntries(url.searchParams),
    body,
    user: await currentUser(req),
    headers,
  });

  /* a download comes back as { raw, headers } */
  const asRaw = out.body as { raw?: string; headers?: Record<string, string> } | null;
  if (asRaw && typeof asRaw === "object" && typeof asRaw.raw === "string") {
    return new NextResponse(asRaw.raw, { status: out.status, headers: { ...out.headers, ...asRaw.headers } });
  }

  const res = NextResponse.json(out.body, { status: out.status });
  for (const [k, v] of Object.entries(out.headers)) res.headers.set(k, v);
  res.headers.set("cache-control", "no-store");

  /* sign-in hands back a token; the browser never sees it in JSON */
  const token = (out.body as { token?: string } | null)?.token;
  if (token && out.status === 200) {
    const hours = 12;
    res.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
      path: "/", maxAge: hours * 3600,
    });
    const scrubbed = { ...(out.body as Record<string, unknown>) };
    delete scrubbed.token;
    const clean = NextResponse.json(scrubbed, { status: 200 });
    clean.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
      path: "/", maxAge: hours * 3600,
    });
    return clean;
  }
  if (path.join("/") === "auth/sign-out") res.cookies.delete(SESSION_COOKIE);
  return res;
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
export async function POST(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
export async function PUT(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
export async function PATCH(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
export async function DELETE(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
