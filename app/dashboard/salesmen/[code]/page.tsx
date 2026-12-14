"use client";
/* One salesman — a page about a named human being, so the prose is plain and
 * the arithmetic is shown rather than asserted.
 *
 * It has two halves and the data decides which one shows. Where the ERP names
 * the salesman on every stock line there is a real month-by-month series and
 * this reads like any other trading page. Where it does not — Al Amoudi, whose
 * six people come off a period profit report — the only figure anybody holds
 * is a monthly one, and a line drawn through it would be a shape nobody
 * measured. There, the page says what the figure is and stops.
 *
 * Nothing here ranks the register. The middle of the counter is on screen to
 * give one man's figure a size; the order of the six is not. */
import * as React from "react";
import { use } from "react";
import { Info, Users } from "lucide-react";
import {
  AsOfChip, Card, ChartCard, DataTable, EmptyState, KeyValueList, KeyValueRow,
  Money, NeedsData, Num, Pct, ProgressBar, RequirePermission, Skeleton, Stat,
  StatusPill, SxAreaChart, SxBarChart, Tabs, Units, chartSummary, cx,
  tableFromSeries, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { titleise } from "@/lib/sx/constants";
import { formatDate, formatDateShort, formatMonth, formatMoney, formatNumber } from "@/lib/sx/format";

/* ------------------------------------------------------------- the shape */

interface Month {
  month: string; value: number | null; units: number | null; lines: number | null;
  costValue?: number | null; marginPct?: number | null;
}

interface Salesman {
  person: {
    code: string; name: string; companyCode: string; companyName: string | null;
    locationCode: string | null; locationName: string | null; locationKind: string | null;
    role: string; startedOn: string | null; status: string; monthlyTarget: number | null;
  };
  locationNote: string | null;
  attribution: string | null;
  sold:
    | { available: false; reason: string }
    | { available: true; months: Month[]; window: string; monthsWithFigure: number;
        firstMonth: string; lastMonth: string;
        value: number | null; units: number | null; lines: number | null;
        costValue?: number | null; marginPct?: number | null; monthlyRate: number | null;
        partialMonth: string | null };
  target: {
    monthly: number | null; month: string | null; achieved: number | null;
    pct: number | null; reason: string | null;
  };
  customers:
    | { available: false; reason: string }
    | { available: true; reason: string | null;
        rows: Array<{ code: string; name: string; value: number | null; units: number | null;
                      lines: number; link: { href: string } }> };
  groups: {
    rows: Array<{ group: string; value: number | null; units: number | null; lines: number }>;
    reason: string | null;
  };
  topParts: Array<{ partNo: string; name: string; units: number | null; value: number | null; link: { href: string } }>;
  topPartsReason: string | null;
  register: {
    basis: "ledger" | "record"; counted: number; middle: number | null; theirs: number | null;
    reason: string | null; note: string; fairness: string;
  };
  ledger: { from: string | null; to: string | null };
  asOf: string | null;
  source: string;
}

type CustomerRow = Extract<Salesman["customers"], { available: true }>["rows"][number];

/* The daily board is the page above this one. There is no link helper for it
   yet, so the one path is written here rather than invented in five places. */
const BOARD = "/dashboard/salesmen";

const monthTick = (m: string) => formatMonth(m);

export default function SalesmanPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  return (
    <RequirePermission perm="sales.view">
      <Inner code={decodeURIComponent(code)} />
    </RequirePermission>
  );
}

function Inner({ code }: { code: string }) {
  const { currency, can } = useAccess();
  const { data, loading, error } = useSx<Salesman>("salesmen/one", { code });
  const canCost = can("cost.view");

  if (error) {
    return (
      <PageShell title={code} section="Salesmen" explain="One salesman, in full."
        breadcrumbs={[{ label: "Daily sales by salesman", href: BOARD }, { label: code }]}>
        <Card><EmptyState title="We could not open that person" description={error.message} /></Card>
      </PageShell>
    );
  }

  const p = data?.person;
  const sold = data?.sold;
  const live = sold?.available === true;
  const reg = data?.register;
  /* Two different silences, and only one of them is about the feed. A company
     whose ERP never names a salesman on a stock line is the "record" half.
     A salesman at a company that DOES name one, who simply has no line filed
     against him — a leaver — was being shown that same half, so Road Stars'
     page told a storeman their ledger carries no salesman and their figures
     come off a profit report. Both are the opposite of true there. */
  const onRecord = !live && data?.attribution != null;

  /* A figure is as fresh as the feed it came from. The ledger's date belongs
     to figures read out of the ledger and to nothing else: a monthly figure
     off a period profit report was never as fresh as the day the stock
     movements stop, and a chip saying it was would be the same kind of lie
     as a nought standing in for a silence. */
  const fromLedger = { asOf: data?.asOf ?? null, source: "erp" as const };
  const soldDated = live ? fromLedger : {};
  const registerDated = reg?.basis === "ledger" ? fromLedger : {};

  return (
    <PageShell
      title={p?.name ?? code}
      breadcrumbs={[{ label: "Daily sales by salesman", href: BOARD }, { label: p?.name ?? code }]}
      subtitle={p
        ? [titleise(p.role), p.companyName, p.locationName].filter(Boolean).join(" · ")
        : undefined}
      explain={
        <>
          <p>
            Everything on record for one person on the counter: what they have sold, what
            they sell it at, who buys it and what the rest of the register looks like
            beside them.
          </p>
          <p className="mt-2">
            Every figure is dated by <strong>the ledger at their own counter</strong>, not by
            today. Where their ERP never names the salesman on a stock line there is no
            daily or monthly series to draw, and this page says so rather than drawing one.
          </p>
          <p className="mt-2">
            The middle of the register is here to give one figure a size. What somebody writes
            follows the counter they stand at as much as the person themselves, so nothing on
            this page puts the register in order.
          </p>
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      filters={code}
    >
      {loading && <Skeleton className="h-96 rounded-xl" />}

      {data && p && (
        <>
          {data.attribution && (
            <p className="sx-card mb-3 flex items-start gap-2 border border-info/50 p-3 text-[13px] leading-relaxed">
              <Info size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-info-ink" aria-hidden="true" />
              <span>{data.attribution}</span>
            </p>
          )}

          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Card>
              <Stat hero
                label={live ? "Sold, two years" : "Sold in a month"}
                value={live
                  ? (sold.value === null ? null : <Money value={sold.value} currency={currency} compact />)
                  : (p.monthlyTarget === null ? null : <Money value={p.monthlyTarget} currency={currency} compact />)}
                {...soldDated}
                reason={live ? undefined : (sold?.available === false ? sold.reason : undefined)}
                help={live
                  ? sold.window
                  : onRecord
                    ? "The one figure their record holds: what this person sells in a month, worked out over the "
                      + "period their profit report covered. It is a rate, not a month anybody can point at, so "
                      + "it carries no date off the ledger. The period is named below."
                    : undefined} />
            </Card>
            <Card>
              {live ? (
                <Stat label="A month at their rate"
                  value={sold.monthlyRate === null ? null : <Money value={sold.monthlyRate} currency={currency} compact />}
                  {...soldDated}
                  reason="No month in the feed carries a figure for them yet."
                  help="Their own trade divided by the months they actually traded, so a new starter is not measured against months they were not here for." />
              ) : (
                /* Their monthly figure IS a rate, so a second rate card would
                   be the same number twice. The register is the useful one. */
                <Stat label="On this register" icon={Users}
                  value={reg && reg.counted > 0 ? <Num value={reg.counted} /> : null}
                  reason={reg?.reason ?? "Nobody else sells for this company."}
                  help={reg ? `Everybody selling for this company who carries a figure. ${reg.note}` : undefined} />
              )}
            </Card>
            <Card>
              <Stat label="Margin"
                value={canCost && live && sold.marginPct !== null && sold.marginPct !== undefined
                  ? <Pct value={sold.marginPct} alreadyPercent decimals={1} /> : null}
                {...soldDated}
                reason={!canCost ? "Margin is a cost figure, and costs are not yours to see."
                  : live ? "No line of theirs carries a cost, so a margin cannot be worked out."
                    : onRecord
                      ? "Their record carries what they sell, not what it cost, so no margin can be worked out for one person."
                      : "No sale is filed against this person, so there is nothing to work a margin out of."}
                help={canCost && live ? "Invoiced value less what the goods cost, over the whole window." : undefined} />
            </Card>
            <Card>
              <Stat label="The middle of the register" icon={Users}
                value={reg?.middle === null || reg?.middle === undefined
                  ? null : <Money value={reg.middle} currency={currency} compact />}
                reason={reg?.reason ?? undefined}
                {...registerDated}
                help={reg ? `${reg.note} ${reg.fairness}` : undefined} />
            </Card>
          </div>

          <Tabs ariaLabel="Salesman views" className="mt-4" tabs={[
            { key: "figures", label: "What they sell" },
            { key: "person", label: "The person" },
          ]}>
            {(tab) => tab === "person"
              ? <PersonTab d={data} currency={currency} />
              : <FiguresTab d={data} currency={currency} canCost={canCost} />}
          </Tabs>
        </>
      )}
    </PageShell>
  );
}

/* =============================================================== figures */

function FiguresTab({ d, currency, canCost }: { d: Salesman; currency: string; canCost: boolean }) {
  const money = (v: number | null) => formatMoney(v ?? 0, currency, { compact: true });
  const sold = d.sold;
  const t = d.target;
  const reg = d.register;

  /* The month the ledger stops in holds part of a month. chartSummary reads
     the last point against the first and reports "fell 61%" — eleven days of
     December set against a whole January, which is a figure nobody measured.
     The subtitle warned a sighted reader about the sales chart and nobody at
     all about the volume chart, so the warning now rides on both, and on the
     summary a screen reader is read instead of the picture. */
  const running = sold.available && sold.partialMonth
    ? `${formatMonth(sold.partialMonth, { long: true })} is still running — it holds the days up to `
      + `${formatDateShort(d.asOf)}, so the step down at the end is the calendar, not the trade.`
    : null;
  const withRunning = (s: string) => (running ? `${s} ${running}` : s);

  const saleSeries = [{ key: "value", label: "Invoiced sales" }];
  const volumeSeries = [{ key: "units", label: "Units" }, { key: "lines", label: "Lines" }];
  const rows = (sold.available ? sold.months : []) as unknown as Array<Record<string, unknown>>;

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {sold.available ? (
        <ChartCard title="Sold, month by month" className="xl:col-span-2"
          subtitle={withRunning(sold.window)}
          asOf={d.asOf} source="erp" height={300}
          legend={saleSeries}
          summary={withRunning(chartSummary(rows, "month", saleSeries, { noun: "Sales", format: money }))}
          table={tableFromSeries(rows, "month",
            [...saleSeries, { key: "units", label: "Units" }, { key: "lines", label: "Lines" }],
            { xHeader: "Month", xFormat: monthTick })}>
          <SxAreaChart data={rows} xKey="month" xFormat={monthTick}
            series={saleSeries} format={money} height={300} />
        </ChartCard>
      ) : !d.attribution ? (
        /* This company does name the salesman on a stock line — this one person
           just has nothing filed against him. Saying anything about profit
           reports here would describe a different company's ERP. */
        <Card className="xl:col-span-2" title="Sold over time"
          subtitle="Nothing at the counter is filed against this person.">
          <NeedsData reason={sold.reason} />
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            Every sale at this company carries the salesman&rsquo;s code, so the month-by-month
            picture draws itself the moment a line is filed against them. Until one is, there is
            nothing to draw &mdash; which is not the same as a run of months in which they sold
            nothing.
          </p>
        </Card>
      ) : (
        <Card className="xl:col-span-2" title="Sold over time"
          subtitle="What this company's feed can and cannot say about one person.">
          <KeyValueList>
            <KeyValueRow label="What the record holds, each month" mono>
              {d.person.monthlyTarget === null
                ? <span className="text-muted">Nothing</span>
                : <Money value={d.person.monthlyTarget} currency={currency} />}
            </KeyValueRow>
            {/* The period behind that rate. Its start is the only date the
                record carries for these people — they arrived on a report,
                not on a joining date — and the closing date stayed on the
                import note. Say both of those rather than imply a window
                that runs to the ledger's last day. */}
            <KeyValueRow label="The period it was measured over">
              {d.person.startedOn
                ? `A profit report beginning ${formatDate(d.person.startedOn)}. Its closing date is on the import note in the Data Centre, not on their record.`
                : <span className="text-muted">Not recorded</span>}
            </KeyValueRow>
            <KeyValueRow label="What the ledger holds">
              {d.ledger.from && d.ledger.to
                ? `Stock movements from ${formatDateShort(d.ledger.from)} to ${formatDateShort(d.ledger.to)}, with no salesman on any line`
                : <span className="text-muted">No stock movement at their counter at all</span>}
            </KeyValueRow>
          </KeyValueList>
          <p className="mt-3 text-[13px] leading-relaxed">
            That monthly figure is a rate measured over the period the profit report covered. It is
            not a month anybody can point at, so there is no series behind it to draw.
          </p>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            Drawing a day or a month for this person would mean splitting the counter between the
            people on it by a rule nobody at the shop agreed to. The figure above is what was
            actually measured; the shape of the months behind it was not.
          </p>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            Who bought from them, what they sold most of and at what margin are out of reach for
            the same reason, so this page does not guess at any of them. A salesman on each sale
            line would turn all four into live figures.
          </p>
        </Card>
      )}

      <Card title="Against their monthly figure"
        subtitle={t.month ? `The last month the feed ran all the way through, ${formatMonth(t.month, { long: true })}.` : undefined}>
        {t.reason ? (
          <NeedsData reason={t.reason} compact />
        ) : (
          <>
            <ProgressBar label={`Written against ${formatMoney(t.monthly ?? 0, currency, { compact: true })} a month`}
              value={t.pct ?? 0} max={Math.max(100, t.pct ?? 0)}
              valueLabel={`${(t.pct ?? 0).toFixed(0)}%`}
              tone={(t.pct ?? 0) >= 100 ? "good" : (t.pct ?? 0) >= 80 ? "warn" : "bad"} />
            <KeyValueList className="mt-3">
              <KeyValueRow label="The figure on their record" mono>
                <Money value={t.monthly} currency={currency} /></KeyValueRow>
              <KeyValueRow label="Written that month" mono>
                <Money value={t.achieved} currency={currency} /></KeyValueRow>
            </KeyValueList>
            <p className="mt-3 text-[12px] leading-relaxed text-muted">
              A part-run month is never set beside a whole month&rsquo;s figure, so the month the
              ledger stops in is left out of this one rather than read as a collapse.
            </p>
          </>
        )}
      </Card>

      <Card title="Beside the rest of the counter"
        subtitle={reg.counted > 0
          ? `${formatNumber(reg.counted)} ${reg.counted === 1 ? "person sells" : "people sell"} for this company.`
          : undefined}>
        {reg.reason ? (
          <NeedsData reason={reg.reason} compact />
        ) : (
          <KeyValueList>
            <KeyValueRow label="Their own figure" mono>
              <Money value={reg.theirs} currency={currency} /></KeyValueRow>
            <KeyValueRow label="The middle of the register" mono>
              <Money value={reg.middle} currency={currency} /></KeyValueRow>
            <KeyValueRow label="Where that leaves them">
              {reg.theirs === null || reg.middle === null
                ? <span className="text-muted">Cannot be told</span>
                : reg.theirs >= reg.middle
                  ? "Above the middle of the counter"
                  : "Below the middle of the counter"}
            </KeyValueRow>
          </KeyValueList>
        )}
        <p className="mt-3 text-[13px] leading-relaxed text-muted">{reg.note}</p>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">{reg.fairness}</p>
      </Card>

      {sold.available && (
        <ChartCard title="Units and lines" className="xl:col-span-2"
          subtitle={withRunning("How much went over the counter, and how many separate demands that was.")}
          asOf={d.asOf} source="erp"
          legend={volumeSeries}
          summary={withRunning(chartSummary(rows, "month", volumeSeries,
            { noun: "Volume", format: (v) => (v === null ? "no data" : formatNumber(v)) }))}
          table={tableFromSeries(rows, "month", volumeSeries, { xHeader: "Month", xFormat: monthTick })}>
          <SxBarChart data={rows} xKey="month" xFormat={monthTick} series={volumeSeries} />
        </ChartCard>
      )}

      {/* Where no stock line names him, all three of these say the same thing
          the banner at the top already said. One sentence beats four. */}
      {sold.available && (
      <Card title="Who buys from them" subtitle="The last six months, by what they were invoiced." padding="none">
        {!d.customers.available ? (
          <NeedsData reason={d.customers.reason} />
        ) : (
          <DataTable caption="Accounts this salesman invoiced" className="border-0 shadow-none"
            columns={[
              { key: "name", header: "Customer", priority: 0, render: (r) => r.name },
              { key: "value", header: "Invoiced", priority: 1, numeric: true, sortable: true,
                sortValue: (r) => r.value, render: (r) => <Money value={r.value} currency={currency} compact /> },
              { key: "units", header: "Units", priority: 2, numeric: true, sortable: true,
                sortValue: (r) => r.units, render: (r) => <Units value={r.units} /> },
              { key: "lines", header: "Lines", priority: 3, numeric: true, sortable: true,
                sortValue: (r) => r.lines, render: (r) => <Num value={r.lines} /> },
            ] as Array<Column<CustomerRow>>}
            rows={d.customers.rows} rowKey={(r) => r.code}
            rowHref={(r) => r.link.href}
            pageSize={12}
            empty={{ title: "No named account", description: d.customers.reason ?? undefined }} />
        )}
      </Card>
      )}

      {sold.available && (
      <Card title="What they sell most of" subtitle="Part groups, last six months." padding="none">
        {d.groups.rows.length === 0 ? (
          <NeedsData reason={d.groups.reason ?? "Nothing is filed against this person."} />
        ) : (
          <DataTable caption="Part groups this salesman sells" className="border-0 shadow-none"
            columns={[
              { key: "group", header: "Part group", priority: 0, render: (r) => r.group },
              { key: "value", header: "Invoiced", priority: 1, numeric: true, sortable: true,
                sortValue: (r) => r.value, render: (r) => <Money value={r.value} currency={currency} compact /> },
              { key: "units", header: "Units", priority: 2, numeric: true, sortable: true,
                sortValue: (r) => r.units, render: (r) => <Units value={r.units} /> },
              { key: "lines", header: "Lines", priority: 3, numeric: true, sortable: true,
                sortValue: (r) => r.lines, render: (r) => <Num value={r.lines} /> },
            ] as Array<Column<Salesman["groups"]["rows"][number]>>}
            rows={d.groups.rows} rowKey={(r) => r.group} pageSize={10} />
        )}
      </Card>
      )}

      {sold.available && (
      <Card title="Their biggest lines" subtitle="Parts, last six months." padding="none" className="xl:col-span-2">
        {d.topParts.length === 0 ? (
          <NeedsData reason={d.topPartsReason ?? "Nothing is filed against this person."} />
        ) : (
          <DataTable caption="Parts this salesman sells most of" className="border-0 shadow-none"
            columns={[
              { key: "partNo", header: "Part", priority: 0, render: (r) => r.partNo },
              { key: "name", header: "What it is", priority: 1, render: (r) => r.name },
              { key: "value", header: "Invoiced", priority: 2, numeric: true, sortable: true,
                sortValue: (r) => r.value, render: (r) => <Money value={r.value} currency={currency} compact /> },
              { key: "units", header: "Units", priority: 3, numeric: true, sortable: true,
                sortValue: (r) => r.units, render: (r) => <Units value={r.units} /> },
            ] as Array<Column<Salesman["topParts"][number]>>}
            rows={d.topParts} rowKey={(r) => r.partNo} rowHref={(r) => r.link.href} pageSize={10} />
        )}
      </Card>
      )}

      {!canCost && (
        <p className="xl:col-span-2 text-[12px] text-muted">
          Cost and margin are left out of this page because they are not yours to see. Everything
          else on it is what the counter invoiced.
        </p>
      )}
    </div>
  );
}

/* ================================================================ person */

function PersonTab({ d, currency }: { d: Salesman; currency: string }) {
  const p = d.person;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Who they are">
        <KeyValueList>
          <KeyValueRow label="Name">{p.name}</KeyValueRow>
          <KeyValueRow label="Code" mono>{p.code}</KeyValueRow>
          <KeyValueRow label="Role">{titleise(p.role)}</KeyValueRow>
          <KeyValueRow label="Status"><StatusPill kind="employee" status={p.status} /></KeyValueRow>
          <KeyValueRow label="Company">
            {p.companyName ?? p.companyCode}
          </KeyValueRow>
          <KeyValueRow label="On the books since">
            {p.startedOn ? formatDate(p.startedOn) : <span className="text-muted">Not recorded</span>}
          </KeyValueRow>
          <KeyValueRow label="The figure on their record" mono>
            <Money value={p.monthlyTarget} currency={currency} />
          </KeyValueRow>
        </KeyValueList>
        <p className="mt-3 text-[12px] leading-relaxed text-muted">
          {d.attribution
            ? "The figure is what this person was measured selling in a month. The date above is the "
              + "earliest their record carries — where a company's people arrived with a period report, "
              + "that is the start of the period rather than the day they were taken on."
            : "The figure is what they are expected to write in a month. Every sale they make carries "
              + "their code, so what they actually write is on the other tab."}
        </p>
      </Card>

      <Card title="Where they work">
        <KeyValueList>
          <KeyValueRow label="Counter">
            {p.locationName ?? <span className="text-muted">Not posted to a shop</span>}
          </KeyValueRow>
          <KeyValueRow label="What it is">
            {p.locationKind === "branch" ? "Branch — walk-in counter"
              : p.locationKind === "store" ? "Trade shop"
                : p.locationKind ? titleise(p.locationKind)
                  : <span className="text-muted">Not recorded</span>}
          </KeyValueRow>
        </KeyValueList>
        {d.locationNote && (
          <p className="mt-3 rounded-lg bg-info-soft px-3 py-2 text-[13px] leading-relaxed text-info-ink">
            {d.locationNote}
          </p>
        )}
      </Card>

      <Card title="Where these figures come from" className="xl:col-span-2">
        <KeyValueList>
          <KeyValueRow label="The ledger at their counter">
            <AsOfChip asOf={d.asOf} source={d.source} />
          </KeyValueRow>
          <KeyValueRow label="What it covers">
            {d.ledger.from && d.ledger.to
              ? `${formatDate(d.ledger.from)} to ${formatDate(d.ledger.to)}`
              : <span className="text-muted">Nothing has come across for this counter</span>}
          </KeyValueRow>
          <KeyValueRow label="Does a stock line name them?">
            <span className={cx(d.attribution && "text-warn-ink")}>
              {d.attribution ? "No — the figures come off a period report" : "Yes — every sale carries their code"}
            </span>
          </KeyValueRow>
        </KeyValueList>
        <p className="mt-3 text-[13px] leading-relaxed text-muted">
          {d.attribution
            ?? "Every figure on this page is worked out from the stock movements at this person's own "
              + "counter, up to the day the ledger runs to — never up to today."}
        </p>
      </Card>
    </div>
  );
}
