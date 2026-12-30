/**
 * Server errors outside the data route: a page that failed to render, a
 * server action that threw. The data route records its own (with the person
 * and the request id), so this covers the rest, and the console's error list
 * shows both.
 *
 * Best effort and bounded: errorlog.logError writes a stderr line first and
 * gives the database row three seconds. A failure here never becomes a
 * second failure for the person who hit the first one.
 */
import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  /* The database driver and node:crypto only exist in the Node runtime. The
     import sits inside this test, as the docs require, so the edge bundle
     drops it at build time. */
  if (process.env.NEXT_RUNTIME === "nodejs") try {
    const digest = typeof err === "object" && err !== null && "digest" in err ? String((err as { digest: unknown }).digest) : null;
    /* redirect() and notFound() travel as errors; they are not failures. */
    if (digest && /^NEXT_(REDIRECT|NOT_FOUND|HTTP_ERROR_FALLBACK)/.test(digest)) return;
    /* Next refused the request itself: its Next-Router-State-Tree header was
       broken, doubled or oversized. Our own pages always send a valid one;
       scanners probing for Next.js flaws (on /api, /app, /settings) do not.
       That is the caller's mistake, not a failure of ours. */
    if (err instanceof Error && /^(The router state header was|Multiple router state headers were sent)/.test(err.message)) return;
    const { logError, requestIdFrom } = await import("./server/errorlog.ts");
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]),
    ) as Record<string, string | undefined>;
    await logError({
      route: `${context.routeType} ${request.path.split("?")[0]}`,
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack ?? null : null,
      status: 500,
      digest,
      requestId: requestIdFrom(headers),
      source: "render",
    });
  } catch { /* logging must never throw */ }
};

/** Starts the background jobs once per server process. See server/jobs.ts.
 *
 *  It must never throw. Next keeps a failed register() and replays the
 *  failure on every request, so a database that was down at boot used to
 *  leave the whole site answering 500 after the database came back, until
 *  someone restarted it. Now the jobs wait for the database instead. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.PF_JOBS === "off") return;
  const { getCtx } = await import("./server/ctx.ts");
  const { startJobs } = await import("./server/jobs.ts");
  const start = async (wait: number): Promise<void> => {
    try {
      startJobs(await getCtx());
    } catch (e) {
      console.error(`[jobs] not started, the database is not ready (${e instanceof Error ? e.message : e}); trying again in ${wait / 1000}s`);
      setTimeout(() => void start(Math.min(wait * 2, 60_000)), wait).unref();
    }
  };
  await start(5_000);
}

