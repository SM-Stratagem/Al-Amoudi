/**
 * The scheduled jobs' door. Vercel's cron calls GET /api/cron/daily once a
 * day (vercel.json; a Hobby plan allows daily schedules only) with
 * `Authorization: Bearer $CRON_SECRET`, which Vercel adds itself when the
 * variable is set. Anything else is refused, and with no secret set the
 * door stays shut: an open URL that deletes sessions is not a scheduler.
 *
 *   /api/cron/daily          every daily job (server/jobs.ts RUNNABLE_JOBS)
 *   /api/cron/<job key>      one of them, e.g. /api/cron/people.visas
 */
import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getCtx } from "@/server/ctx";
import { isDbUnavailable } from "@/server/db";
import { RUNNABLE_JOBS, runDaily, runJob } from "@/server/jobs";
import { logError, requestIdFrom } from "@/server/errorlog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorised(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

async function run(req: NextRequest, job: string) {
  const headers = { "cache-control": "no-store" };
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Scheduled jobs are not set up: CRON_SECRET is missing." }, { status: 503, headers });
  }
  if (!authorised(req)) return NextResponse.json({ error: "Not allowed." }, { status: 401, headers });
  if (job !== "daily" && !RUNNABLE_JOBS.includes(job)) {
    return NextResponse.json({ error: "No such job." }, { status: 404, headers });
  }
  try {
    const ctx = await getCtx();
    const runs = job === "daily" ? await runDaily(ctx, "cron") : [await runJob(ctx, job, "cron")];
    const failed = runs.filter((r) => r.outcome === "failed").length;
    return NextResponse.json({ ok: failed === 0, runs }, { status: failed ? 500 : 200, headers });
  } catch (e) {
    const unavailable = isDbUnavailable(e);
    await logError({
      route: `cron ${job}`, message: e instanceof Error ? e.message : String(e), source: "cron",
      status: unavailable ? 503 : 500, requestId: requestIdFrom(req.headers),
      stack: e instanceof Error ? e.stack ?? null : null,
    });
    return NextResponse.json(
      { error: unavailable ? "The database is not answering." : "The job could not start." },
      { status: unavailable ? 503 : 500, headers },
    );
  }
}

type Params = { params: Promise<{ job: string }> };
export async function GET(req: NextRequest, { params }: Params) { return run(req, (await params).job); }
export async function POST(req: NextRequest, { params }: Params) { return run(req, (await params).job); }
