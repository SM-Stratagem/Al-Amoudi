"use client";
import * as React from "react";
import { PlayCircle } from "lucide-react";
import {
  Button, Card, DataTable, EmptyState, ErrorState, KeyValueList, KeyValueRow, Money, Num, Modal,
  RequirePermission, Skeleton, Stat, StatusPill, Tabs, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatNumber, relativeTime } from "@/lib/sx/format";

export default function AdminPage() {
  return <RequirePermission perm="audit.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { can } = useAccess();
  const { values } = useParams(["tab", "id"]);
  const [checking, setChecking] = React.useState(false);
  const [result, setResult] = React.useState<null | { checks: Array<{ name: string; ok: boolean; detail: string }>; ok: boolean; elapsedMs: number }>(null);

  const selfCheck = async () => {
    setChecking(true);
    try {
      /* No idempotency key: a health check must ask the database now, not
         hand back what it said last time. */
      const out = await sxSend<NonNullable<typeof result>>("POST", "admin/self-check", {});
      setResult(out);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setChecking(false); }
  };

  return (
    <PageShell
      title="System status"
      section="Admin"
      subtitle="Whether the machinery is running, and what it has been doing."
      explain={
        <>
          A job that has never run shows <strong>&ldquo;not started&rdquo;</strong>, never a
          green tick. The engine is the half of this product that holds the data, the permissions
          and the maths; the dashboard only shows what the engine agrees to hand over.
        </>
      }
      actions={<Button size="sm" variant="primary" icon={PlayCircle} loading={checking} onClick={selfCheck}>
        Run a self-check
      </Button>}
      filters={values.tab}
      noInsights
    >
      <Tabs ariaLabel="System views" tabs={[
        { key: "status", label: "Status" },
        { key: "jobs", label: "Jobs" },
        /* The raw error log is the developer's: a 500's message can carry
           SQL and table names. Everyone else sees the count on Status. */
        ...(can("platform.admin") ? [{ key: "errors", label: "Errors" }] : []),
        { key: "uploads", label: "Uploads" },
        { key: "ai", label: "AI usage" },
      ]}>
        {(tab) =>
          tab === "jobs" ? <Jobs />
          : tab === "errors" && can("platform.admin") ? <Errors />
          : tab === "uploads" ? <Uploads />
          : tab === "ai" ? <AiUsage />
          : <Status />
        }
      </Tabs>

      <Modal open={result !== null} onClose={() => setResult(null)} title="Self-check"
        description={result ? `Finished in ${result.elapsedMs} ms` : undefined}>
        <ul className="flex flex-col gap-2">
          {(result?.checks ?? []).map((c) => (
            <li key={c.name} className="flex items-start gap-2 rounded-lg border border-line p-2.5">
              <StatusPill tone={c.ok ? "good" : "bad"} label={c.ok ? "Fine" : "Failed"} />
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold">{c.name}</span>
                <span className="block text-[12px] text-muted">{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </Modal>
    </PageShell>
  );
}

function Status() {
  const { data, loading, error, refresh } = useSx<{
    engine: { dialect: string; node: string; uptimeSec: number; planRunAt: number | null; planLines: number | null };
    jobs: Array<{ key: string; label: string; every: string; what: string; lastRunAt: number | null; durationMs: number | null; outcome: string }>;
    data: Record<string, number>;
    errors72h: number; activeSessions: number;
    connectors: Array<{ key: string; label: string; enabled: boolean; status: string; lastRunAt: number | null; lastReason: string | null }>;
    backups: { lastAt: number | null; overdue: boolean; remindDays: number; note: string };
    asOf: string;
  }>("admin/status", {}, { poll: 60_000 });

  if (error && !data) return <Card><ErrorState message={error} onRetry={refresh} /></Card>;

  const notStarted = (data?.jobs ?? []).filter((j) => j.outcome === "not_started").length;
  const failed = (data?.jobs ?? []).filter((j) => j.outcome === "failed").length;

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Jobs that have failed" value={<Num value={failed} />} loading={loading}
          status={failed > 0 ? "bad" : "good"} />
        <Stat label="Jobs never run" value={<Num value={notStarted} />} loading={loading}
          help="Not an error: some jobs only run when something triggers them." />
        <Stat label="Errors in 72 hours" value={<Num value={data?.errors72h ?? null} />} loading={loading}
          status={(data?.errors72h ?? 0) > 0 ? "warn" : "good"} />
        <Stat label="People signed in now" value={<Num value={data?.activeSessions ?? null} />} loading={loading} />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="The engine">
          {loading ? <Skeleton className="h-40" /> : (
            <KeyValueList>
              <KeyValueRow label="Where the data lives" mono>
                {data?.engine.dialect === "postgres" ? "Postgres" : "SQLite, on this machine"}
              </KeyValueRow>
              <KeyValueRow label="Node" mono>{data?.engine.node}</KeyValueRow>
              <KeyValueRow label="Running for" mono>
                {Math.floor((data?.engine.uptimeSec ?? 0) / 60)} minutes
              </KeyValueRow>
              <KeyValueRow label="Reorder plan last ran">
                {data?.engine.planRunAt ? relativeTime(data.engine.planRunAt) : <span className="text-muted">Never</span>}
              </KeyValueRow>
              <KeyValueRow label="Plan lines written" mono><Num value={data?.engine.planLines ?? null} /></KeyValueRow>
            </KeyValueList>
          )}
        </Card>

        <Card title="What is in the data">
          {loading ? <Skeleton className="h-40" /> : (
            <KeyValueList>
              {Object.entries(data?.data ?? {}).map(([k, v]) => (
                <KeyValueRow key={k} label={k.replace(/_/g, " ")} mono>{formatNumber(v)}</KeyValueRow>
              ))}
            </KeyValueList>
          )}
        </Card>

        <Card title="Connectors">
          <ul className="flex flex-col gap-2">
            {(data?.connectors ?? []).map((c) => (
              <li key={c.key} className="flex items-start justify-between gap-2 rounded-lg border border-line p-2.5">
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold">{c.label}</span>
                  <span className="block text-[12px] text-muted">
                    {c.lastRunAt ? `Last ran ${relativeTime(c.lastRunAt)}` : c.lastReason ?? "Never run"}
                  </span>
                </span>
                <StatusPill kind="connector" status={c.status} />
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Backups">
          <StatusPill tone={data?.backups.overdue ? "warn" : "good"}
            label={data?.backups.lastAt ? (data.backups.overdue ? "Copy overdue" : "Copy recent") : "No copy yet"} />
          <p className="mt-2 text-[13px] text-muted">{data?.backups.note}</p>
        </Card>
      </div>
    </>
  );
}

function Jobs() {
  const { data, loading, error, refresh } = useSx<{
    jobs: Array<{ key: string; label: string; every: string; what: string; lastRunAt: number | null; durationMs: number | null; outcome: string; detail: string | null }>;
  }>("admin/status");
  if (error && !data) return <Card><ErrorState message={error} onRetry={refresh} /></Card>;

  return (
    <DataTable
      caption="Background jobs"
      columns={[
        { key: "label", header: "Job", priority: 0, render: (r) => <span className="block">
          <span className="font-medium">{r.label}</span>
          <span className="block text-[12px] text-muted">{r.what}</span></span> },
        { key: "every", header: "How often", priority: 1, render: (r) => r.every },
        { key: "lastRunAt", header: "Last run", priority: 2,
          render: (r) => r.lastRunAt
            ? <span className="block">{relativeTime(r.lastRunAt)}
                {r.detail && <span className="block text-[12px] text-muted">{r.detail}</span>}</span>
            : <span className="text-muted">Never</span> },
        { key: "durationMs", header: "Took", priority: 3, numeric: true,
          render: (r) => r.durationMs === null ? <span className="text-muted">&mdash;</span> : `${r.durationMs} ms` },
        { key: "outcome", header: "Outcome", priority: 4,
          render: (r) => <StatusPill kind="job" status={r.outcome} /> },
      ]}
      rows={data?.jobs} rowKey={(r) => r.key} loading={loading} pageSize={30}
      empty={{ title: "No jobs defined" }}
    />
  );
}

function Errors() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ id: number; at: number; route: string | null; message: string; status: number | null }>;
    total: number; empty: string | null;
  }>("admin/errors", { limit: 50 });
  if (error && !data) return <Card><ErrorState message={error} onRetry={refresh} /></Card>;

  if (!loading && data?.empty) {
    return <Card><EmptyState title="Nothing has gone wrong" description={data.empty} /></Card>;
  }
  return (
    <DataTable
      caption="Errors in the last 72 hours"
      columns={[
        { key: "at", header: "When", priority: 0, render: (r) => relativeTime(r.at) },
        { key: "route", header: "Where", priority: 1, render: (r) => <span className="sx-tabular text-[12px]">{r.route ?? "—"}</span> },
        { key: "status", header: "Status", priority: 2, numeric: true, render: (r) => r.status ?? "—" },
        { key: "message", header: "What happened", render: (r) => r.message },
      ]}
      rows={data?.rows} rowKey={(r) => r.id} loading={loading} total={data?.total} pageSize={25}
      empty={{ title: "Nothing has gone wrong" }}
    />
  );
}

function Uploads() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<Record<string, unknown>>; total: number;
  }>("admin/uploads", { limit: 50 });
  /* only what still describes the figures on screen */
  const noted = (data?.rows ?? []).filter((r) => r.note && r.state === "done");
  if (error && !data) return <Card><ErrorState message={error} onRetry={refresh} /></Card>;
  return (
    <>
      {/* An import's note is where it says what it could not do — a file cut
          short, a column that was not in it. Buried in a cell nobody widens,
          a caveat may as well not have been written, so the ones that have
          something to say are said in full, above the table. */}
      {noted.length > 0 && (
        <ul className="mb-3 flex flex-col gap-2">
          {noted.map((r) => (
            <li key={String(r.id)} className="rounded-lg border border-warn/50 bg-warn-soft/40 p-3">
              <p className="text-[12px] font-semibold">
                {String(r.filename ?? r.kind)} <span className="font-normal text-muted">· {relativeTime(Number(r.at))}</span>
              </p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink">{String(r.note)}</p>
            </li>
          ))}
        </ul>
      )}
    <DataTable
      caption="Uploads"
      columns={[
        { key: "filename", header: "File", priority: 0, render: (r) => String(r.filename ?? "—") },
        { key: "kind", header: "Kind", priority: 1, render: (r) => String(r.kind) },
        { key: "at", header: "When", priority: 2, render: (r) => relativeTime(Number(r.at)) },
        { key: "by_name", header: "By", priority: 3, render: (r) => String(r.by_name ?? "—") },
        { key: "rows_accepted", header: "Accepted", priority: 4, numeric: true, render: (r) => formatNumber(Number(r.rows_accepted ?? 0)) },
        { key: "rows_rejected", header: "Rejected", numeric: true, render: (r) => formatNumber(Number(r.rows_rejected ?? 0)) },
        { key: "state", header: "State", render: (r) => String(r.state) },
      ] as Array<Column<Record<string, unknown>>>}
      rows={data?.rows} rowKey={(r) => String(r.id)} loading={loading} total={data?.total} pageSize={25}
      empty={{ title: "Nothing has been uploaded" }}
    />
    </>
  );
}

function AiUsage() {
  const { can } = useAccess();
  const { data, loading, error, refresh } = useSx<{
    month: string; runs: number; costUsd: number; capUsd: number | null; capNote: string | null;
    tokensIn: number; tokensOut: number;
    byPerson: Array<{ name: string | null; model: string | null; runs: number; costUsd: number }>;
    recent: Array<{ id: number; at: number; name: string | null; question: string; model: string | null;
      lookups: number | null; costUsd: number | null; elapsedMs: number | null }>;
    empty: string | null;
  }>(can("audit.view") ? "admin/ai-usage" : null, { limit: 25 });
  if (error && !data) return <Card><ErrorState message={error} onRetry={refresh} /></Card>;

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Questions this month" value={<Num value={data?.runs ?? null} />} loading={loading} />
        <Stat label="Estimated cost" value={<Money value={data?.costUsd ?? null} currency="USD" />} loading={loading} />
        <Stat label="Monthly cap"
          value={data?.capUsd === null || data?.capUsd === undefined ? null : <Money value={data.capUsd} currency="USD" />}
          reason={data?.capNote ?? undefined} loading={loading} />
        <Stat label="Tokens" value={<Num value={(data?.tokensIn ?? 0) + (data?.tokensOut ?? 0)} />} loading={loading} />
      </div>

      {data?.empty && <Card className="mb-4"><EmptyState title="Nobody has asked anything" description={data.empty} /></Card>}

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="By person and model" padding="none">
          <DataTable caption="AI usage by person" className="border-0 shadow-none"
            columns={[
              { key: "name", header: "Person", priority: 0, render: (r) => r.name ?? "—" },
              { key: "model", header: "Model", priority: 1, render: (r) => r.model ?? "—" },
              { key: "runs", header: "Questions", priority: 2, numeric: true, render: (r) => <Num value={r.runs} /> },
              { key: "costUsd", header: "Cost", priority: 3, numeric: true, render: (r) => <Money value={r.costUsd} currency="USD" /> },
            ]}
            rows={data?.byPerson} rowKey={(r) => `${r.name}|${r.model}`} loading={loading} pageSize={10}
            empty={{ title: "Nobody has asked anything" }} />
        </Card>

        <Card title="Recent questions" subtitle="Every one is kept with its full run" padding="none">
          <DataTable caption="Recent AI questions" className="border-0 shadow-none"
            columns={[
              { key: "question", header: "Question", priority: 0, render: (r) => r.question },
              { key: "name", header: "By", priority: 1, render: (r) => r.name ?? "—" },
              { key: "lookups", header: "Look-ups", priority: 2, numeric: true, render: (r) => <Num value={r.lookups} /> },
              { key: "at", header: "When", priority: 3, render: (r) => relativeTime(r.at) },
            ]}
            rows={data?.recent} rowKey={(r) => r.id} loading={loading} pageSize={10}
            empty={{ title: "Nothing asked yet" }} />
        </Card>
      </div>

    </>
  );
}
