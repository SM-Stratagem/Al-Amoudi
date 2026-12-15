/**
 * For an uptime monitor: no sign-in, and nothing in the answer that is worth
 * reading to anyone else. Whether the app is up, whether the database
 * answered, and how long it took. No counts, no names, no versions.
 *
 * 200 when the database answers, 503 when it does not, so a monitor that
 * only reads the status code still gets it right.
 */
import { NextResponse } from "next/server";
import { getCtx } from "@/server/ctx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PING_LIMIT_MS = 4_000;

export async function GET() {
  const started = performance.now();
  let up = false;
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      (async () => { const ctx = await getCtx(); await ctx.store.one("SELECT 1 AS one"); })(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), PING_LIMIT_MS); }),
    ]).finally(() => clearTimeout(timer));
    up = true;
  } catch { up = false; }
  const latencyMs = Math.round(performance.now() - started);
  return NextResponse.json(
    /* No latency for a database that did not answer: unknown is null. */
    { ok: up, db: up ? "up" : "down", latencyMs: up ? latencyMs : null },
    { status: up ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
