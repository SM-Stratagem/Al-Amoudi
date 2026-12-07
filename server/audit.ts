/**
 * §10 — every write route has a named action. Each row records who, their
 * role (including "<role> via <app>"), what changed and the target.
 */
import type { Ctx, Req } from "./types.ts";

export interface AuditEntry {
  action: string;
  target?: string | null;
  detail?: unknown;
  outcome?: "ok" | "refused" | "failed";
}

export async function audit(ctx: Ctx, req: Req, entry: AuditEntry): Promise<void> {
  const role = req.user.via ? `${req.user.role} via ${req.user.via}` : req.user.role;
  await ctx.store.run(
    `INSERT INTO audit (at, user_id, user_name, role, via, action, target, detail, outcome)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Date.now(),
      req.user.id,
      req.user.name,
      role,
      req.user.via,
      entry.action,
      entry.target ?? null,
      entry.detail === undefined ? null : JSON.stringify(entry.detail),
      entry.outcome ?? "ok",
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
    `INSERT INTO audit (at, user_id, user_name, role, via, action, target, detail, outcome)
     VALUES (?, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
    [Date.now(), action, target, detail === undefined ? null : JSON.stringify(detail), outcome],
  );
}

/** §2 write rules — a retried tap cannot double-create. */
export async function withIdempotency<T>(
  ctx: Ctx,
  key: string | null,
  route: string,
  run: () => Promise<T>,
): Promise<T> {
  if (!key) return run();
  const existing = await ctx.store.one<{ response: string | null }>(
    "SELECT response FROM idempotency WHERE key = ?",
    [key],
  );
  if (existing) {
    return (existing.response ? JSON.parse(existing.response) : null) as T;
  }
  const out = await run();
  await ctx.store.run(
    `INSERT INTO idempotency (key, route, at, response) VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO NOTHING`,
    [key, route, Date.now(), JSON.stringify(out ?? null)],
  );
  return out;
}
