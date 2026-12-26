"use client";
import * as React from "react";
import { ShieldAlert, TriangleAlert } from "lucide-react";
import {
  AsOfChip, Card, ChartCard, DataTable, EmptyState, Money, NeedsData, Num, Pct,
  RequirePermission, SelectField, Skeleton, StatusPill, SxBarChart, SxLineChart,
  chartSummary, cx, tableFromSeries, type Column, type SeriesDef,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { DASH, formatMoney, formatMonth, formatPct } from "@/lib/sx/format";

/* ---------------------------------------------------------------- types */

interface SchemeMonth {
  month: string;
  targetPct: number | null;
  gate: string | null;
  marginPct: number | null;
  costOfSales: number | null;
  purchases: number | null;
  status: string | null;
  note: string | null;
  statusFormula: string | null;
  basis: "before" | "after" | null;
}

interface SchemePeriod {
  periodType: string;
  start: string;
  end: string;
  spanMonths: number | null;
  monthsObserved: number | null;
  eligibleMonths: number | null;
  reviewMonths: number | null;
  recentStatus: string | null;
  rewardEligible: boolean | null;
  answerFormula: string | null;
  conflictGroup: number | null;
}

interface Defect {
  kind: string; subject: string; month: string | null;
  headline: string; detail: string; measure: number | null;
}

interface SchemeAnswer {
  available: boolean;
  reason: string | null;
  withheld: number;
  people: Array<{ key: string; name: string; store: string | null; months: number }>;
  person: null | {
    key: string; name: string; store: string | null;
    sources: string[];
    months: Array<Omit<SchemeMonth, "costOfSales" | "purchases"> & { costOfSales?: number | null; purchaseCost?: number | null }>;
    periods: SchemePeriod[];
    defects: Defect[];
    basisBreakMonth: string | null;
  };
  asOf: string | null;
  source: string | null;
}

/* -------------------------------------------------------------- helpers */

const STATUS_TONE: Record<string, "good" | "warn"> = { eligible: "good", review: "warn" };
const STATUS_WORD: Record<string, string> = { eligible: "Eligible", review: "Under review" };

function periodName(t: string): string {
  const s = t.trim().toLowerCase();
  if (s === "6m") return "Six months";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function rewardPill(v: boolean | null) {
  if (v === null) return <span className="text-muted">Not answered</span>;
  return <StatusPill tone={v ? "good" : "neutral"} label={v ? "Reward: yes" : "Reward: no"} />;
}

/* =========================================================== the page == */

export default function KpiSchemePage() {
  return <RequirePermission perm="hr.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  /* In the URL, so one person's scheme can be linked and reloaded. */
  const { values, set } = useParams(["person"]);
  const person = values.person ?? "";
  const setPerson = (v: string) => set({ person: v });
  const { data, loading, error } = useSx<SchemeAnswer>("scheme/person", person ? { person } : undefined);

  const p = data?.person ?? null;
  /* Cost of sales and purchases are cost figures: the server leaves them out
     for a reader without cost.view, and the page then leaves out their
     column and chart rather than showing a column of dashes. */
  const months: SchemeMonth[] = React.useMemo(() => (p?.months ?? []).map((m) => ({
    ...m, costOfSales: m.costOfSales ?? null, purchases: m.purchaseCost ?? null,
  })), [p]);
  const costShown = (p?.months ?? []).some((m) => "costOfSales" in m);
  const defects = p?.defects ?? [];
  const brk = p?.basisBreakMonth ?? null;
  const money = (v: number | null) => (v === null ? DASH : formatMoney(v, currency, { compact: true }));

  const of = (kind: string) => defects.filter((d) => d.kind === kind);
  const conflicts = of("contradiction");
  const basisDefects = of("basis_break");
  /* the proof that no rule on these columns can produce the status leads;
     what WOULD reproduce it follows. The proof is the one tied to a month. */
  const ruleDefects = [...of("status_rule")].sort((a, b) => (a.month ? 0 : 1) - (b.month ? 0 : 1));
  const otherDefects = defects.filter(
    (d) => !["contradiction", "basis_break", "status_rule"].includes(d.kind));

  const conflictRows = (p?.periods ?? []).filter((x) => x.conflictGroup !== null);
  const conflictGroups = [...new Set(conflictRows.map((x) => x.conflictGroup))];

  /* Percentages are measured the same way all year, so one unbroken line is
     an honest drawing of them. */
  const targetSeries: SeriesDef[] = [{ key: "targetPct", label: "Sales against target (%)", slot: 0 }];
  const marginSeries: SeriesDef[] = [{ key: "marginPct", label: "Rolling 3-month margin (%)", slot: 1 }];

  /* The money columns are not. Each footing is its own series, so no mark is
     ever drawn across the join and the legend names both sides. */
  const moneySeries: SeriesDef[] = brk
    ? [
        { key: "costBefore", label: `Cost of sales — up to the change`, slot: 4 },
        { key: "costAfter", label: `Cost of sales — from ${formatMonth(brk)}`, slot: 3 },
        { key: "buysBefore", label: `Purchases — up to the change`, slot: 5 },
        { key: "buysAfter", label: `Purchases — from ${formatMonth(brk)}`, slot: 2 },
      ]
    : [
        { key: "costAfter", label: "Cost of sales", slot: 4 },
        { key: "buysAfter", label: "Purchases", slot: 2 },
      ];

  const moneyData = React.useMemo(() => months.map((m) => {
    const before = brk !== null && m.basis === "before";
    return {
      month: m.month,
      costBefore: before ? m.costOfSales : null,
      costAfter: before ? null : m.costOfSales,
      buysBefore: before ? m.purchases : null,
      buysAfter: before ? null : m.purchases,
    };
  }), [months, brk]);

  const monthCols: Array<Column<SchemeMonth>> = [
    {
      key: "month", header: "Month", priority: 0, sortable: true, sortValue: (r) => r.month,
      render: (r) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold">{formatMonth(r.month)}</span>
          {brk && r.month === brk && (
            <span className="sx-chip bg-warn-soft text-warn-ink">the basis changes here</span>
          )}
        </span>
      ),
    },
    {
      key: "targetPct", header: "Target achieved", priority: 1, numeric: true, sortable: true,
      sortValue: (r) => r.targetPct,
      help: <span className="text-[11px] font-normal">What was sold against the month&rsquo;s target of 100%.</span>,
      render: (r) => (r.targetPct === null
        ? <span className="text-muted" title="Not recorded">{DASH}</span>
        : <Pct value={r.targetPct} alreadyPercent decimals={2} />),
    },
    {
      key: "gate", header: "Discipline gate", priority: 3,
      render: (r) => (r.gate
        ? <StatusPill tone={r.gate === "pass" ? "good" : "bad"} label={r.gate === "pass" ? "Pass" : "Fail"} />
        : <span className="text-muted">Not recorded</span>),
    },
    {
      key: "marginPct", header: "Rolling 3-month margin", priority: 2, numeric: true, sortable: true,
      sortValue: (r) => r.marginPct,
      render: (r) => (r.marginPct === null
        ? <span className="text-muted">{DASH}</span>
        : <Pct value={r.marginPct} alreadyPercent decimals={2} />),
    },
    {
      key: "costOfSales", header: "Cost of sales", priority: 5, numeric: true, sortable: true,
      sortValue: (r) => r.costOfSales,
      help: brk ? <span className="text-[11px] font-normal">Greyed months are on the older footing.</span> : undefined,
      render: (r) => (r.costOfSales === null
        ? <span className="text-muted">{DASH}</span>
        : <span className={cx("whitespace-nowrap", r.basis === "before" && "text-muted")} title={r.basis === "before" ? "On the older footing" : undefined}>
            <Money value={r.costOfSales} currency={currency} compact />
          </span>),
    },
    {
      key: "purchases", header: "Purchases", priority: 6, numeric: true, sortable: true,
      sortValue: (r) => r.purchases,
      render: (r) => (r.purchases === null
        ? <span className="text-muted">{DASH}</span>
        : <span className={cx("whitespace-nowrap", r.basis === "before" && "text-muted")} title={r.basis === "before" ? "On the older footing" : undefined}>
            <Money value={r.purchases} currency={currency} compact />
          </span>),
    },
    {
      key: "status", header: "Month status", priority: 4,
      help: <span className="text-[11px] font-normal">What the sheet recorded for the month. The note above this table says what it does and does not follow from.</span>,
      render: (r) => (r.status
        ? <StatusPill tone={STATUS_TONE[r.status] ?? "neutral"} label={STATUS_WORD[r.status] ?? r.status} />
        : <span className="text-muted">Not recorded</span>),
    },
  ];

  const periodCols: Array<Column<SchemePeriod & { __k: string }>> = [
    {
      key: "periodType", header: "Period", priority: 0,
      render: (r) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold">{periodName(r.periodType)}</span>
          {r.spanMonths !== null && (
            <span className="text-[12px] text-muted">covers {r.spanMonths} months</span>
          )}
          {r.conflictGroup !== null && (
            <span className="sx-chip bg-bad-soft text-bad-ink">disagrees with another row</span>
          )}
        </span>
      ),
    },
    {
      key: "dates", header: "Covers", priority: 1,
      render: (r) => `${formatMonth(r.start)} to ${formatMonth(r.end)}`,
    },
    { key: "monthsObserved", header: "Months seen", priority: 4, numeric: true, render: (r) => <Num value={r.monthsObserved} /> },
    { key: "eligibleMonths", header: "Eligible", priority: 5, numeric: true, render: (r) => <Num value={r.eligibleMonths} /> },
    { key: "reviewMonths", header: "Under review", priority: 6, numeric: true, render: (r) => <Num value={r.reviewMonths} /> },
    {
      key: "recentStatus", header: "Latest month", priority: 3,
      render: (r) => (r.recentStatus
        ? <StatusPill tone={STATUS_TONE[r.recentStatus] ?? "neutral"} label={STATUS_WORD[r.recentStatus] ?? r.recentStatus} />
        : <span className="text-muted">Not recorded</span>),
    },
    { key: "rewardEligible", header: "Reward answer", priority: 2, render: (r) => rewardPill(r.rewardEligible) },
  ];

  const notes = months.filter((m) => (m.note ?? "").trim().length > 0);
  const clean = (xs: Array<string | null>) =>
    [...new Set(xs.filter((f): f is string => !!f && f.trim().length > 0))];
  const formulae = clean(months.map((m) => m.statusFormula));
  /* The sheet's own rule behind YES/NO. It reads the period label as well as
     the counts, which is what makes two rows with the same counts answer
     differently — so it belongs on the page beside the rows that disagree. */
  const answerFormulae = clean((p?.periods ?? []).map((x) => x.answerFormula));
  const eligibleCount = months.filter((m) => m.status === "eligible").length;
  const reviewCount = months.filter((m) => m.status === "review").length;

  return (
    <PageShell
      title="KPIs and the reward scheme"
      section="People"
      explain={
        <>
          What the monthly KPI tracker records for one person: how much of the month&rsquo;s target
          was sold, whether the discipline gate was passed, the rolling three-month margin, the
          money that went through, and the status somebody gave the month. Underneath are the
          period summaries and the reward answer.{" "}
          <strong>The page also shows where the tracker does not agree with itself.</strong>{" "}
          It does not settle those disagreements: a figure the sheet does not carry reads as
          &ldquo;not recorded&rdquo;, never as nothing.
        </>
      }
      meta={data?.asOf
        ? <AsOfChip asOf={data.asOf} cadence="monthly" sourceName="the KPI tracker" />
        : undefined}
      actions={(data?.people.length ?? 0) > 1 ? (
        <SelectField
          label="Person"
          value={person || (p?.key ?? "")}
          onChange={(e) => setPerson(e.target.value)}
          options={(data?.people ?? []).map((x) => ({
            value: x.key, label: x.store ? `${x.name} — ${x.store}` : x.name,
          }))}
        />
      ) : undefined}
      filters={person}
    >
      {loading && <Skeleton className="h-96 rounded-xl" />}

      {error && (
        <Card><EmptyState title="We could not open the reward scheme" description={error.message} /></Card>
      )}

      {data && !data.available && !loading && (
        <Card>
          <NeedsData reason={data.reason ?? "There is nothing on the scheme to show yet."} />
        </Card>
      )}

      {data && data.available && p && (
        <div className="flex flex-col gap-4">

          {/* ---- 1. two rows, one set of figures, opposite answers -------- */}
          {conflicts.length > 0 && (
            <Card className="border-bad bg-bad-soft">
              <div className="flex items-start gap-2">
                <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-bad-ink" />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-bad-ink">
                    Read this before deciding anything about this reward
                  </p>
                  {conflicts.map((d, i) => (
                    <div key={`${d.subject}-${i}`} className="mt-1">
                      <p className="text-[15px] font-bold text-bad-ink">{d.headline}</p>
                      <p className="mt-1 text-[13px] leading-relaxed text-bad-ink">{d.detail}</p>
                    </div>
                  ))}

                  {conflictGroups.map((g) => {
                    const rows = conflictRows.filter((x) => x.conflictGroup === g);
                    const first = rows[0];
                    return (
                      <div key={g} className="mt-3 rounded-lg bg-surface p-3">
                        <p className="text-[12px] text-muted">
                          {formatMonth(first.start)} to {formatMonth(first.end)}
                          {" · "}{first.monthsObserved ?? DASH} months seen
                          {" · "}{first.eligibleMonths ?? DASH} eligible
                          {" · "}{first.reviewMonths ?? DASH} under review
                          {first.recentStatus
                            ? ` · latest month ${STATUS_WORD[first.recentStatus] ?? first.recentStatus}`
                            : ""}
                        </p>
                        <ul className="mt-2 flex flex-wrap gap-2">
                          {rows.map((r, j) => (
                            <li key={`${r.periodType}-${j}`}
                              className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px]">
                              <span className="font-semibold">{periodName(r.periodType)}</span>
                              {rewardPill(r.rewardEligible)}
                            </li>
                          ))}
                        </ul>
                        <p className="mt-2 text-[12px] text-muted">
                          Identical figures on both rows; the only thing that differs is the label.
                          {answerFormulae.length > 0
                            ? " The sheet's own rule behind these answers is printed at the foot of"
                              + " this page, and it sets a different bar for each label \u2014 so what these two"
                              + " rows disagree about is which label this window should carry, not what the"
                              + " figures say. Nothing here picks a label."
                            : " Nothing in the sheet says which answer the business meant, so nothing"
                              + " here chooses one."}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            </Card>
          )}

          {/* ----------------------- 2. at a glance ----------------------- */}
          <Glance
            name={p.name} store={p.store} months={months} periods={p.periods}
            disputed={conflicts.length > 0}
            eligibleCount={eligibleCount} reviewCount={reviewCount}
          />

          {/* ------------------- 3. the percentage charts ------------------ */}
          {/* Two charts, not one: target sits near 100 and margin near 20, so
              on a shared 0–100 axis both were drawn as flat lines. */}
          <div className="grid gap-4 lg:grid-cols-2">
            {([
              { series: targetSeries, title: "Sales against target", ref: { y: 100, label: "Target 100%" },
                subtitle: "What was sold against the month's target. The dashed line is the target met exactly." },
              { series: marginSeries, title: "Rolling three-month margin", ref: undefined,
                subtitle: "The margin over the latest three months together, as the tracker records it." },
            ] as const).map((c) => (
              <ChartCard
                key={c.title}
                title={c.title}
                subtitle={c.subtitle}
                height={220}
                summary={chartSummary(months as unknown as Array<Record<string, unknown>>, "month", [...c.series], {
                  noun: c.title,
                  format: (v) => (v === null ? "not recorded" : formatPct(v, { alreadyPercent: true, decimals: 1 })),
                })}
                table={tableFromSeries(months as unknown as Array<Record<string, unknown>>, "month", [...c.series], {
                  xHeader: "Month", caption: `${c.title} by month`,
                  xFormat: (v) => formatMonth(v),
                  format: (v) => (v === null ? DASH : formatPct(v, { alreadyPercent: true, decimals: 2 })),
                })}
                empty={months.length === 0 ? { title: "No months to draw", description: "Nothing has been recorded for this person yet." } : undefined}
              >
                {months.length > 0 && (
                  <SxLineChart
                    data={months as unknown as Array<Record<string, unknown>>}
                    xKey="month" series={[...c.series]} fitY reference={c.ref}
                    xFormat={(v) => formatMonth(String(v))}
                    format={(v) => (v === null ? DASH : formatPct(v, { alreadyPercent: true, decimals: 2 }))}
                    height={220}
                  />
                )}
              </ChartCard>
            ))}
          </div>

          {/* --------------------- 4. the money chart ---------------------- */}
          {basisDefects.map((d, i) => (
            <Card key={`${d.subject}-${i}`} className="border-warn bg-warn-soft">
              <p className="text-[15px] font-bold text-warn-ink">{d.headline}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-warn-ink">{d.detail}</p>
              <p className="mt-2 text-[13px] font-semibold text-warn-ink">
                So the step in the bars below is an accounting change, not a collapse in buying. Read each
                run on its own: do not add or average across the join, and do not read the gap as a trend.
              </p>
            </Card>
          ))}
{costShown && (
          <ChartCard
            title="Cost of sales and purchases"
            subtitle={brk
              ? "From the KPI tracker, drawn as two separate runs because these columns are not counting the same thing on both sides of the join."
              : "From the KPI tracker, month by month."}
            legend={moneySeries} legendKind="swatch"
            height={260}
            summary={brk
              ? `Cost of sales and purchases in two runs, split at ${formatMonth(brk, { long: true })} where the measurement changed. The two runs are not comparable and are not drawn as one line.`
              : chartSummary(moneyData as unknown as Array<Record<string, unknown>>, "month", moneySeries,
                { noun: "Cost of sales and purchases", format: (v) => money(v) })}
            table={tableFromSeries(moneyData as unknown as Array<Record<string, unknown>>, "month", moneySeries, {
              xHeader: "Month", caption: "Cost of sales and purchases by month",
              xFormat: (v) => formatMonth(v), format: (v) => money(v),
            })}
            empty={months.length === 0 ? { title: "No months to draw", description: "Nothing has been recorded for this person yet." } : undefined}
          >
            <>
              {months.length > 0 && (
                <SxBarChart
                  data={moneyData as unknown as Array<Record<string, unknown>>}
                  xKey="month" series={moneySeries}
                  xFormat={(v) => formatMonth(String(v))}
                  format={(v) => money(v)}
                  height={260}
                />
              )}
            </>
          </ChartCard>
          )}

          {/* -------------------- 5. the period answers -------------------- */}
          <Card
            title="Period summaries and the reward answer"
            subtitle="Straight from the tracker. Nothing here is recalculated."
            padding="none"
          >
            <DataTable
              caption="Reward eligibility by period"
              className="border-0 shadow-none"
              columns={periodCols}
              rows={p.periods.map((x, i) => ({ ...x, __k: `${x.periodType}-${x.start}-${x.end}-${i}` }))}
              rowKey={(r) => r.__k}
              empty={{
                title: "No period summaries",
                description: "The tracker holds months for this person but no period rows.",
              }}
            />
          </Card>

          {/* ---------------- 6. the months, and the caveat ---------------- */}
          <Card
            title="Month by month"
            padding="none"
            subtitle={`${months.length} months on record${brk ? ", on two different footings" : ""}`}
          >
            <div className="flex flex-col gap-2 border-b border-line px-4 py-3 text-[13px] leading-relaxed text-muted">
              {ruleDefects.length > 0 ? ruleDefects.map((d, i) => (
                <p key={`${d.subject}-${i}`}>
                  <strong className="text-ink">{d.headline}</strong> {d.detail}
                </p>
              )) : (
                <p>
                  <strong className="text-ink">Eligible or under review is a person&rsquo;s decision.</strong>{" "}
                  It is recorded here as what was decided, not worked out from the columns beside it.
                </p>
              )}
              <p>
                {formulae.length > 0
                  ? <>The figures are recorded, and the sheet&rsquo;s own formula behind the status is
                      kept at the foot of this page, under &ldquo;How the sheet worked it out&rdquo;. It is kept as text and never run: nothing
                      on this page recomputes a month or second-guesses it.</>
                  : <>The figures are recorded; the judgement is a person&rsquo;s. The rule behind it is
                      not written down anywhere this system can see, so nothing on this page recomputes
                      it or second-guesses it.</>}
              </p>
            </div>
            <DataTable
              caption="The KPI tracker, month by month"
              className="border-0 shadow-none"
              columns={costShown ? monthCols : monthCols.filter((c) => c.key !== "costOfSales" && c.key !== "purchases")}
              rows={months}
              rowKey={(r) => r.month}
              pageSize={24}
              empty={{ title: "No months", description: "Nothing has been recorded for this person yet." }}
            />
          </Card>

          {/* -------------------- 7. what was written ---------------------- */}
          {(notes.length > 0 || formulae.length > 0 || answerFormulae.length > 0) && (
            <Card title="What was written on the sheet"
              subtitle="The tracker's own words, left as they were typed.">
              {notes.length > 0 && (
                <ul className="flex flex-col gap-2 text-[13px]">
                  {notes.map((m) => (
                    <li key={m.month} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
                      <span className="shrink-0 font-semibold text-muted sm:w-24">{formatMonth(m.month)}</span>
                      <span>{m.note}</span>
                    </li>
                  ))}
                </ul>
              )}
              {(formulae.length > 0 || answerFormulae.length > 0) && (
                <details className={cx("text-[13px]", notes.length > 0 && "mt-4 border-t border-line pt-3")}>
                  <summary className="sx-focus cursor-pointer text-brand-deep">How the sheet worked it out</summary>
                  {formulae.length > 0 && (
                    <div className="mt-2">
                      <p className="text-muted">
                        The formula behind the month status, kept as text and never run:
                      </p>
                      <ul className="mt-1.5 flex flex-col gap-1">
                        {formulae.map((f) => (
                          <li key={f} className="sx-tabular break-all rounded bg-cream px-2 py-1 text-[12px]">{f}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {answerFormulae.length > 0 && (
                    <div className="mt-3">
                      <p className="text-muted">
                        The formula behind the reward answer. It reads the period label as well as the counts,
                        which is why two rows over the same months can answer differently. Kept as text and
                        never run:
                      </p>
                      <ul className="mt-1.5 flex flex-col gap-1">
                        {answerFormulae.map((f) => (
                          <li key={f} className="sx-tabular break-all rounded bg-cream px-2 py-1 text-[12px]">{f}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </details>
              )}
            </Card>
          )}

          {otherDefects.length > 0 && (
            <Card title="Other things the import noticed about this sheet">
              <ul className="flex flex-col gap-2 text-[13px]">
                {otherDefects.map((d, i) => (
                  <li key={`${d.kind}-${i}`}>
                    <strong>{d.headline}</strong> <span className="text-muted">{d.detail}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {data.withheld > 0 && (
            <p className="text-[12px] text-muted">
              {data.withheld} more {data.withheld === 1 ? "person is" : "people are"} on the scheme at
              companies you may not see, so they are not listed here.
            </p>
          )}
        </div>
      )}
    </PageShell>
  );
}

/* ============================================================ at a glance */

/**
 * The scheme on one card: what the sheet answers about the reward, the latest
 * month, and every month as a tile. Nothing on it is worked out here — each
 * figure and status is the one the tracker recorded.
 */
function Glance({ name, store, months, periods, disputed, eligibleCount, reviewCount }: {
  name: string; store: string | null; months: SchemeMonth[]; periods: SchemePeriod[];
  disputed: boolean; eligibleCount: number; reviewCount: number;
}) {
  const latest = months.length > 0 ? months[months.length - 1] : null;
  const answers = periods.filter((x) => x.rewardEligible !== null);
  return (
    <Card>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-muted">On the scheme</p>
          <p className="mt-0.5 text-[20px] font-bold leading-tight">{name}</p>
          <p className="text-[13px] text-muted">
            {store ? `${store} · ` : ""}{months.length} months on record
            {latest ? `, to ${formatMonth(latest.month, { long: true })}` : ""}
          </p>
        </div>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:gap-x-8">
          <div>
            <dt className="text-[12px] font-semibold text-muted">Reward answer</dt>
            <dd className="mt-1 flex flex-wrap gap-1.5">
              {disputed
                ? <StatusPill tone="bad" label="Two answers — not settled" />
                : answers.length === 0
                  ? <span className="text-[13px] text-muted">Not answered</span>
                  : answers.map((x, i) => (
                      <StatusPill key={`${x.periodType}-${i}`} tone={x.rewardEligible ? "good" : "neutral"}
                        label={`${periodName(x.periodType)}: ${x.rewardEligible ? "yes" : "no"}`} />
                    ))}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] font-semibold text-muted">Latest month</dt>
            <dd className="mt-1">
              {latest?.status
                ? <StatusPill tone={STATUS_TONE[latest.status] ?? "neutral"} label={STATUS_WORD[latest.status] ?? latest.status} />
                : <span className="text-[13px] text-muted">Not recorded</span>}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] font-semibold text-muted">Months eligible</dt>
            <dd className="mt-1 text-[20px] font-bold leading-none sx-tabular">
              {eligibleCount}<span className="text-[13px] font-semibold text-muted"> of {eligibleCount + reviewCount}</span>
            </dd>
          </div>
        </dl>
      </div>

      {months.length > 0 && (
        <ol className="mt-4 grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-12" aria-label="Each month's recorded status">
          {months.map((m) => {
            const tone = m.status === "eligible" ? "good" : m.status === "review" ? "warn" : "neutral";
            const gateFail = m.gate === "fail";
            return (
              <li key={m.month}
                title={`${formatMonth(m.month, { long: true })}: ${STATUS_WORD[m.status ?? ""] ?? "no status recorded"}`
                  + `${m.targetPct !== null ? `, ${formatPct(m.targetPct, { alreadyPercent: true, decimals: 1 })} of target` : ""}`
                  + `${gateFail ? ", discipline gate failed" : ""}`}
                className={cx("flex flex-col rounded-lg border px-2 py-1.5",
                  tone === "good" ? "border-good bg-good-soft text-good-ink"
                    : tone === "warn" ? "border-warn bg-warn-soft text-warn-ink"
                    : "border-line bg-surface text-muted")}>
                <span className="text-[11px] font-semibold">{formatMonth(m.month)}</span>
                <span className="sx-tabular text-[14px] font-bold leading-tight">
                  {m.targetPct === null ? DASH : `${Math.round(m.targetPct)}%`}
                </span>
                <span className="flex items-center gap-1 text-[10px] font-semibold">
                  {gateFail && <ShieldAlert size={11} aria-hidden="true" />}
                  {gateFail ? "Gate failed" : m.status === "review" ? "Review" : STATUS_WORD[m.status ?? ""] ?? "\u2014"}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <p className="mt-2 text-[12px] text-muted">
        Each tile is one month as the tracker recorded it: sales against target, and its status.
        Green is eligible, amber under review.
      </p>
    </Card>
  );
}
