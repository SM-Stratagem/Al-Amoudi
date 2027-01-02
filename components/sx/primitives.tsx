"use client";
import * as React from "react";
import Link from "next/link";
import {
  CircleAlert, CircleCheck, CircleHelp, Clock, Minus, TrendingDown, TrendingUp,
} from "lucide-react";
import {
  DASH, asOfLabel, formatMoney, formatNumber, formatPct, formatUnits, formatWeeks,
  freshness, sourceLabel, type Cadence, type FreshState,
} from "@/lib/sx/format";
import type { Tone } from "@/lib/sx/constants";

export const cx = (...parts: Array<string | number | false | null | undefined>) =>
  parts.filter((p): p is string => typeof p === "string" && p.length > 0).join(" ");

/* ===========================================================  PageHeader  */

export interface PageHeaderProps {
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  breadcrumbs?: Array<{ label: string; href?: string }>;
  meta?: React.ReactNode;
  help?: React.ReactNode;
  oneLineSubtitle?: boolean;
}

/** §3 hard rule 4: this renders the page's ONE h1. Nothing else may. */
export function PageHeader({
  title, subtitle, actions, breadcrumbs, meta, help, oneLineSubtitle,
}: PageHeaderProps) {
  return (
    <header className="mb-4">
      {breadcrumbs && breadcrumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="mb-2">
          <ol className="flex flex-wrap items-center gap-1 text-[12px] text-muted">
            {breadcrumbs.map((b, i) => (
              <li key={`${b.label}-${i}`} className="flex items-center gap-1">
                {i > 0 && <span aria-hidden="true" className="text-line-strong">/</span>}
                {b.href ? (
                  <Link href={b.href} className="sx-focus rounded hover:text-brand-deep hover:underline">{b.label}</Link>
                ) : (
                  <span aria-current="page">{b.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <h1 className="text-[24px] font-bold leading-[1.2] tracking-[-0.8px] md:text-[30px]">{title}</h1>
            {help}
          </div>
          {subtitle && (
            <p className={cx("mt-1 text-[13px] text-muted", oneLineSubtitle && "truncate")}>{subtitle}</p>
          )}
        </div>
        {(meta || actions) && (
          <div className="flex flex-col gap-2 md:items-end">
            {meta && <div className="flex flex-wrap items-center gap-2">{meta}</div>}
            {actions && <div className="flex flex-wrap items-center gap-2 max-md:w-full [&>*]:max-md:flex-1">{actions}</div>}
          </div>
        )}
      </div>
    </header>
  );
}

/* =================================================================  Card  */

export interface CardProps {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  padding?: "none" | "sm" | "md";
  className?: string;
  refreshing?: boolean;
  id?: string;
  children?: React.ReactNode;
}

const PAD = { none: "", sm: "p-3", md: "p-4" };

/** §3 hard rule 7. Never nest a Card inside a Card. */
export function Card({
  title, subtitle, meta, actions, footer, padding = "md", className, refreshing, id, children,
}: CardProps) {
  return (
    <section id={id} className={cx("sx-card relative flex min-w-0 flex-col", className)}>
      {refreshing && <span className="sx-loading-bar" role="status" aria-label="Refreshing" />}
      {(title || subtitle || meta || actions) && (
        <div className={cx("px-4 pt-4", padding === "none" ? "pb-3" : "pb-3")}>
          <PanelHead title={title} subtitle={subtitle} meta={meta} actions={actions} />
        </div>
      )}
      <div className={cx("min-w-0 flex-1", title || subtitle || meta || actions ? (padding === "none" ? "" : "px-4 pb-4") : PAD[padding])}>
        {children}
      </div>
      {footer && <div className="border-t border-line px-4 py-3 text-[13px]">{footer}</div>}
    </section>
  );
}

export function PanelHead({
  title, subtitle, meta, actions,
}: Pick<CardProps, "title" | "subtitle" | "meta" | "actions">) {
  return (
    <div className="sx-panel-head flex flex-col gap-2 @container">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          {title && <h2 className="text-[17px] font-semibold leading-tight tracking-[-0.2px]">{title}</h2>}
          {subtitle && <p className="mt-0.5 text-[12px] text-muted">{subtitle}</p>}
        </div>
        {meta && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{meta}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ==============================================================  Section  */

export function Section({
  title, description, actions, children, className,
}: { title: string; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cx("min-w-0", className)}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.2px]">{title}</h2>
          {description && <p className="mt-0.5 text-[12px] text-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

/* =============================================================  AsOfChip  */

const FRESH_UI: Record<FreshState, { tone: Tone; icon: React.ElementType; sr: string }> = {
  fresh:  { tone: "good",    icon: CircleCheck, sr: "Up to date" },
  ageing: { tone: "warn",    icon: Clock,       sr: "Getting old" },
  stale:  { tone: "bad",     icon: CircleAlert, sr: "Out of date" },
  none:   { tone: "neutral", icon: Minus,       sr: "No data yet" },
};

export const TONE_CHIP: Record<Tone, string> = {
  good:    "bg-good-soft text-good-ink",
  warn:    "bg-warn-soft text-warn-ink",
  bad:     "bg-bad-soft text-bad-ink",
  info:    "bg-info-soft text-info-ink",
  neutral: "bg-cream text-muted",
};

export interface AsOfChipProps {
  asOf?: string | number | null;
  source?: string | null;
  cadence?: Cadence;
  label?: string;
  sourceName?: string;
  showStatus?: boolean;
  /** A server-supplied state always wins, so a card and the freshness strip agree. */
  state?: FreshState;
  className?: string;
}

export function AsOfChip({
  asOf, source, cadence = "daily", label, sourceName, showStatus = true, state, className,
}: AsOfChipProps) {
  const f = freshness(asOf, cadence);
  const s = state ?? f.state;
  const ui = FRESH_UI[s];
  const Icon = ui.icon;
  const text = label ?? asOfLabel(asOf, sourceName ?? source);
  return (
    <span
      className={cx("sx-chip", showStatus ? TONE_CHIP[ui.tone] : TONE_CHIP.neutral, className)}
      title={`${ui.sr}${f.ageDays !== null ? ` · ${f.ageDays} days old` : ""}`}
    >
      <Icon size={12} strokeWidth={2} aria-hidden="true" />
      <span>{text}</span>
      <span className="sx-sr">{`. ${ui.sr}.`}</span>
    </span>
  );
}

/* ===============================================================  HelpTip */

export function HelpTip({
  children, label = "What this means", href,
}: { children: React.ReactNode; label?: string; href?: string }) {
  const [open, setOpen] = React.useState(false);
  const [pinned, setPinned] = React.useState(false);
  const [side, setSide] = React.useState<"left" | "right">("right");
  const ref = React.useRef<HTMLSpanElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setPinned(false); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  React.useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setSide(r.left > window.innerWidth - 300 ? "left" : "right");
  }, [open]);

  return (
    <span ref={ref} className="relative inline-flex shrink-0 align-middle">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        className="sx-focus sx-tap inline-flex h-6 w-6 items-center justify-center rounded-full text-muted transition-colors hover:bg-cream hover:text-brand-deep"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => { if (!pinned) setOpen(false); }}
        onFocus={() => setOpen(true)}
        onBlur={() => { if (!pinned) setOpen(false); }}
        onClick={(e) => {
          e.preventDefault(); e.stopPropagation();
          setPinned((p) => { const n = !p; setOpen(n || true); if (!n) setOpen(false); return n; });
        }}
      >
        <CircleHelp size={15} strokeWidth={1.8} aria-hidden="true" />
      </button>
      {open && (
        <span
          role="tooltip"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
          className={cx(
            "sx-card absolute top-7 z-40 w-[min(18rem,calc(100vw-2rem))] p-3 text-[12px] leading-relaxed font-normal text-ink shadow-pop",
            side === "right" ? "left-0" : "right-0",
          )}
          style={{ animation: "sx-pop-in 110ms ease-out" }}
        >
          {children}
          {href && (
            <Link href={href} className="sx-focus mt-2 block rounded text-brand-deep underline">
              See the glossary
            </Link>
          )}
        </span>
      )}
    </span>
  );
}

/* ============================================================  formatters */

function NullSpan({ reason = "No data yet" }: { reason?: string }) {
  return (
    <span className="text-muted" title={reason}>
      {DASH}<span className="sx-sr">{` ${reason}`}</span>
    </span>
  );
}

/** Set inside a download, so a column shown as "12K" is written out in full. */
export const FullFigures = React.createContext(false);

export function Money({ value, currency = "AED", compact, className }:
  { value: number | null | undefined; currency?: string; compact?: boolean; className?: string }) {
  const full = React.useContext(FullFigures);
  if (value === null || value === undefined || !Number.isFinite(value)) return <NullSpan />;
  return <span className={cx("sx-tabular", className)}>{formatMoney(value, currency, { compact: compact && !full })}</span>;
}

export function Units({ value, compact, className }:
  { value: number | null | undefined; compact?: boolean; className?: string }) {
  const full = React.useContext(FullFigures);
  if (value === null || value === undefined || !Number.isFinite(value)) return <NullSpan />;
  return <span className={cx("sx-tabular", className)}>{formatUnits(value, { compact: compact && !full })}</span>;
}

export function Num({ value, decimals = 0, className }:
  { value: number | null | undefined; decimals?: number; className?: string }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <NullSpan />;
  return <span className={cx("sx-tabular", className)}>{formatNumber(value, decimals)}</span>;
}

export function Weeks({ value, className }: { value: number | null | undefined; className?: string }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <NullSpan />;
  return <span className={cx("sx-tabular", className)}>{formatWeeks(value)}</span>;
}

export function Pct({ value, decimals, alreadyPercent, signed, className }:
  { value: number | null | undefined; decimals?: number; alreadyPercent?: boolean; signed?: boolean; className?: string }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <NullSpan />;
  return <span className={cx("sx-tabular", className)}>{formatPct(value, { decimals, alreadyPercent, signed })}</span>;
}

/* =================================================================  Stat  */

export interface StatProps {
  label: string;
  value: React.ReactNode | null;
  unit?: string;
  icon?: React.ElementType;
  delta?: { pct: number | null; vs: string };
  deltaGood?: "up" | "down";
  status?: Tone;
  help?: React.ReactNode;
  href?: string;
  asOf?: string | number | null;
  source?: string | null;
  cadence?: Cadence;
  loading?: boolean;
  /** Why the number is missing. Shown in place of the figure. */
  reason?: string;
  sparkline?: React.ReactNode;
  hero?: boolean;
  className?: string;
}

export function Stat({
  label, value, unit, icon: Icon, delta, deltaGood = "up", status, help, href,
  asOf, source, cadence, loading, reason, sparkline, hero, className,
}: StatProps) {
  const missing = value === null || value === undefined;
  const deltaUp = delta?.pct !== null && delta?.pct !== undefined && delta.pct > 0;
  const deltaFlat = delta?.pct === 0;
  const good = deltaFlat ? null : deltaUp === (deltaGood === "up");
  const DeltaIcon = deltaFlat ? Minus : deltaUp ? TrendingUp : TrendingDown;

  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {Icon && <Icon size={16} strokeWidth={1.8} className="shrink-0 text-brand-deep" aria-hidden="true" />}
          <span className="truncate text-[12px] font-semibold text-muted">{label}</span>
        </div>
        {help && <HelpTip label={`What ${label.toLowerCase()} means`}>{help}</HelpTip>}
      </div>

      <div className="mt-2 flex flex-1 flex-col justify-end">
        {loading ? (
          <div className="sx-skeleton h-8 w-28" />
        ) : missing ? (
          <div>
            <p className="text-[20px] font-bold leading-none text-muted">Needs data</p>
            {reason && <p className="mt-1 text-[12px] leading-snug text-muted">{reason}</p>}
          </div>
        ) : (
          <p className={cx("sx-tabular font-bold leading-none", hero ? "text-[34px]" : "text-[26px]")}>
            {value}
            {unit && <span className="ml-1 text-[14px] font-semibold text-muted">{unit}</span>}
          </p>
        )}

        {sparkline && <div className="mt-2">{sparkline}</div>}

        {delta && !missing && (
          <p className="mt-2 flex items-center gap-1 text-[12px]">
            <DeltaIcon
              size={13}
              strokeWidth={2}
              aria-hidden="true"
              className={good === null ? "text-muted" : good ? "text-good" : "text-bad"}
            />
            <span className={cx("sx-tabular font-semibold", good === null ? "text-muted" : good ? "text-good-ink" : "text-bad-ink")}>
              {delta.pct === null ? DASH : formatPct(delta.pct, { signed: true })}
            </span>
            <span className="truncate text-muted">{delta.vs}</span>
          </p>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-2">
          {(asOf !== undefined || source) && <AsOfChip asOf={asOf} source={source} cadence={cadence} />}
          {status && <span className={cx("sx-chip", TONE_CHIP[status])}>{status === "good" ? "On target" : status === "warn" ? "Watch" : status === "bad" ? "Off target" : "Steady"}</span>}
        </div>

        {href && (
          <span className="mt-2 inline-block text-[12px] font-semibold text-brand-deep underline-offset-2 group-hover:underline">
            See details
          </span>
        )}
      </div>
    </>
  );

  const cls = cx(
    "sx-card group flex h-full min-w-0 flex-col p-4",
    hero && "sx-hero",
    href && "transition-shadow hover:shadow-pop",
    className,
  );

  return href
    ? <Link href={href} className={cx(cls, "sx-focus")}>{body}</Link>
    : <div className={cls}>{body}</div>;
}
