"use client";
import * as React from "react";
import Link from "next/link";
import { flushSync } from "react-dom";
import {
  ChevronDown, ChevronUp, ChevronsUpDown, CircleAlert, CircleCheck, CircleHelp,
  Download, Info, Minus, TriangleAlert,
} from "lucide-react";
import { cx, FullFigures, TONE_CHIP } from "./primitives";
import { Button, SelectField } from "./controls";
import { EmptyState, ErrorState, SkeletonTable } from "./states";
import { resolveEmpty, type EmptyCopy } from "@/lib/sx/empty";
import { statusDef, type Tone } from "@/lib/sx/constants";
import { DASH, formatNumber } from "@/lib/sx/format";
import { safeHref } from "@/lib/sx/links";
import type { SxError } from "@/lib/sx/api";
import { useAccess } from "@/lib/sx/me";
import { csvLines } from "@/lib/sx/csv";

/* ===========================================================  StatusPill  */

const TONE_ICON: Record<Tone, React.ElementType> = {
  good: CircleCheck, warn: TriangleAlert, bad: CircleAlert, info: Info, neutral: Minus,
};

export function StatusPill({
  kind, status, tone, label, className, help,
}: {
  kind?: string; status?: string | null; tone?: Tone; label?: string;
  className?: string; help?: boolean;
}) {
  const def = kind ? statusDef(kind, status) : { label: label ?? String(status ?? DASH), tone: tone ?? "neutral" };
  const t = tone ?? def.tone;
  const Icon = TONE_ICON[t];
  const text = label ?? def.label;
  return (
    <span className={cx("sx-chip", TONE_CHIP[t], className)} title={help && "help" in def ? def.help : undefined}>
      <Icon size={12} strokeWidth={2.2} aria-hidden="true" />
      {text}
    </span>
  );
}

export function Badge({ children, tone = "neutral", className }:
  { children: React.ReactNode; tone?: Tone; className?: string }) {
  return <span className={cx("sx-chip", TONE_CHIP[tone], className)}>{children}</span>;
}

/** Severity varies by SHAPE as well as colour. */
export function SeverityDot({ severity, className }: { severity: string; className?: string }) {
  const def = statusDef("severity", severity);
  const shape =
    severity === "critical" ? "rounded-none"                              // square
    : severity === "high" ? "[clip-path:polygon(50%_0,100%_100%,0_100%)]" // triangle
    : severity === "medium" ? "rounded-full"                              // circle
    : "rounded-full border-2 bg-transparent";                             // ring
  const colour =
    def.tone === "bad" ? "bg-bad border-bad"
    : def.tone === "warn" ? "bg-warn border-warn"
    : def.tone === "info" ? "bg-info border-info"
    : "bg-transparent border-line-strong";
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className={cx("inline-block h-2.5 w-2.5 shrink-0", shape, colour, className)} />
      <span className="sx-sr">{def.label}</span>
    </span>
  );
}

/* ============================================================  Sparkline  */

export function Sparkline({
  points, label, tone = "info", width = 92, height = 24,
}: { points: Array<number | null>; label: string; tone?: Tone; width?: number; height?: number }) {
  const real = points.filter((p): p is number => p !== null && Number.isFinite(p));
  if (real.length < 2) {
    return <span className="text-[12px] text-muted" title={`${label}: not enough history`}>{DASH}</span>;
  }
  const min = Math.min(...real), max = Math.max(...real);
  const span = max - min || 1;
  const step = points.length > 1 ? width / (points.length - 1) : width;
  const colour =
    tone === "good" ? "var(--good)" : tone === "warn" ? "var(--warn)"
    : tone === "bad" ? "var(--bad)" : "var(--primary)";

  /* nulls leave gaps — never connect through missing data */
  const segments: string[] = [];
  let cur: string[] = [];
  points.forEach((p, i) => {
    if (p === null || !Number.isFinite(p)) { if (cur.length > 1) segments.push(cur.join(" ")); cur = []; return; }
    const x = (i * step).toFixed(1);
    const y = (height - ((p - min) / span) * (height - 3) - 1.5).toFixed(1);
    cur.push(`${cur.length === 0 ? "M" : "L"}${x},${y}`);
  });
  if (cur.length > 1) segments.push(cur.join(" "));

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img"
      aria-label={`${label}: ${real.length} points, from ${formatNumber(real[0])} to ${formatNumber(real[real.length - 1])}`}
      className="overflow-visible">
      {segments.map((d, i) => (
        <path key={i} d={d} fill="none" stroke={colour} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

/* ==========================================================  ProgressBar  */

export function ProgressBar({
  value, label, valueLabel, tone = "info", max = 1,
}: { value: number | null; label: string; valueLabel?: string; tone?: Tone; max?: number }) {
  const pct = value === null || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, (value / max) * 100));
  const fill =
    tone === "good" ? "bg-good" : tone === "warn" ? "bg-warn" : tone === "bad" ? "bg-bad" : "bg-primary";
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-[12px]">
        <span className="truncate text-muted">{label}</span>
        <span className="sx-tabular shrink-0 font-semibold">{valueLabel ?? (pct === null ? DASH : `${pct.toFixed(0)}%`)}</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-cream"
        role="progressbar" aria-label={label}
        aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}
        aria-valuetext={pct === null ? "No data yet" : undefined}>
        {pct !== null && <div className={cx("h-full rounded-full transition-all", fill)} style={{ width: `${pct}%` }} />}
      </div>
    </div>
  );
}

/* =============================================================  Timeline  */

export interface TimelineEvent {
  id: string | number; at: string | number; actor?: string;
  title: string; detail?: React.ReactNode; tone?: Tone; icon?: React.ElementType;
}

export function Timeline({ events, max = 8, renderTime }:
  { events: TimelineEvent[]; max?: number; renderTime?: (at: string | number) => string }) {
  const [all, setAll] = React.useState(false);
  const shown = all ? events : events.slice(0, max);
  const time = renderTime ?? ((at: string | number) => String(at));
  return (
    <div>
      <ol className="flex flex-col">
        {shown.map((e, i) => {
          const Icon = e.icon;
          const tone = e.tone ?? "neutral";
          return (
            <li key={e.id} className="flex gap-3">
              <div className="flex flex-col items-center">
                <span className={cx(
                  "mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
                  tone === "good" ? "bg-good-soft text-good-ink"
                  : tone === "warn" ? "bg-warn-soft text-warn-ink"
                  : tone === "bad" ? "bg-bad-soft text-bad-ink"
                  : tone === "info" ? "bg-info-soft text-info-ink" : "bg-cream text-muted",
                )}>
                  {Icon ? <Icon size={12} strokeWidth={2} aria-hidden="true" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                </span>
                {i < shown.length - 1 && <span className="w-px flex-1 bg-line" />}
              </div>
              <div className="min-w-0 flex-1 pb-4">
                <p className="text-[13px] font-semibold">{e.title}</p>
                {e.detail && <div className="mt-0.5 text-[12px] text-muted">{e.detail}</div>}
                <p className="mt-0.5 text-[12px] text-muted">
                  {time(e.at)}{e.actor ? ` · ${e.actor}` : ""}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      {events.length > max && (
        <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show ${events.length - max} more`}
        </Button>
      )}
    </div>
  );
}

/* =========================================================  KeyValueList  */

export function KeyValueList({ children, className }: { children: React.ReactNode; className?: string }) {
  return <dl className={cx("divide-y divide-line", className)}>{children}</dl>;
}

export function KeyValueRow({
  label, help, mono, action, children,
}: {
  label: string; help?: React.ReactNode; mono?: boolean;
  action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5 py-2.5 md:flex-row md:items-baseline md:justify-between md:gap-4">
      <dt className="flex items-center gap-1 text-[12px] font-semibold text-muted md:text-[13px]">
        {label}
        {help && <span className="font-normal">{help}</span>}
      </dt>
      <dd className={cx("flex items-center gap-2 text-[13px] md:text-right", mono && "sx-tabular")}>
        {children}
        {action}
      </dd>
    </div>
  );
}

/* ============================================================  Download  */

/** What a cell says on screen: its text, or the value typed into it. */
function cellText(cell: HTMLTableCellElement) {
  const text = cell.innerText.replace(/\s+/g, " ").trim();
  if (text) return text;
  return [...cell.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input:not([type=checkbox]):not([type=radio]), select")]
    .map((i) => i.value).join(" ");
}

/** Saves a table on the page as CSV. It reads only what is already shown, so
 *  anything the server withheld (cost, margin) is not in the file either. */
export function downloadTable(table: HTMLTableElement, name: string) {
  const grid = [...table.rows].map((tr) => [...tr.cells].flatMap((c) => [cellText(c), ...Array<string>(c.colSpan - 1).fill("")]));
  /* a column with no heading and nothing but buttons or tick boxes is not data */
  const keep = (grid[0] ?? []).map((head, i) => head !== "" || grid.slice(1).some((r) => r[i]));
  const text = csvLines(grid.map((r) => r.filter((_, i) => keep[i] !== false)));
  const url = URL.createObjectURL(new Blob(["\ufeff", text, "\n"], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "list"}-${new Date().toLocaleDateString("en-CA")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** For a hand-written table: the same button DataTable carries. */
export function TableDownload({ table, name }: { table: React.RefObject<HTMLTableElement | null>; name: string }) {
  const { can } = useAccess();
  if (!can("export")) return null;
  return <Button size="sm" icon={Download} onClick={() => table.current && downloadTable(table.current, name)}>Download</Button>;
}

/* ============================================================  DataTable  */

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  /** Lower shows first on a phone card; omit to hide on phones. */
  priority?: number;
  align?: "left" | "right" | "center";
  width?: string;
  numeric?: boolean;
  sortable?: boolean;
  sortValue?: (row: T) => string | number | null;
  render: (row: T, index: number) => React.ReactNode;
  help?: React.ReactNode;
}

export interface DataTableProps<T> {
  caption: string;
  columns: Array<Column<T>>;
  rows?: T[];
  rowKey: (row: T) => string | number;
  loading?: boolean;
  refreshing?: boolean;
  error?: SxError | string | null;
  onRetry?: () => void;
  rowHref?: (row: T) => string | undefined;
  /** What to say when there are no rows. `reason: "clear"` is good news and
   *  is only shown when `hasData` is true; see `resolveEmpty`. */
  empty?: EmptyCopy<React.ReactNode>;
  /** A search or a filter is narrowing the rows. Only then does the empty
   *  table suggest a shorter search. */
  filtered?: boolean;
  /** Whether the source behind the table holds anything at all. false shows
   *  "No data yet" whatever `empty` says; true lets a "clear" message show. */
  hasData?: boolean;
  pageSize?: number;
  maxHeight?: string;
  total?: number;
  footer?: React.ReactNode;
  dense?: boolean;
  className?: string;
  /** false where the page already offers the whole list as a server download. */
  exportable?: boolean;
}

type SortState = { key: string; dir: "asc" | "desc" } | null;

export function DataTable<T>({
  caption, columns, rows, rowKey, loading, refreshing, error, onRetry, rowHref,
  empty, filtered, hasData, pageSize = 25, maxHeight = "70vh", total, footer, dense, className, exportable = true,
}: DataTableProps<T>) {
  const [sort, setSort] = React.useState<SortState>(null);
  const [page, setPage] = React.useState(0);
  const { can } = useAccess();
  const [exporting, setExporting] = React.useState(false);
  const allRows = React.useRef<HTMLTableElement>(null);
  /* paper has no Next button: every row we hold goes on it */
  const [printing, setPrinting] = React.useState(false);
  React.useEffect(() => {
    const on = () => flushSync(() => setPrinting(true));
    const off = () => setPrinting(false);
    window.addEventListener("beforeprint", on);
    window.addEventListener("afterprint", off);
    return () => { window.removeEventListener("beforeprint", on); window.removeEventListener("afterprint", off); };
  }, []);
  React.useEffect(() => {
    if (!exporting) return;
    if (allRows.current) downloadTable(allRows.current, caption);
    setExporting(false);
  }, [exporting, caption]);

  React.useEffect(() => { setPage(0); }, [rows?.length, sort?.key, sort?.dir]);

  const sorted = React.useMemo(() => {
    if (!rows || !sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const get = col.sortValue ?? (() => null);
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = get(a), vb = get(b);
      if (va === null || va === undefined) return 1;       // nulls last, always
      if (vb === null || vb === undefined) return -1;
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * sign;
      return String(va).localeCompare(String(vb)) * sign;
    });
  }, [rows, sort, columns]);

  const perPage = printing ? Math.max(1, sorted?.length ?? 1) : pageSize;
  const pageCount = sorted ? Math.max(1, Math.ceil(sorted.length / perPage)) : 1;
  const truncated = total !== undefined && sorted !== undefined && total > sorted.length;
  const shownPage = printing ? 0 : page;
  const visible = sorted ? sorted.slice(shownPage * perPage, (shownPage + 1) * perPage) : undefined;
  const canExport = exportable && can("export") && Boolean(sorted?.length);

  /* An empty list beside an error is not "nothing here": pages often pass
     `data?.rows ?? []`, and a failed read then read as an empty table. */
  if (error && (!rows || rows.length === 0)) {
    return (
      <div className={cx("sx-card relative", className)}>
        <ErrorState message={error} onRetry={onRetry} />
      </div>
    );
  }
  if (loading) {
    return (
      <div className={cx("sx-card relative overflow-hidden", className)}>
        <SkeletonTable rows={Math.min(pageSize, 8)} cols={Math.min(columns.length, 6)} />
        <span className="sx-sr" aria-live="polite">Loading {caption}</span>
      </div>
    );
  }
  if (visible && visible.length === 0) {
    return (
      <div className={cx("sx-card relative", className)}>
        {refreshing && <span className="sx-loading-bar" role="status" aria-label="Refreshing" />}
        <EmptyState {...resolveEmpty(empty, filtered, hasData)} />
      </div>
    );
  }

  const phoneCols = columns.filter((c) => c.priority !== undefined).sort((a, b) => a.priority! - b.priority!);
  /* A sort button that cannot change the order is a control that does
     nothing: with fewer than two rows holding a value in that column (one
     row, or every row "—"), the header is shown as plain text instead. */
  const canSort = (c: Column<T>) => {
    if (!c.sortable) return false;
    if (!rows) return true;
    const get = c.sortValue ?? (() => null);
    let n = 0;
    for (const r of rows) {
      const v = get(r);
      if (v !== null && v !== undefined && ++n >= 2) return true;
    }
    return false;
  };
  const sortable = columns.filter(canSort);

  const toggleSort = (key: string) =>
    setSort((s) => (s?.key !== key ? { key, dir: "asc" } : s.dir === "asc" ? { key, dir: "desc" } : null));

  return (
    <div className={cx("sx-card relative overflow-hidden", className)}>
      {refreshing && <span className="sx-loading-bar" role="status" aria-label="Refreshing" />}

      {/* ---------------- phone: one card per row ---------------- */}
      <div className="sx-cards md:hidden">
        {sortable.length > 0 && (
          <div className="border-b border-line p-3">
            <SelectField
              label="Sort by"
              value={sort ? `${sort.key}:${sort.dir}` : ""}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) { setSort(null); return; }
                const [key, dir] = v.split(":");
                setSort({ key, dir: dir as "asc" | "desc" });
              }}
              options={[
                { value: "", label: "As it comes" },
                ...sortable.flatMap((c) => [
                  { value: `${c.key}:asc`, label: `${textOf(c.header)} — lowest first` },
                  { value: `${c.key}:desc`, label: `${textOf(c.header)} — highest first` },
                ]),
              ]}
            />
          </div>
        )}
        <ul className="divide-y divide-line">
          {visible?.map((row, i) => {
            const href = rowHref ? safeHref(rowHref(row)) : undefined;
            const inner = (
              <>
                <div className="mb-1.5 text-[14px] font-semibold">
                  {phoneCols[0] ? phoneCols[0].render(row, i) : null}
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                  {phoneCols.slice(1).map((c) => (
                    <div key={c.key} className="min-w-0">
                      <dt className="truncate text-[11px] font-semibold text-muted">{textOf(c.header)}</dt>
                      <dd className={cx("truncate text-[13px]", c.numeric && "sx-tabular")}>{c.render(row, i)}</dd>
                    </div>
                  ))}
                </dl>
              </>
            );
            return (
              <li key={rowKey(row)}>
                {href
                  ? <Link href={href} className="sx-focus block min-h-[44px] p-3 active:bg-cream">{inner}</Link>
                  : <div className="p-3">{inner}</div>}
              </li>
            );
          })}
        </ul>
      </div>

      {/* ---------------- desktop: a real table ---------------- */}
      <div className="sx-table-wrap relative hidden overflow-hidden md:block">
        <div className="sx-scroll-x relative overflow-y-auto" style={{ maxHeight }}>
          <table className="w-full border-collapse text-[13px]">
            <caption className="sx-sr">{caption}</caption>
            <thead className="sticky top-0 z-10 bg-surface">
              <tr className="border-b border-line">
                {columns.map((c) => {
                  const on = sort?.key === c.key;
                  const sorts = canSort(c);
                  const Icon = !on ? ChevronsUpDown : sort!.dir === "asc" ? ChevronUp : ChevronDown;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      style={{ width: c.width }}
                      aria-sort={on ? (sort!.dir === "asc" ? "ascending" : "descending") : sorts ? "none" : undefined}
                      className={cx(
                        "whitespace-nowrap bg-surface px-3 py-2.5 text-[12px] font-semibold text-ink",
                        c.align === "right" || c.numeric ? "text-right" : c.align === "center" ? "text-center" : "text-left",
                      )}
                    >
                      {sorts ? (
                        <button type="button" onClick={() => toggleSort(c.key)}
                          className={cx("sx-focus inline-flex items-center gap-1 rounded hover:text-brand-deep",
                            c.numeric && "flex-row-reverse")}>
                          {c.header}
                          <Icon size={13} strokeWidth={2} aria-hidden="true" className={on ? "text-brand-deep" : "text-muted"} />
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1">{c.header}{c.help}</span>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visible?.map((row, i) => {
                const href = rowHref ? safeHref(rowHref(row)) : undefined;
                return (
                  <tr key={rowKey(row)}
                    className={cx("border-b border-line last:border-0", href && "cursor-pointer hover:bg-cream/60")}
                    onClick={href ? (e) => {
                      if ((e.target as HTMLElement).closest("a,button,[role=tooltip]")) return;
                      window.location.assign(href);
                    } : undefined}>
                    {columns.map((c, ci) => (
                      <td key={c.key}
                        className={cx(
                          dense ? "px-3 py-1.5" : "px-3 py-2.5",
                          c.numeric && "sx-tabular",
                          c.align === "right" || c.numeric ? "text-right" : c.align === "center" ? "text-center" : "text-left",
                        )}>
                        {ci === 0 && href
                          ? <Link href={href} className="sx-focus rounded font-medium hover:text-brand-deep hover:underline">{c.render(row, i)}</Link>
                          : c.render(row, i)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ---------------- pagination ---------------- */}
      {(pageCount > 1 || footer || truncated || canExport) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2.5 text-[12px]">
          <span aria-live="polite" className="text-muted">
            {footer ?? (
              <>Showing <span className="sx-tabular font-semibold">{shownPage * perPage + 1}</span>–
              <span className="sx-tabular font-semibold">{Math.min((shownPage + 1) * perPage, sorted?.length ?? 0)}</span> of{" "}
              <span className="sx-tabular font-semibold">{formatNumber(total ?? sorted?.length ?? 0)}</span>
              {/* The server sent fewer rows than it holds. Paging stops at
                 the last row we have, so say so rather than let "1 / 2"
                 pretend to be the whole of 7,444. */}
              {total !== undefined && sorted && total > sorted.length && (
                <> · the first {formatNumber(sorted.length)} are here; search to narrow the rest</>
              )}</>
            )}
          </span>
          {canExport && (
            <Button size="sm" icon={Download} loading={exporting} onClick={() => setExporting(true)} className="ml-auto">
              {truncated ? `Download first ${formatNumber(sorted!.length)}` : "Download"}
            </Button>
          )}
          {pageCount > 1 && (
            <span className="flex items-center gap-2">
              <Button size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Back</Button>
              <span className="sx-tabular text-muted">{page + 1} / {pageCount}</span>
              <Button size="sm" disabled={page >= pageCount - 1} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </span>
          )}
        </div>
      )}

      {/* every row, off screen for a moment, so the file is read as it is shown */}
      {exporting && (
        <FullFigures.Provider value>
          <div aria-hidden="true" inert className="pointer-events-none fixed left-[-200vw] top-0 w-[100vw]">
            <table ref={allRows} className="[&_.sx-btn]:hidden">
              <thead><tr>{columns.map((c) => <th key={c.key}>{c.header}</th>)}</tr></thead>
              <tbody>
                {sorted?.map((row, i) => (
                  <tr key={rowKey(row)}>{columns.map((c) => <td key={c.key}>{c.render(row, i)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </FullFigures.Provider>
      )}
    </div>
  );
}

function textOf(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    return textOf(props.children);
  }
  return "";
}

export { CircleHelp as _HelpIcon };
