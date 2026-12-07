"use client";
import {
  AsOfChip, Card, DataTable, Num, RequirePermission, Stat, StatusPill, Tabs, Units,
  cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useParams } from "@/lib/sx/page";
import { formatDateShort } from "@/lib/sx/format";

export default function ExpectedPage() {
  return <RequirePermission perm="sales.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values } = useParams(["tab"]);
  return (
    <PageShell
      title="Expected reorders"
      section="Customers"
      subtitle="Who is likely to order next, what, and roughly when."
      explain={
        <>
          Next month&apos;s demand is a customer&apos;s recent monthly average nudged by whether
          they are ordering more or less than before, held between half and one and a half so a
          single odd month cannot run away with it. Three months of their own history are the
          minimum; below that it says so rather than guessing.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Expected reorder views" tabs={[
        { key: "customers", label: "By customer" },
        { key: "parts", label: "By part" },
      ]}>
        {(tab) => tab === "parts" ? <ByPart /> : <ByCustomer />}
      </Tabs>
    </PageShell>
  );
}

function ByCustomer() {
  const { data, loading, error, refresh } = useSx<{
    rows: Array<{ code: string; name: string; type: string; tier: string | null; region: string | null;
      consignment: boolean; lastOrderOn: string | null;
      nextMonthDemand: number | null; expectedUnits: number | null; likelyDate: string | null;
      trend: number | null; confidence: string | null; why: string; dueNow: boolean; link: { href: string } }>;
    total: number;
    figures: { expectedOrders: number; dueNow: number; demandNextMonth: number | null; cannotProject: number };
    method: string; asOf: string;
  }>("expected/customers", { limit: 50 });

  return (
    <>
      <Card className="mb-4" title="How this is worked out">
        <p className="text-[13px] leading-relaxed">{data?.method}</p>
      </Card>

      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Expected orders" value={<Num value={data?.figures.expectedOrders ?? null} />} loading={loading} />
        <Stat label="Due now" value={<Num value={data?.figures.dueNow ?? null} />} loading={loading}
          status={data && data.figures.dueNow > 0 ? "warn" : "good"} />
        <Stat label="Demand next month" value={<Units value={data?.figures.demandNextMonth ?? null} compact />} loading={loading} />
        <Stat label="Cannot be projected" value={<Num value={data?.figures.cannotProject ?? null} />} loading={loading}
          help="Customers with fewer than three months of orders." />
      </div>

      <DataTable
        caption="Expected reorders by customer"
        columns={[
          { key: "name", header: "Customer", priority: 0, sortable: true, sortValue: (r) => r.name,
            render: (r) => <span className="block"><span className="font-medium">{r.name}</span>
              <span className="block text-[12px] text-muted">{r.type.replace(/_/g, " ")}</span></span> },
          { key: "likelyDate", header: "Likely date", priority: 1, sortable: true, sortValue: (r) => r.likelyDate,
            render: (r) => r.likelyDate
              ? <span className={cx(r.dueNow && "font-semibold text-warn-ink")}>
                  {formatDateShort(r.likelyDate)}{r.dueNow ? " (due)" : ""}
                </span>
              : <span className="text-muted">Cannot be told</span> },
          { key: "nextMonthDemand", header: "Demand next month", priority: 2, numeric: true, sortable: true,
            sortValue: (r) => r.nextMonthDemand,
            render: (r) => r.nextMonthDemand === null
              ? <span className="text-muted">Needs data</span>
              : <Num value={r.nextMonthDemand} decimals={0} /> },
          { key: "expectedUnits", header: "Expected order", priority: 3, numeric: true,
            render: (r) => r.expectedUnits === null
              ? <span className="text-muted" title="We do not hold their own stock, so we cannot size the order.">&mdash;</span>
              : <Units value={r.expectedUnits} /> },
          { key: "trend", header: "Trend", priority: 5, numeric: true,
            render: (r) => r.trend === null ? <span className="text-muted">&mdash;</span>
              : <span className={cx("sx-tabular", r.trend > 1.05 ? "text-good-ink" : r.trend < 0.95 ? "text-bad-ink" : "")}>
                  &times;{r.trend.toFixed(2)}
                </span> },
          { key: "confidence", header: "Confidence", priority: 4,
            render: (r) => r.confidence
              ? <StatusPill tone={r.confidence === "high" ? "good" : r.confidence === "medium" ? "info" : "neutral"}
                  label={r.confidence[0].toUpperCase() + r.confidence.slice(1)} />
              : <span className="text-muted">&mdash;</span> },
          { key: "lastOrderOn", header: "Last order",
            render: (r) => r.lastOrderOn ? formatDateShort(r.lastOrderOn) : <span className="text-muted">Never</span> },
          { key: "why", header: "Why", render: (r) => <span className="text-[12px] text-muted">{r.why}</span> },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.code} rowHref={(r) => r.link.href}
        loading={loading} error={error} onRetry={() => void refresh()}
        total={data?.total} pageSize={25}
        empty={{ title: "No customer has enough history to project" }}
      />
      <AsOfChip asOf={data?.asOf} source="computed" className="mt-3" />
    </>
  );
}

function ByPart() {
  const { data, loading } = useSx<{
    rows: Array<{ partNo: string; name: string; group: string; customers: number; lines: number;
      unitsLast6Months: number; expectedNextMonth: number; onHand: number | null; toOrder: number | null;
      link: { href: string } }>;
    total: number; asOf: string;
  }>("expected/parts", { limit: 50 });

  return (
    <DataTable
      caption="Expected demand by part"
      columns={[
        { key: "partNo", header: "Part", priority: 0, render: (r) => <span className="block">
          <span className="font-medium">{r.partNo}</span>
          <span className="block truncate text-[12px] text-muted">{r.name}</span></span> },
        { key: "group", header: "Group", priority: 5, render: (r) => r.group },
        { key: "customers", header: "Customers buying it", priority: 3, numeric: true, render: (r) => <Num value={r.customers} /> },
        { key: "unitsLast6Months", header: "Units, 6 months", priority: 1, numeric: true, sortable: true,
          sortValue: (r) => r.unitsLast6Months, render: (r) => <Units value={r.unitsLast6Months} /> },
        { key: "expectedNextMonth", header: "Expected next month", priority: 2, numeric: true,
          render: (r) => <Num value={r.expectedNextMonth} decimals={0} /> },
        { key: "onHand", header: "On hand", priority: 4, numeric: true, render: (r) => <Units value={r.onHand} /> },
        { key: "toOrder", header: "To order", numeric: true,
          render: (r) => r.toOrder === null ? <span className="text-muted">&mdash;</span>
            : <span className={cx(r.toOrder > 0 && "font-semibold")}>{r.toOrder}</span> },
      ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
      rows={data?.rows} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href}
      loading={loading} total={data?.total} pageSize={25}
      empty={{ title: "No part has been bought by a customer yet" }}
    />
  );
}
