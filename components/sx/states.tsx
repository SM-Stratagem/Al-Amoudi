"use client";
import * as React from "react";
import { CircleAlert, CircleCheck, Database, Inbox, Lock, RefreshCcw, Search } from "lucide-react";
import { cx } from "./primitives";
import { Button } from "./controls";
import { useAccess } from "@/lib/sx/me";
import type { Permission } from "@/lib/sx/constants";
import type { SxError } from "@/lib/sx/api";
import type { EmptyReason } from "@/lib/sx/empty";

export type { EmptyReason };

/* ============================================================  Skeletons  */

export function Skeleton({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <span aria-hidden="true" className={cx("sx-skeleton block", className)} style={style} />;
}

export function SkeletonLines({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cx("flex flex-col gap-2", className)} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className="h-3.5" style={{ width: `${92 - i * 11}%` }} />
      ))}
    </div>
  );
}

export function SkeletonTable({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="flex flex-col gap-2 p-4" aria-hidden="true">
      <Skeleton className="h-4 w-full" />
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex gap-3">
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} className="h-3.5 flex-1" style={{ opacity: 1 - r * 0.06 }} />
          ))}
        </div>
      ))}
    </div>
  );
}

/* ===========================================================  EmptyState  */

/* Why a panel is empty: see lib/sx/empty.ts. "clear" is good news and must
   never show before data has arrived — an empty database is not all clear. */
const EMPTY_DEFAULTS: Record<EmptyReason, { icon: React.ElementType; title: string; description: string }> = {
  nodata: {
    icon: Database,
    title: "No data yet",
    description: "Nothing has been loaded for this yet. It fills in once the figures are uploaded in the Data Centre, or once Wisdom is connected.",
  },
  filtered: {
    icon: Search,
    title: "Nothing matches",
    description: "Try a shorter search, or clear the filters.",
  },
  clear: {
    icon: CircleCheck,
    title: "All clear",
    description: "Nothing needs doing here.",
  },
};

export interface EmptyStateProps {
  /** Leave it out for a prompt ("choose a part"), which is none of the three. */
  reason?: EmptyReason;
  icon?: React.ElementType;
  title?: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  secondaryAction?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

/** Say what it means AND what to do next. */
export function EmptyState({
  reason, icon, title, description, action, secondaryAction, compact, className,
}: EmptyStateProps) {
  const { canAny } = useAccess();
  /* No reason given keeps the plain look: a prompt such as "choose a part"
     is neither missing data nor good news. */
  const d = reason ? EMPTY_DEFAULTS[reason] : { icon: Inbox, title: "Nothing to show", description: undefined };
  const Icon = icon ?? d.icon;
  /* The way out of "no data yet" is the Data Centre — offered only to
     somebody who can load data there, and only when the page has no
     better action of its own. */
  const dataAction = reason === "nodata" && !action && canAny(["data.upload", "data.manage"])
    ? <Button size="sm" href="/dashboard/data">Open the Data Centre</Button>
    : null;
  const act = action ?? dataAction;
  const desc = description ?? d.description;
  return (
    <div className={cx("flex flex-col items-center justify-center text-center", compact ? "px-4 py-7" : "px-6 py-12", className)}>
      <span className={cx("mb-3 flex h-11 w-11 items-center justify-center rounded-full",
        reason === "clear" ? "bg-good-soft" : reason === "nodata" ? "bg-cream" : "bg-primary-soft")}>
        <Icon size={20} strokeWidth={1.7} aria-hidden="true"
          className={reason === "clear" ? "text-good-ink" : reason === "nodata" ? "text-muted" : "text-brand-deep"} />
      </span>
      <p className="text-[15px] font-semibold">{title ?? d.title}</p>
      {desc && <p className="mt-1 max-w-sm text-[13px] text-muted">{desc}</p>}
      {(act || secondaryAction) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{act}{secondaryAction}</div>
      )}
    </div>
  );
}

/** A figure we cannot compute — distinct from "no results for these filters". */
export function NeedsData({ reason, compact, action }:
  { reason: string; compact?: boolean; action?: React.ReactNode }) {
  return (
    <EmptyState
      icon={CircleAlert}
      title="Needs data"
      description={reason}
      action={action}
      compact={compact}
    />
  );
}

/* ===========================================================  ErrorState  */

export function ErrorState({
  title = "We could not load this", message, onRetry, retrying, compact,
}: {
  title?: string;
  message?: string | SxError | null;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
}) {
  const text = typeof message === "string" ? message : message?.message ?? "Try again in a moment.";

  /* auto-retry every 30 s, quietly, behind the button */
  React.useEffect(() => {
    if (!onRetry) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") onRetry(); }, 30_000);
    return () => clearInterval(t);
  }, [onRetry]);

  return (
    <div className={cx("flex flex-col items-center justify-center text-center", compact ? "px-4 py-7" : "px-6 py-12")}>
      <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-bad-soft">
        <CircleAlert size={20} strokeWidth={1.8} className="text-bad-ink" aria-hidden="true" />
      </span>
      <p className="text-[15px] font-semibold">{title}</p>
      <p className="mt-1 max-w-sm text-[13px] text-muted">{text}</p>
      {onRetry && (
        <Button className="mt-4" icon={RefreshCcw} onClick={onRetry} loading={retrying}>Try again</Button>
      )}
      <p className="mt-2 text-[12px] text-muted">We keep trying on our own every 30 seconds.</p>
    </div>
  );
}

/* ====================================================  RequirePermission  */

export function RequirePermission({
  perm, anyOf, children,
}: { perm?: Permission; anyOf?: Permission[]; children: React.ReactNode }) {
  const { can, canAny, loading } = useAccess();
  if (loading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-80" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 rounded-xl" />)}
        </div>
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  }
  const ok = anyOf ? canAny(anyOf) : perm ? can(perm) : true;
  if (!ok) {
    return (
      <EmptyState
        icon={Lock}
        title="You don't have access to this page"
        description="Ask the owner or your manager to give you access, and it will appear in the menu."
      />
    );
  }
  return <>{children}</>;
}

/** Shows children only with the permission; no empty state, for inline bits. */
export function IfPermission({ perm, children, fallback = null }:
  { perm: Permission; children: React.ReactNode; fallback?: React.ReactNode }) {
  const { can } = useAccess();
  return <>{can(perm) ? children : fallback}</>;
}
