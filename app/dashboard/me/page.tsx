"use client";
import * as React from "react";
import Link from "next/link";
import { LogIn, LogOut, MapPin, Router, Wifi, WifiOff } from "lucide-react";
import {
  Button, Card, ConfirmDialog, DataTable, EmptyState, KeyValueList, KeyValueRow, RequirePermission,
  SelectField, Stat, StatusPill, Tabs, TextField, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDate, formatDateShort, formatNumber, formatTime } from "@/lib/sx/format";
import { WarningList, type Warning } from "../hr/record";

interface Leave {
  ref: string; kind: string; kindLabel: string; from: string; to: string; days: number; status: string;
  requestedOn: string; decidedOn: string | null; decidedBy: string | null; reason: string | null; decisionNote: string | null;
}
interface Paper {
  ref: string; kind: string; kindLabel: string; addressedTo: string | null; purpose: string | null; neededBy: string | null;
  status: string; statusLabel: string; requestedAt: number; updatedAt: number | null; handledBy: string | null; hrNote: string | null;
}
interface Me {
  linked: boolean; message?: string; today: string;
  employee: { code: string; name: string; role: string; companyName: string; locationName: string | null };
  clock: {
    state: "in" | "out"; since: number | null; openFrom: string | null;
    events: Array<{ at: number; kind: string; location: string | null; verifiedBy: string | null; distance: number | null; reason: string | null; review: string | null }>;
    rule: string; fence: number; shiftStart: string; grace: number;
    here: { onStoreNetwork: boolean; location: string | null; ip: string | null; family: string | null; why: string | null; code: string };
    canTry: boolean; gpsPossible: boolean;
    shopsWithNetwork: string[]; shopsWithPosition: string[]; canRegisterNetwork: boolean;
  };
  attendance: Array<{ date: string; status: string; hours: number | null; lateMinutes: number | null; note: string | null }>;
  leaveBalance: { year: number | null; carried: number | null; taken: number | null; left: number | null; pending: number };
  leave: Leave[]; papers: Paper[]; warnings: Warning[];
  paperKinds: Array<{ key: string; label: string }>;
  leaveKinds: Array<{ key: string; label: string; backdated?: boolean; fromBalance?: boolean }>;
  sickBackdateDays: number;
}

export default function MyWorkplacePage() {
  return <RequirePermission perm="self.service"><Inner /></RequirePermission>;
}

const LEAVE_TONE: Record<string, "good" | "warn" | "bad" | "neutral" | "info"> = {
  requested: "info", approved: "good", refused: "bad", cancelled: "neutral",
};
const PAPER_TONE: Record<string, "good" | "warn" | "bad" | "neutral" | "info"> = {
  requested: "info", in_progress: "warn", ready: "good", collected: "neutral", refused: "bad", cancelled: "neutral",
};
const HOW: Record<string, string> = { network: "Store Wi-Fi", gps: "Location", hr: "Added by HR" };

function Inner() {
  const { data, loading, error } = useSx<Me>("people/me", undefined, { poll: 60_000 });
  const { me: account } = useAccess();
  const { data: team } = useSx<Team>(data ? "people/team" : null, undefined, { poll: 120_000 });
  return (
    <PageShell
      title="My workplace"
      section="People"
      noInsights
      subtitle={data?.linked ? `${data.employee.name} · ${data.employee.locationName ?? data.employee.companyName}` : "Check in, book leave and ask HR for papers."}
      explain={
        <>
          <strong>Checking in</strong> works when your phone is on the store&rsquo;s Wi-Fi, or, where
          your company allows it, when your phone&rsquo;s location shows you at the shop. Leave and
          paper requests go straight to HR, and you get a notification when they answer.
        </>
      }
    >
      {loading && !data ? null : error ? (
        <Card><EmptyState title="We could not load your workplace" description={errorMessage(error)} /></Card>
      ) : !data?.linked ? (
        <Card><EmptyState title="Not linked to an employee record yet" description={data?.message ?? ""} /></Card>
      ) : (
        <>
          {!account?.featuresOff?.includes("checkin") && <ClockCard me={data} />}
          <Tabs ariaLabel="My workplace" tabs={[
            { key: "time", label: "My time" },
            { key: "leave", label: "Leave" },
            { key: "papers", label: "Papers from HR" },
            { key: "warnings", label: "Warnings", hidden: data.warnings.length === 0, count: data.warnings.filter((w) => !w.ackAt && !w.withdrawnAt).length || undefined },
            { key: "team", label: "My team", hidden: !team?.isManager, count: team?.leave.filter((l) => l.status === "requested" && !l.managerDecision).length || undefined },
          ]}>
            {(tab) => tab === "leave" ? <LeaveTab me={data} /> : tab === "papers" ? <PapersTab me={data} />
              : tab === "warnings" ? <MyWarnings me={data} />
              : tab === "team" && team ? <TeamTab team={team} /> : <TimeTab me={data} />}
          </Tabs>
        </>
      )}
    </PageShell>
  );
}

/** With People (HR) switched off there is nobody to ask: what was asked stays readable. */
const useHrOn = () => !useAccess().me?.featuresOff?.includes("hr");

/* ------------------------------------------------------------ warnings */

function MyWarnings({ me }: { me: Me }) {
  const [busy, setBusy] = React.useState<number | null>(null);
  const acknowledge = async (id: number) => {
    setBusy(id);
    try {
      const out = await sxSend<{ message: string }>("POST", "people/me/warning/ack", { id });
      toast.success(out.message);
      mutateSx("people/me");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(null); }
  };
  return (
    <Card title="Your warnings" subtitle="Acknowledging means you have seen it, not that you agree." padding="none">
      <WarningList rows={me.warnings} who={{ name: me.employee.name, code: me.employee.code, companyName: me.employee.companyName }}
        actions={(w) => !w.ackAt && !w.withdrawnAt && <Button size="sm" variant="primary" loading={busy === w.id} onClick={() => acknowledge(w.id)}>I have read it</Button>} />
    </Card>
  );
}

/* ------------------------------------------------------------- my team */

interface Team {
  isManager: boolean;
  team: Array<{ code: string; name: string; role: string; today: string | null; lateMinutes: number }>;
  leave: Array<{ ref: string; name: string; label: string; from: string; to: string; days: number; status: string; reason: string | null; managerDecision: string | null; managerNote: string | null }>;
}

/** The people who report to you: who is in today, and leave HR is waiting for your word on. */
function TeamTab({ team }: { team: Team }) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [declining, setDeclining] = React.useState<Team["leave"][number] | null>(null);
  const [note, setNote] = React.useState("");
  const say = async (ref: string, decision: "supported" | "not_supported", why?: string) => {
    setBusy(ref);
    try {
      const out = await sxSend<{ message: string }>("POST", "people/team/leave", { ref, decision, note: why });
      toast.success(out.message);
      mutateSx("people/team");
      setDeclining(null); setNote("");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(null); }
  };
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <DataTable
        caption="Today"
        columns={[
          { key: "name", header: "Who", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.name}</span>
            <span className="block text-[12px] capitalize text-muted">{r.role}</span></span> },
          { key: "today", header: "", priority: 0, render: (r) => r.today
            ? <span className="flex items-center gap-2"><StatusPill kind="attendance" status={r.today} />{r.lateMinutes > 0 && <span className="text-[12px] text-warn-ink">{r.lateMinutes} min late</span>}</span>
            : <span className="text-[12px] text-muted">Not in yet</span> },
        ] as Array<Column<Team["team"][number]>>}
        rows={team.team} rowKey={(r) => r.code} empty={{ title: "Nobody reports to you" }}
      />
      <DataTable
        caption="Their leave"
        columns={[
          { key: "name", header: "Who", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.name}</span>
            <span className="block text-[12px] text-muted">{r.label} · {formatDateShort(r.from)} to {formatDateShort(r.to)} · {r.days} day{r.days === 1 ? "" : "s"}</span>
            {r.reason && <span className="block text-[12px] text-muted">{r.reason}</span>}</span> },
          { key: "status", header: "", priority: 0, render: (r) => r.status !== "requested" ? <StatusPill kind="leave" status={r.status} />
            : r.managerDecision ? <span className="text-[12px] text-muted">{r.managerDecision === "supported" ? "You support it" : "You do not support it"}; HR decides</span>
            : (
              <span className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" loading={busy === r.ref} onClick={() => say(r.ref, "supported")}>We can cover it</Button>
                <Button size="sm" disabled={busy === r.ref} onClick={() => setDeclining(r)}>We cannot</Button>
              </span>
            ) },
        ] as Array<Column<Team["leave"][number]>>}
        rows={team.leave} rowKey={(r) => r.ref} empty={{ title: "No leave asked for", description: "When somebody in your team books leave, you are asked whether the shop can cover it." }}
      />
      <ConfirmDialog open={declining !== null} onClose={() => { setDeclining(null); setNote(""); }} confirmLabel="Tell HR"
        title={`Why can ${declining?.name ?? "they"} not be covered?`}
        message={<span className="block">
          <span className="mb-2 block">HR reads this before deciding.</span>
          <TextField label="Reason" required value={note} onChange={(e) => setNote(e.target.value)} />
        </span>}
        onConfirm={async () => { if (declining) await say(declining.ref, "not_supported", note); }} />
    </div>
  );
}

/* ------------------------------------------------------------ the clock */

type Fix = { lat: number; lng: number; accuracy: number } | { locationError: "denied" | "unavailable" };

/** Ask the phone where it is. A refusal or a failure is sent too, so the answer can say which. */
function position(): Promise<Fix> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) { resolve({ locationError: "unavailable" }); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      (err) => resolve({ locationError: err.code === err.PERMISSION_DENIED ? "denied" : "unavailable" }),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 },
    );
  });
}

function eventPill(e: Me["clock"]["events"][number]): { tone: "good" | "warn" | "bad" | "neutral"; label: string } {
  if (e.review === "voided") return { tone: "neutral", label: "Voided by HR" };
  if (e.review === "rejected") return { tone: "bad", label: "Not accepted by HR" };
  if (e.review === "pending") return { tone: "warn", label: e.verifiedBy === "gps" ? "Location, HR to check" : "HR to check" };
  if (e.review === "accepted") return { tone: "good", label: "Accepted by HR" };
  return e.verifiedBy ? { tone: "good", label: HOW[e.verifiedBy] ?? e.verifiedBy } : { tone: "warn", label: "HR to check" };
}

function ClockCard({ me }: { me: Me }) {
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const c = me.clock;
  const firstIn = c.events.find((e) => e.kind === "in" && e.review !== "voided" && e.review !== "rejected");
  const next = c.state === "in" ? "out" : "in";

  const go = async () => {
    setBusy(true); setProblem(null);
    try {
      /* On the store's Wi-Fi the network is proof enough; otherwise ask the
         phone where it is, where the company's rule allows that. */
      const pos = !c.here.onStoreNetwork && c.gpsPossible ? await position() : {};
      const out = await sxSend<{ message: string; duplicate?: boolean; needsReview?: boolean }>(
        "POST", "people/me/clock", { kind: next, ...pos }, { idempotencyKey: true });
      if (out.duplicate) toast.info(out.message); else toast.success(out.message);
      mutateSx("people/me");
    } catch (e) { setProblem(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const network = c.here.onStoreNetwork
    ? `On ${c.here.location}'s Wi-Fi${c.here.family ? ` (${c.here.family})` : ""}.`
    : c.gpsPossible
      ? "Not on a store Wi-Fi. We will ask your phone where it is."
      : c.here.why ?? "Not on a store Wi-Fi.";

  return (
    <Card className="mb-4">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <p className="text-[12px] font-semibold text-muted">{formatDate(me.today)}</p>
          <p className="mt-1 text-[22px] font-bold tracking-[-0.4px]">
            {c.state === "in"
              ? `Checked in since ${c.openFrom ? `${formatDateShort(c.openFrom)}, ` : ""}${formatTime(c.since)}`
              : firstIn ? "Checked out" : "Not checked in yet"}
          </p>
          <p className={cx("mt-1 flex items-start gap-1.5 text-[13px]", c.here.onStoreNetwork ? "text-good-ink" : "text-muted")}>
            {c.here.onStoreNetwork ? <Wifi size={15} className="mt-0.5 shrink-0" aria-hidden /> : <WifiOff size={15} className="mt-0.5 shrink-0" aria-hidden />}
            <span>{network}</span>
          </p>
          {!c.here.onStoreNetwork && c.gpsPossible && c.here.why && (
            <p className="mt-1 text-[12px] text-muted">{c.here.why}</p>
          )}
          {!c.here.onStoreNetwork && c.here.ip && (
            <p className="mt-1 text-[12px] text-muted">This device&rsquo;s address: <span className="font-mono">{c.here.ip}</span>{c.here.family ? ` (${c.here.family})` : ""}</p>
          )}
          {!c.canTry && c.state === "in" && (
            <p className="mt-1 text-[12px] text-muted">Already gone home? HR can add your check-out time from Check-ins.</p>
          )}
          <p className="mt-1 text-[12px] text-muted">The day starts at {c.shiftStart}; {c.grace} minutes&rsquo; grace.</p>
          {c.canRegisterNetwork && !c.here.onStoreNetwork && (
            <Link href="/dashboard/people/networks" className="sx-focus mt-2 inline-flex items-center gap-1.5 rounded text-[13px] font-semibold text-brand-deep underline">
              <Router size={14} aria-hidden />Register this shop&rsquo;s Wi-Fi
            </Link>
          )}
        </div>
        <Button variant="primary" size="lg" icon={next === "in" ? LogIn : LogOut} loading={busy} onClick={go}
          disabled={!c.canTry && c.rule !== "flag"}>
          {next === "in" ? "Check in" : "Check out"}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="mt-3 flex gap-2 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">
          <MapPin size={16} className="mt-0.5 shrink-0" aria-hidden />{problem}
        </p>
      )}
      {c.events.length > 0 && (
        <ul className="mt-4 divide-y divide-line rounded-lg border border-line text-[13px]">
          {c.events.map((e) => {
            const pill = eventPill(e);
            return (
              <li key={`${e.at}-${e.kind}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className={cx(e.review === "voided" || e.review === "rejected" ? "text-muted line-through" : "")}>
                  <span className="font-semibold">{e.kind === "in" ? "In" : "Out"}</span> at {formatTime(e.at)}{e.location ? ` · ${e.location}` : ""}
                </span>
                <StatusPill tone={pill.tone} label={pill.label} />
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------- my time */

function TimeTab({ me }: { me: Me }) {
  const days = me.attendance;
  const present = days.filter((d) => d.status === "present").length;
  const late = days.filter((d) => (d.lateMinutes ?? 0) > 0).length;
  const hours = days.reduce((a, d) => a + (d.hours ?? 0), 0);
  return (
    <>
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Stat label="Days in, last 30" value={formatNumber(present)} />
        <Stat label="Days late" value={formatNumber(late)} />
        <Stat label="Hours recorded" value={formatNumber(Math.round(hours))} />
      </div>
      <Card title="The last thirty days" padding="none">
        <DataTable caption="My attendance" className="border-0 shadow-none"
          columns={[
            { key: "date", header: "Day", priority: 0, render: (r) => formatDate(r.date) },
            { key: "status", header: "", priority: 1, render: (r) => <StatusPill kind="attendance" status={r.status} /> },
            { key: "hours", header: "Hours", priority: 2, numeric: true, render: (r) => (r.hours === null ? "—" : r.hours.toFixed(1)) },
            { key: "late", header: "Late", priority: 3, numeric: true, render: (r) => ((r.lateMinutes ?? 0) > 0 ? `${r.lateMinutes} min` : "—") },
          ] as Array<Column<Me["attendance"][number]>>}
          rows={days} rowKey={(r) => r.date} pageSize={10}
          empty={{ title: "Nothing recorded yet", description: "Each day you check in appears here." }} />
      </Card>
    </>
  );
}

/* --------------------------------------------------------------- leave */

function LeaveTab({ me }: { me: Me }) {
  const hrOn = useHrOn();
  const [kind, setKind] = React.useState("annual");
  /* which kinds may be booked for days already gone comes from Settings */
  const backdated = me.leaveKinds.find((k) => k.key === kind)?.backdated ?? false;
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [cancel, setCancel] = React.useState<Leave | null>(null);
  const b = me.leaveBalance;
  const days = from && to && to >= from ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 : null;

  const send = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "people/me/leave", { kind, from, to, reason }, { idempotencyKey: true });
      toast.success(out.message);
      setFrom(""); setTo(""); setReason("");
      mutateSx("people/me");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const doCancel = async () => {
    if (!cancel) return;
    try {
      const out = await sxSend<{ message: string }>("POST", "people/me/leave/cancel", { ref: cancel.ref });
      toast.success(out.message);
      mutateSx("people/me");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setCancel(null); }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[22rem_1fr]">
      <div className="flex flex-col gap-4">
        <Card title="Your annual leave">
          <KeyValueList>
            <KeyValueRow label="Days a year" mono>{b.year === null ? "Not set" : formatNumber(b.year)}</KeyValueRow>
            {!!b.carried && <KeyValueRow label="Carried from last year" mono>{formatNumber(b.carried)}</KeyValueRow>}
            <KeyValueRow label="Taken" mono>{formatNumber(b.taken ?? 0)}</KeyValueRow>
            <KeyValueRow label="Left" mono>{b.left === null ? "—" : formatNumber(b.left)}</KeyValueRow>
            <KeyValueRow label="Waiting for HR" mono>{formatNumber(b.pending)}</KeyValueRow>
          </KeyValueList>
        </Card>
        {hrOn && <Card title="Book leave" subtitle="HR is told straight away.">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <SelectField label="Kind of leave" value={kind} onChange={(e) => setKind(e.target.value)}
              options={me.leaveKinds.map((k) => ({ value: k.key, label: k.label }))} />
            <div className="grid grid-cols-2 gap-3">
              <TextField label="First day" type="date" required value={from} onChange={(e) => setFrom(e.target.value)}
                min={backdated ? undefined : me.today} />
              <TextField label="Last day" type="date" required value={to} onChange={(e) => setTo(e.target.value)} min={from || undefined} />
            </div>
            <TextField label={kind === "annual" ? "Note for HR (optional)" : "Why"} required={kind !== "annual"}
              value={reason} onChange={(e) => setReason(e.target.value)}
              hint={backdated ? `Can be booked up to ${me.sickBackdateDays} days back.` : undefined} />
            {days !== null && (
              <p className={cx("text-[12px]", kind === "annual" && b.left !== null && days > b.left ? "font-semibold text-warn-ink" : "text-muted")}>
                {days} day{days === 1 ? "" : "s"}{kind === "annual" && b.left !== null && days > b.left ? `, more than the ${b.left} you have left` : ""}.
              </p>
            )}
            <Button type="submit" variant="primary" loading={busy} disabled={!from || !to}>Send to HR</Button>
          </form>
        </Card>}
      </div>
      <Card title="Your requests" padding="none">
        <DataTable caption="My leave requests" className="border-0 shadow-none"
          columns={[
            { key: "kind", header: "Leave", priority: 0, render: (r) => <span className="block">
              <span className="font-medium">{r.kindLabel}</span>
              <span className="block text-[12px] text-muted">{formatDateShort(r.from)} to {formatDateShort(r.to)} &middot; {r.days} day{r.days === 1 ? "" : "s"}</span>
            </span> },
            { key: "status", header: "", priority: 1, render: (r) => <span className="block">
              <StatusPill tone={LEAVE_TONE[r.status] ?? "neutral"} label={r.status === "requested" ? "Waiting for HR" : r.status[0].toUpperCase() + r.status.slice(1)} />
              {r.decisionNote && <span className="mt-1 block text-[12px] text-muted">{r.decisionNote}</span>}
            </span> },
            { key: "ref", header: "", priority: 2, render: (r) => (hrOn && (r.status === "requested" || (r.status === "approved" && r.from > me.today)))
              ? <Button size="sm" onClick={() => setCancel(r)}>Cancel</Button> : <span className="text-[12px] text-muted">{r.ref}</span> },
          ] as Array<Column<Leave>>}
          rows={me.leave} rowKey={(r) => r.ref} pageSize={10}
          empty={{ title: "No leave booked", description: hrOn ? "Book it on the left; it goes to HR." : undefined }} />
      </Card>
      <ConfirmDialog open={!!cancel} onClose={() => setCancel(null)} onConfirm={doCancel}
        title={`Cancel ${cancel?.ref ?? ""}?`}
        message={cancel ? `${cancel.kindLabel}, ${formatDateShort(cancel.from)} to ${formatDateShort(cancel.to)}. HR will be told.` : ""}
        confirmLabel="Cancel the leave" />
    </div>
  );
}

/* -------------------------------------------------------------- papers */

function PapersTab({ me }: { me: Me }) {
  const hrOn = useHrOn();
  const [kind, setKind] = React.useState("");
  const [addressedTo, setAddressedTo] = React.useState("");
  const [purpose, setPurpose] = React.useState("");
  const [neededBy, setNeededBy] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "people/me/papers", { kind, addressedTo, purpose, neededBy }, { idempotencyKey: true });
      toast.success(out.message);
      setKind(""); setAddressedTo(""); setPurpose(""); setNeededBy("");
      mutateSx("people/me");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const cancel = async (ref: string) => {
    try {
      const out = await sxSend<{ message: string }>("POST", "people/me/papers/cancel", { ref });
      toast.success(out.message);
      mutateSx("people/me");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <div className={hrOn ? "grid gap-4 xl:grid-cols-[22rem_1fr]" : ""}>
      {hrOn && <Card title="Ask HR for a paper" subtitle="You will get a notification when it is ready.">
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <SelectField label="Which paper" value={kind} onChange={(e) => setKind(e.target.value)} placeholder="Choose one"
            options={me.paperKinds.map((k) => ({ value: k.key, label: k.label }))} />
          <TextField label="Addressed to (optional)" value={addressedTo} onChange={(e) => setAddressedTo(e.target.value)}
            hint="A bank, an embassy, or leave empty for 'to whom it may concern'." />
          <TextField label="What it is for (optional)" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          <TextField label="Needed by (optional)" type="date" value={neededBy} min={me.today} onChange={(e) => setNeededBy(e.target.value)} />
          <Button type="submit" variant="primary" loading={busy} disabled={!kind}>Send to HR</Button>
        </form>
      </Card>}
      <Card title="Your papers" padding="none">
        <DataTable caption="My paper requests" className="border-0 shadow-none"
          columns={[
            { key: "kind", header: "Paper", priority: 0, render: (r) => <span className="block">
              <span className="font-medium">{r.kindLabel}</span>
              <span className="block text-[12px] text-muted">
                Asked {formatDateShort(r.requestedAt)}{r.addressedTo ? ` · for ${r.addressedTo}` : ""}{r.neededBy ? ` · by ${formatDateShort(r.neededBy)}` : ""}
              </span>
            </span> },
            { key: "status", header: "", priority: 1, render: (r) => <span className="block">
              <StatusPill tone={PAPER_TONE[r.status] ?? "neutral"} label={r.statusLabel} />
              {r.hrNote && <span className="mt-1 block text-[12px] text-muted">{r.hrNote}</span>}
            </span> },
            { key: "ref", header: "", priority: 2, render: (r) => (hrOn && (r.status === "requested" || r.status === "in_progress"))
              ? <Button size="sm" onClick={() => cancel(r.ref)}>Cancel</Button> : <span className="text-[12px] text-muted">{r.ref}</span> },
          ] as Array<Column<Paper>>}
          rows={me.papers} rowKey={(r) => r.ref} pageSize={10}
          empty={{ title: "Nothing asked for yet" }} />
      </Card>
    </div>
  );
}
