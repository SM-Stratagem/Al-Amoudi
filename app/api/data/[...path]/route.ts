/**
 * §2 — the ONE gateway route. Pages never call fetch directly and never
 * import from server/; they go through lib/sx/api.ts, which comes here.
 */
import { NextResponse, type NextRequest } from "next/server";
import { handle } from "@/server/gateway";
import { ANONYMOUS, noteKeyUse, sessionFromApiKey } from "@/server/session";
import { getCtx } from "@/server/ctx";
import { currentSession, SESSION_COOKIE } from "@/lib/sx/auth";
import type { SessionUser } from "@/server/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/* Reading a 16,000-row ledger and writing 50,000 movements takes a while on
   a serverless database; the default limit cut it off half way. */
export const maxDuration = 60;

const MAX_BODY = 20 * 1024 * 1024;
export { SESSION_COOKIE };

/* The same question the pages ask, answered the same way: lib/sx/auth.ts —
   plus the one the browser never asks, which is "did an agent bring a key?".
   A key resolves to the person who made it and nobody else. */
async function currentUser(req: NextRequest): Promise<{ user: SessionUser; keyId: number | null; scopes: string }> {
  const auth = req.headers.get("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    const ctx = await getCtx();
    const found = await sessionFromApiKey(ctx, auth.slice(7).trim());
    if (found) return { user: found.user, keyId: found.keyId, scopes: found.scopes };
    return { user: ANONYMOUS, keyId: null, scopes: "read" };
  }
  return { user: (await currentSession()) ?? ANONYMOUS, keyId: null, scopes: "full" };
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
      /* The page gzips a file before sending it when the browser can, which
         keeps a 3 MB Excel 5 ledger far under the host's request limit. */
      let data = new Uint8Array(buf);
      if (req.headers.get("x-content-gzip") === "1") {
        try {
          const { gunzipSync } = await import("node:zlib");
          data = new Uint8Array(gunzipSync(data, { maxOutputLength: MAX_BODY * 4 }));
        } catch {
          return NextResponse.json({ error: "The file arrived damaged. Try sending it again." }, { status: 400 });
        }
      }
      body = { filename: decodeURIComponent(req.headers.get("x-filename") ?? "upload"), bytes: data.byteLength, data };
    }
  }

  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  /* The key itself never travels further than this function. */
  delete headers.authorization;
  delete headers.cookie;

  const who = await currentUser(req);

  /* A read-only key is read-only here, before any handler sees it. A key
     that could write would be a password someone pasted into a config file. */
  /* An ingest key (the Wisdom reader's) reaches the ingest routes and
     nothing else, whatever the method. */
  if (who.scopes === "ingest" && !path.join("/").startsWith("ingest/")) {
    return NextResponse.json({ error: "This key may only send Wisdom batches to ingest/batch." }, { status: 403 });
  }
  if (who.keyId !== null && who.scopes !== "full" && who.scopes !== "ingest" && req.method !== "GET") {
    return NextResponse.json(
      { error: "This key may only read. Make a full-access key if an agent has to change something." },
      { status: 403 },
    );
  }
  if (who.keyId !== null) void noteKeyUse(await getCtx(), who.keyId, `${req.method} ${path.join("/")}`);

  const out = await handle({
    method: req.method,
    path: path.join("/"),
    query: Object.fromEntries(url.searchParams),
    body,
    user: who.user,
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

  /* Sign-in hands back a token; the browser never sees it in JSON.
     The path is checked, not just the shape: any route that happens to
     return a field called `token` would otherwise have it swallowed and
     written into the session cookie. Making an API key does exactly that,
     and the result was a key the owner could never read and a session
     cookie holding it. One route grants a session, so name that route. */
  const token = path.join("/") === "auth/sign-in"
    ? (out.body as { token?: string } | null)?.token
    : undefined;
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
