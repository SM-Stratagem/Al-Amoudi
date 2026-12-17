"use client";
import {
  AsOfChip, Button, Card, ChartCard, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Money, Num, RequirePermission, SelectField, Skeleton, Stat, StatusPill, SxBarChart,
  Tabs, Units, Weeks, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";
import { sxHref } from "@/lib/sx/links";

export default function AgeingPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set, clear, any } = useParams(["tab", "region", "location", "group", "brand", "supplier", "class"]);
  const { data: filters } = useSx<{
    groups: Array<{ value: string; label: string }>;
    brands: Array<{ value: string; label: string }>;
    suppliers: Array<{ value: string; label: string }>;
  }>("parts/filters");
  const { data: locations } = useSx<{ rows: Array<{ code: string; name: string; kind: string; region: string | null }> }>("stock/locations");
  const regions = [...new Set((locations?.rows ?? []).map((l) => l.region).filter(Boolean))] as string[];

  const filterBar = (
    <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end">
      <SelectField label="Region" value={values.region} onChange={(e) => set({ region: e.target.value })}
        placeholder="Every region" className="md:w-40" options={regions.map((r) => ({ value: r, label: r }))} />
      <SelectField label="Location" value={values.location} onChange={(e) => set({ location: e.target.value })}
        placeholder="Everywhere" className="md:w-52"
        options={(locations?.rows ?? []).map((l) => ({ value: l.code, label: l.name }))} />
      <SelectField label="Group" value={values.group} onChange={(e) => set({ group: e.target.value })}
        placeholder="Every group" className="md:w-44"
        options={(filters?.groups ?? []).map((g) => ({ value: g.value, label: g.label }))} />
      <SelectField label="Supplier" value={values.supplier} onChange={(e) => set({ supplier: e.target.value })}
        placeholder="Every supplier" className="md:w-44"
        options={(filters?.suppliers ?? []).map((s) => ({ value: s.value, label: s.label }))} />
      {any && <Button size="sm" variant="ghost" onClick={clear}>Clear filters</Button>}
    </div>
  );

  return (
    <PageShell
      title="Cover, ageing and E&amp;O"
      section="Stock"
      subtitle="How long the stock will last, how old it is, and what is not going to sell."
      explain={
        <>
          <strong>How we know the age</strong> is always shown above the figures: from the
          receipts where they reach the whole balance, and from the earliest day we can prove
          the stock was on the shelf where they do not.
          A part with no demand on record reads <strong>&ldquo;can&rsquo;t tell&rdquo;</strong>,
          never a guess. The provision needs a cost; parts without one are left out and said so.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Ageing views" tabs={[
        { key: "overview", label: "Overview" },
        { key: "cover", label: "Days of cover" },
        { key: "ageing", label: "Ageing" },
        { key: "eo", label: "Excess & obsolete" },
      ]}>
        {(tab) => (
          <>
            {filterBar}
            {tab === "cover" ? <Cover values={values} />
              : tab === "ageing" ? <Buckets />
              : tab === "eo" ? <EO values={values} />
              : <Overview values={values} />}
          </>
        )}
      </Tabs>
    </PageShell>
  );
}

function Overview({ values }: { values: Record<string, string> }) {
  const { currency, can } = useAccess();
  const { data, loading } = useSx<{
    depotUnits: number; branchUnits: number; totalUnits: number;
    coverDays: number | null; coverReason: string | null;
    olderThan: { days: number; units: number | null; reason: string | null };
    age:
      | { available: true; buckets: Array<{ bucket: string; units: number }>; note: string; fifoSharePct: number | null }
      | { available: false; reason: string };
    reconciliation: { bucketUnits: number; shelfUnits: number; differenceUnits: number; tolerancePct: number; agrees: boolean };
    provision?: { value: number | null; missingCost: number; bands: { at180: number; at365: number; at730: number }; note: string | null };
    asOf: string;
  }>("ageing/overview", values);

  const age = data?.age;
  const buckets = age?.available ? age.buckets : [];

  return (
    <>
      {age && !age.available ? (
        <p className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
          <span className="font-semibold">The ageing is out of date: </span>{age.reason}
        </p>
      ) : (
        <p className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-ink">
          <span className="font-semibold">How we know the age: </span>{age?.note ?? "…"}
        </p>
      )}

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Units at main stores" value={<Units value={data?.depotUnits ?? null} compact />} loading={loading}
          asOf={data?.asOf} source="erp" />
        <Stat label="Units at branches" value={<Units value={data?.branchUnits ?? null} compact />} loading={loading} />
        <Stat label="Days of cover"
          value={data?.coverDays === null || data?.coverDays === undefined ? null : <Num value={data.coverDays} />}
          unit="days" reason={data?.coverReason ?? undefined} loading={loading}
          help="How long everything on hand would last at the recent rate of selling." />
        <Stat label={`Older than ${data?.olderThan.days ?? 180} days`}
          value={data?.olderThan.units === null || data?.olderThan.units === undefined
            ? null : <Units value={data.olderThan.units} compact />}
          reason={data?.olderThan.reason ?? undefined} loading={loading}
          status={!data || data.olderThan.units === null || data.totalUnits === 0 ? undefined
            : data.olderThan.units / data.totalUnits > 0.2 ? "warn" : "good"} />
      </div>

      {can("cost.view") && data?.provision && (
        <Card className="mb-4" title="Excess and obsolete provision"
          subtitle={`${data.provision.bands.at180}% at 180 days, ${data.provision.bands.at365}% at a year, ${data.provision.bands.at730}% at two years or once no longer available`}>
          <p className="sx-tabular text-[30px] font-bold">
            <Money value={data.provision.value} currency={currency} />
          </p>
          {data.provision.note && <p className="mt-1 text-[12px] text-muted">{data.provision.note}</p>}
        </Card>
      )}

      {age && !age.available ? (
        <Card title="Units by age" subtitle="How long the stock on the shelf has been there">
          <EmptyState title="We cannot show the age of this stock"
            description={age.reason}
            action={<Button size="sm" variant="ghost" href={sxHref.data()}>Open the Data Centre</Button>} />
        </Card>
      ) : (
        <ChartCard title="Units by age" subtitle="How long the stock on the shelf has been there"
          asOf={data?.asOf} source="erp" loading={loading} height={260}
          summary={`Units by age bucket. ${buckets.map((b) => `${b.bucket} days: ${formatNumber(b.units)}`).join(", ")}.`}
          table={{
            caption: "Units by age",
            columns: [
              { key: "bucket", header: "Age in days", priority: 0, render: (r) => String(r.bucket) },
              { key: "units", header: "Units", priority: 1, numeric: true, render: (r) => formatNumber(Number(r.units)) },
            ],
            rows: buckets as unknown as Array<Record<string, unknown>>,
          }}
          empty={buckets.every((b) => b.units === 0) && !loading
            ? { title: "No stock to age", description: "Nothing is on the shelf, or no receipts have been recorded." } : undefined}>
          <SxBarChart data={buckets as unknown as Array<Record<string, unknown>>}
            xKey="bucket" height={260} series={[{ key: "units", label: "Units" }]} />
        </ChartCard>
      )}
    </>
  );
}

function Cover({ values }: { values: Record<string, string> }) {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string; locationCode: string; locationName: string;
      onHand: number; soldLast3Months: number | null; monthlyDemand: number | null;
      coverDays: number | null; weeks: number | null; monthsToSell: number | null;
      verdict: string; why: string; lastDemandOn: string | null; link: { href: string } }>;
    total: number; asOf: string;
  }>("ageing/cover", { ...values, limit: 50 });

  return (
    <DataTable
      caption="Days of cover by part and location"
      columns={[
        { key: "partNo", header: "Part", priority: 0, sortable: true, sortValue: (r) => r.partNo,
          render: (r) => <span className="block"><span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
        { key: "locationName", header: "Where", priority: 2, render: (r) => r.locationName },
        { key: "onHand", header: "On hand", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.onHand,
          render: (r) => <Units value={r.onHand} /> },
        { key: "soldLast3Months", header: "Sold in 3 months", priority: 3, numeric: true,
          render: (r) => <Units value={r.soldLast3Months} /> },
        { key: "monthsToSell", header: "Months to sell", priority: 4, numeric: true, sortable: true,
          sortValue: (r) => r.monthsToSell,
          render: (r) => r.monthsToSell === null
            ? <span className="text-muted" title={r.why}>Can&apos;t tell</span>
            : <Num value={r.monthsToSell} decimals={1} /> },
        { key: "weeks", header: "Weeks left", numeric: true, render: (r) => <Weeks value={r.weeks} /> },
        { key: "verdict", header: "Verdict", priority: 5,
          render: (r) => <StatusPill kind="movement" status={r.verdict} help /> },
        { key: "why", header: "Why", render: (r) => <span className="text-[12px] text-muted">{r.why}</span> },
      ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
      rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.locationCode}`}
      rowHref={(r) => r.link.href}
      loading={loading} error={error} onRetry={() => void refresh()}
      total={data?.total} pageSize={25}
      filtered={Boolean(values.region || values.location || values.group || values.brand || values.supplier || values.class)}
      empty={{ title: "No stock on the shelf yet" }}
    />
  );
}

function Buckets() {
  const { data, loading } = useSx<{
    available: boolean; reason?: string;
    rows: Array<Record<string, unknown>>; total: number; buckets: string[]; asOf: string;
  }>("ageing/buckets", { limit: 50 });

  if (data && data.available === false) {
    return (
      <Card title="Units by age bucket">
        <EmptyState title="We cannot show the age of this stock" description={data.reason} />
      </Card>
    );
  }

  return (
    <DataTable
      caption="Units by age bucket"
      columns={[
        { key: "partNo", header: "Part", priority: 0, render: (r) => String(r.partNo) },
        { key: "locationName", header: "Where", priority: 1, render: (r) => String(r.locationName) },
        ...(data?.buckets ?? []).map((b, i) => ({
          key: b, header: `${b} days`, priority: i + 2, numeric: true, sortable: true,
          sortValue: (r: Record<string, unknown>) => Number(r[b] ?? 0),
          render: (r: Record<string, unknown>) => <Units value={Number(r[b] ?? 0)} />,
        })),
        { key: "basis", header: "How we know", render: (r) => (
          <span className="text-[12px] text-muted">
            {r.basis === "fifo" ? "From the receipts" : "At least this old"}
          </span>
        ) },
      ] as Array<Column<Record<string, unknown>>>}
      rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.locationCode}`}
      loading={loading} total={data?.total} pageSize={25}
      empty={{ title: "No stock has been aged yet", description: "Ageing needs receipt history." }}
    />
  );
}

function EO({ values }: { values: Record<string, string> }) {
  const { currency, can } = useAccess();
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string; status: string;
      locationCode: string; locationName: string; onHand: number;
      unitsOver180: number | null;
      lastDemandOn: string | null; monthsToSell: number | null; verdict: string; why: string;
      action: string; actionWhy: string; provision: number | null; provisionReason: string | null;
      link: { href: string } }>;
    total: number; totalProvision: number | null; asOf: string | null;
    age: { available: true } | { available: false; reason: string };
  }>("ageing/eo", { ...values, limit: 50 });

  const ACTION_LABEL: Record<string, string> = {
    transfer: "Move it to where it sells", discount: "Discount it",
    return: "Ask the supplier to take it back", scrap: "Write it off",
  };

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Candidates" value={data && data.asOf === null ? null : <Units value={data?.total ?? null} />}
          reason="No stock has been loaded yet." loading={loading} />
        {can("cost.view") && (
          <Stat label="Provision across them" value={data && data.asOf === null ? null : <Money value={data?.totalProvision ?? null} currency={currency} compact />}
            loading={loading} help="What finance would write down against this stock." />
        )}
        <Stat label="Units older than 180 days"
          value={data && !data.age.available ? null
            : <Units value={(data?.rows ?? []).reduce((a, r) => a + (r.unitsOver180 ?? 0), 0)} compact />}
          reason={data && !data.age.available ? data.age.reason : undefined} loading={loading} />
      </div>

      <DataTable
        caption="Excess and obsolete candidates"
        columns={[
          { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
            <span className="font-medium">{r.partNo}</span>
            <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
          { key: "locationName", header: "Where", priority: 2, render: (r) => r.locationName },
          { key: "status", header: "Status", priority: 5, render: (r) => <StatusPill kind="supersession" status={r.status} /> },
          { key: "onHand", header: "On hand", priority: 1, numeric: true, sortable: true, sortValue: (r) => r.onHand,
            render: (r) => <Units value={r.onHand} /> },
          { key: "unitsOver180", header: "Over 180 days", priority: 3, numeric: true, sortable: true,
            sortValue: (r) => r.unitsOver180,
            render: (r) => r.unitsOver180 === null
              ? <span className="text-muted" title={data && !data.age.available ? data.age.reason : ""}>Can&apos;t tell</span>
              : <Units value={r.unitsOver180} /> },
          { key: "lastDemandOn", header: "Last demand", priority: 6,
            render: (r) => r.lastDemandOn ?? <span className="text-muted">Never</span> },
          ...(can("cost.view") ? [{
            key: "provision", header: "Provision", priority: 4, numeric: true, sortable: true,
            sortValue: (r: { provision: number | null }) => r.provision,
            render: (r: { provision: number | null; provisionReason: string | null }) =>
              r.provision === null
                ? <span className="text-muted" title={r.provisionReason ?? ""}>No cost</span>
                : <Money value={r.provision} currency={currency} />,
          }] : []),
          { key: "action", header: "What to do",
            render: (r) => (
              <span className="block">
                <span className="font-medium">{ACTION_LABEL[r.action] ?? r.action}</span>
                <span className="block text-[12px] text-muted">{r.actionWhy}</span>
              </span>
            ) },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => `${r.partNo}|${r.locationCode}`}
        rowHref={(r) => r.link.href}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        hasData={data ? data.asOf !== null : undefined}
        filtered={Boolean(values.region || values.location || values.group || values.brand || values.supplier || values.class)}
        empty={{ reason: "clear", title: "Nothing is excess or obsolete", description: "Every part is selling at a reasonable pace." }}
      />
      <AsOfChip asOf={data?.asOf} source="erp" className="mt-3" />
      <p className="mt-2 text-[12px] text-muted">
        Moving stock to a branch that sells it is usually worth more than discounting it.
        <Button size="sm" variant="ghost" href={sxHref.transfers()} className="ml-1">Open transfers</Button>
      </p>
    </>
  );
}

