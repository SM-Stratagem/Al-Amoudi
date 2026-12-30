/**
 * Mail — each person's own mailbox (server/mailbox.ts does the receiving and
 * the sending). A person reads only their own mailbox; nobody else's, the
 * owner included. Team & access (users.manage) gives out the addresses.
 */
import type { Ctx, ModuleDef } from "../types.ts";
import { EMAIL_RE } from "../mailer.ts";
import { boxSetup, sendFromMailbox } from "../mailbox.ts";

const FOLDERS = ["inbox", "sent", "archive"] as const;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const myBox = (userId: number) => store.one<{ id: number; address: string }>(
    "SELECT id, address FROM mail_boxes WHERE user_id = ? AND active = 1", [userId]);

  /* Mail is the person's own, read by the person: not by an outside agent
     holding their key, which an email's text could then instruct. */
  const noAgents = (req: { user: { via: string | null } }) => {
    if (req.user.via) bad("Mail cannot be read or sent with an API key. Sign in to use it.", 403);
  };

  async function needBox(userId: number) {
    const box = await myBox(userId);
    if (!box) bad("You do not have a mailbox yet. Whoever manages Team & access can give you one.", 403);
    return box!;
  }

  async function mine(userId: number, id: number) {
    const box = await needBox(userId);
    const m = await store.one<Record<string, unknown>>("SELECT * FROM mail_messages WHERE id = ? AND mailbox_id = ?", [id, box.id]);
    if (!m) bad("We cannot find that email.", 404);
    return { ...m!, id: Number(m!.id) } as Record<string, unknown> & { id: number };
  }

  return {
    action: "mail",
    idem: ["POST mail/send"],
    routes: {
      "GET mail/box": async (req) => {
        u.need(req, "mail.use");
        noAgents(req);
        const box = await myBox(req.user.id);
        const unread = box ? await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM mail_messages WHERE mailbox_id = ? AND folder = 'inbox' AND read_at IS NULL", [box.id]) : null;
        return { address: box?.address ?? null, unread: Number(unread?.n ?? 0) };
      },

      "GET mail/list": async (req, _res, q) => {
        u.need(req, "mail.use");
        noAgents(req);
        const box = await needBox(req.user.id);
        const folder = (FOLDERS as readonly string[]).includes(String(q.folder)) ? String(q.folder) : "inbox";
        const { limit, offset } = u.page(q);
        const where = ["mailbox_id = ?", "folder = ?"];
        const params: Array<string | number> = [box.id, folder];
        const search = u.str(q.q);
        if (search) {
          where.push("(LOWER(subject) LIKE ? OR LOWER(from_addr) LIKE ? OR LOWER(COALESCE(from_name, '')) LIKE ? OR LOWER(to_addrs) LIKE ?)");
          const like = `%${search.toLowerCase()}%`;
          params.push(like, like, like, like);
        }
        const clause = where.join(" AND ");
        const rows = await store.query<Record<string, unknown>>(
          `SELECT m.id, m.direction, m.from_addr, m.from_name, m.to_addrs, m.subject, m.at, m.read_at,
                  (SELECT COUNT(*) FROM mail_attachments a WHERE a.message_id = m.id) AS files
             FROM mail_messages m WHERE ${clause} ORDER BY m.at DESC, m.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM mail_messages WHERE ${clause}`, params);
        return {
          address: box.address,
          rows: rows.map((r) => ({
            id: Number(r.id), direction: r.direction, fromAddr: r.from_addr, fromName: r.from_name,
            to: r.to_addrs, subject: r.subject, at: Number(r.at), unread: r.read_at == null, files: Number(r.files ?? 0),
          })),
          total: Number(total?.n ?? 0),
        };
      },

      "GET mail/one": async (req, _res, q) => {
        u.need(req, "mail.use");
        noAgents(req);
        const m = await mine(req.user.id, Number(q.id));
        if (m.read_at == null) await store.run("UPDATE mail_messages SET read_at = ? WHERE id = ?", [Date.now(), m.id]);
        const files = await store.query<{ id: number; filename: string; content_type: string | null; size: number; kept: number }>(
          "SELECT id, filename, content_type, size, CASE WHEN data IS NULL THEN 0 ELSE 1 END AS kept FROM mail_attachments WHERE message_id = ? ORDER BY id",
          [m.id]);
        return {
          id: Number(m.id), direction: m.direction, folder: m.folder,
          fromAddr: m.from_addr, fromName: m.from_name, to: m.to_addrs, cc: m.cc_addrs,
          subject: m.subject, text: m.body_text, html: m.body_html, at: Number(m.at),
          /* spf/dkim/dmarc as the receiving server saw them; a fail is worth a warning */
          suspicious: typeof m.auth === "string" && /dmarc=fail|spf=fail.*dkim=fail/.test(m.auth),
          files: files.map((f) => ({ id: Number(f.id), filename: f.filename, size: Number(f.size), kept: Number(f.kept) === 1 })),
        };
      },

      "GET mail/attachment": async (req, _res, q) => {
        u.need(req, "mail.use");
        noAgents(req);
        const box = await needBox(req.user.id);
        const f = await store.one<{ filename: string; data: string | null }>(
          `SELECT a.filename, a.data FROM mail_attachments a JOIN mail_messages m ON m.id = a.message_id
            WHERE a.id = ? AND m.mailbox_id = ?`, [Number(q.id), box.id]);
        if (!f) bad("We cannot find that attachment.", 404);
        if (!f!.data) bad("This attachment was too big to keep. Ask the sender to send it another way.", 410);
        const name = f!.filename.replace(/[\r\n"\\]/g, "_");
        /* Always a download, never shown on this site: a file from outside must not run as one of our pages. */
        return {
          raw: new Uint8Array(Buffer.from(f!.data!, "base64")),
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
            "x-content-type-options": "nosniff",
          },
        };
      },

      "POST mail/send": async (req) => {
        u.need(req, "mail.use");
        noAgents(req);
        const b = (req.body ?? {}) as { to?: unknown; cc?: unknown; subject?: unknown; text?: unknown; replyTo?: unknown };
        const split = (x: unknown) => String(x ?? "").split(/[,;\s]+/).filter(Boolean);
        const out = await sendFromMailbox(ctx, req.user.id, {
          to: split(b.to), cc: split(b.cc), subject: String(b.subject ?? ""), text: String(b.text ?? ""),
          replyTo: b.replyTo ? Number(b.replyTo) : null,
        });
        return { id: out.id, message: "Sent" };
      },

      "PUT mail": async (req) => {
        u.need(req, "mail.use");
        noAgents(req);
        const b = (req.body ?? {}) as { id?: unknown; action?: unknown };
        const m = await mine(req.user.id, Number(b.id));
        const action = String(b.action ?? "");
        if (action === "archive") await store.run("UPDATE mail_messages SET folder = 'archive' WHERE id = ?", [m.id]);
        else if (action === "restore") {
          await store.run("UPDATE mail_messages SET folder = ? WHERE id = ?", [m.direction === "out" ? "sent" : "inbox", m.id]);
        } else if (action === "unread") await store.run("UPDATE mail_messages SET read_at = NULL WHERE id = ?", [m.id]);
        else bad("Archive, restore or mark it unread.");
        return { message: action === "archive" ? "Archived" : action === "restore" ? "Moved back" : "Marked unread" };
      },

      /* ------------------------------------------- giving out addresses */

      "GET mail/boxes": async (req) => {
        u.need(req, "users.manage");
        const setup = await boxSetup(ctx);
        const rows = await store.query<{ user_id: number; address: string; active: number }>(
          "SELECT user_id, address, active FROM mail_boxes ORDER BY address");
        const stray = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM mail_messages WHERE mailbox_id IS NULL");
        return {
          domain: setup.domain || null, missing: setup.missing, unassigned: Number(stray?.n ?? 0),
          rows: rows.map((r) => ({ userId: Number(r.user_id), address: r.address, active: Number(r.active) === 1 })),
        };
      },

      "POST mail/boxes": async (req) => {
        u.need(req, "users.manage");
        noAgents(req);
        const b = (req.body ?? {}) as { userId?: unknown; address?: unknown };
        const userId = Number(b.userId);
        const who = await store.one<{ id: number }>("SELECT id FROM users WHERE id = ?", [userId]);
        if (!who) bad("We cannot find that person.", 404);
        const raw = String(b.address ?? "").trim().toLowerCase();
        if (!raw) {
          const off = await store.run("UPDATE mail_boxes SET active = 0 WHERE user_id = ?", [userId]);
          return { message: off.changes ? "Mailbox switched off. Their mail is kept." : "They have no mailbox." };
        }
        const { domain } = await boxSetup(ctx);
        if (!domain) bad("Set the mail domain in Settings → Email first.");
        const address = raw.includes("@") ? raw : `${raw}@${domain}`;
        if (!EMAIL_RE.test(address)) bad(`${address} does not look like an email address.`);
        if (!address.endsWith(`@${domain}`)) bad(`The address must end in @${domain}.`);
        const taken = await store.one<{ user_id: number }>("SELECT user_id FROM mail_boxes WHERE address = ?", [address]);
        if (taken && Number(taken.user_id) !== userId) bad(`${address} already belongs to someone else.`, 409);
        const has = await store.one("SELECT id FROM mail_boxes WHERE user_id = ?", [userId]);
        if (has) await store.run("UPDATE mail_boxes SET address = ?, active = 1 WHERE user_id = ?", [address, userId]);
        else await store.run("INSERT INTO mail_boxes (user_id, address, active, created_at) VALUES (?, ?, 1, ?)", [userId, address, Date.now()]);
        return { address, message: `Mailbox ${address} is ready` };
      },
    },
  };
};
