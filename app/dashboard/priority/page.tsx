"use client";
import * as React from "react";
import { ClipboardList, Plus } from "lucide-react";
import {
  Button, Card, ConfirmDialog, DataTable, EmptyState, Money, Num, RequirePermission,
  SearchBox, Segmented, SeverityDot, Skeleton, StatusPill, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatDateShort, formatNumber } from "@/lib/sx/format";
import { safeHref } from "@/lib/sx/links";

interface ListSummary { key: string; label: string; help: string; total: number; critical: number; high: number; hasData?: boolean }
interface ListBody {
  key: string; label: string; help: string;
  columns: Array<{ key: string; label: string; numeric?: boolean }>;
  rows: Array<Record<string, unknown>>;
  total: number;
  counts: { critical: number; high: number; medium: number };
  /* false when the feed the list reads from has never been loaded */
  hasData?: boolean;
  asOf: string;
}

export default function PriorityPage() {
  return <RequirePermission perm="dashboard.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { me, currency } = useAccess();
  const tasksOn = !me?.featuresOff?.includes("tasks");
  const { values, set, clear, any } = useParams(["list", "q", "severity"]);
  const { data: lists, loading: listsLoading } = useSx<{ rows: ListSummary[] }>("priority/lists", {}, { poll: 60_000 });
  const active = values.list || lists?.rows?.[0]?.key || "";
  const { data, loading, refreshing, error, refresh } = useSx<ListBody>(
    active ? "priority/list" : null,
    { list: active, q: values.q, severity: values.severity, limit: 25 },
  );
  const [taskFor, setTaskFor] = React.useState<Record<string, unknown> | null>(null);

  const columns: Array<Column<Record<string, unknown>>> = React.useMemo(() => {
    const defs = data?.columns ?? [];
    return [
      {
        key: "__sev", header: "", width: "34px", priority: 99,
        render: (r) => <SeverityDot severity={String(r.severity ?? "medium")} />,
      },
      ...defs.map((c, i) => ({
        key: c.key,
        header: c.label,
        priority: i,
        numeric: c.numeric,
        sortable: true,
        sortValue: (r: Record<string, unknown>) => {
          const v = r[c.key];
          return typeof v === "number" ? v : v === null || v === undefined ? null : String(v);
        },
        render: (r: Record<string, unknown>) => {
          const v = r[c.key];
          if (v === null || v === undefined) return <span className="text-muted" title="No data yet">&mdash;</span>;
          if (c.key === "severity") return <StatusPill kind="severity" status={String(v)} />;
          if (/value|credit|limit|exposure|overdue/i.test(c.key) && typeof v === "number") {
            return <Money value={v} currency={currency} compact />;
          }
          if (/^(eta|runsOutOn|arrivesOn|lastDemandOn|dueOn|was due)$/i.test(c.key)) return formatDateShort(String(v));
          if (typeof v === "number") return c.numeric ? <Num value={v} /> : formatNumber(v);
          return String(v);
        },
      })),
      ...(!tasksOn ? [] : [{
        key: "__task", header: "", width: "120px",
        render: (r: Record<string, unknown>) => (
          <Button size="sm" variant="ghost" icon={Plus}
            onClick={(e) => { e.stopPropagation(); setTaskFor(r); }}>
            Create task
          </Button>
        ),
      }]),
    ];
  }, [data?.columns, currency, tasksOn]);

  return (
    <PageShell
      title="Priority lists"
      section="Overview"
      subtitle="Everything that needs somebody to do something, worst first."
      explain={
        <>
          Each list is worked out again whenever new data arrives. The shape beside a row
          says how urgent it is: a square is critical, a triangle is high, a circle is medium
          and a ring is low. <strong>Create task</strong> pre-fills the person, the urgency and the
          due date, and refuses to make a second task for something that already has one.
        </>
      }
      filters={active}
      meta={data ? <span className="sx-chip bg-cream text-muted">{formatNumber(data.total)} on this list</span> : undefined}
    >
      {/* ---------------- the lists ---------------- */}
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {listsLoading && Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
        {(lists?.rows ?? []).map((l) => {
          const on = l.key === active;
          return (
            <button
              key={l.key}
              type="button"
              onClick={() => set({ list: l.key, q: "", severity: "" })}
              aria-pressed={on}
              className={cx(
                "sx-focus sx-card flex min-h-[44px] flex-col items-start p-3 text-left transition-shadow hover:shadow-pop",
                on && "border-primary ring-1 ring-[var(--primary)]",
              )}
            >
              <span className="flex w-full items-start justify-between gap-2">
                <span className="text-[13px] font-semibold">{l.label}</span>
                <span className="sx-tabular text-[17px] font-bold">
                  {l.hasData === false ? <span className="text-muted">&mdash;</span> : formatNumber(l.total)}
                </span>
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-1">
                {l.critical > 0 && <StatusPill kind="severity" status="critical" label={`${l.critical} critical`} />}
                {l.high > 0 && <StatusPill kind="severity" status="high" label={`${l.high} high`} />}
                {/* "Nothing to do" only when there is something to read; an
                    empty feed is not a clear list */}
                {l.total === 0 && <span className="text-[12px] text-muted">
                  {l.hasData === false ? "No data yet" : "Nothing to do"}
                </span>}
              </span>
            </button>
          );
        })}
      </div>

      {!active ? (
        <Card><EmptyState icon={ClipboardList} title="No list is open to you"
          description="Lists appear here when your role gives you access to what they cover." /></Card>
      ) : (
        <>
          <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
            <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })}
              placeholder={`Search ${data?.label?.toLowerCase() ?? "this list"}`} />
            <Segmented
              ariaLabel="Filter by how urgent it is"
              value={values.severity || "all"}
              onChange={(v) => set({ severity: v === "all" ? "" : v })}
              options={[
                { value: "all", label: "All", count: data?.total },
                { value: "critical", label: "Critical", count: data?.counts.critical },
                { value: "high", label: "High", count: data?.counts.high },
                { value: "medium", label: "Medium", count: data?.counts.medium },
              ]}
            />
            {any && <Button size="sm" variant="ghost" onClick={clear}>Clear filters</Button>}
          </div>

          {data?.help && <p className="mb-3 text-[13px] text-muted">{data.help}</p>}

          <DataTable
            caption={data?.label ?? "Priority list"}
            columns={columns}
            rows={data?.rows}
            rowKey={(r) => String(r.id)}
            rowHref={(r) => safeHref(r.link as { href?: string } | undefined)}
            loading={loading}
            refreshing={refreshing}
            error={error}
            onRetry={() => void refresh()}
            total={data?.total}
            pageSize={25}
            filtered={Boolean(values.q || values.severity)}
            hasData={data?.hasData}
            empty={{
              reason: "clear",
              title: "Nothing on this list",
              description: "That is the good outcome: there is nothing here that needs doing.",
            }}
          />
        </>
      )}

      <CreateTaskDialog row={taskFor} list={active} onClose={() => setTaskFor(null)} />
    </PageShell>
  );
}

function CreateTaskDialog({ row, list, onClose }:
  { row: Record<string, unknown> | null; list: string; onClose: () => void }) {
  const title = row
    ? `${describe(row)} — from "${list.replace(/_/g, " ")}"`
    : "";
  return (
    <ConfirmDialog
      open={row !== null}
      onClose={onClose}
      title="Create a task"
      confirmLabel="Create the task"
      message={
        <>
          <p>A task will be created and assigned to you:</p>
          <p className="mt-2 rounded-lg bg-cream px-3 py-2 font-medium">{title}</p>
          <p className="mt-2 text-muted">
            The urgency and the due date come from how serious this row is. If a task
            for it already exists, we will open that one instead of making a second.
          </p>
        </>
      }
      onConfirm={async () => {
        if (!row) return;
        const severity = String(row.severity ?? "medium");
        const priority = severity === "critical" ? "urgent" : severity === "high" ? "high" : "normal";
        try {
          const out = await sxSend<{ duplicate?: boolean; message: string }>("POST", "tasks", {
            title,
            why: `It came up on the "${list.replace(/_/g, " ")}" priority list.`,
            priority,
            sourceList: list,
            linkKind: row.partNo ? "part" : row.code ? "customer" : row.ref ? "shipment" : undefined,
            linkRef: row.partNo ?? row.code ?? row.ref ?? undefined,
            linkLabel: row.partNo ?? row.name ?? row.ref ?? undefined,
            dedupeKey: `priority:${list}:${String(row.id)}`,
          }, { idempotencyKey: true });
          toast[out.duplicate ? "info" : "success"](out.message);
          mutateSx("tasks");
        } catch (e) { toast.error(errorMessage(e)); throw e; }
      }}
    />
  );
}

function describe(row: Record<string, unknown>): string {
  for (const k of ["partNo", "name", "ref", "title", "key", "externalCode"]) {
    if (row[k]) return String(row[k]);
  }
  return String(row.id);
}
