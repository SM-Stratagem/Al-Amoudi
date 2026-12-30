/** Training — a video for every part of the product (lib/domain/training.ts). */
import type { Ctx, ModuleDef } from "../types.ts";
import { PERMISSIONS } from "../../lib/sx/constants.ts";
import { TRAINING_TOPICS, safeVideoUrl, topicsFor } from "../../lib/domain/training.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "training",
    routes: {
      /* Anyone signed in: every role holds at least one permission. */
      "GET training/videos": async (req) => {
        u.needAny(req, [...PERMISSIONS]);
        const links = new Map((await store.query<{ key: string; url: string }>("SELECT key, url FROM training_videos"))
          .map((r) => [r.key, r.url]));
        const rows = topicsFor(new Set(req.user.permissions)).map((t) => ({ ...t, url: links.get(t.key) ?? null }));
        return { rows, ready: rows.filter((r) => r.url).length, canEdit: u.can(req, "settings.manage") };
      },

      "PUT training/video": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { key?: unknown; url?: unknown };
        const key = String(b.key ?? "");
        if (!TRAINING_TOPICS.some((t) => t.key === key)) bad("We cannot find that training topic.", 404);
        const raw = String(b.url ?? "").trim();
        if (!raw) {
          await store.run("DELETE FROM training_videos WHERE key = ?", [key]);
          return { message: "Video link removed" };
        }
        const url = safeVideoUrl(raw);
        if (!url) bad("Paste the video's full link, starting with https://");
        await store.run(
          `INSERT INTO training_videos (key, url, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET url = excluded.url, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
          [key, url, Date.now(), req.user.id]);
        return { message: "Video link saved" };
      },
    },
  };
};
