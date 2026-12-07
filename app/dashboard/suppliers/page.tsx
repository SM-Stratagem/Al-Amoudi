"use client";
import {
  AsOfChip, Button, Card, DataTable, Drawer, EmptyState, KeyValueList, KeyValueRow, Money,
  Num, RequirePermission, SearchBox, Skeleton, StatusPill, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

interface LeadTime {
  mode: string; productionDays: number | null; transitDays: number | null;
  totalDays: number | null; source: string; sourceLabel: string; freightPerKg: number | null;
}
interface Supplier {
  code: string; name: string; country: string | null; usualMode: string; terms: string | null;
  minOrderValue: number | null; currency: string | null;
  contactName: string | null; contactEmail: string | null;
  parts: number; openOrders: number; openClaims: number;
  leadTimes: LeadTime[]; link: { href: string };
}

export default function SuppliersPage() {
  return <RequirePermission anyOf={["shipments.view", "shipments.edit", "settings.manage"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { values, set } = useParams(["code", "q"]);
  const { data, loading, error, refresh } = useSx<{ rows: Supplier[]; total: number; asOf: string }>(
    "suppliers/list", { limit: 200 });

  const rows = (data?.rows ?? []).filter((r) =>
    !values.q || r.name.toLowerCase().includes(values.q.toLowerCase()) || r.code.toLowerCase().includes(values.q.toLowerCase()));

  return (
    <PageShell
      title="Suppliers"
      section="Stock"
      subtitle="Who makes what, how long they take, and whether they keep to it."
      explain={
        <>
          Every lead time shows <strong>where its number came from</strong>: set by hand,
          taken from the part, taken from its group, or measured from deliveries we have
          actually received. Saving a lead time re-runs the reorder plan.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      filters={values.q}
    >
      <div className="sx-card mb-4 p-3">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })} placeholder="Search suppliers" />
      </div>

      <DataTable
        caption="Suppliers"
        columns={[
          { key: "name", header: "Supplier", priority: 0, sortable: true, sortValue: (r) => r.name,
            render: (r) => <span className="block"><span className="font-medium">{r.name}</span>
              <span className="block text-[12px] text-muted">{r.code}{r.country ? ` · ${r.country}` : ""}</span></span> },
          { key: "usualMode", header: "Usual mode", priority: 2, render: (r) => r.usualMode.toUpperCase() },
          { key: "lead", header: "Lead time", priority: 1,
            render: (r) => {
              const l = r.leadTimes.find((x) => x.mode === r.usualMode) ?? r.leadTimes[0];
              if (!l || l.totalDays === null) return <span className="text-muted">Not set</span>;
              return <span title={l.sourceLabel}>{l.totalDays} days</span>;
            } },
          { key: "parts", header: "Parts", priority: 3, numeric: true, sortable: true, sortValue: (r) => r.parts,
            render: (r) => <Num value={r.parts} /> },
          { key: "openOrders", header: "Open orders", priority: 4, numeric: true, render: (r) => <Num value={r.openOrders} /> },
          { key: "openClaims", header: "Open claims", priority: 5, numeric: true,
            render: (r) => <span className={cx(r.openClaims > 0 && "font-semibold text-warn-ink")}>{formatNumber(r.openClaims)}</span> },
          { key: "minOrderValue", header: "Minimum order", numeric: true,
            render: (r) => r.minOrderValue === null
              ? <span className="text-muted">None</span>
              : <Money value={r.minOrderValue} currency={r.currency ?? currency} compact /> },
          { key: "terms", header: "Terms", render: (r) => r.terms ?? "—" },
        ] as Array<Column<Supplier>>}
        rows={rows}
        rowKey={(r) => r.code}
        rowHref={(r) => `?code=${encodeURIComponent(r.code)}`}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={rows.length} pageSize={25}
        empty={{ title: "No supplier matches" }}
      />

      <SupplierDrawer code={values.code} onClose={() => set({ code: "" })} />
    </PageShell>
  );
}

function SupplierDrawer({ code, onClose }: { code: string; onClose: () => void }) {
  const { currency, can } = useAccess();
  const { data, loading } = useSx<{
    supplier: Supplier;
    leadTimes: Array<LeadTime & { observedDays: number | null; observedCount: number; observedNote: string | null }>;
    parts: Array<{ partNo: string; name: string; group: string; status: string; productionDays: number | null; link: { href: string } }>;
    warranty: Array<{ status: string; claims: number; creditExpected: number; creditReceived: number }>;
    asOf: string;
  }>(code ? "suppliers/one" : null, { code });

  const s = data?.supplier;
  return (
    <Drawer open={Boolean(code)} onClose={onClose} wide title={s?.name ?? code}
      description={s ? `${s.code}${s.country ? ` · ${s.country}` : ""}` : undefined}>
      {loading && <Skeleton className="h-96" />}
      {data && s && (
        <div className="flex flex-col gap-4">
          <Card title="The account">
            <KeyValueList>
              <KeyValueRow label="Usual mode">{s.usualMode.toUpperCase()}</KeyValueRow>
              <KeyValueRow label="Terms">{s.terms ?? "—"}</KeyValueRow>
              <KeyValueRow label="Minimum order value" mono>
                {s.minOrderValue === null ? <span className="text-muted">None set</span>
                  : <Money value={s.minOrderValue} currency={s.currency ?? currency} />}
              </KeyValueRow>
              <KeyValueRow label="Contact">{s.contactName ?? "—"}</KeyValueRow>
              <KeyValueRow label="Email" mono>{s.contactEmail ?? "—"}</KeyValueRow>
            </KeyValueList>
          </Card>

          <Card title="Lead times by mode" subtitle="With what we have actually measured">
            <DataTable caption="Lead times by mode" className="border-0 shadow-none"
              columns={[
                { key: "mode", header: "Mode", priority: 0, render: (r) => r.mode.toUpperCase() },
                { key: "productionDays", header: "Production", priority: 1, numeric: true,
                  render: (r) => r.productionDays === null ? <span className="text-muted">Not set</span> : `${r.productionDays} d` },
                { key: "transitDays", header: "Transit", priority: 2, numeric: true,
                  render: (r) => r.transitDays === null ? <span className="text-muted">Not set</span> : `${r.transitDays} d` },
                { key: "observedDays", header: "Actually took", priority: 3, numeric: true,
                  render: (r) => r.observedDays === null
                    ? <span className="text-muted" title={r.observedNote ?? ""}>Nothing measured</span>
                    : `${Math.round(r.observedDays)} d (${r.observedCount})` },
                { key: "source", header: "Where it came from", render: (r) => <span className="text-[12px] text-muted">{r.source}</span> },
              ]}
              rows={data.leadTimes} rowKey={(r) => r.mode} pageSize={5} />
            {can("settings.manage") && (
              <p className="mt-3 text-[12px] text-muted">
                Change these under Settings, Shipping and lead times. Saving one re-runs the reorder plan.
              </p>
            )}
          </Card>

          <Card title="Warranty performance">
            {data.warranty.length === 0
              ? <EmptyState title="No claim has ever been raised on this supplier" compact />
              : (
                <DataTable caption="Warranty claims by state" className="border-0 shadow-none"
                  columns={[
                    { key: "status", header: "State", priority: 0, render: (r) => <StatusPill kind="claim" status={r.status} /> },
                    { key: "claims", header: "Claims", priority: 1, numeric: true, render: (r) => <Num value={r.claims} /> },
                    ...(can("cost.view") ? [
                      { key: "creditExpected", header: "Credit expected", priority: 2, numeric: true,
                        render: (r: { creditExpected: number }) => <Money value={r.creditExpected} currency={currency} /> },
                      { key: "creditReceived", header: "Credit received", priority: 3, numeric: true,
                        render: (r: { creditReceived: number }) => <Money value={r.creditReceived} currency={currency} /> },
                    ] : []),
                  ] as Array<Column<{ status: string; claims: number; creditExpected: number; creditReceived: number }>>}
                  rows={data.warranty} rowKey={(r) => r.status} pageSize={6} />
              )}
          </Card>

          <Card title={`Parts they supply (${formatNumber(s.parts)})`} padding="none">
            <DataTable caption="Parts this supplier makes" className="border-0 shadow-none"
              columns={[
                { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
                { key: "name", header: "Name", priority: 1, render: (r) => r.name },
                { key: "group", header: "Group", priority: 2, render: (r) => r.group },
                { key: "status", header: "Status", priority: 3, render: (r) => <StatusPill kind="supersession" status={r.status} /> },
              ]}
              rows={data.parts} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href} pageSize={15}
              empty={{ title: "No part names this supplier" }} />
          </Card>

          <Button href={sxHref.reorder({ supplier: s.code })}>Open their reorder sheet</Button>
        </div>
      )}
    </Drawer>
  );
}
