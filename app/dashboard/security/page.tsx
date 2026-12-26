"use client";
import { Download, Lock } from "lucide-react";
import {
  ErrorState, Button, Card, DataTable, EmptyState, KeyValueList, KeyValueRow, Num, RequirePermission, SearchBox, SelectField, Stat, StatusPill, Tabs, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { sxUrl } from "@/lib/sx/api";
import { useParams } from "@/lib/sx/page";
import { formatDateTime, relativeTime } from "@/lib/sx/format";

export default function SecurityPage() {
  return <RequirePermission anyOf={["audit.view", "users.manage"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "q", "action", "user"]);
  return (
    <PageShell
      title="Security and audit"
      section="Admin"
      subtitle="Who did what, and when."
      explain={
        <>
          Every write is recorded with who did it, their role, what changed and what it was done
          to. Where an outside assistant acted for somebody, the role reads
          &ldquo;their role via the app&rdquo;, so a machine is never mistaken for a person.
          Refused attempts are recorded too.
        </>
      }
      actions={<Button size="sm" icon={Download} href={sxUrl("export/csv", { dataset: "audit" })}>Download the log</Button>}
      filters={values.tab}
      noInsights
    >
      <Tabs ariaLabel="Security views" tabs={[
        { key: "log", label: "Activity log" },
        { key: "locked", label: "Locked accounts" },
        { key: "health", label: "Operations health" },
      ]}>
        {(tab) =>
          tab === "locked" ? <Locked />
          : tab === "health" ? <Health />
          : <Log values={values} set={set} />
        }
      </Tabs>
    </PageShell>
  );
}

function Log({ values, set }: { values: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ id: number; at: number; userName: string | null; role: string | null; via: string | null;
      action: string; target: string | null; outcome: string; detail: unknown }>;
    total: number; actions: Array<{ value: string; label: string; count: number }>;
  }>("audit/log", { q: values.q, action: values.action, limit: 50 });

  return (
    <>
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })} placeholder="Search what was done, or what it was done to" />
        <SelectField label="Action" value={values.action} onChange={(e) => set({ action: e.target.value })}
          placeholder="Every action" className="md:w-56"
          options={(data?.actions ?? []).map((a) => ({ value: a.value, label: `${a.label} (${a.count})` }))} />
      </div>

      <DataTable
        caption="Activity log"
        columns={[
          { key: "at", header: "When", priority: 0, sortable: true, sortValue: (r) => r.at,
            render: (r) => relativeTime(r.at) },
          { key: "userName", header: "Who", priority: 1,
            render: (r) => <span className="block">
              <span className="font-medium">{r.userName ?? "Not signed in"}</span>
              <span className="block text-[12px] text-muted">
                {r.role ?? "—"}{r.via ? ` via ${r.via}` : ""}
              </span></span> },
          { key: "action", header: "What", priority: 2, render: (r) => <span className="sx-tabular text-[12px]">{r.action}</span> },
          { key: "target", header: "To what", priority: 3, render: (r) => r.target ?? "—" },
          { key: "outcome", header: "Outcome", priority: 4,
            render: (r) => <StatusPill
              tone={r.outcome === "ok" ? "good" : r.outcome === "refused" ? "warn" : "bad"}
              label={r.outcome === "ok" ? "Done" : r.outcome === "refused" ? "Refused" : "Failed"} /> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.id} loading={loading} error={error} onRetry={refresh} total={data?.total} pageSize={25}
        empty={{ title: "Nothing in the log" }}
      />
    </>
  );
}

function Locked() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ id: number; name: string; username: string | null; email: string | null; role: string; failedAttempts: number; lockedUntil: number | null }>;
    total: number; empty: string | null;
  }>("audit/locked");

  if (!loading && data?.empty) {
    return <Card><EmptyState icon={Lock} title="Nobody is locked out" description={data.empty} /></Card>;
  }
  return (
    <DataTable
      caption="Locked accounts"
      columns={[
        { key: "name", header: "Person", priority: 0, render: (r) => r.name },
        { key: "username", header: "Username", priority: 1, render: (r) => r.username ?? r.email ?? "—" },
        { key: "failedAttempts", header: "Wrong passwords", priority: 2, numeric: true, render: (r) => <Num value={r.failedAttempts} /> },
        { key: "lockedUntil", header: "Locked until", priority: 3,
          render: (r) => r.lockedUntil && r.lockedUntil > Date.now() ? formatDateTime(r.lockedUntil) : "—" },
      ]}
      rows={data?.rows} rowKey={(r) => r.id} loading={loading} error={error} onRetry={refresh} total={data?.total}
      empty={{ title: "Nobody is locked out" }}
    />
  );
}

function Health() {
  const { data, loading, error, refresh } = useSx<{
    last7Days: { writes: number; refused: number; failed: number }; asOf: string;
    backup: { lastAt: number | null; overdue: boolean; remindDays: number };
  }>("audit/health");

  return (
    <>
      {error && !data && <Card className="mb-4"><ErrorState compact message={error} onRetry={refresh} /></Card>}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Changes in 7 days" value={<Num value={data?.last7Days.writes ?? null} />} loading={loading} />
        <Stat label="Refused" value={<Num value={data?.last7Days.refused ?? null} />} loading={loading}
          status={(data?.last7Days.refused ?? 0) > 0 ? "warn" : "good"}
          help="Somebody tried to do something their access does not allow. A few is normal; a lot is worth asking about." />
        <Stat label="Failed" value={<Num value={data?.last7Days.failed ?? null} />} loading={loading}
          status={(data?.last7Days.failed ?? 0) > 0 ? "bad" : "good"} />
      </div>

      <Card title="Backups and restoring" subtitle="What to do if the worst happens">
        <KeyValueList>
          <KeyValueRow label="Railway's backups">
            <span className="text-[13px]">On Railway, in the Postgres service&rsquo;s Backups tab</span>
          </KeyValueRow>
          <KeyValueRow label="Copy kept elsewhere">
            {data?.backup.lastAt
              ? <StatusPill tone={data.backup.overdue ? "warn" : "good"} label={`Downloaded ${relativeTime(data.backup.lastAt)}`} />
              : <StatusPill tone="neutral" label="None yet" />}
          </KeyValueRow>
        </KeyValueList>
        <p className="mt-3 text-[13px] leading-relaxed text-muted">
          Railway backs up the database on its own schedule, but its backups go if the database&rsquo;s
          volume is deleted. The platform administrator downloads a second copy in /admin, Maintenance,
          and is reminded when the latest is older than {data?.backup.remindDays ?? 7} days. Test a
          restore into a new database now and then: a backup nobody has restored from is a hope, not a backup.
        </p>
      </Card>
    </>
  );
}
