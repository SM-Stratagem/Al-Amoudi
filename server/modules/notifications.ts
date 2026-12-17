/** §4 The notifications bell. */
import type { Ctx, ModuleDef } from "../types.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  return {
    action: "notifications",
    routes: {
      "GET notifications": async (req, _res, q) => {
        u.needAny(req, ["dashboard.view", "self.service"]);
        const { limit } = u.page({ ...q, limit: q.limit ?? "25" });
        const rows = await store.query<Record<string, unknown>>(
          "SELECT id, at, kind, title, body, link_kind, link_ref, read_at FROM notifications WHERE user_id = ? ORDER BY at DESC LIMIT ?",
          [req.user.id, limit]);
        const unread = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", [req.user.id]);
        return {
          rows: rows.map((r) => ({
            id: r.id, at: r.at, kind: r.kind, title: r.title, body: r.body,
            read: r.read_at !== null,
            link: r.link_kind ? u.link(String(r.link_kind), String(r.link_ref), String(r.title)) : null,
          })),
          unread: Number(unread?.n ?? 0),
          total: rows.length,
        };
      },

      "PUT notifications": async (req) => {
        u.needAny(req, ["dashboard.view", "self.service"]);
        const b = (req.body ?? {}) as { id?: number; all?: boolean };
        if (b.all) {
          const r = await store.run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL",
            [Date.now(), req.user.id]);
          return { ok: true, marked: r.changes, message: "All marked read." };
        }
        const id = u.int(b.id);
        if (!id) ctx.bad("Choose a notification first.");
        await store.run("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?", [Date.now(), id, req.user.id]);
        return { ok: true };
      },
    },
  };
};
