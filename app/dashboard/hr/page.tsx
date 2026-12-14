"use client";
/* HR operations.
 *
 * Who is in, who is off, who is leaving and whose visa runs out. No salaries
 * — people carry a pay band, not a figure — and nothing personal beyond a
 * name, a phone and a visa date.
 *
 * Five views: the morning screen, the register, everybody, leave, and the
 * shape of the workforce over time. */
import * as React from "react";
import { CalendarPlus, Pencil, Plane, UserRound } from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, ConfirmDialog, CopyButton, DataTable, Drawer, EmptyState,
  KeyValueList, KeyValueRow, Modal, Money, NeedsData, Num, NumberField, Pct, ProgressBar,
  RequirePermission, SearchBox, SelectField, Stat, StatusPill, SxBarChart, SxLineChart,
  Tabs, TextField, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDate, formatNumber } from "@/lib/sx/format";

const ROLES = ["salesman", "storeman", "driver", "manager", "admin", "accounts"];
const DAY_STATUS = ["present", "absent", "leave", "sick", "off"];
const LEAVE_KINDS = ["annual", "sick", "unpaid", "emergency"];

export default function HrPage() {
  return <RequirePermission anyOf={["hr.view"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "q", "status", "person", "date"]);
  return (
    <PageShell
      title="People"
      subtitle="Headcount, who is in, leave, visas and how the workforce moves."
      breadcrumbs={[{ label: "Admin" }, { label: "People" }]}
      explain={
        <>
          <p>
            Everybody the group employs, which is not the same as everybody who signs in
            here — most of the counter never does.
          </p>
          <p className="mt-2">
            This holds no salaries. People carry a pay band rather than a figure, because
            an operations dashboard has no business in anybody&rsquo;s pay. A day nobody
            marked shows as unmarked, never as an absence.
          </p>
        </>
      }
    >
      <Tabs ariaLabel="People views" tabs={[
        { key: "today", label: "Today" },
        { key: "register", label: "The register" },
        { key: "people", label: "Everyone" },
        { key: "leave", label: "Leave" },
        { key: "trends", label: "The workforce" },
      ]}>
        {(tab) =>
          tab === "people" ? <People q={values.q} onQ={(v) => set({ q: v })} onOpen={(c) => set({ person: c })} />
          : tab === "leave" ? <Leave status={values.status} onStatus={(v) => set({ status: v })} />
          : tab === "register" ? <Register date={values.date} onDate={(v) => set({ date: v })} onOpen={(c) => set({ person: c })} />
          : tab === "trends" ? <Workforce />
          : <Today onOpen={(c) => set({ person: c })} />
        }
      </Tabs>

      <PersonDrawer code={values.person} onClose={() => set({ person: "" })} />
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

function Today({ onOpen }: { onOpen: (code: string) => void }) {
  const { can } = useAccess();
  const { data, loading } = useSx<Overview>("hr/overview");
  const [deciding, setDeciding] = React.useState<{ ref: string; name: string; decision: "approved" | "refused" } | null>(null);
  const [raising, setRaising] = React.useState(false);
  const t = data?.today;

  const decide = async () => {
    if (!deciding) return;
    await sxSend("POST", "hr/leave/decide", { ref: deciding.ref, decision: deciding.decision });
    mutateSx("hr/overview");
    mutateSx("hr/leave");
    mutateSx("hr/trends");
    setDeciding(null);
  };

  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Card><Stat label="On the books" value={<Num value={data?.headcount.total ?? null} />} loading={loading} /></Card>
        <Card><Stat label="In today" value={<Num value={t?.available ? t.present : null} />} loading={loading}
          reason={t && !t.available ? t.reason : undefined} /></Card>
        <Card><Stat label="Absent" value={<Num value={t?.available ? t.absent : null} />} loading={loading}
          status={t?.available && t.absent > 0 ? "warn" : undefined}
          reason={t && !t.available ? t.reason : undefined} /></Card>
        <Card><Stat label="On leave" value={<Num value={t?.available ? t.onLeave : null} />} loading={loading}
          reason={t && !t.available ? t.reason : undefined} /></Card>
        <Card><Stat label="Late in" value={<Num value={t?.available ? t.late : null} />} loading={loading}
          reason={t && !t.available ? t.reason : undefined} /></Card>
      </div>

      {t && !t.available && <Card className="mt-3"><NeedsData reason={t.reason} /></Card>}

      <Card className="mt-3" title="Leave waiting for a decision"
        actions={can("hr.manage")
          ? <Button size="sm" icon={CalendarPlus} onClick={() => setRaising(true)}>Book leave</Button>
          : undefined}>
        {(data?.pendingLeave ?? []).length === 0
          ? <EmptyState title="Nothing waiting" description="No leave request needs a decision." compact />
          : (
            <ul className="divide-y divide-line">
              {(data?.pendingLeave ?? []).map((l) => (
                <li key={l.ref} className="flex flex-wrap items-center gap-2 py-2.5">
                  <span className="min-w-0 flex-1">
                    <button type="button" onClick={() => onOpen(l.employeeCode)}
                      className="sx-focus block rounded text-[13px] font-semibold hover:underline">{l.name}</button>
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
          ? <EmptyState icon={Plane} title="Nothing due" description="No visa expires in the next ninety days." compact />
          : (
            <ul className="divide-y divide-line">
              {(data?.visaSoon ?? []).map((v) => (
                <li key={v.code} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0">
                    <button type="button" onClick={() => onOpen(v.code)}
                      className="sx-focus block rounded text-[13px] font-semibold hover:underline">{v.name}</button>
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

      <BookLeave open={raising} onClose={() => setRaising(false)} />
    </>
  );
}

/* --------------------------------------------------------------- register */

interface AttRow {
  code: string; name: string; companyCode: string; locationCode: string | null;
  status: string; hours: number | null; lateMinutes: number | null;
}

function Register({ date, onDate, onOpen }: { date: string; onDate: (v: string) => void; onOpen: (c: string) => void }) {
  const { can } = useAccess();
  const { data, loading, error } = useSx<{ date: string; available: boolean; reason: string | null; rows: AttRow[] }>(
    "hr/attendance", { date: date || undefined });
  const [busy, setBusy] = React.useState<string | null>(null);

  const mark = async (code: string, status: string) => {
    setBusy(code);
    try {
      await sxSend("POST", "hr/attendance/mark", { employeeCode: code, date: data?.date, status });
      mutateSx("hr/attendance");
      mutateSx("hr/overview");
      mutateSx("hr/trends");
    } finally { setBusy(null); }
  };

  const rows = data?.rows ?? [];
  const byPlace = [...new Set(rows.map((r) => r.locationCode ?? "Not placed"))];
  const counts = (s: string) => rows.filter((r) => r.status === s).length;

  const columns: Column<AttRow>[] = [
    { key: "name", header: "Name", priority: 1,
      render: (r) => (
        <button type="button" onClick={() => onOpen(r.code)}
          className="sx-focus rounded text-left hover:underline">
          <span className="block font-semibold">{r.name}</span>
          <span className="block text-[11px] text-muted">{r.code}</span>
        </button>
      ) },
    { key: "locationCode", header: "Where", priority: 3, render: (r) => r.locationCode ?? "—" },
    { key: "status", header: "Marked", priority: 1, render: (r) => <StatusPill kind="employee" status={r.status} /> },
    { key: "hours", header: "Hours", priority: 4, numeric: true, render: (r) => <Num value={r.hours} decimals={1} /> },
    { key: "lateMinutes", header: "Late by", priority: 2, numeric: true,
      render: (r) => r.lateMinutes ? <span className="sx-tabular text-warn-ink">{r.lateMinutes} min</span> : <span className="text-muted">—</span> },
    ...(can("hr.manage") ? [{
      key: "mark", header: "Change", priority: 2,
      render: (r: AttRow) => (
        <span className="flex flex-wrap gap-1">
          {DAY_STATUS.map((s) => (
            <button key={s} type="button" disabled={busy === r.code || s === r.status}
              onClick={() => mark(r.code, s)}
              className={cx("sx-focus sx-chip min-h-[28px] capitalize",
                s === r.status ? "bg-brand text-on-brand" : "bg-cream text-ink hover:bg-brand-soft",
                busy === r.code && "opacity-50")}>
              {s}
            </button>
          ))}
        </span>
      ),
    } as Column<AttRow>] : []),
  ];

  return (
    <>
      <div className="sx-card mb-3 flex flex-col gap-2 p-3 md:flex-row md:items-end">
        <TextField label="The day" type="date" className="md:w-56"
          value={data?.date ?? date} onChange={(e) => onDate(e.target.value)} />
        <div className="flex flex-wrap gap-3 md:ml-auto md:pb-1">
          {[["present", "In"], ["absent", "Absent"], ["leave", "On leave"], ["sick", "Sick"], ["off", "Day off"]].map(([k, l]) => (
            <span key={k} className="text-[12px] text-muted">
              {l} <span className="sx-tabular font-semibold text-ink">{counts(k)}</span>
            </span>
          ))}
          <span className="text-[12px] text-muted">
            Places <span className="sx-tabular font-semibold text-ink">{byPlace.length}</span>
          </span>
        </div>
      </div>

      {data && !data.available
        ? <Card><NeedsData reason={data.reason ?? "Nothing has been marked for this day."} /></Card>
        : (
          <Card>
            <DataTable
              caption={`The register for ${data?.date ?? date}`}
              columns={columns} rows={rows} rowKey={(r) => r.code}
              loading={loading} error={error}
              empty={{ title: "Nobody marked", description: "No attendance has been recorded for this day." }}
              pageSize={25}
            />
          </Card>
        )}
    </>
  );
}

/* ----------------------------------------------------------------- people */

interface Person {
  code: string; name: string; companyCode: string; locationCode: string | null;
  role: string; isSalesman: boolean; status: string; startedOn: string | null;
  payBand: string | null; leaveDaysLeft: number | null; visaExpiresOn: string | null; phone: string | null;
}

function People({ q, onQ, onOpen }: { q: string; onQ: (v: string) => void; onOpen: (c: string) => void }) {
  const { data, loading, error } = useSx<{ total: number; rows: Person[] }>("hr/people", { q: q || undefined, limit: 50 });
  const columns: Column<Person>[] = [
    { key: "name", header: "Name", priority: 1,
      render: (r) => (
        <button type="button" onClick={() => onOpen(r.code)} className="sx-focus rounded text-left hover:underline">
          <span className="block font-semibold">{r.name}</span>
          <span className="block text-[11px] text-muted">{r.code}</span>
        </button>
      ) },
    { key: "role", header: "Role", priority: 2, render: (r) => <span className="capitalize">{r.role}</span> },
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
  ref: string; employeeCode: string; name: string; companyCode: string; kind: string;
  from: string; to: string; days: number; status: string;
  requestedOn: string; decidedOn: string | null; decidedBy: string | null;
}

function Leave({ status, onStatus }: { status: string; onStatus: (v: string) => void }) {
  const { can } = useAccess();
  const [raising, setRaising] = React.useState(false);
  const { data, loading, error } = useSx<{ total: number; rows: LeaveRow[] }>("hr/leave", { status: status || undefined, limit: 50 });
  const columns: Column<LeaveRow>[] = [
    { key: "name", header: "Who", priority: 1, render: (r) => <span className="font-semibold">{r.name}</span> },
    { key: "kind", header: "Kind", priority: 3, render: (r) => <span className="capitalize">{r.kind}</span> },
    { key: "from", header: "From", priority: 2, render: (r) => formatDate(r.from) },
    { key: "to", header: "To", priority: 3, render: (r) => formatDate(r.to) },
    { key: "days", header: "Days", priority: 2, numeric: true, render: (r) => <Num value={r.days} /> },
    { key: "status", header: "Status", priority: 1, render: (r) => <StatusPill kind="leave" status={r.status} /> },
    { key: "decidedBy", header: "Decided by", priority: 5, render: (r) => r.decidedBy ?? "—" },
  ];
  return (
    <Card actions={can("hr.manage") ? <Button size="sm" icon={CalendarPlus} onClick={() => setRaising(true)}>Book leave</Button> : undefined}>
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
      <BookLeave open={raising} onClose={() => setRaising(false)} />
    </Card>
  );
}

/* -------------------------------------------------------------- workforce */

interface Trends {
  asOf: string;
  attendance: { available: false; reason: string } | {
    available: true;
    days: Array<{ date: string; present: number; absent: number; onLeave: number; late: number }>;
    absenceRate: number | null; lateRate: number | null;
  };
  movement: Array<{ month: string; joiners: number; leavers: number }>;
  byRole: Array<{ role: string; count: number }>;
  byLocation: Array<{ code: string | null; name: string; count: number; salesmen: number }>;
  tenure: { available: false; reason: string } | { available: true; bands: Array<{ label: string; count: number }> };
  visa: Array<{ label: string; count: number }>;
  leaveByMonth: Array<{ month: string; annual: number; sick: number; other: number }>;
  leaveOwed: { days: number | null; people: number | null };
  upcomingLeave: Array<{ ref: string; name: string; kind: string; from: string; to: string; days: number; locationCode: string | null; startsIn: number | null }>;
}

const shortMonth = (m: string) => {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(2, 4)}`;
};

function Workforce() {
  const { data, loading, error } = useSx<Trends>("hr/trends");
  const att = data?.attendance;
  const headcount = (data?.byRole ?? []).reduce((a, r) => a + r.count, 0);
  const joined = (data?.movement ?? []).reduce((a, m) => a + m.joiners, 0);
  const leftN = (data?.movement ?? []).reduce((a, m) => a + m.leavers, 0);
  const turnover = headcount > 0 ? (leftN / headcount) * 100 : null;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card><Stat label="Absence rate" unit="%" loading={loading}
          value={att?.available ? <Pct value={att.absenceRate} alreadyPercent decimals={1} /> : null}
          reason={att && !att.available ? att.reason : undefined}
          status={att?.available && (att.absenceRate ?? 0) > 3 ? "warn" : "good"} /></Card>
        <Card><Stat label="Turnover, 12 months" loading={loading}
          value={<Pct value={turnover} alreadyPercent decimals={1} />}
          help="Leavers over the last twelve months against the people on the books now." /></Card>
        <Card><Stat label="Joined in 12 months" value={<Num value={joined} />} loading={loading} /></Card>
        <Card><Stat label="Leave days owed" value={<Num value={data?.leaveOwed.days ?? null} />} loading={loading}
          help="Entitlement not yet taken, across everybody on the books. It is a real liability." /></Card>
      </div>

      <div className="mt-3 grid gap-4 xl:grid-cols-2">
        <ChartCard
          title="Who was in, day by day"
          subtitle="The last thirty days"
          height={240}
          loading={loading}
          error={error}
          empty={att && !att.available ? { title: "Nothing marked", description: att.reason } : undefined}
          legend={[{ key: "present", label: "In", slot: 0 }, { key: "onLeave", label: "On leave", slot: 2 }, { key: "absent", label: "Absent", slot: 4 }]}
          summary="A daily count of who was in, on leave and absent over the last thirty days."
        >
          <SxLineChart
            height={240}
            data={(att?.available ? att.days : []).map((d) => ({ x: formatDate(d.date), present: d.present, onLeave: d.onLeave, absent: d.absent }))}
            xKey="x"
            series={[{ key: "present", label: "In", slot: 0 }, { key: "onLeave", label: "On leave", slot: 2 }, { key: "absent", label: "Absent", slot: 4 }]}
            format={(v) => (v === null ? "—" : formatNumber(v))}
          />
        </ChartCard>

        <ChartCard
          title="Joiners and leavers"
          subtitle="Twelve months. Turnover is a rate over time, not a headline."
          height={240}
          loading={loading}
          legend={[{ key: "joiners", label: "Joined", slot: 1 }, { key: "leavers", label: "Left", slot: 4 }]}
          summary="Joiners and leavers by month over the last twelve months."
        >
          <SxBarChart
            height={240}
            data={(data?.movement ?? []).map((m) => ({ x: shortMonth(m.month), joiners: m.joiners, leavers: m.leavers }))}
            xKey="x"
            series={[{ key: "joiners", label: "Joined", slot: 1 }, { key: "leavers", label: "Left", slot: 4 }]}
            format={(v) => (v === null ? "—" : formatNumber(v))}
          />
        </ChartCard>

        <ChartCard
          title="How long people stay"
          subtitle="Everybody on the books, by years of service"
          height={240}
          loading={loading}
          empty={data?.tenure && !data.tenure.available ? { title: "No start dates", description: data.tenure.reason } : undefined}
          summary="Headcount split by length of service."
        >
          <SxBarChart
            height={240}
            data={(data?.tenure?.available ? data.tenure.bands : []).map((b) => ({ x: b.label, y: b.count }))}
            xKey="x"
            series={[{ key: "y", label: "People", slot: 0 }]}
            format={(v) => (v === null ? "—" : formatNumber(v))}
          />
        </ChartCard>

        <ChartCard
          title="Leave taken"
          subtitle="Approved days by month and kind"
          height={240}
          loading={loading}
          legend={[{ key: "annual", label: "Annual", slot: 0 }, { key: "sick", label: "Sick", slot: 3 }, { key: "other", label: "Other", slot: 5 }]}
          summary="Approved leave days by month, split into annual, sick and other."
        >
          <SxBarChart
            height={240} stacked
            data={(data?.leaveByMonth ?? []).map((m) => ({ x: shortMonth(m.month), annual: m.annual, sick: m.sick, other: m.other }))}
            xKey="x"
            series={[{ key: "annual", label: "Annual", slot: 0 }, { key: "sick", label: "Sick", slot: 3 }, { key: "other", label: "Other", slot: 5 }]}
            format={(v) => (v === null ? "—" : formatNumber(v))}
          />
        </ChartCard>
      </div>

      <div className="mt-3 grid gap-4 lg:grid-cols-3">
        <Card title="By role" padding="none">
          <ul className="divide-y divide-line">
            {(data?.byRole ?? []).map((r) => (
              <li key={r.role} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                <span className="capitalize">{r.role}</span>
                <span className="sx-tabular font-semibold">{r.count}</span>
              </li>
            ))}
            {(data?.byRole ?? []).length === 0 && <li className="px-3 py-6 text-center text-[13px] text-muted">Nobody on the books</li>}
          </ul>
        </Card>

        <Card title="By place" subtitle="How many, and how many sell" padding="none">
          <ul className="divide-y divide-line">
            {(data?.byLocation ?? []).map((r) => (
              <li key={r.code ?? r.name} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                <span className="truncate">{r.name}</span>
                <span className="sx-tabular shrink-0 text-muted">
                  <span className="font-semibold text-ink">{r.count}</span> · {r.salesmen} selling
                </span>
              </li>
            ))}
            {(data?.byLocation ?? []).length === 0 && <li className="px-3 py-6 text-center text-[13px] text-muted">Nobody placed</li>}
          </ul>
        </Card>

        <Card title="Visa renewals" subtitle="The queue, by window">
          <div className="flex flex-col gap-2.5">
            {(data?.visa ?? []).map((v) => (
              <ProgressBar key={v.label} label={v.label} value={v.count} valueLabel={String(v.count)}
                max={Math.max(1, ...(data?.visa ?? []).map((x) => x.count))}
                tone={v.label === "Already past" || v.label === "Inside 30 days" ? "bad" : v.label === "31 to 60 days" ? "warn" : "info"} />
            ))}
            {(data?.visa ?? []).length === 0 && <p className="py-4 text-center text-[13px] text-muted">No visa dates on record</p>}
          </div>
        </Card>
      </div>

      <Card className="mt-3" title="Who is off in the next month"
        subtitle="Approved leave that overlaps the next thirty days — the roster you actually have to cover">
        {(data?.upcomingLeave ?? []).length === 0
          ? <EmptyState title="Nobody booked off" description="No approved leave overlaps the next thirty days." compact />
          : (
            <ul className="divide-y divide-line">
              {(data?.upcomingLeave ?? []).map((l) => (
                <li key={l.ref} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[13px]">
                  <span className="min-w-0">
                    <span className="block font-semibold">{l.name}</span>
                    <span className="block text-[11.5px] text-muted">
                      {l.locationCode ?? "—"} · {l.kind} · {formatDate(l.from)} to {formatDate(l.to)}
                    </span>
                  </span>
                  <span className="sx-chip bg-cream text-ink">
                    {l.days} day{l.days === 1 ? "" : "s"}
                    {l.startsIn !== null && l.startsIn > 0 && <span className="opacity-70">starts in {l.startsIn}d</span>}
                    {l.startsIn !== null && l.startsIn <= 0 && <span className="opacity-70">off now</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
      </Card>

      {data?.asOf && <p className="mt-3 text-[12px] text-muted">Counted at <AsOfChip asOf={data.asOf} source="hr" /></p>}
    </>
  );
}

/* ----------------------------------------------------------- the drawer */

interface PersonView {
  person: {
    code: string; name: string; companyCode: string; locationCode: string | null;
    role: string; isSalesman: boolean; status: string; startedOn: string | null;
    endedOn: string | null; payBand: string | null; monthlyTarget: number | null;
    leaveDaysYear: number | null; leaveDaysTaken: number | null; leaveDaysLeft: number | null;
    visaExpiresOn: string | null; phone: string | null; visaDaysLeft: number | null;
    yearsOfService: number | null; managerCode: string | null; managerName: string | null;
  };
  reports: Array<{ code: string; name: string; role: string }>;
  signIn: { email: string } | null;
  attendance: { available: false; reason: string } | {
    available: true;
    days: Array<{ date: string; status: string; hours: number | null; lateMinutes: number | null }>;
    presentDays: number; absentDays: number; attendanceRate: number | null;
  };
  leave: Array<{ ref: string; kind: string; from: string; to: string; days: number; status: string; decidedBy: string | null }>;
  sales: { months: Array<{ month: string; value: number | null; lines: number }>; monthlyTarget: number | null } | null;
}

function PersonDrawer({ code, onClose }: { code: string; onClose: () => void }) {
  const { can, currency } = useAccess();
  const { data, loading } = useSx<PersonView>(code ? "hr/person" : null, { code });
  const [editing, setEditing] = React.useState(false);
  const [giving, setGiving] = React.useState(false);
  const p = data?.person;

  return (
    <>
      <Drawer open={!!code} onClose={onClose} wide
        title={p?.name ?? "Loading…"}
        description={p ? `${p.code} · ${p.role} · ${p.companyCode}${p.locationCode ? ` · ${p.locationCode}` : ""}` : undefined}
        footer={can("hr.manage") && p
          ? <Button icon={Pencil} onClick={() => setEditing(true)}>Change the record</Button>
          : undefined}>
        {loading && !p ? <EmptyState icon={UserRound} title="Reading the record" compact /> : p ? (
          <div className="flex flex-col gap-4">
            <KeyValueList>
              <KeyValueRow label="Status"><StatusPill kind="employee" status={p.status} /></KeyValueRow>
              <KeyValueRow label="Sign-in"
                action={!data?.signIn && can("hr.manage") && p.status !== "left"
                  ? <Button size="sm" onClick={() => setGiving(true)}>Give them a sign-in</Button> : undefined}>
                {data?.signIn ? data.signIn.email : "None: they cannot check in or book leave themselves"}
              </KeyValueRow>
              <KeyValueRow label="Started">{p.startedOn ? formatDate(p.startedOn) : "—"}</KeyValueRow>
              <KeyValueRow label="Years of service" mono><Num value={p.yearsOfService} decimals={1} /></KeyValueRow>
              <KeyValueRow label="Reports to">{p.managerName ?? "—"}</KeyValueRow>
              <KeyValueRow label="Pay band">{p.payBand ?? "—"}</KeyValueRow>
              <KeyValueRow label="Phone">{p.phone ?? "—"}</KeyValueRow>
              <KeyValueRow label="Leave left" mono>
                {p.leaveDaysLeft === null ? "—" : <>{p.leaveDaysLeft} of {p.leaveDaysYear}</>}
              </KeyValueRow>
              <KeyValueRow label="Visa expires">
                {p.visaExpiresOn
                  ? <span className={cx((p.visaDaysLeft ?? 999) <= 90 && "font-semibold text-warn-ink")}>
                      {formatDate(p.visaExpiresOn)}{p.visaDaysLeft !== null && ` · ${p.visaDaysLeft} days`}
                    </span>
                  : "—"}
              </KeyValueRow>
              {p.isSalesman && (
                <KeyValueRow label="Monthly target" mono>
                  <Money value={p.monthlyTarget} currency={currency} compact />
                </KeyValueRow>
              )}
            </KeyValueList>

            {data?.sales && (
              <ChartCard title="What they sell" subtitle="Six months, against their target" height={190}
                legend={[{ key: "value", label: "Sold", slot: 0 }]}
                summary="Monthly sales written by this person over the last six months.">
                <SxBarChart
                  height={190}
                  data={data.sales.months.map((m) => ({ x: shortMonth(m.month), value: m.value }))}
                  xKey="x"
                  series={[{ key: "value", label: "Sold", slot: 0 }]}
                  format={(v) => (v === null ? "—" : formatNumber(v))}
                />
              </ChartCard>
            )}

            <Card title="The last six weeks" padding="none"
              subtitle={data?.attendance.available
                ? `${data.attendance.presentDays} days in, ${data.attendance.absentDays} absent`
                : undefined}>
              {!data || !data.attendance.available
                ? <div className="p-3"><NeedsData reason={data && !data.attendance.available ? data.attendance.reason : ""} /></div>
                : (
                  <div className="flex flex-wrap gap-1 p-3">
                    {[...data.attendance.days].reverse().map((d) => (
                      <span key={d.date} title={`${d.date} · ${d.status}${d.lateMinutes ? ` · ${d.lateMinutes} min late` : ""}`}
                        className={cx("h-6 w-6 rounded",
                          d.status === "present" ? (d.lateMinutes ? "bg-warn-soft" : "bg-good-soft")
                            : d.status === "absent" ? "bg-bad-soft"
                            : d.status === "off" ? "bg-cream" : "bg-brand-soft")} />
                    ))}
                  </div>
                )}
            </Card>

            {data?.reports && data.reports.length > 0 && (
              <Card title="Their team" padding="none">
                <ul className="divide-y divide-line">
                  {data.reports.map((r) => (
                    <li key={r.code} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                      <span className="font-medium">{r.name}</span>
                      <span className="capitalize text-muted">{r.role}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            <Card title="Leave history" padding="none">
              {(data?.leave ?? []).length === 0
                ? <div className="px-3 py-6 text-center text-[13px] text-muted">No leave on record</div>
                : (
                  <ul className="divide-y divide-line">
                    {(data?.leave ?? []).map((l) => (
                      <li key={l.ref} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                        <span className="min-w-0">
                          <span className="block capitalize">{l.kind} · {l.days} day{l.days === 1 ? "" : "s"}</span>
                          <span className="block text-[11px] text-muted">{formatDate(l.from)} to {formatDate(l.to)}</span>
                        </span>
                        <StatusPill kind="leave" status={l.status} />
                      </li>
                    ))}
                  </ul>
                )}
            </Card>
          </div>
        ) : null}
      </Drawer>

      {p && <EditPerson person={p} open={editing} onClose={() => setEditing(false)} />}
      {p && giving && <GiveSignIn code={p.code} name={p.name} onClose={() => setGiving(false)} />}
    </>
  );
}

/* ------------------------------------------------------------- the writes */

function EditPerson({ person, open, onClose }: { person: PersonView["person"]; open: boolean; onClose: () => void }) {
  const [form, setForm] = React.useState(() => ({
    name: person.name, role: person.role, status: person.status,
    locationCode: person.locationCode ?? "", phone: person.phone ?? "",
    payBand: person.payBand ?? "", visaExpiresOn: person.visaExpiresOn ?? "",
    leaveDaysYear: person.leaveDaysYear, monthlyTarget: person.monthlyTarget,
  }));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const { data: locs } = useSx<{ rows: Array<{ code: string; name: string }> }>(open ? "locations/list" : null);

  React.useEffect(() => {
    if (open) {
      setForm({
        name: person.name, role: person.role, status: person.status,
        locationCode: person.locationCode ?? "", phone: person.phone ?? "",
        payBand: person.payBand ?? "", visaExpiresOn: person.visaExpiresOn ?? "",
        leaveDaysYear: person.leaveDaysYear, monthlyTarget: person.monthlyTarget,
      });
      setError(null);
    }
  }, [open, person]);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      await sxSend("POST", "hr/person/save", { code: person.code, ...form });
      mutateSx("hr/person");
      mutateSx("hr/people");
      mutateSx("hr/trends");
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That could not be saved.");
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} size="lg"
      title={`Change ${person.name}`}
      description="There is no salary here, and never will be — a pay band is as far as this product goes."
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={save} loading={busy}>Save</Button>
      </>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Name" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <TextField label="Phone" value={form.phone}
          onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        <SelectField label="Role" value={form.role}
          options={ROLES.map((r) => ({ value: r, label: r }))}
          onChange={(e) => setForm({ ...form, role: e.target.value })} />
        <SelectField label="Status" value={form.status}
          options={[{ value: "active", label: "active" }, { value: "on_leave", label: "on leave" }, { value: "left", label: "left" }]}
          onChange={(e) => setForm({ ...form, status: e.target.value })} />
        <SelectField label="Where they work" value={form.locationCode}
          options={[{ value: "", label: "Not placed" }, ...(locs?.rows ?? []).map((l) => ({ value: l.code, label: l.name }))]}
          onChange={(e) => setForm({ ...form, locationCode: e.target.value })} />
        <TextField label="Pay band" hint="A band, never a figure" value={form.payBand}
          onChange={(e) => setForm({ ...form, payBand: e.target.value })} />
        <TextField label="Visa expires" type="date" value={form.visaExpiresOn}
          onChange={(e) => setForm({ ...form, visaExpiresOn: e.target.value })} />
        <NumberField label="Leave days a year" value={form.leaveDaysYear}
          onChange={(v) => setForm({ ...form, leaveDaysYear: v })} />
        {(form.role === "salesman" || person.isSalesman) && (
          <NumberField label="Monthly target" value={form.monthlyTarget}
            onChange={(v) => setForm({ ...form, monthlyTarget: v })} />
        )}
      </div>
      {error && <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[12.5px] text-bad-ink">{error}</p>}
    </Modal>
  );
}

function BookLeave({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form, setForm] = React.useState({ employeeCode: "", kind: "annual", from: "", to: "", reason: "" });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const { data: people } = useSx<{ rows: Person[] }>(open ? "hr/people" : null, { status: "active", limit: 200 });

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const r = await sxSend<{ message: string }>("POST", "hr/leave/request", form);
      mutateSx("hr/leave");
      mutateSx("hr/overview");
      mutateSx("hr/trends");
      setDone(r.message);
      setForm({ employeeCode: "", kind: "annual", from: "", to: "", reason: "" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "That could not be booked.");
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={() => { setDone(null); onClose(); }}
      title="Book leave for somebody"
      description="Most of the counter has no login, so leave is raised for them here."
      footer={<>
        <Button variant="secondary" onClick={() => { setDone(null); onClose(); }}>Close</Button>
        <Button onClick={save} loading={busy} disabled={!form.employeeCode || !form.from || !form.to}>Raise it</Button>
      </>}>
      <div className="grid gap-3">
        <SelectField label="Who" value={form.employeeCode}
          options={[{ value: "", label: "Choose a person" },
            ...(people?.rows ?? []).map((p) => ({ value: p.code, label: `${p.name} \u00B7 ${p.locationCode ?? "\u2014"}` }))]}
          onChange={(e) => setForm({ ...form, employeeCode: e.target.value })} />
        <SelectField label="Kind" value={form.kind}
          options={LEAVE_KINDS.map((k) => ({ value: k, label: k }))}
          onChange={(e) => setForm({ ...form, kind: e.target.value })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="First day" type="date" value={form.from}
            onChange={(e) => setForm({ ...form, from: e.target.value })} />
          <TextField label="Last day" type="date" value={form.to}
            onChange={(e) => setForm({ ...form, to: e.target.value })} />
        </div>
        <TextField label="Why" hint="Optional" value={form.reason}
          onChange={(e) => setForm({ ...form, reason: e.target.value })} />
      </div>
      {done && <p className="mt-3 rounded-lg bg-good-soft px-3 py-2 text-[12.5px] text-good-ink">{done}</p>}
      {error && <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[12.5px] text-bad-ink">{error}</p>}
    </Modal>
  );
}

/** An employee's own sign-in: the Employee role, held to their company. */
function GiveSignIn({ code, name, onClose }: { code: string; name: string; onClose: () => void }) {
  const [email, setEmail] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [link, setLink] = React.useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string; setupPath: string }>("POST", "people/login", { employeeCode: code, email }, { idempotencyKey: true });
      setLink(`${window.location.origin}${out.setupPath}`);
      toast.success(out.message);
      mutateSx("hr/person");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`A sign-in for ${name}`}
      description="They will be able to check in and out, book leave and ask for papers, and see nothing else."
      footer={link ? <Button variant="primary" onClick={onClose}>Done</Button> : <>
        <Button onClick={onClose}>Back</Button>
        <Button variant="primary" loading={busy} disabled={!email.trim()} onClick={go}>Make the sign-in</Button>
      </>}>
      {link ? (
        <div className="flex flex-col gap-2 text-[13px]">
          <p>Send {name} this link. It lets them set a password once, within seven days. Nothing is emailed for you.</p>
          <p className="break-all rounded-lg border border-line bg-cream px-3 py-2 font-mono text-[12px]">{link}</p>
          <CopyButton value={link} label="Copy the link" />
        </div>
      ) : (
        <TextField label="Email address they will sign in with" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      )}
    </Modal>
  );
}
