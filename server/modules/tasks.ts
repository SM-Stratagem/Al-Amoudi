/** §6 Tasks — my tasks, assigned, team, recurring, and tasks from a list. */
import type { Ctx, ModuleDef } from "../types.ts";
import * as V from "../validate.ts";
import { legacyRecurringPeriod, recurringPeriod } from "../util.ts";

const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** A task can only go to somebody who can sign in and work it. */
  async function assignable(userId: number): Promise<void> {
    const who = await store.one<{ id: number }>("SELECT id FROM users WHERE id = ? AND active = 1", [userId]);
    if (!who) bad("We cannot find that person, or they can no longer sign in. Choose someone else.");
  }

  async function dueDays(priority: string) {
    const cfg = await store.settings();
    return Number(cfg[{ urgent: "tasks.dueUrgentDays", high: "tasks.dueHighDays", normal: "tasks.dueNormalDays", low: "tasks.dueLowDays" }[priority] ?? "tasks.dueNormalDays"] ?? 7);
  }

  return {
    action: "tasks",
    routes: {
      "GET tasks/list": async (req, _res, q) => {
        u.needAny(req, ["tasks.work", "tasks.assign", "tasks.viewall"]);
        const tab = u.str(q.tab) ?? "mine";
        const { limit, offset } = u.page(q);
        const today = ctx.todayIso();
        const where: string[] = [];
        const params: Array<string | number> = [];

        if (tab === "mine") { where.push("t.assignee = ?"); params.push(req.user.id); }
        else if (tab === "assigned") { where.push("t.created_by = ?"); params.push(req.user.id); }
        else if (tab === "team" || tab === "all") {
          if (!u.can(req, "tasks.viewall")) bad("You can only see your own tasks.", 403);
        }
        const status = u.str(q.status);
        if (status) { where.push("t.status = ?"); params.push(status); }
        const priority = u.str(q.priority);
        if (priority) { where.push("t.priority = ?"); params.push(priority); }
        if (q.overdue === "1") { where.push("t.due_on < ? AND t.status NOT IN ('done','cancelled')"); params.push(today); }
        const search = u.str(q.q);
        if (search) { where.push("LOWER(t.title) LIKE ?"); params.push(`%${search.toLowerCase()}%`); }
        const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

        const rows = await store.query<Record<string, unknown>>(
          `SELECT t.*, a.name AS assignee_name, c.name AS creator_name
             FROM tasks t LEFT JOIN users a ON a.id = t.assignee LEFT JOIN users c ON c.id = t.created_by
             ${clause} ORDER BY
               CASE t.status WHEN 'in_progress' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END,
               COALESCE(t.due_on, '9999-12-31'), t.id LIMIT ? OFFSET ?`, [...params, limit, offset],
        );
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM tasks t ${clause}`, params);

        const mineFilter = u.can(req, "tasks.viewall") ? "" : " AND assignee = ?";
        const mineParams = u.can(req, "tasks.viewall") ? [] : [req.user.id];
        const tiles = await store.one<{ todo: number; progress: number; overdue: number; today: number; week: number }>(
          `SELECT SUM(CASE WHEN status = 'todo' THEN 1 ELSE 0 END) AS todo,
                  SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS progress,
                  SUM(CASE WHEN due_on < ? AND status NOT IN ('done','cancelled') THEN 1 ELSE 0 END) AS overdue,
                  SUM(CASE WHEN due_on = ? AND status NOT IN ('done','cancelled') THEN 1 ELSE 0 END) AS today,
                  SUM(CASE WHEN status = 'done' AND completed_at > ? THEN 1 ELSE 0 END) AS week
             FROM tasks WHERE 1 = 1${mineFilter}`,
          [today, today, Date.now() - 7 * 86_400_000, ...mineParams],
        );

        return {
          rows: rows.map((r) => ({
            id: r.id, title: r.title, why: r.why, details: r.details,
            priority: r.priority, status: r.status, dueOn: r.due_on,
            assignee: r.assignee, assigneeName: r.assignee_name,
            createdBy: r.created_by, creatorName: r.creator_name,
            createdAt: r.created_at, completedAt: r.completed_at,
            sourceList: r.source_list,
            daysOverdue: r.due_on && String(r.due_on) < today && !["done", "cancelled"].includes(String(r.status))
              ? u.daysBetween(String(r.due_on), today) : null,
            link: r.link_kind ? u.link(String(r.link_kind), String(r.link_ref), String(r.link_label ?? r.link_ref)) : null,
          })),
          total: Number(total?.n ?? 0),
          tiles: {
            todo: Number(tiles?.todo ?? 0), inProgress: Number(tiles?.progress ?? 0),
            overdue: Number(tiles?.overdue ?? 0), dueToday: Number(tiles?.today ?? 0),
            doneThisWeek: Number(tiles?.week ?? 0),
          },
          asOf: today, source: "computed",
        };
      },

      "GET tasks/one": async (req, _res, q) => {
        u.needAny(req, ["tasks.work", "tasks.assign", "tasks.viewall"]);
        const id = u.int(q.id);
        if (!id) bad("Choose a task first.");
        const t = await store.one<Record<string, unknown>>(
          `SELECT t.*, a.name AS assignee_name, c.name AS creator_name
             FROM tasks t LEFT JOIN users a ON a.id = t.assignee LEFT JOIN users c ON c.id = t.created_by
            WHERE t.id = ?`, [id]);
        if (!t) bad("We could not find that task.", 404);
        if (!u.can(req, "tasks.viewall") && Number(t.assignee) !== req.user.id && Number(t.created_by) !== req.user.id) {
          bad("You can only see your own tasks.", 403);
        }
        const comments = await store.query<Record<string, unknown>>(
          "SELECT id, at, by_name, body FROM task_comments WHERE task_id = ? ORDER BY at", [id]);
        const events = await store.query<Record<string, unknown>>(
          "SELECT id, at, by_name, what FROM task_events WHERE task_id = ? ORDER BY at", [id]);
        return {
          task: {
            id: t.id, title: t.title, why: t.why, details: t.details,
            priority: t.priority, status: t.status, dueOn: t.due_on,
            assignee: t.assignee, assigneeName: t.assignee_name,
            creatorName: t.creator_name, createdAt: t.created_at, completedAt: t.completed_at,
            sourceList: t.source_list,
            link: t.link_kind ? u.link(String(t.link_kind), String(t.link_ref), String(t.link_label ?? t.link_ref)) : null,
          },
          comments, events,
        };
      },

      "POST tasks": async (req) => {
        u.need(req, "tasks.assign");
        const b = V.obj(req.body ?? {}, "The task");
        const title = V.optStr(b.title, "The title", { max: 200 });
        if (!title) bad("Give the task a title.");
        const priority = V.oneOf(b.priority, "Priority", PRIORITIES, "normal");
        const assignee = V.optNum(b.assignee, "Who it is for", { min: 1, int: true }) ?? req.user.id;
        await assignable(assignee);
        const dedupe = V.optStr(b.dedupeKey, "Dedupe key", { max: 200 });
        const why = V.optStr(b.why, "Why", { max: 2_000 });
        const details = V.optStr(b.details, "Details", { max: 4_000 });
        const dueOn = V.optDate(b.dueOn, "Due date");
        const link = {
          kind: V.optStr(b.linkKind, "Link", { max: 40 }), ref: V.optStr(b.linkRef, "Link", { max: 200 }),
          label: V.optStr(b.linkLabel, "Link", { max: 200 }), source: V.optStr(b.sourceList, "Source list", { max: 80 }),
        };

        const duplicate = async () => {
          const existing = await store.one<{ id: number }>("SELECT id FROM tasks WHERE dedupe_key = ?", [dedupe]);
          return existing
            ? { id: existing.id, duplicate: true, message: "There is already a task for this. We have opened it instead of making a second one." }
            : null;
        };
        if (dedupe) {
          const dup = await duplicate();
          if (dup) return dup;
        }

        const due = dueOn ?? u.addDays(ctx.todayIso(), await dueDays(priority));
        /* The task, its first event and the assignee's notice go together or
           not at all. The dedupe key's unique index settles a race between
           two requests that both found no task: the loser gets the winner's. */
        let id: number | null;
        try {
          id = await store.tx(async (t) => {
            const r = await t.run(
              `INSERT INTO tasks (title, why, details, priority, status, due_on, assignee, created_by,
                                  created_at, updated_at, link_kind, link_ref, link_label, source_list, dedupe_key)
               VALUES (?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
              [title, why, details, priority, due, assignee, req.user.id,
               Date.now(), Date.now(), link.kind, link.ref, link.label, link.source, dedupe],
            );
            const newId = r.lastId;
            if (newId) {
              await t.run("INSERT INTO task_events (task_id, at, by_name, what) VALUES (?, ?, ?, ?)",
                [newId, Date.now(), req.user.name, "Created the task"]);
              if (assignee !== req.user.id) {
                await t.run(
                  `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref)
                   VALUES (?, ?, 'assigned', ?, ?, 'task', ?)`,
                  [assignee, Date.now(), "A task was assigned to you", title, String(newId)]);
              }
            }
            return newId;
          });
        } catch (e) {
          if (dedupe && V.isUniqueViolation(e)) {
            const dup = await duplicate();
            if (dup) return dup;
          }
          throw e;
        }
        return { id, ok: true, message: "Task created." };
      },

      "PUT tasks": async (req) => {
        u.need(req, "tasks.work");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const id = u.int(b.id);
        if (!id) bad("Choose a task first.");
        const t = await store.one<{ assignee: number; created_by: number; title: string; status: string }>(
          "SELECT assignee, created_by, title, status FROM tasks WHERE id = ?", [id]);
        if (!t) bad("We could not find that task.", 404);
        const mine = Number(t.assignee) === req.user.id || Number(t.created_by) === req.user.id;
        if (!mine && !u.can(req, "tasks.viewall")) bad("You can only change your own tasks.", 403);

        const action = V.optStr(b.action, "Action", { max: 20 });
        const note = V.optStr(b.note, "The note", { max: 2_000 });
        if (action) {
          const next = { start: "in_progress", complete: "done", reopen: "todo", cancel: "cancelled" }[action];
          if (!next) bad("That is not something we can do to a task.");
          await store.run(
            "UPDATE tasks SET status = ?, updated_at = ?, completed_at = ? WHERE id = ?",
            [next, Date.now(), next === "done" ? Date.now() : null, id],
          );
          await store.run("INSERT INTO task_events (task_id, at, by_name, what) VALUES (?, ?, ?, ?)",
            [id, Date.now(), req.user.name, `${action === "start" ? "Started" : action === "complete" ? "Completed" : action === "reopen" ? "Reopened" : "Cancelled"} the task${note ? `: ${note}` : ""}`]);
          return { ok: true, message: `Task ${next === "done" ? "completed" : next === "in_progress" ? "started" : next === "todo" ? "reopened" : "cancelled"}.` };
        }

        if (b.assignee !== undefined) {
          if (!u.can(req, "tasks.assign")) bad("You cannot reassign a task.", 403);
          const to = V.num(b.assignee, "Who it is for", { min: 1, int: true });
          await assignable(to);
          b.assignee = to;
          await store.run("UPDATE tasks SET assignee = ?, updated_at = ? WHERE id = ?", [to, Date.now(), id]);
          await store.run("INSERT INTO task_events (task_id, at, by_name, what) VALUES (?, ?, ?, ?)",
            [id, Date.now(), req.user.name, "Reassigned the task"]);
          await store.run(
            `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref)
             VALUES (?, ?, 'reassigned', ?, ?, 'task', ?)`,
            [u.int(b.assignee), Date.now(), "A task was reassigned to you", t.title, String(id)]);
          return { ok: true, message: "Task reassigned." };
        }

        const allowed: Array<[string, string]> = [["title", "title"], ["why", "why"], ["details", "details"],
          ["priority", "priority"], ["dueOn", "due_on"]];
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        const check: Record<string, (x: unknown) => string | null> = {
          title: (x) => V.str(x, "The title", { max: 200 }),
          why: (x) => V.optStr(x, "Why", { max: 2_000 }),
          details: (x) => V.optStr(x, "Details", { max: 4_000 }),
          priority: (x) => V.oneOf(x, "Priority", PRIORITIES),
          dueOn: (x) => V.optDate(x, "Due date"),
        };
        for (const [key, col] of allowed) {
          if (!(key in b)) continue;
          sets.push(`${col} = ?`);
          params.push(check[key](b[key]));
        }
        if (sets.length === 0) bad("Nothing to change.");
        sets.push("updated_at = ?");
        params.push(Date.now(), id);
        await store.run(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, params);
        return { ok: true, message: "Task saved." };
      },

      "POST tasks/comment": async (req) => {
        u.need(req, "tasks.work");
        const b = V.obj(req.body ?? {}, "The comment");
        const id = V.optNum(b.id, "Task", { min: 1, int: true });
        const body = V.optStr(b.body, "The comment", { max: 4_000 });
        if (!id || !body) bad("Choose a task and write a comment.");
        await store.run("INSERT INTO task_comments (task_id, at, by_user, by_name, body) VALUES (?, ?, ?, ?, ?)",
          [id, Date.now(), req.user.id, req.user.name, body]);
        const t = await store.one<{ assignee: number; title: string }>("SELECT assignee, title FROM tasks WHERE id = ?", [id]);
        if (t && Number(t.assignee) !== req.user.id) {
          await store.run(
            `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref)
             VALUES (?, ?, 'comment', ?, ?, 'task', ?)`,
            [t.assignee, Date.now(), "Somebody commented on your task", t.title, String(id)]);
        }
        return { ok: true, message: "Comment added." };
      },

      "GET tasks/recurring": async (req) => {
        u.need(req, "tasks.assign");
        const rows = await store.query<Record<string, unknown>>(
          `SELECT r.id, r.title, r.cadence, r.assignee, r.priority, r.paused, r.last_run_period, usr.name AS assignee_name
             FROM recurring_rules r LEFT JOIN users usr ON usr.id = r.assignee ORDER BY r.title`);
        return {
          rows: rows.map((r) => ({
            id: r.id, title: r.title, cadence: r.cadence, assignee: r.assignee,
            assigneeName: r.assignee_name, priority: r.priority,
            paused: Number(r.paused) === 1, lastRunPeriod: r.last_run_period,
          })),
          total: rows.length,
        };
      },

      "PUT tasks/recurring": async (req) => {
        u.need(req, "tasks.assign");
        const b = (req.body ?? {}) as { id?: number; action?: string; paused?: boolean };
        const id = u.int(b.id);
        if (!id) bad("Choose a rule first.");
        const rule = await store.one<{ title: string; cadence: string; assignee: number; priority: string; last_run_period: string | null }>(
          "SELECT title, cadence, assignee, priority, last_run_period FROM recurring_rules WHERE id = ?", [id]);
        if (!rule) bad("We could not find that rule.", 404);

        if (b.action === "run-now") {
          const today = ctx.todayIso();
          const period = recurringPeriod(rule.cadence, today);
          if (rule.last_run_period === period || rule.last_run_period === legacyRecurringPeriod(rule.cadence, today)) {
            return { ok: false, message: "This rule has already made its task for this period." };
          }
          const dedupe = `recurring-${id}-${period}`;
          await store.run(
            `INSERT INTO tasks (title, priority, status, due_on, assignee, created_by, created_at, updated_at, recurring_id, dedupe_key)
             VALUES (?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
            [rule.title, rule.priority ?? "normal", u.addDays(today, 7), rule.assignee, req.user.id, Date.now(), Date.now(), id, dedupe],
          );
          await store.run("UPDATE recurring_rules SET last_run_period = ? WHERE id = ?", [period, id]);
          return { ok: true, message: "Task created for this period." };
        }
        if (b.action === "delete") {
          await store.run("DELETE FROM recurring_rules WHERE id = ?", [id]);
          return { ok: true, message: "Rule removed." };
        }
        await store.run("UPDATE recurring_rules SET paused = ? WHERE id = ?", [b.paused ? 1 : 0, id]);
        return { ok: true, message: b.paused ? "Rule paused." : "Rule running again." };
      },

      "POST tasks/recurring": async (req) => {
        u.need(req, "tasks.assign");
        const b = (req.body ?? {}) as { title?: string; cadence?: string; assignee?: number; priority?: string };
        const title = u.str(b.title);
        if (!title) bad("Give the rule a title.");
        const cadence = u.str(b.cadence) ?? "weekly";
        if (!["weekly", "monthly"].includes(cadence)) bad("Choose weekly or monthly.");
        const r = await store.run(
          `INSERT INTO recurring_rules (title, cadence, assignee, priority, paused, created_at)
           VALUES (?, ?, ?, ?, 0, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
          [title, cadence, u.int(b.assignee) ?? req.user.id, u.str(b.priority) ?? "normal", Date.now()],
        );
        return { id: r.lastId, ok: true, message: "Rule created." };
      },

      "GET tasks/people": async (req) => {
        u.needAny(req, ["tasks.assign", "tasks.viewall"]);
        const rows = await store.query<{ id: number; name: string; role: string }>(
          "SELECT id, name, role FROM users WHERE active = 1 ORDER BY name");
        return { rows, total: rows.length };
      },
    },

    idem: ["POST tasks", "POST tasks/comment", "POST tasks/recurring"],
  };
};
