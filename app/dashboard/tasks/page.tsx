"use client";
import * as React from "react";
import {
  CircleCheckBig, CirclePlay, Pause, Play, Plus, RotateCcw, Trash2,
} from "lucide-react";
import {
  Button, Card, DataTable, Drawer, EmptyState, Modal, Num, RequirePermission, SearchBox,
  SelectField, Sparkline, Stat, StatusPill, Tabs, TextField, Timeline, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatDateShort, formatMoney, relativeTime } from "@/lib/sx/format";
import { safeHref } from "@/lib/sx/links";

interface Task {
  id: number; title: string; why: string | null; details: string | null;
  priority: string; status: string; dueOn: string | null;
  assignee: number | null; assigneeName: string | null; creatorName: string | null;
  createdAt: number; completedAt: number | null; daysOverdue: number | null;
  sourceList: string | null; link: { href?: string } | null;
}
interface Tiles { todo: number; inProgress: number; overdue: number; dueToday: number; doneThisWeek: number }

export default function TasksPage() {
  return <RequirePermission anyOf={["tasks.work", "tasks.assign", "tasks.viewall"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { can } = useAccess();
  const { values, set } = useParams(["tab", "q", "status", "priority", "id"]);
  const [creating, setCreating] = React.useState(false);

  const tabs = [
    { key: "mine", label: "My tasks" },
    { key: "assigned", label: "Assigned by me" },
    { key: "team", label: "Team", hidden: !can("tasks.viewall") },
    { key: "all", label: "All", hidden: !can("tasks.viewall") },
    { key: "recurring", label: "Recurring", hidden: !can("tasks.assign") },
    { key: "kpis", label: "My KPIs" },
    { key: "teamKpis", label: "Team KPIs", hidden: !can("tasks.viewall") && !can("users.manage") },
  ];

  return (
    <PageShell
      title="Tasks"
      section="Overview"
      subtitle="Work with a person's name on it, and a date."
      explain={
        <>
          A task is a piece of work somebody owns. It can be linked to a part, a customer,
          a branch, a shipment or an import, so whoever picks it up lands on the right page.
          Tasks raised from a priority list carry a note saying which list they came from.
        </>
      }
      actions={can("tasks.assign")
        ? <Button variant="primary" size="sm" icon={Plus} onClick={() => setCreating(true)}>New task</Button>
        : undefined}
    >
      <Tabs tabs={tabs} ariaLabel="Task views">
        {(tab) =>
          tab === "recurring" ? <Recurring />
          : tab === "kpis" ? <Kpis />
          : tab === "teamKpis" ? <TeamKpis />
          : <TaskList tab={tab} values={values} set={set} />
        }
      </Tabs>

      <NewTaskModal open={creating} onClose={() => setCreating(false)} />
      <TaskDrawer id={values.id ? Number(values.id) : null} onClose={() => set({ id: "" })} />
    </PageShell>
  );
}

function TaskList({ tab, values, set }:
  { tab: string; values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { data, loading, refreshing, error, refresh } = useSx<{ rows: Task[]; total: number; tiles: Tiles }>(
    "tasks/list", { tab, q: values.q, status: values.status, priority: values.priority, limit: 25 },
    { poll: 30_000 },
  );

  const columns: Array<Column<Task>> = [
    { key: "title", header: "Task", priority: 0, sortable: true, sortValue: (r) => r.title, render: (r) => r.title },
    { key: "status", header: "Status", priority: 1, render: (r) => <StatusPill kind="task" status={r.status} /> },
    { key: "priority", header: "Urgency", priority: 2, render: (r) => <StatusPill kind="priority" status={r.priority} /> },
    { key: "assigneeName", header: "Person", priority: 3, render: (r) => r.assigneeName ?? "—" },
    { key: "dueOn", header: "Due", priority: 4, sortable: true, sortValue: (r) => r.dueOn,
      render: (r) => r.dueOn
        ? <span className={r.daysOverdue ? "font-semibold text-bad-ink" : undefined}>
            {formatDateShort(r.dueOn)}{r.daysOverdue ? ` (${r.daysOverdue}d late)` : ""}
          </span>
        : <span className="text-muted">No date</span> },
  ];

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="To do" value={<Num value={data?.tiles.todo ?? null} />} loading={loading} />
        <Stat label="In progress" value={<Num value={data?.tiles.inProgress ?? null} />} loading={loading} />
        <Stat label="Overdue" value={<Num value={data?.tiles.overdue ?? null} />} status={data && data.tiles.overdue > 0 ? "bad" : "good"} loading={loading} />
        <Stat label="Due today" value={<Num value={data?.tiles.dueToday ?? null} />} loading={loading} />
        <Stat label="Done this week" value={<Num value={data?.tiles.doneThisWeek ?? null} />} loading={loading} />
      </div>

      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })} placeholder="Search tasks" />
        <SelectField label="Status" value={values.status} onChange={(e) => set({ status: e.target.value })}
          options={[{ value: "", label: "Any status" }, { value: "todo", label: "To do" },
            { value: "in_progress", label: "In progress" }, { value: "done", label: "Done" },
            { value: "cancelled", label: "Cancelled" }]} className="md:w-44" />
        <SelectField label="Urgency" value={values.priority} onChange={(e) => set({ priority: e.target.value })}
          options={[{ value: "", label: "Any urgency" }, { value: "urgent", label: "Urgent" },
            { value: "high", label: "High" }, { value: "normal", label: "Normal" }, { value: "low", label: "Low" }]}
          className="md:w-44" />
      </div>

      <DataTable
        caption="Tasks"
        columns={columns}
        rows={data?.rows}
        rowKey={(r) => r.id}
        rowHref={(r) => `?${new URLSearchParams({ ...values, id: String(r.id) }).toString()}`}
        loading={loading}
        refreshing={refreshing}
        error={error}
        onRetry={() => void refresh()}
        total={data?.total}
        empty={{
          title: tab === "mine" ? "Nothing assigned to you" : "No tasks here",
          description: "When somebody creates one it will appear here.",
        }}
      />
    </>
  );
}

function TaskDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { data } = useSx<{
    task: Task; comments: Array<{ id: number; at: number; by_name: string; body: string }>;
    events: Array<{ id: number; at: number; by_name: string; what: string }>;
  }>(id ? "tasks/one" : null, { id: id ?? "" });
  const [comment, setComment] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const act = async (action: string) => {
    if (!id) return;
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("PUT", "tasks", { id, action });
      toast.success(out.message);
      mutateSx("tasks");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const t = data?.task;
  return (
    <Drawer open={id !== null} onClose={onClose} title={t?.title ?? "Task"}
      description={t ? `Created by ${t.creatorName ?? "somebody"} · ${relativeTime(t.createdAt)}` : undefined}
      footer={
        <>
          {t?.status !== "done" && <Button icon={CirclePlay} loading={busy} onClick={() => act("start")}>Start</Button>}
          {t?.status === "done"
            ? <Button icon={RotateCcw} loading={busy} onClick={() => act("reopen")}>Reopen</Button>
            : <Button variant="primary" icon={CircleCheckBig} loading={busy} onClick={() => act("complete")}>Complete</Button>}
        </>
      }>
      {!t ? <EmptyState title="Loading" compact /> : (
        <>
          <div className="mb-4 flex flex-wrap gap-2">
            <StatusPill kind="task" status={t.status} />
            <StatusPill kind="priority" status={t.priority} />
            {t.dueOn && <span className="sx-chip bg-cream text-muted">Due {formatDateShort(t.dueOn)}</span>}
            {t.assigneeName && <span className="sx-chip bg-cream text-muted">{t.assigneeName}</span>}
          </div>
          {t.why && <p className="mb-3 rounded-lg bg-cream px-3 py-2 text-[13px]">{t.why}</p>}
          {t.details && <p className="mb-3 text-[13px] leading-relaxed">{t.details}</p>}
          {t.sourceList && (
            <p className="mb-3 text-[12px] text-muted">
              Raised from the &ldquo;{t.sourceList.replace(/_/g, " ")}&rdquo; priority list.
            </p>
          )}
          {safeHref(t.link) && (
            <Button size="sm" href={safeHref(t.link)!} className="mb-4">Open what this is about</Button>
          )}

          <div className="mb-4">
            <p className="mb-2 text-[12px] font-semibold text-muted">History</p>
            <Timeline
              events={(data?.events ?? []).map((e) => ({ id: e.id, at: e.at, actor: e.by_name, title: e.what }))}
              renderTime={(at) => relativeTime(at)}
            />
          </div>

          <div>
            <p className="mb-2 text-[12px] font-semibold text-muted">Comments</p>
            <ul className="mb-2 flex flex-col gap-2">
              {(data?.comments ?? []).map((c) => (
                <li key={c.id} className="rounded-lg border border-line p-2.5">
                  <p className="text-[13px]">{c.body}</p>
                  <p className="mt-1 text-[11px] text-muted">{c.by_name} · {relativeTime(c.at)}</p>
                </li>
              ))}
              {(data?.comments ?? []).length === 0 && <li className="text-[12px] text-muted">No comments yet.</li>}
            </ul>
            <form className="flex gap-2" onSubmit={async (e) => {
              e.preventDefault();
              if (!comment.trim() || !id) return;
              try {
                await sxSend("POST", "tasks/comment", { id, body: comment }, { idempotencyKey: true });
                setComment("");
                mutateSx("tasks/one");
                toast.success("Comment added");
              } catch (err) { toast.error(errorMessage(err)); }
            }}>
              <input value={comment} onChange={(e) => setComment(e.target.value)}
                placeholder="Add a comment" aria-label="Add a comment"
                className="sx-focus min-h-[44px] flex-1 rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]" />
              <Button type="submit" variant="primary" size="sm">Send</Button>
            </form>
          </div>
        </>
      )}
    </Drawer>
  );
}

function NewTaskModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: people } = useSx<{ rows: Array<{ id: number; name: string; role: string }> }>(open ? "tasks/people" : null);
  const [form, setForm] = React.useState({ title: "", why: "", details: "", priority: "normal", assignee: "", dueOn: "" });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await sxSend("POST", "tasks", {
        ...form, assignee: form.assignee ? Number(form.assignee) : undefined,
        dueOn: form.dueOn || undefined,
      }, { idempotencyKey: true });
      toast.success("Task created");
      mutateSx("tasks");
      setForm({ title: "", why: "", details: "", priority: "normal", assignee: "", dueOn: "" });
      onClose();
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="New task"
      description="Give it a title, say why, and put somebody's name on it."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={(e) => submit(e as unknown as React.FormEvent)}>Create the task</Button>
        </>
      }>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <TextField label="Title" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <TextField label="Why does it matter?" hint="One sentence is plenty."
          value={form.why} onChange={(e) => setForm({ ...form, why: e.target.value })} />
        <SelectField label="Urgency" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}
          options={[{ value: "urgent", label: "Urgent — due tomorrow" }, { value: "high", label: "High — due in 3 days" },
            { value: "normal", label: "Normal — due in a week" }, { value: "low", label: "Low — due in a fortnight" }]} />
        <SelectField label="Who should do it?" value={form.assignee} onChange={(e) => setForm({ ...form, assignee: e.target.value })}
          placeholder="Me"
          options={(people?.rows ?? []).map((p) => ({ value: String(p.id), label: `${p.name} (${p.role})` }))} />
        <TextField label="Due date" type="date" hint="Leave it blank and we will set one from the urgency."
          value={form.dueOn} onChange={(e) => setForm({ ...form, dueOn: e.target.value })} />
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </form>
    </Modal>
  );
}

function Recurring() {
  const { data, loading } = useSx<{ rows: Array<{ id: number; title: string; cadence: string; assigneeName: string | null; paused: boolean; lastRunPeriod: string | null }> }>("tasks/recurring");
  const act = async (id: number, body: Record<string, unknown>) => {
    try {
      const out = await sxSend<{ message: string }>("PUT", "tasks/recurring", { id, ...body });
      toast.success(out.message);
      mutateSx("tasks/recurring");
    } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <DataTable
      caption="Recurring task rules"
      columns={[
        { key: "title", header: "Rule", priority: 0, render: (r) => r.title },
        { key: "cadence", header: "How often", priority: 1, render: (r) => r.cadence === "weekly" ? "Every week" : "Every month" },
        { key: "assigneeName", header: "Person", priority: 2, render: (r) => r.assigneeName ?? "—" },
        { key: "lastRunPeriod", header: "Last made", priority: 3, render: (r) => r.lastRunPeriod ?? <span className="text-muted">Never</span> },
        { key: "state", header: "State", priority: 4,
          render: (r) => <StatusPill tone={r.paused ? "neutral" : "good"} label={r.paused ? "Paused" : "Running"} /> },
        { key: "actions", header: "", render: (r) => (
          <span className="flex gap-1">
            <Button size="sm" icon={r.paused ? Play : Pause} onClick={() => act(r.id, { paused: !r.paused })}>
              {r.paused ? "Resume" : "Pause"}
            </Button>
            <Button size="sm" onClick={() => act(r.id, { action: "run-now" })}>Run now</Button>
            <Button size="sm" variant="ghost" icon={Trash2} onClick={() => act(r.id, { action: "delete" })} aria-label="Delete the rule" />
          </span>
        ) },
      ]}
      rows={data?.rows}
      rowKey={(r) => r.id}
      loading={loading}
      empty={{ title: "No recurring rules", description: "A rule makes one task per week or per month, and never two for the same period." }}
    />
  );
}

interface KpiRow {
  key: string; label: string; unit: string; better: string; help: string | null;
  value: number | null; target: number | null; status: string; reason: string | null;
  asOf: string | null; source: string | null; measuredAt: number | null;
  history: Array<{ date: string; value: number | null }>;
}

/** A KPI figure in its unit. Shared by the card and the team table. */
function kpiFigure(unit: string, v: number | null, currency: string): string | null {
  if (v === null) return null;
  return unit === "pct" ? `${v.toFixed(1)}%`
    : unit === "days" ? `${Math.round(v)} days`
    : unit === "money" ? formatMoney(v, currency, { compact: true })
    : Math.round(v).toLocaleString("en-GB");
}

/* KPIs that describe a whole month carry that month's date, so the card says
   "monthly" rather than suggesting the figure is today's. */
const MONTHLY_KPIS = new Set(["sales_target_achieved", "rolling_3m_margin", "cost_of_sales", "purchases_made"]);

function Kpis() {
  const { data, loading } = useSx<{ rows: KpiRow[]; asOf: string | null }>("kpi/mine");
  const { currency } = useAccess();
  if (loading) return <Card><EmptyState title="Measuring your KPIs" compact /></Card>;
  if ((data?.rows ?? []).length === 0) {
    return <Card><EmptyState title="You have no KPIs yet"
      description="An owner can give you a standard set from Team and access." /></Card>;
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-muted">
        Measured from the same figures as the pages they come from, for the companies you can see.
        Each one is dated by the day its figures describe — a feed that has stopped shows its last day,
        not today&rsquo;s.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {(data?.rows ?? []).map((k) => (
          <Stat
            key={k.key}
            label={k.label}
            value={kpiFigure(k.unit, k.value, currency)}
            reason={k.reason ?? undefined}
            status={k.status === "good" ? "good" : k.status === "warn" ? "warn" : k.status === "bad" ? "bad" : undefined}
            asOf={k.asOf} source={k.source}
            cadence={MONTHLY_KPIS.has(k.key) ? "monthly" : "daily"}
            help={<>{k.help ?? `Better when ${k.better}.`}{" "}
              {k.better === "neither" ? "" : k.target !== null
                ? `The target is ${kpiFigure(k.unit, k.target, currency)}.` : "No target is set."}</>}
            sparkline={
              k.history.filter((h) => h.value !== null).length > 1
                ? <Sparkline points={k.history.map((h) => h.value)} label={k.label}
                    tone={k.status === "good" ? "good" : k.status === "bad" ? "bad" : "info"} width={140} />
                : undefined
            }
          />
        ))}
      </div>
    </div>
  );
}

interface TeamRow {
  userId: number; name: string; role: string; key: string; label: string; unit: string;
  better: string; value: number | null; target: number | null; status: string;
  reason: string | null; asOf: string | null;
}

function TeamKpis() {
  const { currency, can } = useAccess();
  const { data, loading, error, refresh } = useSx<{ rows: TeamRow[]; total: number; lastMeasuredAt: number | null }>("kpi/overview");
  const [busy, setBusy] = React.useState(false);
  const measure = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "kpi/measure", {});
      toast.success(out.message);
      mutateSx("kpi");
      await refresh();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const rows = (data?.rows ?? []).map((r) => ({ ...r, __k: `${r.userId}|${r.key}` }));
  const off = rows.filter((r) => r.status === "bad" || r.status === "warn").length;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-muted">
          {data?.lastMeasuredAt
            ? <>Everyone was last measured {relativeTime(data.lastMeasuredAt)}. </>
            : <>Each person&rsquo;s KPIs are measured when they open them. </>}
          {off > 0 && <strong className="text-ink">{off} below target.</strong>}
        </p>
        {can("users.manage") && (
          <Button size="sm" loading={busy} onClick={() => void measure()}>Measure everyone now</Button>
        )}
      </div>
      <DataTable
        caption="Every person's KPIs against their targets"
        columns={[
          { key: "name", header: "Person", priority: 0, sortable: true, sortValue: (r) => r.name,
            render: (r) => <span className="font-semibold">{r.name}</span> },
          { key: "label", header: "KPI", priority: 1, sortable: true, sortValue: (r) => r.label, render: (r) => r.label },
          { key: "value", header: "Now", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.value,
            render: (r) => r.value === null
              ? <span className="text-muted" title={r.reason ?? undefined}>Needs data</span>
              : <span className="sx-tabular font-semibold">{kpiFigure(r.unit, r.value, currency)}</span> },
          { key: "target", header: "Target", priority: 4, numeric: true,
            render: (r) => r.better === "neither" ? <span className="text-muted">To read, not drive</span>
              : r.target === null ? <span className="text-muted">Not set</span>
              : <span className="sx-tabular">{kpiFigure(r.unit, r.target, currency)}</span> },
          { key: "status", header: "Against target", priority: 3,
            render: (r) => r.status === "unknown"
              ? <span className="text-muted">{DASH_TEXT}</span>
              : <StatusPill tone={r.status === "good" ? "good" : r.status === "warn" ? "warn" : "bad"}
                  label={r.status === "good" ? "On target" : r.status === "warn" ? "Close" : "Behind"} /> },
          { key: "asOf", header: "Figures to", priority: 5,
            render: (r) => r.asOf ? formatDateShort(r.asOf) : <span className="text-muted">Not measured</span> },
        ] as Array<Column<(typeof rows)[number]>>}
        rows={rows} rowKey={(r) => r.__k}
        loading={loading} error={error} onRetry={() => void refresh()}
        pageSize={25}
        empty={{ title: "Nobody has KPIs yet", description: "Give out a standard set from Team and access." }}
      />
    </div>
  );
}

const DASH_TEXT = "\u2014";
