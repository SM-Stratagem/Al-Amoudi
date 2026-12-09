"use client";
/* HR operations.
 *
 * Narrow on purpose: who is in today, who is asking for leave, and whose
 * visa runs out next. No salaries — people carry a pay band, not a figure —
 * and nothing personal beyond a name, a phone and a visa date. */
import * as React from "react";
import {
  AsOfChip, Button, Card, ConfirmDialog, DataTable, EmptyState, NeedsData, Num,
  RequirePermission, SearchBox, Stat, StatusPill, Tabs, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { sxSend } from "@/lib/sx/api";
import { formatDate } from "@/lib/sx/format";

export default function HrPage() {
  return <RequirePermission anyOf={["hr.view"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "q", "status"]);
  return (
    <PageShell
      title="People"
      subtitle="Headcount, who is in, leave and visas."
      breadcrumbs={[{ label: "Admin" }, { label: "People" }]}
      explain={
        <>
          <p>
            Everybody the group employs, which is not the same as everybody who signs in
            here — most of the counter never does.
          </p>
          <p className="mt-2">
            This holds no salaries. People carry a pay band rather than a figure, because
            an operations dashboard has no business in anybody&rsquo;s pay.
          </p>
        </>
      }
    >
      <Tabs ariaLabel="People views" tabs={[
        { key: "today", label: "Today" },
        { key: "people", label: "Everyone" },
        { key: "leave", label: "Leave" },
      ]}>
        {(tab) =>
          tab === "people" ? <People q={values.q} onQ={(v) => set({ q: v })} />
          : tab === "leave" ? <Leave status={values.status} onStatus={(v) => set({ status: v })} />
          : <Today />
        }
      </Tabs>
    </PageShell>
  );
}

/* ------------------------------------------------------------------ today */

interface Overview {
  asOf: string;
  headcount: { active: number; onLeave: number; left: number; total: number };
  byCompany: Array<{ companyCode: string; active: number; onLeave: number }>;
  today: { available: false; reason: string } | { available: true; present: number; absent: number; onLeave: number; late: number };
  pendingLeave: Array<{ ref: string; employeeCode: string; name: string; kind: string; from: string; to: string; days: number; requestedOn: string }>;
  visaSoon: Array<{ code: string; name: string; companyCode: string; locationCode: string | null; expiresOn: string; daysLeft: number | null }>;
}

function Today() {
  const { can } = useAccess();
  const { data, loading } = useSx<Overview>("hr/overview");
  const [deciding, setDeciding] = React.useState<{ ref: string; name: string; decision: "approved" | "refused" } | null>(null);
  const t = data?.today;

  const decide = async () => {
    if (!deciding) return;
    await sxSend("POST", "hr/leave/decide", { ref: deciding.ref, decision: deciding.decision });
    mutateSx("hr/overview");
    mutateSx("hr/leave");
    setDeciding(null);
  };

  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card><Stat label="On the books" value={<Num value={data?.headcount.total ?? null} />} loading={loading} /></Card>
        <Card><Stat label="In today" value={<Num value={t?.available ? t.present : null} />} loading={loading} /></Card>
        <Card><Stat label="On leave" value={<Num value={t?.available ? t.onLeave : null} />} loading={loading} /></Card>
        <Card><Stat label="Late in" value={<Num value={t?.available ? t.late : null} />} loading={loading} /></Card>
      </div>

      {t && !t.available && (
        <Card className="mt-3"><NeedsData reason={t.reason} /></Card>
      )}

      <Card className="mt-3" title="Leave waiting for a decision">
        {(data?.pendingLeave ?? []).length === 0
          ? <EmptyState title="Nothing waiting" description="No leave request needs a decision." compact />
          : (
            <ul className="divide-y divide-line">
              {(data?.pendingLeave ?? []).map((l) => (
                <li key={l.ref} className="flex flex-wrap items-center gap-2 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold">{l.name}</span>
                    <span className="block text-[12px] text-muted">
                      {l.kind} · {formatDate(l.from)} to {formatDate(l.to)} · {l.days} day{l.days === 1 ? "" : "s"}
                    </span>
                  </span>
                  {can("hr.manage") && (
                    <span className="flex gap-1.5">
                      <Button size="sm" variant="secondary"
                              onClick={() => setDeciding({ ref: l.ref, name: l.name, decision: "refused" })}>Refuse</Button>
                      <Button size="sm"
                              onClick={() => setDeciding({ ref: l.ref, name: l.name, decision: "approved" })}>Approve</Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
      </Card>

      <Card className="mt-3" title="Visas running out"
            subtitle="Inside ninety days. The one date in this product with a legal deadline on it.">
        {(data?.visaSoon ?? []).length === 0
          ? <EmptyState title="Nothing due" description="No visa expires in the next ninety days." compact />
          : (
            <ul className="divide-y divide-line">
              {(data?.visaSoon ?? []).map((v) => (
                <li key={v.code} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold">{v.name}</span>
                    <span className="block text-[11px] text-muted">{v.companyCode} · {v.locationCode ?? "—"}</span>
                  </span>
                  <span className={cx("sx-chip", (v.daysLeft ?? 99) <= 30 ? "bg-bad-soft text-bad-ink" : "bg-warn-soft text-warn-ink")}>
                    {formatDate(v.expiresOn)}
                    {v.daysLeft !== null && <span className="opacity-80">{v.daysLeft}d</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
      </Card>

      <ConfirmDialog
        open={deciding !== null}
        title={deciding?.decision === "approved" ? "Approve this leave?" : "Refuse this leave?"}
        message={deciding
          ? `${deciding.name}'s request will be marked ${deciding.decision}.${deciding.decision === "approved" ? " Their leave balance will be reduced." : ""}`
          : ""}
        confirmLabel={deciding?.decision === "approved" ? "Approve" : "Refuse"}
        tone={deciding?.decision === "refused" ? "danger" : "default"}
        onConfirm={decide}
        onClose={() => setDeciding(null)}
      />
    </>
  );
}

/* ----------------------------------------------------------------- people */

interface Person {
  code: string; name: string; companyCode: string; locationCode: string | null;
  role: string; isSalesman: boolean; status: string; startedOn: string | null;
  payBand: string | null; leaveDaysLeft: number | null; visaExpiresOn: string | null; phone: string | null;
}

function People({ q, onQ }: { q: string; onQ: (v: string) => void }) {
  const { data, loading, error } = useSx<{ total: number; rows: Person[] }>("hr/people", { q: q || undefined, limit: 50 });
  const columns: Column<Person>[] = [
    { key: "name", header: "Name", priority: 1,
      render: (r) => <span><span className="block font-semibold">{r.name}</span>
        <span className="block text-[11px] text-muted">{r.code}</span></span> },
    { key: "role", header: "Role", priority: 2, render: (r) => r.role },
    { key: "companyCode", header: "Company", priority: 2, render: (r) => r.companyCode },
    { key: "locationCode", header: "Where", priority: 3, render: (r) => r.locationCode ?? "—" },
    { key: "status", header: "Status", priority: 1, render: (r) => <StatusPill kind="employee" status={r.status} /> },
    { key: "payBand", header: "Band", priority: 5, render: (r) => r.payBand ?? "—" },
    { key: "leaveDaysLeft", header: "Leave left", priority: 4, numeric: true, render: (r) => <Num value={r.leaveDaysLeft} /> },
    { key: "visaExpiresOn", header: "Visa expires", priority: 4, render: (r) => r.visaExpiresOn ? formatDate(r.visaExpiresOn) : "—" },
  ];
  return (
    <Card>
      <div className="mb-3"><SearchBox defaultValue={q} onSearch={onQ} placeholder="Search a name or code" /></div>
      <DataTable
        caption="Everybody the group employs"
        columns={columns} rows={data?.rows ?? []} total={data?.total}
        rowKey={(r) => r.code} loading={loading} error={error}
        empty={{ title: "Nobody matches", description: "No employee matches that search." }}
        pageSize={25}
      />
    </Card>
  );
}

/* ------------------------------------------------------------------ leave */

interface LeaveRow {
  ref: string; name: string; companyCode: string; kind: string;
  from: string; to: string; days: number; status: string;
  requestedOn: string; decidedOn: string | null; decidedBy: string | null;
}

function Leave({ status, onStatus }: { status: string; onStatus: (v: string) => void }) {
  const { data, loading, error } = useSx<{ total: number; rows: LeaveRow[] }>("hr/leave", { status: status || undefined, limit: 50 });
  const columns: Column<LeaveRow>[] = [
    { key: "name", header: "Who", priority: 1, render: (r) => <span className="font-semibold">{r.name}</span> },
    { key: "kind", header: "Kind", priority: 3, render: (r) => r.kind },
    { key: "from", header: "From", priority: 2, render: (r) => formatDate(r.from) },
    { key: "to", header: "To", priority: 3, render: (r) => formatDate(r.to) },
    { key: "days", header: "Days", priority: 2, numeric: true, render: (r) => <Num value={r.days} /> },
    { key: "status", header: "Status", priority: 1, render: (r) => <StatusPill kind="leave" status={r.status} /> },
    { key: "decidedBy", header: "Decided by", priority: 5, render: (r) => r.decidedBy ?? "—" },
  ];
  return (
    <Card>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {[["", "All"], ["requested", "Waiting"], ["approved", "Approved"], ["refused", "Refused"]].map(([v, l]) => (
          <button key={v} type="button" onClick={() => onStatus(v)}
                  className={cx("sx-focus sx-chip min-h-[32px]", status === v ? "bg-brand text-on-brand" : "bg-cream text-ink")}>
            {l}
          </button>
        ))}
      </div>
      <DataTable
        caption="Leave requests"
        columns={columns} rows={data?.rows ?? []} total={data?.total}
        rowKey={(r) => r.ref} loading={loading} error={error}
        empty={{ title: "No requests", description: "Nothing matches that filter." }}
        pageSize={25}
      />
    </Card>
  );
}
