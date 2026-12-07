/**
 * §16.2 — the proof that the engine split is real rather than aspirational.
 * A plain node:http server mounting the SAME modules on /api/sx/*, with
 * Next.js absent. If this stops booting, the boundary has rotted.
 *
 *   node --experimental-strip-types server/standalone.ts
 */
import { createServer } from "node:http";
import { handle } from "./gateway.ts";
import { getCtx } from "./ctx.ts";
import { ANONYMOUS, sessionFromToken, userToSession } from "./session.ts";
import type { SessionUser } from "./types.ts";

const PORT = Number(process.env.PF_PORT ?? 7801);
const MAX_BODY = 20 * 1024 * 1024;

async function userFor(headers: Record<string, string>): Promise<SessionUser> {
  const ctx = await getCtx();
  const token = headers["x-pf-session"] ?? null;
  const fromToken = await sessionFromToken(ctx, token);
  if (fromToken) return fromToken;

  /* a development convenience: PF_AS=owner@... runs as that person */
  const as = headers["x-pf-as"] ?? process.env.PF_AS;
  if (as) {
    const row = await ctx.store.one<{
      id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number;
    }>("SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [as]);
    if (row) return userToSession(ctx, row);
  }
  return ANONYMOUS;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const send = (status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
    res.end(text);
  };

  if (url.pathname === "/healthz") return send(200, { ok: true });
  if (!url.pathname.startsWith("/api/sx/")) return send(404, { error: "We could not find that." });

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = String(v ?? "");

  let body: unknown;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) return send(413, { error: "That is too big. The limit is 20 MB." });
      chunks.push(c as Buffer);
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    if (raw) { try { body = JSON.parse(raw); } catch { return send(400, { error: "We could not read what was sent." }); } }
  }

  const out = await handle({
    method: req.method ?? "GET",
    path: url.pathname.slice("/api/sx/".length),
    query: Object.fromEntries(url.searchParams),
    body,
    user: await userFor(headers),
    headers,
  });
  for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
  send(out.status, out.body);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`engine listening on http://127.0.0.1:${PORT}/api/sx/  (health: /healthz)`);
});
