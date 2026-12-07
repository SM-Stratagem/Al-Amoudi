"use client";
import * as React from "react";
import Link from "next/link";
import { CircleCheck, TriangleAlert } from "lucide-react";
import {
  AsOfChip, Button, Card, ConfirmDialog, DataTable, EmptyState, Num, Pct, ProgressBar,
  RequirePermission, Section, Skeleton, Stat, StatusPill, Tabs, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";
import { safeHref } from "@/lib/sx/links";

interface Check {
  key: string; area: string; areaLabel: string; label: string;
  what: string; why: string; howToFix: string; who: string;
  bad: number | null; total: number | null; sharePct: number | null;
  state: string; notCollected?: boolean; link?: string;
  acknowledged: { note: string | null; by_name: string | null; at: number | null } | null;
}

export default function QualityPage() {
  return <RequirePermission perm="dashboard.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["tab", "area", "check"]);
  return (
    <PageShell
      title="Data quality"
      section="Data"
      subtitle="How much you can trust the numbers, and what to fix first."
      explain={
        <>
          Every check says <strong>what</strong> is wrong, <strong>why</strong> it matters,
          <strong> how</strong> to fix it and <strong>who</strong> can. A check about money reads
          &ldquo;not collected&rdquo; and leaves the score alone where the source sends no money
          values at all &mdash; that is a gap in what we are given, not a mistake in the data.
        </>
      }
      filters={values.tab}
    >
      <Tabs ariaLabel="Data quality views" tabs={[
        { key: "score", label: "Score" },
        { key: "gaps", label: "What's missing and why" },
        { key: "checks", label: "All the checks" },
        { key: "coverage", label: "Months loaded" },
      ]}>
        {(tab) =>
          tab === "gaps" ? <Gaps />
          : tab === "checks" ? <Checks area={values.area} onArea={(v) => set({ area: v })} />
          : tab === "coverage" ? <Coverage />
          : <Score />
        }
      </Tabs>
    </PageShell>
  );
}

function Score() {
  const { data, loading } = useSx<{
    score: number | null; band: string; thresholds: { good: number; warning: number };
    byArea: Array<{ area: string; label: string; score: number | null; weight: number; checks: number }>;
    whatToDoFirst: Array<{ key: string; label: string; area: string; bad: number | null; total: number | null;
      howToFix: string; who: string; link?: string }>;
    acknowledged: string[]; asOf: string;
  }>("quality/score");

  const tone = data?.band === "good" ? "good" : data?.band === "warning" ? "warn" : "bad";

  return (
    <>
      <div className="mb-4 grid gap-4 xl:grid-cols-[22rem_1fr]">
        <Card title="The score" subtitle="Out of a hundred">
          {loading ? <Skeleton className="h-40" /> : (
            <div className="flex flex-col items-center py-2">
              <ScoreRing value={data?.score ?? null} tone={tone} />
              <StatusPill tone={tone} className="mt-3"
                label={data?.band === "good" ? "Good" : data?.band === "warning" ? "Needs work" : data?.band === "poor" ? "Poor" : "Not known"} />
              <p className="mt-2 text-center text-[12px] text-muted">
                {data?.thresholds.good ?? 90} and above is good; below {data?.thresholds.warning ?? 70} needs work.
              </p>
            </div>
          )}
        </Card>

        <Card title="What to do first" subtitle="The checks pulling the score down hardest" padding="none">
          {loading ? <div className="p-4"><Skeleton className="h-40" /></div>
            : (data?.whatToDoFirst ?? []).length === 0
              ? <EmptyState icon={CircleCheck} title="Nothing needs fixing" description="Every check is clean." compact />
              : (
                <ul className="divide-y divide-line">
                  {(data?.whatToDoFirst ?? []).map((c) => (
                    <li key={c.key} className="px-4 py-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[13px] font-semibold">{c.label}</p>
                          <p className="mt-0.5 text-[12px] text-muted">
                            {formatNumber(c.bad ?? 0)} of {formatNumber(c.total ?? 0)} affected
                          </p>
                        </div>
                        {safeHref(c.link) && <Button size="sm" href={safeHref(c.link)!}>Go and fix it</Button>}
                      </div>
                      <p className="mt-1.5 text-[12px]">{c.howToFix}</p>
                      <p className="mt-0.5 text-[12px] text-muted">Who can: {c.who}</p>
                    </li>
                  ))}
                </ul>
              )}
        </Card>
      </div>

      <Section title="By area" description="Each area is weighted; the total is the weighted average.">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {(data?.byArea ?? []).map((a) => (
            <Card key={a.area}>
              <ProgressBar label={a.label} value={a.score} max={100}
                valueLabel={a.score === null ? "Not collected" : `${a.score.toFixed(0)}`}
                tone={a.score === null ? "info" : a.score >= 90 ? "good" : a.score >= 70 ? "warn" : "bad"} />
              <p className="mt-1.5 text-[12px] text-muted">
                {a.checks} checks · weight {a.weight}
              </p>
            </Card>
          ))}
        </div>
      </Section>
      <AsOfChip asOf={data?.asOf} source="computed" className="mt-4" />
    </>
  );
}

function ScoreRing({ value, tone }: { value: number | null; tone: "good" | "warn" | "bad" }) {
  const r = 58, c = 2 * Math.PI * r;
  const pct = value === null ? 0 : Math.max(0, Math.min(100, value));
  const colour = tone === "good" ? "var(--good)" : tone === "warn" ? "var(--warn)" : "var(--bad)";
  return (
    <svg width="150" height="150" viewBox="0 0 150 150" role="img"
      aria-label={value === null ? "The score cannot be worked out" : `Data quality score ${value.toFixed(0)} out of 100`}>
      <circle cx="75" cy="75" r={r} fill="none" stroke="var(--cream)" strokeWidth="14" />
      {value !== null && (
        <circle cx="75" cy="75" r={r} fill="none" stroke={colour} strokeWidth="14" strokeLinecap="round"
          strokeDasharray={`${(pct / 100) * c} ${c}`} transform="rotate(-90 75 75)" />
      )}
      <text x="75" y="80" textAnchor="middle" fontSize="34" fontWeight="700" fill="var(--text)"
        style={{ fontVariantNumeric: "tabular-nums" }}>
        {value === null ? "—" : value.toFixed(0)}
      </text>
      <text x="75" y="100" textAnchor="middle" fontSize="11" fill="var(--muted)">out of 100</text>
    </svg>
  );
}

function Gaps() {
  const { data, loading } = useSx<{
    groups: Array<{ group: string; rows: Array<{ key: string; label: string; what: string; why: string;
      howToFix: string; who: string; count: number | null; total: number | null; notCollected: boolean; link?: string }> }>;
    asOf: string;
  }>("quality/gaps");

  return (
    <>
      {loading && <Skeleton className="h-64 rounded-xl" />}
      {(data?.groups ?? []).map((g) => (
        <Section key={g.group} title={`Missing ${g.group}`} className="mb-6"
          description={
            g.group === "in the source data" ? "The system we read from does not hold it."
            : g.group === "never collected" ? "Nobody has ever filled it in."
            : "Something about how it was loaded lost it."
          }>
          {g.rows.length === 0 ? (
            <Card><EmptyState icon={CircleCheck} title="Nothing missing here" compact /></Card>
          ) : (
            <div className="grid gap-3 xl:grid-cols-2">
              {g.rows.map((r) => (
                <Card key={r.key}>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-[14px] font-semibold">{r.label}</h3>
                    <span className="sx-chip bg-warn-soft text-warn-ink">
                      {formatNumber(r.count ?? 0)}{r.total ? ` of ${formatNumber(r.total)}` : ""}
                    </span>
                  </div>
                  <dl className="mt-2 flex flex-col gap-1.5 text-[12px]">
                    <div><dt className="inline font-semibold">What: </dt><dd className="inline">{r.what}</dd></div>
                    <div><dt className="inline font-semibold">Why it matters: </dt><dd className="inline">{r.why}</dd></div>
                    <div><dt className="inline font-semibold">How to fix it: </dt><dd className="inline">{r.howToFix}</dd></div>
                    <div><dt className="inline font-semibold">Who can: </dt><dd className="inline">{r.who}</dd></div>
                  </dl>
                  {safeHref(r.link) && (
                    <Link href={safeHref(r.link)!} className="sx-focus mt-2 inline-block rounded text-[12px] text-brand-deep underline">
                      Go to where it is fixed
                    </Link>
                  )}
                </Card>
              ))}
            </div>
          )}
        </Section>
      ))}
      <AsOfChip asOf={data?.asOf} source="computed" />
    </>
  );
}

function Checks({ area, onArea }: { area: string; onArea: (v: string) => void }) {
  const { can } = useAccess();
  const { data, loading } = useSx<{
    rows: Check[]; total: number; areas: Array<{ key: string; label: string }>; asOf: string;
  }>("quality/checks", { area });
  const [acking, setAcking] = React.useState<Check | null>(null);

  return (
    <>
      <div className="sx-card mb-4 flex flex-wrap gap-1.5 p-3">
        <Button size="sm" variant={area ? "secondary" : "primary"} onClick={() => onArea("")}>Every area</Button>
        {(data?.areas ?? []).map((a) => (
          <Button key={a.key} size="sm" variant={area === a.key ? "primary" : "secondary"}
            onClick={() => onArea(a.key)}>{a.label}</Button>
        ))}
      </div>

      <DataTable
        caption="Data quality checks"
        columns={[
          { key: "label", header: "Check", priority: 0,
            render: (r) => <span className="block">
              <span className="font-medium">{r.label}</span>
              <span className="block text-[12px] text-muted">{r.what}</span></span> },
          { key: "areaLabel", header: "Area", priority: 4, render: (r) => r.areaLabel },
          { key: "state", header: "State", priority: 1,
            render: (r) => r.notCollected
              ? <StatusPill tone="info" label="Not collected" />
              : r.state === "good"
                ? <StatusPill tone="good" label="Clean" />
                : <StatusPill tone="warn" label="Needs attention" /> },
          { key: "bad", header: "Affected", priority: 2, numeric: true, sortable: true, sortValue: (r) => r.bad,
            render: (r) => r.bad === null
              ? <span className="text-muted">&mdash;</span>
              : <span className={cx(r.bad > 0 && "font-semibold")}>{formatNumber(r.bad)}</span> },
          { key: "sharePct", header: "Share", priority: 3, numeric: true,
            render: (r) => <Pct value={r.sharePct} alreadyPercent decimals={1} /> },
          { key: "howToFix", header: "How to fix it",
            render: (r) => <span className="block">
              <span className="block text-[12px]">{r.howToFix}</span>
              <span className="block text-[12px] text-muted">Who: {r.who}</span></span> },
          ...(can("data.manage") ? [{
            key: "actions", header: "",
            render: (r: Check) => r.acknowledged
              ? <span className="sx-chip bg-cream text-muted">Known</span>
              : (r.bad ?? 0) > 0
                ? <Button size="sm" onClick={(e) => { e.stopPropagation(); setAcking(r); }}>Mark as known</Button>
                : null,
          }] : []),
        ] as Array<Column<Check>>}
        rows={data?.rows} rowKey={(r) => r.key} loading={loading} total={data?.total} pageSize={40}
        empty={{ title: "No checks in this area" }}
      />

      <ConfirmDialog
        open={acking !== null} onClose={() => setAcking(null)}
        title="Mark this check as known"
        confirmLabel="Mark it known"
        message={
          <>
            <p>&ldquo;{acking?.label}&rdquo; will stop counting toward the data quality score.</p>
            <p className="mt-2 text-muted">
              Use this when you know about the problem and have decided not to fix it. It stays
              on the list, marked, so nobody mistakes it for clean data.
            </p>
          </>
        }
        onConfirm={async () => {
          try {
            const out = await sxSend<{ message: string }>("POST", "quality/acknowledge", { key: acking?.key });
            toast.success(out.message);
            mutateSx("quality");
          } catch (e) { toast.error(errorMessage(e)); throw e; }
        }}
      />
    </>
  );
}

function Coverage() {
  const { data, loading } = useSx<{
    rows: Array<{ region: string; locations: number; reporting: number; monthsLoaded: number; reason: string | null }>;
    quiet: Array<{ code: string; name: string; region: string | null; stoppedOn: string | null; link: { href: string } }>;
    asOf: string;
  }>("quality/coverage");

  return (
    <>
      <DataTable
        caption="Months loaded by region"
        columns={[
          { key: "region", header: "Region", priority: 0, render: (r) => r.region },
          { key: "locations", header: "Locations", priority: 1, numeric: true, render: (r) => <Num value={r.locations} /> },
          { key: "reporting", header: "Reporting", priority: 2, numeric: true,
            render: (r) => <span className={cx(r.reporting < r.locations && "font-semibold text-warn-ink")}>
              {formatNumber(r.reporting)}</span> },
          { key: "monthsLoaded", header: "Months loaded", priority: 3, numeric: true, render: (r) => <Num value={r.monthsLoaded} /> },
          { key: "reason", header: "", render: (r) => r.reason
            ? <span className="flex items-center gap-1.5 text-[12px] text-bad-ink">
                <TriangleAlert size={13} strokeWidth={2} aria-hidden="true" />{r.reason}
              </span>
            : null },
        ] as Array<Column<NonNullable<typeof data>["rows"][number]>>}
        rows={data?.rows} rowKey={(r) => r.region} loading={loading}
        empty={{ title: "No region has any data" }}
      />

      {(data?.quiet ?? []).length > 0 && (
        <Card className="mt-4" title="Locations that stopped reporting"
          subtitle="Their stock reads unknown, never empty, so they do not drag fill rate down">
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {(data?.quiet ?? []).map((q) => (
              <li key={q.code} className="flex items-center justify-between gap-2">
                <Link href={q.link.href} className="sx-focus rounded font-medium hover:underline">{q.name}</Link>
                <span className="text-[12px] text-muted">stopped {q.stoppedOn}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <AsOfChip asOf={data?.asOf} source="computed" className="mt-4" />
    </>
  );
}


