"use client";
import * as React from "react";
import { Check, X } from "lucide-react";
import {
  Button, Card, DataTable, Modal, RequirePermission, SelectField, Stat, StatusPill, Tabs, TextField, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatDateShort, formatNumber } from "@/lib/sx/format";

interface Who { employee: string; name: string; company: string; location: string | null }
interface Leave extends Who {
  ref: string; kindLabel: string; kind: string; from: string; to: string; days: number; status: string;
  requestedOn: string; reason: string | null; requestedBy: string | null; decidedBy: string | null; decidedOn: string | null;
  decisionNote: string | null; left?: number | null; spendsBalance?: boolean;
}
interface Paper extends Who {
  ref: string; kindLabel: string; addressedTo: string | null; purpose: string | null; neededBy: string | null;
  status: string; statusLabel: string; requestedAt: number; handledBy: string | null; hrNote: string | null;
  /** Where it may go next: a paper request only moves forward. */
  next: string[];
}
interface Inbox {
  leave: Leave[]; papers: Paper[]; decided: Leave[];
  counts: { leave: number; papers: number; ready: number };
  canManage: boolean; statuses: Array<{ key: string; label: string }>;
  emptyReason: string | null;
}

const PAPER_TONE: Record<string, "good" | "warn" | "bad" | "neutral" | "info"> = {
  requested: "info", in_progress: "warn", ready: "good", collected: "neutral", refused: "bad", cancelled: "neutral",
};

export default function RequestsPage() {
  return <RequirePermission perm="hr.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values } = useParams(["ref"]);
  const { data, loading } = useSx<Inbox>("people/inbox", undefined, { poll: 60_000 });
  const [deciding, setDeciding] = React.useState<{ row: Leave; decision: "approved" | "refused" } | null>(null);
  const [paper, setPaper] = React.useState<Paper | null>(null);

  return (
    <PageShell
      title="Leave and paper requests"
      section="People"
      noInsights
      subtitle="What employees have asked for, oldest first."
      explain={
        <>
          Employees book leave and ask for papers from <strong>My workplace</strong>. Everyone who
          handles HR for that company gets a notification; whoever answers, the employee is told.
          A refusal always carries a reason, because the employee reads it.
        </>
      }
    >
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Stat label="Leave waiting" hero value={formatNumber(data?.counts.leave ?? null)} loading={loading} />
        <Stat label="Papers to prepare" value={formatNumber(data?.counts.papers ?? null)} loading={loading} />
        <Stat label="Papers ready to collect" value={formatNumber(data?.counts.ready ?? null)} loading={loading} />
      </div>
      <Tabs ariaLabel="Requests" tabs={[
        { key: "leave", label: `Leave${data ? ` (${data.counts.leave})` : ""}` },
        { key: "papers", label: `Papers${data ? ` (${data.counts.papers})` : ""}` },
        { key: "decided", label: "Decided" },
      ]}>
        {(tab) => tab === "papers" ? (
          <Card padding="none">
            <DataTable caption="Paper requests" className="border-0 shadow-none"
              columns={[
                { key: "name", header: "Who", priority: 0, render: (r) => <span className={cx("block", values.ref === r.ref && "font-semibold")}>
                  <span className="font-medium">{r.name}</span>
                  <span className="block text-[12px] text-muted">{r.company} &middot; {r.ref}</span></span> },
                { key: "kind", header: "Paper", priority: 1, render: (r) => <span className="block">
                  {r.kindLabel}
                  <span className="block text-[12px] text-muted">{[r.addressedTo && `For ${r.addressedTo}`, r.purpose].filter(Boolean).join(" · ") || "—"}</span></span> },
                { key: "needed", header: "Needed by", priority: 3, render: (r) => r.neededBy ? formatDateShort(r.neededBy) : "—" },
                { key: "asked", header: "Asked", priority: 4, render: (r) => formatDateShort(r.requestedAt) },
                { key: "status", header: "", priority: 2, render: (r) => <StatusPill tone={PAPER_TONE[r.status] ?? "neutral"} label={r.statusLabel} /> },
                { key: "act", header: "", priority: 1, render: (r) => data?.canManage && r.next.length > 0
                  ? <Button size="sm" onClick={() => setPaper(r)}>Update</Button> : null },
              ] as Array<Column<Paper>>}
              rows={data?.papers} rowKey={(r) => r.ref} loading={loading} pageSize={15}
              empty={{ title: "Nobody has asked for a paper", description: data?.emptyReason ?? undefined }} />
          </Card>
        ) : tab === "decided" ? (
          <Card padding="none">
            <DataTable caption="Decided leave" className="border-0 shadow-none"
              columns={leaveColumns(values.ref).concat([
                { key: "status", header: "", priority: 1, render: (r) => <span className="block">
                  <StatusPill kind="leave" status={r.status} />
                  <span className="block text-[12px] text-muted">{r.decidedBy ? `${r.decidedBy}, ${formatDateShort(r.decidedOn)}` : ""}{r.decisionNote ? ` · ${r.decisionNote}` : ""}</span>
                </span> },
              ])}
              rows={data?.decided} rowKey={(r) => r.ref} loading={loading} pageSize={15}
              empty={{ title: "Nothing decided yet", description: data?.emptyReason ?? undefined }} />
          </Card>
        ) : (
          <Card padding="none">
            <DataTable caption="Leave waiting for a decision" className="border-0 shadow-none"
              columns={leaveColumns(values.ref).concat([
                { key: "left", header: "Days left", priority: 3, numeric: true, render: (r) => (r.left === null || r.left === undefined ? "—"
                  : <span className={cx(r.kind === "annual" && r.days > r.left && "font-semibold text-warn-ink")}>{formatNumber(r.left)}</span>) },
                { key: "act", header: "", priority: 1, render: (r) => data?.canManage ? (
                  <span className="flex gap-1.5">
                    <Button size="sm" variant="primary" icon={Check} onClick={() => setDeciding({ row: r, decision: "approved" })}>Approve</Button>
                    <Button size="sm" icon={X} onClick={() => setDeciding({ row: r, decision: "refused" })}>Refuse</Button>
                  </span>) : null },
              ])}
              rows={data?.leave} rowKey={(r) => r.ref} loading={loading} pageSize={15}
              empty={{ title: "No leave waiting", description: data?.emptyReason ?? "When an employee books leave it appears here, and you get a notification." }} />
          </Card>
        )}
      </Tabs>
      {deciding && <DecideModal {...deciding} onClose={() => setDeciding(null)} />}
      {paper && data && <PaperModal row={paper} statuses={data.statuses} onClose={() => setPaper(null)} />}
    </PageShell>
  );
}

function leaveColumns(highlight: string): Array<Column<Leave>> {
  return [
    { key: "name", header: "Who", priority: 0, render: (r) => <span className={cx("block", highlight === r.ref && "font-semibold")}>
      <span className="font-medium">{r.name}</span>
      <span className="block text-[12px] text-muted">{r.company} &middot; {r.ref}{r.requestedBy && r.requestedBy !== "self" ? ` · raised by ${r.requestedBy}` : ""}</span></span> },
    { key: "kind", header: "Leave", priority: 1, render: (r) => <span className="block">
      {r.kindLabel}, {r.days} day{r.days === 1 ? "" : "s"}
      <span className="block text-[12px] text-muted">{formatDateShort(r.from)} to {formatDateShort(r.to)}</span></span> },
    { key: "reason", header: "Their reason", priority: 4, render: (r) => r.reason ?? "—" },
  ];
}

function DecideModal({ row, decision, onClose }: { row: Leave; decision: "approved" | "refused"; onClose: () => void }) {
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "hr/leave/decide", { ref: row.ref, decision, reason: note }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("people/inbox"); mutateSx("hr");
      onClose();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`${decision === "approved" ? "Approve" : "Refuse"} ${row.name}'s leave`}
      description={`${row.kindLabel}, ${formatDateShort(row.from)} to ${formatDateShort(row.to)}: ${row.days} day${row.days === 1 ? "" : "s"}.`
        + (decision === "approved" ? (row.kind === "annual" ? " The days come off their annual leave." : " It does not touch their annual leave.") : "")}
      footer={<>
        <Button onClick={onClose}>Back</Button>
        <Button variant="primary" loading={busy} disabled={decision === "refused" && !note.trim()} onClick={go}>
          {decision === "approved" ? "Approve" : "Refuse"}
        </Button>
      </>}>
      <TextField label={decision === "refused" ? "Why (the employee reads this)" : "Note for the employee (optional)"}
        required={decision === "refused"} value={note} onChange={(e) => setNote(e.target.value)} />
    </Modal>
  );
}

function PaperModal({ row, statuses, onClose }: { row: Paper; statuses: Inbox["statuses"]; onClose: () => void }) {
  const [status, setStatus] = React.useState(row.next[0] ?? "");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const out = await sxSend<{ message: string }>("POST", "people/papers/update", { ref: row.ref, status, note }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("people/inbox");
      onClose();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`${row.kindLabel} for ${row.name}`}
      description={`${row.ref} · now ${row.statusLabel.toLowerCase()}`}
      footer={<>
        <Button onClick={onClose}>Back</Button>
        <Button variant="primary" loading={busy} disabled={status === "refused" && !note.trim()} onClick={go}>Save</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <SelectField label="What has happened to it" value={status} onChange={(e) => setStatus(e.target.value)}
          options={statuses.filter((s) => row.next.includes(s.key)).map((s) => ({ value: s.key, label: s.label }))} />
        <TextField label={status === "refused" ? "Why (the employee reads this)" : "Note for the employee (optional)"}
          required={status === "refused"} value={note} onChange={(e) => setNote(e.target.value)}
          hint={status === "ready" ? "For example: collect it from the office after 2 pm." : undefined} />
      </div>
    </Modal>
  );
}
