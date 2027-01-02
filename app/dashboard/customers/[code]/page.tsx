"use client";
import * as React from "react";
import { use } from "react";
import { Pencil, Phone, Printer, Undo2 } from "lucide-react";
import {
  AsOfChip, Button, Card, ChartCard, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Modal, Money, Num, Pct, ProgressBar, RequirePermission, Skeleton, Stat, StatusPill,
  SxAreaChart, Tabs, Timeline, Units, chartSummary, cx, tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDateShort, formatMonth, formatMoney, formatNumber, relativeTime } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

export default function CustomerPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  return <RequirePermission perm="sales.view"><Inner code={decodeURIComponent(code)} /></RequirePermission>;
}

interface Detail {
  customer: {
    code: string; name: string; type: string; tier: string | null; region: string | null;
    status: string; terms: string | null; consignment: boolean;
    creditLimit: number | null; creditUsed: number | null; creditLeft: number | null;
    overdueValue: number | null; creditReason: string | null;
    rebatePct: number | null; settlementPct: number | null; commissionPct: number | null;
    lastOrderOn: string | null; nextFollowupOn: string | null;
  };
  months: string[];
  sales: Array<{ month: string; units: number | null; value: number | null; lines: number | null }>;
  bestLines: Array<{ partNo: string; name: string; group: string; units: number; value: number; link: { href: string } }>;
  peerGaps: Array<{ partNo: string; name: string; group: string | null; peerBuyers: number; peerUnits: number; link: { href: string } }>;
  sites: Array<{ code: string; name: string; region: string | null; city: string | null }>;
  contacts: Array<{ name: string; role: string | null; email: string | null; phone: string | null; is_primary: number }>;
  activities: Array<{ id: number; at: number; kind: string; note: string | null; byName: string | null; source: string | null }>;
  cores: Array<{ partNo: string; name: string; due: number; oldest: string; daysOutstanding: number | null; value: number }>;
  corrections: Array<Record<string, unknown>>;
  asOf: string;
}

function Inner({ code }: { code: string }) {
  const { currency, can } = useAccess();
  const { data, loading, error, refresh } = useSx<Detail>("customers/one", { code });
  const [correcting, setCorrecting] = React.useState(false);
  const [logging, setLogging] = React.useState(false);

  if (error) {
    return (
      <PageShell title={code} section="Customers" explain="A customer's full record.">
        <Card><EmptyState title="We could not open that customer" description={error.message} /></Card>
      </PageShell>
    );
  }

  const c = data?.customer;
  const recent = (data?.sales ?? []).slice(-3);
  const recentValue = recent.reduce((a, s) => a + (s.value ?? 0), 0) || null;

  return (
    <PageShell
      title={c?.name ?? code}
      breadcrumbs={[{ label: "Customers", href: sxHref.customers() }, { label: c?.name ?? code }]}
      subtitle={c ? `${c.code} · ${c.type.replace(/_/g, " ")} · ${c.region ?? "no region"}` : undefined}
      explain={
        <>
          Everything we know about this account. <strong>What peers buy that they do not</strong>
          compares them with the same type of account in the same region. A figure can be
          corrected, with a reason, and the correction can be undone.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      actions={
        <>
          <Button size="sm" icon={Printer} onClick={() => window.print()}>Print</Button>
          {can("crm.edit") && <Button size="sm" icon={Phone} onClick={() => setLogging(true)}>Log an activity</Button>}
          {can("data.manage") && <Button size="sm" icon={Pencil} onClick={() => setCorrecting(true)}>Correct a figure</Button>}
        </>
      }
      filters={code}
    >
      {loading && <Skeleton className="h-96 rounded-xl" />}
      {data && c && (
        <Tabs ariaLabel="Customer views" tabs={[
          { key: "figures", label: "Figures" },
          { key: "account", label: "The account" },
        ]}>
          {(tab) => tab === "account" ? (
            <div className="grid gap-4 xl:grid-cols-2">
              <Card title="The account">
                <KeyValueList>
                  <KeyValueRow label="Status"><StatusPill kind="customer" status={c.status} help /></KeyValueRow>
                  <KeyValueRow label="Tier">{c.tier ?? "—"}</KeyValueRow>
                  <KeyValueRow label="Terms">{c.terms ?? "—"}</KeyValueRow>
                  <KeyValueRow label="Consignment">{c.consignment ? "Yes — we hold stock at their site" : "No"}</KeyValueRow>
                  <KeyValueRow label="Last order">{c.lastOrderOn ? formatDateShort(c.lastOrderOn) : <span className="text-muted">Never</span>}</KeyValueRow>
                  <KeyValueRow label="Follow up on">{c.nextFollowupOn ? formatDateShort(c.nextFollowupOn) : <span className="text-muted">Nothing booked</span>}</KeyValueRow>
                </KeyValueList>
              </Card>

              <Card title="Credit">
                {c.creditLimit === null ? (
                  <EmptyState title="No credit limit on record" description={c.creditReason ?? undefined} compact />
                ) : c.creditUsed === null ? (
                  /* A limit with no balance against it is not a balance of zero.
                     Drawn as a green bar at zero it reads "they owe us nothing",
                     when it means nobody has sent us what they owe. */
                  <EmptyState title="No balance against this limit"
                    description={`Their limit is ${formatMoney(c.creditLimit, currency, { compact: true })}, but nothing on file says how much of it they are using. The ERP export does not carry account balances.`}
                    compact />
                ) : (
                  <>
                    <ProgressBar label="Exposure against the limit" value={c.creditUsed} max={c.creditLimit}
                      valueLabel={`${formatMoney(c.creditUsed, currency, { compact: true })} of ${formatMoney(c.creditLimit, currency, { compact: true })}`}
                      tone={c.creditUsed > c.creditLimit ? "bad" : c.creditUsed / c.creditLimit > 0.9 ? "warn" : "good"} />
                    <KeyValueList className="mt-3">
                      <KeyValueRow label="Left" mono><Money value={c.creditLeft} currency={currency} /></KeyValueRow>
                      <KeyValueRow label="Overdue" mono><Money value={c.overdueValue} currency={currency} /></KeyValueRow>
                    </KeyValueList>
                  </>
                )}
              </Card>

              <Card title="Deductions" subtitle="Taken off the trade price">
                <KeyValueList>
                  <KeyValueRow label="Rebate" mono><Pct value={c.rebatePct} alreadyPercent decimals={1} /></KeyValueRow>
                  <KeyValueRow label="Settlement discount" mono><Pct value={c.settlementPct} alreadyPercent decimals={1} /></KeyValueRow>
                  <KeyValueRow label="Commission" mono><Pct value={c.commissionPct} alreadyPercent decimals={1} /></KeyValueRow>
                </KeyValueList>
              </Card>

              <Card title={`Contacts (${data.contacts.length})`} padding="none">
                <DataTable caption="Contacts" className="border-0 shadow-none"
                  columns={[
                    { key: "name", header: "Name", priority: 0, render: (r) => <span>{r.name}{r.is_primary ? " ★" : ""}</span> },
                    { key: "role", header: "Role", priority: 1, render: (r) => r.role ?? "—" },
                    { key: "email", header: "Email", priority: 2, render: (r) => r.email ?? "—" },
                    { key: "phone", header: "Phone", priority: 3, render: (r) => r.phone ?? "—" },
                  ]}
                  rows={data.contacts} rowKey={(r) => r.name} pageSize={8}
                  empty={{ title: "No contacts on record" }} />
              </Card>

              <Card title={`Sites (${data.sites.length})`} padding="none">
                <DataTable caption="Sites" className="border-0 shadow-none"
                  columns={[
                    { key: "name", header: "Site", priority: 0, render: (r) => r.name },
                    { key: "code", header: "Code", priority: 1, render: (r) => r.code },
                    { key: "region", header: "Region", priority: 2, render: (r) => r.region ?? "—" },
                  ]}
                  rows={data.sites} rowKey={(r) => r.code} pageSize={8}
                  empty={{ title: "No sites on record" }} />
              </Card>

              <Card title="Timeline" className="xl:col-span-2">
                <Timeline
                  events={data.activities.map((a) => ({
                    id: a.id, at: a.at, actor: a.byName ?? undefined,
                    title: `${a.kind[0].toUpperCase()}${a.kind.slice(1)}`,
                    detail: a.note, tone: a.kind === "complaint" ? "bad" : "neutral",
                  }))}
                  renderTime={(at) => relativeTime(at)}
                  max={10}
                />
                {data.activities.length === 0 && (
                  <EmptyState title="Nothing logged yet" description="Log a call or a visit and it will appear here." compact />
                )}
              </Card>

              {data.corrections.length > 0 && (
                <Card title="Corrections" subtitle="Each one can be undone" className="xl:col-span-2" padding="none">
                  <DataTable caption="Corrections to this customer's figures" className="border-0 shadow-none"
                    columns={[
                      { key: "field", header: "Figure", priority: 0, render: (r) => String(r.field) },
                      { key: "period", header: "Period", priority: 1, render: (r) => String(r.period ?? "—") },
                      { key: "old_value", header: "Was", priority: 2, numeric: true, render: (r) => formatNumber(Number(r.old_value ?? 0)) },
                      { key: "new_value", header: "Now", priority: 3, numeric: true, render: (r) => formatNumber(Number(r.new_value ?? 0)) },
                      { key: "reason", header: "Why", render: (r) => String(r.reason) },
                      { key: "by_name", header: "By", render: (r) => String(r.by_name ?? "—") },
                      { key: "actions", header: "", render: (r) => r.undone_at ? <span className="text-[12px] text-muted">Undone</span> : (
                        <Button size="sm" icon={Undo2} onClick={async () => {
                          try {
                            const out = await sxSend<{ message: string }>("PUT", "crm/correct", { id: r.id });
                            toast.success(out.message);
                            await refresh();
                          } catch (e) { toast.error(errorMessage(e)); }
                        }}>Undo</Button>
                      ) },
                    ] as Array<Column<Record<string, unknown>>>}
                    rows={data.corrections} rowKey={(r) => String(r.id)} pageSize={8} />
                </Card>
              )}
            </div>
          ) : (
            <div className="grid gap-4 xl:grid-cols-2">
              <div className="grid gap-3 sm:grid-cols-2 xl:col-span-2 xl:grid-cols-4">
                <Stat label="Invoiced, last 3 months" value={<Money value={recentValue} currency={currency} compact />} hero />
                <Stat label="Lines bought, last 3 months"
                  value={<Num value={recent.reduce((a, s) => a + (s.lines ?? 0), 0) || null} />} />
                <Stat label="Cores they owe us"
                  value={<Num value={data.cores.reduce((a, c2) => a + c2.due, 0) || null} />}
                  status={data.cores.length > 0 ? "warn" : "good"}
                  href={sxHref.returns({ tab: "cores", code })} />
                <Stat label="Parts peers buy that they do not"
                  value={<Num value={data.peerGaps.length || null} />}
                  help="Accounts of the same type in the same region buy these; this one does not." />
              </div>

              <ChartCard title="Sales over 24 months" asOf={data.asOf} source="erp" className="xl:col-span-2"
                legend={[{ key: "value", label: "Invoiced value" }]}
                summary={chartSummary(data.sales, "month", [{ key: "value", label: "Invoiced value" }],
                  { noun: "Sales", format: (v) => formatMoney(v, currency, { compact: true }) })}
                table={tableFromSeries(data.sales, "month",
                  [{ key: "value", label: "Invoiced value" }, { key: "units", label: "Units" }, { key: "lines", label: "Lines" }],
                  { xHeader: "Month", xFormat: (m) => formatMonth(m) })}>
                <SxAreaChart data={data.sales as unknown as Array<Record<string, unknown>>}
                  xKey="month" xFormat={(m) => formatMonth(m)}
                  series={[{ key: "value", label: "Invoiced value" }]}
                  format={(v) => formatMoney(v, currency, { compact: true })} />
              </ChartCard>

              <Card title="Their best lines" subtitle="Last six months" padding="none">
                <DataTable caption="Best-selling lines for this customer" className="border-0 shadow-none"
                  columns={[
                    { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
                    { key: "name", header: "Name", priority: 3, render: (r) => r.name },
                    { key: "units", header: "Units", priority: 1, numeric: true, render: (r) => <Units value={r.units} /> },
                    { key: "value", header: "Value", priority: 2, numeric: true, render: (r) => <Money value={r.value} currency={currency} compact /> },
                  ]}
                  rows={data.bestLines} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href} pageSize={10}
                  empty={{ title: "They have bought nothing in six months" }} />
              </Card>

              <Card title="What peers buy that they do not"
                subtitle="Same type of account, same region" padding="none">
                <DataTable caption="Parts peers buy" className="border-0 shadow-none"
                  columns={[
                    { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
                    { key: "name", header: "Name", priority: 3, render: (r) => r.name },
                    { key: "group", header: "Group", priority: 2, render: (r) => r.group ?? "—" },
                    { key: "peerBuyers", header: "Peers buying it", priority: 1, numeric: true, render: (r) => <Num value={r.peerBuyers} /> },
                  ]}
                  rows={data.peerGaps} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href} pageSize={10}
                  empty={data.bestLines.length === 0
                    ? { title: "Nothing to compare yet", description: "They have bought nothing in six months, so there is nothing to set beside their peers." }
                    : { title: "Nothing obvious", description: "They buy everything their peers do." }} />
              </Card>

              {data.cores.length > 0 && (
                <Card title="Cores they owe us" padding="none" className="xl:col-span-2">
                  <DataTable caption="Cores outstanding" className="border-0 shadow-none"
                    columns={[
                      { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
                      { key: "name", header: "Name", priority: 3, render: (r) => r.name },
                      { key: "due", header: "Cores due", priority: 1, numeric: true, render: (r) => <Num value={r.due} /> },
                      { key: "daysOutstanding", header: "Days outstanding", priority: 2, numeric: true,
                        render: (r) => <span className={cx((r.daysOutstanding ?? 0) > 60 && "font-semibold text-bad-ink")}>
                          {r.daysOutstanding ?? "—"}</span> },
                      { key: "value", header: "Value", numeric: true, render: (r) => <Money value={r.value} currency={currency} /> },
                    ]}
                    rows={data.cores} rowKey={(r) => r.partNo} pageSize={10} />
                </Card>
              )}
            </div>
          )}
        </Tabs>
      )}

      <CorrectFigure open={correcting} onClose={() => setCorrecting(false)} code={code} onDone={refresh} />
      <LogActivityModal open={logging} onClose={() => setLogging(false)} code={code} onDone={refresh} />
    </PageShell>
  );
}

function CorrectFigure({ open, onClose, code, onDone }:
  { open: boolean; onClose: () => void; code: string; onDone: () => Promise<void> }) {
  const [field, setField] = React.useState("invoicedSales");
  const [period, setPeriod] = React.useState("");
  const [value, setValue] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [review, setReview] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("POST", "crm/correct",
        { customerCode: code, field, period, newValue: Number(value), reason }, { idempotencyKey: true });
      toast.success(out.message);
      await onDone();
      setReview(false); setValue(""); setReason("");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Correct a figure"
      description="The reason is kept with the change, and the change can be undone."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          {review
            ? <Button variant="primary" loading={busy} onClick={save}>Save the correction</Button>
            : <Button variant="primary" disabled={!value || !reason} onClick={() => setReview(true)}>Review it</Button>}
        </>
      }>
      {review ? (
        <div className="text-[13px]">
          <p>You are about to record a correction:</p>
          <KeyValueList className="mt-2">
            <KeyValueRow label="Figure">{field}</KeyValueRow>
            <KeyValueRow label="Period">{period || "this month"}</KeyValueRow>
            <KeyValueRow label="New value" mono>{formatNumber(Number(value))}</KeyValueRow>
            <KeyValueRow label="Why">{reason}</KeyValueRow>
          </KeyValueList>
          <p className="mt-3 text-muted">It will show on the customer&apos;s record with your name, and you can undo it.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <label>
            <span className="mb-1 block text-[12px] font-semibold">Which figure?</span>
            <select value={field} onChange={(e) => setField(e.target.value)}
              className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]">
              <option value="invoicedSales">Invoiced sales</option>
              <option value="units">Units</option>
            </select>
          </label>
          <label>
            <span className="mb-1 block text-[12px] font-semibold">Which month?</span>
            <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)}
              className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]" />
          </label>
          <label>
            <span className="mb-1 block text-[12px] font-semibold">What should it be?</span>
            <input type="number" value={value} onChange={(e) => setValue(e.target.value)}
              className="sx-focus sx-tabular min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]" />
          </label>
          <label>
            <span className="mb-1 block text-[12px] font-semibold">Why is it wrong?</span>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2}
              className="sx-focus w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-[13px]" />
          </label>
          {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
        </div>
      )}
    </Modal>
  );
}

function LogActivityModal({ open, onClose, code, onDone }:
  { open: boolean; onClose: () => void; code: string; onDone: () => Promise<void> }) {
  const [kind, setKind] = React.useState("call");
  const [note, setNote] = React.useState("");
  const [next, setNext] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  return (
    <Modal open={open} onClose={onClose} title="Log an activity"
      footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={async () => {
          setBusy(true);
          try {
            const out = await sxSend<{ message: string }>("POST", "crm/activity",
              { customerCode: code, kind, note, nextFollowupOn: next || undefined }, { idempotencyKey: true });
            toast.success(out.message);
            mutateSx("crm");
            await onDone();
            setNote(""); setNext("");
            onClose();
          } catch (e) { toast.error(errorMessage(e)); }
          finally { setBusy(false); }
        }}>Log it</Button></>}>
      <div className="flex flex-col gap-3">
        <label>
          <span className="mb-1 block text-[12px] font-semibold">What happened?</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)}
            className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]">
            <option value="call">A call</option><option value="visit">A visit</option>
            <option value="email">An email</option><option value="quote">A quote</option>
            <option value="complaint">A complaint</option>
          </select>
        </label>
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
      </div>
    </Modal>
  );
}
