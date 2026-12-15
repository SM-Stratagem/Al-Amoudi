/**
 * One place that records a failure, for the data route, the page renders
 * (instrumentation.ts) and the scheduled jobs.
 *
 * Two copies, on purpose. A structured line on stderr always, production
 * included: when the database is the thing that is failing, the row below
 * cannot be written, and the platform's log is the only record left. And a
 * row in `errors`, best effort, so the console can show it without anyone
 * opening the host's dashboard. The stack goes to both and never to the
 * browser.
 */
import { randomUUID } from "node:crypto";
import type { Querier } from "./db.ts";

export interface ErrorReport {
  route: string;
  message: string;
  status?: number;
  userId?: number | null;
  requestId?: string | null;
  stack?: string | null;
  digest?: string | null;
  source?: "api" | "render" | "job" | "cron";
}

const STACK_LIMIT = 4_000;
const MESSAGE_LIMIT = 1_000;

/** The platform's own request id when there is one, so a row here and a line
 *  in Vercel's log can be matched; a fresh one otherwise. Short enough for a
 *  person to read out over the phone. */
export function requestIdFrom(headers: { get(name: string): string | null } | Record<string, string | undefined>): string {
  const read = (k: string) => typeof (headers as { get?: unknown }).get === "function"
    ? (headers as { get(name: string): string | null }).get(k)
    : (headers as Record<string, string | undefined>)[k] ?? null;
  const fromHost = read("x-vercel-id") ?? read("x-request-id");
  if (fromHost && /^[\w:.-]{4,120}$/.test(fromHost)) return fromHost.split("::").pop()!.slice(0, 40);
  return randomUUID().replace(/-/g, "").slice(0, 12);
}

/** Write the line, then try the row. Never throws, never waits more than a
 *  few seconds: logging must not be the thing that makes a request hang. */
export async function logError(r: ErrorReport, store?: Querier | null): Promise<void> {
  const row = {
    route: r.route.slice(0, 200),
    message: (r.message || "unknown").slice(0, MESSAGE_LIMIT),
    status: r.status ?? 500,
    userId: r.userId ?? null,
    requestId: r.requestId ?? null,
    digest: r.digest ?? null,
    source: r.source ?? "api",
    stack: r.stack ? r.stack.slice(0, STACK_LIMIT) : null,
  };
  try {
    console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), ...row }));
  } catch { /* a console that cannot write is not worth failing over */ }

  try {
    const target = store ?? (await (await import("./ctx.ts")).getCtx()).store;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      target.run(
        `INSERT INTO errors (at, route, message, status, user_id, request_id, stack, digest, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [Date.now(), row.route, row.message, row.status, row.userId, row.requestId, row.stack, row.digest, row.source],
      ),
      new Promise((resolve) => { timer = setTimeout(resolve, 3_000); }),
    ]).finally(() => clearTimeout(timer));
  } catch { /* the database may be the very thing that is down */ }
}
