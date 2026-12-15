"use client";
import * as React from "react";
import { Phone } from "lucide-react";
import {
  AsOfChip, Button, DataTable, Modal, Money, Num, ProgressBar,
  RequirePermission, SearchBox, SelectField, Stat, StatusPill, Tabs, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatDateShort, formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

interface Account {
  code: string; name: string; type: string; tier: string | null; region: string | null;
  status: string; terms: string | null; ownerName: string | null;
  creditLimit: number | null; creditUsed: number | null; creditLeft: number | null;
  overCredit: boolean; overdueValue: number | null; creditReason: string | null;
  consignment: boolean; lastOrderOn: string | null; lastContactOn: string | null;
  nextFollowupOn: string | null; openTasks: number; sites: number; link: { href: string };
}

const TYPE_LABEL: Record<string, string> = {
  workshop: "Workshop", garage: "Garage", fleet: "Fleet", dealer: "Dealer",
  retail_chain: "Retail chain", counter_cash: "Counter / cash",
};

export default function AccountsPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set, clear, any } = useParams(["tab", "q", "type", "tier", "region", "status", "mine", "log"]);
  return (
    <PageShell
      title="Accounts"
      section="Customers"
      subtitle="Every customer as a relationship, not just a ledger line."
      explain={
        <>
          Credit limit and exposure come from the ERP. Where it is not connected for a
          customer, they read <strong>&ldquo;not connected&rdquo;</strong> rather than zero &mdash;
          an account with no limit on record is not an account with no credit.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Account views" tabs={[
        { key: "all", label: "All accounts" },
        { key: "followups", label: "My follow-ups" },
      ]}>
        {(tab) => tab === "followups"
          ? <Followups onLog={(code) => set({ log: code })} />
          : <AccountList values={values} set={set} clear={clear} any={any} />}
      </Tabs>
      <LogActivity code={values.log} onClose={() => set({ log: "" })} />
    </PageShell>
  );
}

function AccountList({ values, set, clear, any }:
  { values: Record<string, string>; set: (p: Record<string, string>) => void; clear: () => void; any: boolean }) {
  const { currency, can } = useAccess();
  const { data, loading, error, refresh } = useSx<{
    rows: Account[]; total: number; asOf: string;
    /* counted on the server over every account in view, by the shared
       definition, so it matches Today and the priority list */
    overCreditLimit: number | null; overCreditLimitReason: string | null;
    hasData: boolean;
  }>(
    "accounts/list", { q: values.q, type: values.type, tier: values.tier, region: values.region, status: values.status, mine: values.mine, limit: 50 });

  const overCredit = data?.overCreditLimit ?? null;
  const filtered = Boolean(values.q || values.type || values.tier || values.region || values.status || values.mine);

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Accounts" value={data && !data.hasData ? null : <Num value={data?.total ?? null} />}
          reason="No customers have been loaded yet." loading={loading} />
        <Stat label="Over their credit limit" value={overCredit === null ? null : <Num value={overCredit} />}
          reason={data?.overCreditLimitReason ?? undefined} loading={loading}
          status={overCredit === null ? undefined : overCredit > 0 ? "bad" : "good"} href={sxHref.priority({ list: "over_credit" })} />
        <Stat label="Needing attention"
          value={<Num value={(data?.rows ?? []).filter((r) => r.status === "at_risk" || r.status === "dormant").length} />}
          loading={loading} />
        <Stat label="With a follow-up due"
          value={<Num value={(data?.rows ?? []).filter((r) => r.nextFollowupOn).length} />} loading={loading} />
      </div>

      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })} placeholder="Search by name or code" />
        <SelectField label="Type" value={values.type} onChange={(e) => set({ type: e.target.value })}
          placeholder="Every type" className="md:w-40"
          options={Object.entries(TYPE_LABEL).map(([v, l]) => ({ value: v, label: l }))} />
        <SelectField label="Tier" value={values.tier} onChange={(e) => set({ tier: e.target.value })}
          placeholder="Every tier" className="md:w-28"
          options={["A", "B", "C"].map((t) => ({ value: t, label: t }))} />
        <SelectField label="Status" value={values.status} onChange={(e) => set({ status: e.target.value })}
          placeholder="Any status" className="md:w-40"
          options={[{ value: "active", label: "Active" }, { value: "at_risk", label: "Needs attention" },
            { value: "dormant", label: "Dormant" }, { value: "new", label: "New" }]} />
        <label className="flex min-h-[44px] items-center gap-2 text-[13px] md:min-h-0">
          <input type="checkbox" checked={values.mine === "1"} className="sx-focus"
            onChange={(e) => set({ mine: e.target.checked ? "1" : "" })} />
          Mine only
        </label>
        {any && <Button size="sm" variant="ghost" onClick={clear}>Clear filters</Button>}
      </div>

      <DataTable
        caption="Customer accounts"
        columns={[
          { key: "name", header: "Customer", priority: 0, sortable: true, sortValue: (r) => r.name,
            render: (r) => <span className="block"><span className="font-medium">{r.name}</span>
              <span className="block text-[12px] text-muted">{r.code} · {TYPE_LABEL[r.type] ?? r.type}</span></span> },
          { key: "status", header: "Status", priority: 1, render: (r) => <StatusPill kind="customer" status={r.status} help /> },
          { key: "tier", header: "Tier", priority: 5, render: (r) => r.tier ?? "—" },
          { key: "region", header: "Region", priority: 6, render: (r) => r.region ?? "—" },
          { key: "ownerName", header: "Owner", priority: 4, render: (r) => r.ownerName ?? <span className="text-muted">Nobody</span> },
          ...(can("sales.view") ? [{
            key: "credit", header: "Credit", priority: 2, numeric: true,
            render: (r: Account) => r.creditLimit === null
              ? <span className="text-muted" title={r.creditReason ?? ""}>Not connected</span>
              : <span className="block">
                  <span className={cx("sx-tabular", r.overCredit && "font-semibold text-bad-ink")}>
                    {formatNumber(r.creditUsed ?? 0)} / {formatNumber(r.creditLimit)}
                  </span>
                  <ProgressBar label="" value={r.creditUsed} max={r.creditLimit}
                    valueLabel="" tone={r.overCredit ? "bad" : (r.creditUsed ?? 0) / r.creditLimit > 0.9 ? "warn" : "good"} />
                </span>,
          }] : []),
          { key: "overdueValue", header: "Overdue", numeric: true,
            render: (r) => r.overdueValue === null
              ? <span className="text-muted">&mdash;</span>
              : <Money value={r.overdueValue} currency={currency} compact /> },
          { key: "lastOrderOn", header: "Last order", priority: 3,
            render: (r) => r.lastOrderOn ? formatDateShort(r.lastOrderOn) : <span className="text-muted">Never</span> },
          { key: "openTasks", header: "Open tasks", numeric: true, render: (r) => <Num value={r.openTasks} /> },
        ] as Array<Column<Account>>}
        rows={data?.rows} rowKey={(r) => r.code}
        rowHref={(r) => sxHref.customers({ code: r.code })}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        filtered={filtered} hasData={data?.hasData}
        empty={{ title: "No accounts yet", description: "Customers appear here once the customer list is loaded." }}
      />
      <AsOfChip asOf={data?.asOf} source="crm" className="mt-3" />
    </>
  );
}

function Followups({ onLog }: { onLog: (code: string) => void }) {
  const { data, loading } = useSx<{
    rows: Array<{ code: string; name: string; nextFollowupOn: string; lastContactOn: string | null;
      status: string; region: string | null; overdue: boolean; link: { href: string } }>;
    total: number;
  }>("crm/followups");

  return (
    <DataTable
      caption="Your follow-ups"
      columns={[
        { key: "name", header: "Customer", priority: 0, render: (r) => r.name },
        { key: "nextFollowupOn", header: "Follow up on", priority: 1, sortable: true, sortValue: (r) => r.nextFollowupOn,
          render: (r) => <span className={cx(r.overdue && "font-semibold text-bad-ink")}>
            {formatDateShort(r.nextFollowupOn)}{r.overdue ? " (overdue)" : ""}
          </span> },
        { key: "lastContactOn", header: "Last spoke", priority: 2,
          render: (r) => r.lastContactOn ? formatDateShort(r.lastContactOn) : <span className="text-muted">Never</span> },
        { key: "status", header: "Status", priority: 3, render: (r) => <StatusPill kind="customer" status={r.status} /> },
        { key: "actions", header: "", render: (r) => (
          <Button size="sm" icon={Phone} onClick={(e) => { e.stopPropagation(); onLog(r.code); }}>Log a call</Button>
        ) },
      ]}
      rows={data?.rows} rowKey={(r) => r.code} rowHref={(r) => r.link.href}
      loading={loading} total={data?.total}
      empty={{ title: "No follow-ups", description: "Set one when you log an activity on a customer." }}
    />
  );
}

function LogActivity({ code, onClose }: { code: string; onClose: () => void }) {
  const [kind, setKind] = React.useState("call");
  const [note, setNote] = React.useState("");
  const [next, setNext] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "crm/activity",
        { customerCode: code, kind, note, nextFollowupOn: next || undefined }, { idempotencyKey: true });
      toast.success(out.message);
      mutateSx("crm");
      mutateSx("accounts");
      setNote(""); setNext("");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={Boolean(code)} onClose={onClose} title="Log an activity"
      description={code ? `On ${code}` : undefined}
      footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={save}>Log it</Button></>}>
      <div className="flex flex-col gap-3">
        <SelectField label="What happened?" value={kind} onChange={(e) => setKind(e.target.value)}
          options={[{ value: "call", label: "A call" }, { value: "visit", label: "A visit" },
            { value: "email", label: "An email" }, { value: "quote", label: "A quote" },
            { value: "complaint", label: "A complaint" }]} />
        <label>
          <span className="mb-1 block text-[12px] font-semibold">What was said?</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3}
            className="sx-focus w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-[13px]" />
        </label>
        <label>
          <span className="mb-1 block text-[12px] font-semibold">Follow up on</span>
          <input type="date" value={next} onChange={(e) => setNext(e.target.value)}
            className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]" />
        </label>
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </div>
    </Modal>
  );
}


