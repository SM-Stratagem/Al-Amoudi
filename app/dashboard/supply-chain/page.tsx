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
    rows: Array<{ code: string; name: string; kind: string; region: string | null; companyCode: string | null;
      tracked: boolean; onHand: number | null; lines: number; suppliesFrom: string | null }>;
    total: number;
  }>("stock/locations");
  const { data: companies } = useSx<{ rows: Array<{ code: string; name: string; shortName: string; kind: string }> }>("companies/list");
  const { data: pipeline } = useSx<{
    rows: Array<{ code: string; name: string; kind: string; tracked: boolean;
      onHand: number | null; monthlyOut: number; coverDays: number | null; reason: string | null }>;
  }>("pipeline/locations");

  /* One card per company, not per region: every store sits in the same
     region, so the region cards were one card that said everything twice. */
  const locs = data?.rows ?? [];
  const byCompany = new Map<string, typeof locs>();
  for (const l of locs) {
    if (l.kind === "internal") continue;
    const key = l.companyCode ?? "Not set";
    const list = byCompany.get(key) ?? [];
    list.push(l);
    byCompany.set(key, list);
  }
  const internal = locs.filter((l) => l.kind === "internal");
  const companyName = (code: string) =>
    companies?.rows.find((c) => c.code === code)?.shortName ?? code;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <PageShell
      title="Supply chain"
      section="Insights"
      subtitle="Each company's main store, the branch it feeds, and the store rooms behind them."
      explain={
        <>
          Store rooms are where stock sits when it is not for sale: damaged, waiting on a
          damage check, in the core store, or being packed. Stock there is real and counted,
          but it is not available to a customer, so it is kept apart from main store and branch stock.
        </>
      }
    >
      {error && !data ? <Card><ErrorState message={error} onRetry={refresh} /></Card> : (<>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Companies" value={<Num value={byCompany.size} />} loading={loading} />
        <Stat label="Main stores"
          value={<Num value={locs.filter((l) => l.kind === "store").length} />} loading={loading} />
        <Stat label="Branches" value={<Num value={locs.filter((l) => l.kind === "branch").length} />} loading={loading} />
        <Stat label="Store rooms" value={<Num value={internal.length} />} loading={loading}
          help="Damage holds, cores and packing." />
      </div>

      <div className="mb-4 grid gap-4 xl:grid-cols-2">
        {[...byCompany.entries()].map(([code, list]) => {
          const mains = list.filter((l) => l.kind === "store");
          const branches = list.filter((l) => l.kind === "branch");
          const flow = (pipeline?.rows ?? []).filter((p) => list.some((l) => l.code === p.code));
          const out = flow.reduce((a, f) => a + f.monthlyOut, 0);
          return (
            <Card key={code} title={companyName(code)}
              subtitle={`${plural(mains.length, "main store", "main stores")}, ${plural(branches.length, "branch", "branches")}`}>
              <ol className="flex items-center gap-2 text-[13px]">
                {[
                  { label: "Main store", names: mains.map((m) => m.name) },
                  { label: "Branch", names: branches.map((b) => b.name) },
                ].map((step, i) => (
                  <li key={step.label} className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0">
                      <span className="block truncate text-[12px] text-muted">{step.label}</span>
                      <span className="block truncate text-[13px] font-semibold">
                        {step.names.length ? step.names.join(", ") : <span className="font-normal text-muted">None</span>}
                      </span>
                    </span>
                    {i < 1 && <span aria-hidden="true" className="text-line-strong">&rarr;</span>}
                  </li>
                ))}
              </ol>
              <p className="mt-3 text-[13px] text-muted">
                {flow.length === 0
                  ? "No stock movement on record yet."
                  : <>About <span className="sx-tabular font-semibold text-ink">{formatNumber(Math.round(out))}</span> units
                    leave these stores a month.</>}
              </p>
              {list.some((l) => !l.tracked) && (
                <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
                  {plural(list.filter((l) => !l.tracked).length, "store here does", "stores here do")} not report a balance,
                  so these totals are incomplete and read &ldquo;not tracked&rdquo; where they apply.
                </p>
              )}
            </Card>
          );
        })}
      </div>

      <Card title="Store rooms" subtitle="Stock that is not for sale" padding="none">
        {internal.length === 0 ? (
          <EmptyState title="No store rooms" description="Nothing is held back for damage, cores or packing." compact />
        ) : (
          <DataTable caption="Store rooms" className="border-0 shadow-none"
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
