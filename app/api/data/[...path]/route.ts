/**
 * §2 — the ONE gateway route. Pages never call fetch directly and never
 * import from server/; they go through lib/sx/api.ts, which comes here.
 */
import { after, NextResponse, type NextRequest } from "next/server";
import { DB_DOWN_MESSAGE, handle } from "@/server/gateway";
import { isDbUnavailable } from "@/server/db";
import { logError, requestIdFrom } from "@/server/errorlog";
import { ANONYMOUS, keyRateLimited, noteKeyUse, sessionFromApiKey } from "@/server/session";
import { getCtx } from "@/server/ctx";
import { pushPending } from "@/server/messaging";
import { currentSession, SESSION_COOKIE } from "@/lib/sx/auth";
import type { SessionUser } from "@/server/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/* Reading a 16,000-row ledger and writing 50,000 movements takes a while on
   a serverless database; the default limit cut it off half way. */
export const maxDuration = 60;

const MAX_BODY = 20 * 1024 * 1024;
/* SESSION_COOKIE lives in lib/sx/auth.ts. A route file may export only its
   handlers and segment config: Next's generated route types reject the rest. */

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

/* Things a key may never do, even a full one: make more keys, change who
   can do what, change settings, or act on the account that made it. A key
   pasted into an agent's config is a password in a text file; it must not
   be a way to mint more of itself or to widen its own reach. That includes
   minting an ingest key and making a sign-in with a password of its choosing,
   both of which outlive the key that made them. */
const KEY_FORBIDDEN = /^(keys\/|rbac\/|account\/|auth\/|settings|platform\/|maintenance\/|lifecycle\/|messaging\/|ingest\/key|people\/login)/;

/**
 * Cross-site request forgery. SameSite=Lax stops most of it, but this site
 * shares its registrable domain with other sm-stratagem.si apps, and to the
 * browser those are the same site. So a write must come from this origin:
 *
 *   - an Origin header naming another host is refused;
 *   - Sec-Fetch-Site saying cross-site is refused;
 *   - a write carrying the session cookie and NO Origin is refused too
 *     (every browser sends Origin on a fetch that writes). Without the
 *     cookie the request is anonymous and can only reach sign-in and the
 *     other open routes, and an agent's key is not a cookie the browser
 *     sends on its own, so those may come without one.
 */
function crossSite(req: NextRequest): boolean {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return false;
  if (req.headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
  if (origin) {
    try { return new URL(origin).host !== host; } catch { return true; }
  }
  const hasKey = (req.headers.get("authorization") ?? "").toLowerCase().startsWith("bearer ");
  const hasCookie = Boolean(req.cookies.get(SESSION_COOKIE)?.value);
  return hasCookie && !hasKey;
}

function json(body: unknown, status: number, requestId: string, extra?: Record<string, string>) {
  const res = NextResponse.json(body, { status });
  res.headers.set("cache-control", "no-store");
  res.headers.set("x-request-id", requestId);
  for (const [k, v] of Object.entries(extra ?? {})) res.headers.set(k, v);
  return res;
}

async function run(req: NextRequest, path: string[]) {
  const requestId = requestIdFrom(req.headers);
  try {
    return await serve(req, path, requestId);
  } catch (e) {
    /* Anything that got past the gateway's own handling: the session
       lookup, the cold start, reading the body. A database that is down
       answers 503 in JSON with a time to come back, never Next's HTML 500. */
    const unavailable = isDbUnavailable(e);
    await logError({
      route: `${req.method} ${path.join("/")}`,
      message: e instanceof Error ? e.message : String(e),
      status: unavailable ? 503 : 500, requestId,
      stack: e instanceof Error ? e.stack ?? null : null,
    });
    if (unavailable) {
      return json({ error: DB_DOWN_MESSAGE, code: "db_unavailable" }, 503, requestId, { "retry-after": "30" });
    }
    return json({
      error: `Something went wrong at our end. Try again. If it keeps happening, quote reference ${requestId}.`,
      requestId,
    }, 500, requestId);
  }
}

async function serve(req: NextRequest, path: string[], requestId: string) {
  const url = new URL(req.url);
  let body: unknown;

  if (crossSite(req)) {
    return json({ error: "This request did not come from this site, so it was refused." }, 403, requestId);
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    const length = Number(req.headers.get("content-length") ?? 0);
    if (length > MAX_BODY) {
      return json({ error: "That file is too big. The limit is 20 MB." }, 413, requestId);
    }
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("application/json")) {
      try { body = await req.json(); }
      catch { return json({ error: "We could not read what was sent." }, 400, requestId); }
    } else if (type.includes("application/octet-stream")) {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > MAX_BODY) {
        return json({ error: "That file is too big. The limit is 20 MB." }, 413, requestId);
      }
      /* The page gzips a file before sending it when the browser can, which
         keeps a 3 MB Excel 5 ledger far under the host's request limit. */
      let data = new Uint8Array(buf);
      if (req.headers.get("x-content-gzip") === "1") {
        try {
          const { gunzipSync } = await import("node:zlib");
          data = new Uint8Array(gunzipSync(data, { maxOutputLength: MAX_BODY * 4 }));
        } catch {
          return json({ error: "The file arrived damaged. Try sending it again." }, 400, requestId);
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
  /* x-pf-session is how account/* knows WHICH session is this one: sign-out
     ends it, a password change keeps it, the device list marks it. It comes
     from the cookie here and from nowhere else; a value the browser sent
     itself is thrown away first, or anyone could sign out someone else's
     device by naming it. */
  delete headers["x-pf-session"];
  headers["x-request-id"] = requestId;
  const cookieToken = req.cookies.get(SESSION_COOKIE)?.value;

  const who = await currentUser(req);
  if (who.keyId === null && cookieToken && who.user.id !== 0) headers["x-pf-session"] = cookieToken;
  if (who.keyId !== null) {
    const wait = keyRateLimited(who.keyId);
    if (wait > 0) return json({ error: `This key has made too many requests. Wait ${wait} seconds.` }, 429, requestId, { "retry-after": String(wait) });
  }

  /* A read-only key is read-only here, before any handler sees it. A key
     that could write would be a password someone pasted into a config file. */
  const route = path.join("/");
  /* An ingest key (the Wisdom reader's) reaches the ingest routes and
     nothing else, whatever the method. */
  if (who.scopes === "ingest" && !route.startsWith("ingest/")) {
    return json({ error: "This key may only send Wisdom batches to ingest/batch." }, 403, requestId);
  }
  if (who.keyId !== null && who.scopes !== "full" && who.scopes !== "ingest" && req.method !== "GET") {
    return json(
      { error: "This key may only read. Make a full-access key if an agent has to change something." },
      403, requestId,
    );
  }
  if (who.keyId !== null && req.method !== "GET" && KEY_FORBIDDEN.test(route)) {
    return json({ error: "A key cannot do this. Sign in as yourself to change access, keys or settings." }, 403, requestId);
  }
  if (who.keyId !== null) void noteKeyUse(await getCtx(), who.keyId, `${req.method} ${route}`);

  const out = await handle({
    method: req.method,
    path: route,
    query: Object.fromEntries(url.searchParams),
    body,
    user: who.user,
    headers,
  });

  /* A write may have written notifications (a task assigned, leave
     decided). Once the answer has gone, send them to the devices of the
     people concerned. after() keeps a serverless function alive for this
     (waitUntil on Vercel) and it is best effort: the daily job sweeps up
     anything from the last hour it missed. */
  if (req.method !== "GET" && out.status < 400) {
    after(async () => {
      try { await pushPending(await getCtx()); }
      catch (e) { console.error(`[push] ${e instanceof Error ? e.message : String(e)}`); }
    });
  }

  /* a download comes back as { raw, headers }: text, or bytes (a mail attachment) */
  const asRaw = out.body as { raw?: string | Uint8Array; headers?: Record<string, string> } | null;
  if (asRaw && typeof asRaw === "object" && (typeof asRaw.raw === "string" || asRaw.raw instanceof Uint8Array)) {
    return new NextResponse(asRaw.raw as BodyInit, { status: out.status, headers: { ...out.headers, ...asRaw.headers } });
  }

  const res = json(out.body, out.status, requestId, out.headers);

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
    /* The cookie lives as long as the session row does, from the same
       setting; a fixed 12 hours drifted from it either way. */
    const hours = Number(await (await getCtx()).store.setting("security.sessionHours", "12")) || 12;
    const scrubbed = { ...(out.body as Record<string, unknown>) };
    delete scrubbed.token;
    const clean = json(scrubbed, 200, requestId);
    clean.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
      path: "/", maxAge: Math.round(hours * 3600),
    });
    return clean;
  }
  if (route === "auth/sign-out") res.cookies.delete(SESSION_COOKIE);
  return res;
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
export async function POST(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
export async function PUT(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
export async function PATCH(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
export async function DELETE(req: NextRequest, { params }: Ctx) { return run(req, (await params).path); }
