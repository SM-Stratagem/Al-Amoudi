/**
 * §10 — every write route has a named action. Each row records who, their
 * role (including "<role> via <app>"), what changed and the target.
 */
import { createHash } from "node:crypto";
import { HttpError, type Ctx, type Req } from "./types.ts";
import { clientIp } from "./people.ts";

/* The caller's address, from the headers the host's edge sets: one rule for
   sign-in throttling, the audit log and Wi-Fi check-in (server/people.ts).
   A copy here used to trust x-vercel-forwarded-for on any host, so on
   Railway a client could name any address it liked and dodge the throttle. */
export { clientIp } from "./people.ts";

/* Fields that carry a credential shown once: an API or ingest key, a
   two-step secret (and the otpauth URI that embeds it), recovery codes, a
   set-password link. The stored answer is plain text for a day, so they are
   blanked there; a replayed request gets everything else. */
const SECRET_FIELDS = ["token", "secret", "uri", "recoveryCodes", "setupPath"];
export function withoutSecrets(out: unknown): unknown {
  if (!out || typeof out !== "object" || Array.isArray(out)) return out;
  const copy: Record<string, unknown> = { ...(out as Record<string, unknown>) };
  for (const k of SECRET_FIELDS) if (k in copy && copy[k] != null) copy[k] = null;
  return copy;
}

export interface AuditEntry {
  action: string;
  target?: string | null;
  detail?: unknown;
  outcome?: "ok" | "refused" | "failed";
}

export async function audit(ctx: Ctx, req: Req, entry: AuditEntry): Promise<void> {
  const role = req.user.via ? `${req.user.role} via ${req.user.via}` : req.user.role;
  /* Which company this was done to. The switcher sends it on every request;
     where it is absent the person was working across the whole group. */
  const company = (req.query?.company ?? "").trim() || null;
  const ip = clientIp(req.headers ?? {});
  await ctx.store.run(
    `INSERT INTO audit (at, user_id, user_name, role, via, company_code, action, target, detail, outcome, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Date.now(),
      req.user.id,
      req.user.name,
      role,
      req.user.via,
      company,
      entry.action,
      entry.target ?? null,
      entry.detail === undefined ? null : JSON.stringify(entry.detail),
      entry.outcome ?? "ok",
      ip,
    ],
  );
}

/** Sign-ins, lockouts and two-step events, which have no Req yet. */
export async function auditAnon(
  ctx: Ctx,
  action: string,
  target: string | null,
  outcome: "ok" | "refused" | "failed",
  detail?: unknown,
): Promise<void> {
  await ctx.store.run(
    `INSERT INTO audit (at, user_id, user_name, role, via, company_code, action, target, detail, outcome, ip)
     VALUES (?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
    [Date.now(), action, target, detail === undefined ? null : JSON.stringify(detail), outcome],
  );
}

/**
 * §2 write rules — a retried tap cannot double-create.
 *
 * The key the browser sends is one per ACTION (one form submit, one button
 * press), reused if that action is retried. Here it is:
 *
 *   - scoped: stored as a hash of user, route and key, so one person's key
 *     can never hand back another person's answer, or another route's;
 *   - reserved before the write runs: the INSERT of a 'pending' row is what
 *     decides who goes first. Two identical requests arriving together used
 *     to both run, because both looked, found nothing, and wrote;
 *   - released if the write fails, so the same action can be tried again
 *     once the input is fixed or the database is back;
 *   - pruned by the daily job (server/jobs.ts) after a day.
 */
export class InProgressError extends HttpError {
  constructor() {
    super("This is already being saved. Wait a moment before trying again.", 409);
  }
}

const WAIT_FOR_PENDING_MS = 4_000;
/* A reservation older than this belongs to a request that died half way
   (the function was killed). It no longer blocks a retry. */
const STALE_PENDING_MS = 120_000;

export function idempotencyRowKey(userId: number, route: string, key: string): string {
  return createHash("sha256").update(`${userId}|${route}|${key}`).digest("hex");
}

export async function withIdempotency<T>(
  ctx: Ctx,
  key: string | null,
  route: string,
  run: () => Promise<T>,
  userId = 0,
): Promise<T> {
  if (!key) return run();
  if (key.length > 200) throw new HttpError("That request carried a key we cannot use. Reload and try again.", 400);
  const rowKey = idempotencyRowKey(userId, route, key);

  const reserve = async () => (await ctx.store.run(
    `INSERT INTO idempotency (key, route, at, response, state, user_id) VALUES (?, ?, ?, NULL, 'pending', ?)
     ON CONFLICT (key) DO NOTHING`,
    [rowKey, route, Date.now(), userId],
  )).changes > 0;

  let mine = await reserve();
  if (!mine) {
    const deadline = Date.now() + WAIT_FOR_PENDING_MS;
    for (;;) {
      const row = await ctx.store.one<{ response: string | null; state: string | null; at: number }>(
        "SELECT response, state, at FROM idempotency WHERE key = ?", [rowKey]);
      if (!row) { mine = await reserve(); if (mine) break; continue; }
      if (row.state !== "pending") return (row.response ? JSON.parse(row.response) : null) as T;
      if (Date.now() - Number(row.at) > STALE_PENDING_MS) {
        /* Take over a reservation whose request died; the conditional
           UPDATE means only one retry can win it. */
        const took = await ctx.store.run(
          "UPDATE idempotency SET at = ? WHERE key = ? AND state = 'pending' AND at = ?",
          [Date.now(), rowKey, row.at]);
        if (took.changes > 0) { mine = true; break; }
      }
      if (Date.now() > deadline) throw new InProgressError();
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  let out: T;
  try {
    out = await run();
  } catch (e) {
    await ctx.store.run("DELETE FROM idempotency WHERE key = ? AND state = 'pending'", [rowKey]).catch(() => {});
    throw e;
  }
  /* The write has committed. Failing to record the answer must not turn it
     into an error: the person would retry and, with the reservation gone,
     do it twice. Keep the reservation, log, and hand back the answer. */
  await ctx.store.run(
    "UPDATE idempotency SET response = ?, state = 'done' WHERE key = ?",
    [JSON.stringify(withoutSecrets(out ?? null)), rowKey],
  ).catch(async (e) => {
    const { logError } = await import("./errorlog.ts");
    await logError({ route, message: `idempotency record failed: ${e instanceof Error ? e.message : e}`, userId });
  });
  return out;
}
