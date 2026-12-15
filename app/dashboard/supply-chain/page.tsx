"use client";
import {
  ErrorState, Card, DataTable, EmptyState, Num, RequirePermission, Stat, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { formatNumber } from "@/lib/sx/format";

export default function SupplyChainPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

const INTERNAL_LABEL: Record<string, string> = {
  damage: "Damage hold", core: "Core store", packing: "Packing",
};

function Inner() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ code: string; name: string; kind: string; region: string | null;
      tracked: boolean; onHand: number | null; lines: number; suppliesFrom: string | null }>;
    total: number;
  }>("stock/locations");
  const { data: pipeline } = useSx<{
    rows: Array<{ code: string; name: string; kind: string; tracked: boolean;
      onHand: number | null; monthlyOut: number; coverDays: number | null; reason: string | null }>;
  }>("pipeline/locations");

  const locs = data?.rows ?? [];
  const byRegion = new Map<string, typeof locs>();
  for (const l of locs) {
    if (l.kind === "internal") continue;
    const key = l.region ?? "Not set";
    const list = byRegion.get(key) ?? [];
    list.push(l);
    byRegion.set(key, list);
  }
  const internal = locs.filter((l) => l.kind === "internal");

  return (
    <PageShell
      title="Supply chain"
      section="Insights"
      subtitle="The flow from the distribution centre out to every shelf."
      explain={
        <>
          Internal locations are where stock sits when it is not for sale: damaged, waiting on a
          damage check, in the core store, or being packed. Stock there is real and counted,
          but it is not available to a customer, so it is kept apart from branch and depot stock.
        </>
      }
    >
      {error && !data ? <Card><ErrorState message={error} onRetry={refresh} /></Card> : (<>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Regions" value={<Num value={byRegion.size} />} loading={loading} />
        <Stat label="Depots and hubs"
          value={<Num value={locs.filter((l) => l.kind === "store").length} />} loading={loading} />
        <Stat label="Branches" value={<Num value={locs.filter((l) => l.kind === "branch").length} />} loading={loading} />
        <Stat label="Internal stores" value={<Num value={internal.length} />} loading={loading}
          help="Damage holds, cores and packing." />
      </div>

      <div className="mb-4 grid gap-4 xl:grid-cols-2">
        {[...byRegion.entries()].map(([region, list]) => {
          const depots = list.filter((l) => l.kind === "store");
          const branches = list.filter((l) => l.kind === "branch");
          const vans = list.filter((l) => l.kind === "van");
          const flow = (pipeline?.rows ?? []).filter((p) => list.some((l) => l.code === p.code));
          const out = flow.reduce((a, f) => a + f.monthlyOut, 0);
          return (
            <Card key={region} title={region}
              subtitle={`${depots.length} depots, ${branches.length} branches, ${vans.length} vans`}>
              <ol className="flex items-center gap-2 text-[13px]">
                {[
                  { label: "Distribution centre", n: depots.filter((d) => d.kind === "store").length },
                  { label: "Depots", n: depots.filter((d) => d.kind === "store").length },
                  { label: "Branches", n: branches.length },
                  { label: "Vans", n: vans.length },
                ].map((step, i) => (
                  <li key={step.label} className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0">
                      <span className="block truncate text-[12px] text-muted">{step.label}</span>
                      <span className="sx-tabular block text-[17px] font-bold">{step.n}</span>
                    </span>
                    {i < 3 && <span aria-hidden="true" className="text-line-strong">&rarr;</span>}
                  </li>
                ))}
              </ol>
              <p className="mt-3 text-[13px] text-muted">
                About <span className="sx-tabular font-semibold text-ink">{formatNumber(Math.round(out))}</span> units
                leave this region&apos;s depots a month.
              </p>
              {list.some((l) => !l.tracked) && (
                <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
                  {list.filter((l) => !l.tracked).length} location(s) here do not report a balance,
                  so this region&apos;s totals are incomplete and read &ldquo;not tracked&rdquo; where they apply.
                </p>
              )}
            </Card>
          );
        })}
      </div>

      <Card title="Internal locations" subtitle="Stock that is not for sale" padding="none">
        {internal.length === 0 ? (
          <EmptyState title="No internal stores" description="Nothing is held back for damage, cores or packing." compact />
        ) : (
          <DataTable caption="Internal locations" className="border-0 shadow-none"
            columns={[
              { key: "name", header: "Store", priority: 0, render: (r) => r.name },
              { key: "kind", header: "What it holds", priority: 1,
                render: (r) => INTERNAL_LABEL[String(r.suppliesFrom ?? "")] ?? r.name },
              { key: "lines", header: "Lines", priority: 2, numeric: true, render: (r) => <Num value={r.lines} /> },
            ] as Array<Column<(typeof locs)[number]>>}
            rows={internal} rowKey={(r) => r.code} pageSize={10} />
        )}
      </Card>
      </>)}
    </PageShell>
  );
}
