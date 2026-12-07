"use client";
import * as React from "react";
import { CircleAlert, Inbox, Lock, RefreshCcw } from "lucide-react";
import { cx } from "./primitives";
import { Button } from "./controls";
import { useAccess } from "@/lib/sx/me";
import type { Permission } from "@/lib/sx/constants";
import type { SxError } from "@/lib/sx/api";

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

export interface EmptyStateProps {
  icon?: React.ElementType;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  secondaryAction?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

/** Say what it means AND what to do next. */
export function EmptyState({
  icon: Icon = Inbox, title, description, action, secondaryAction, compact, className,
}: EmptyStateProps) {
  return (
    <div className={cx("flex flex-col items-center justify-center text-center", compact ? "px-4 py-7" : "px-6 py-12", className)}>
      <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-primary-soft">
        <Icon size={20} strokeWidth={1.7} className="text-brand-deep" aria-hidden="true" />
      </span>
      <p className="text-[15px] font-semibold">{title}</p>
      {description && <p className="mt-1 max-w-sm text-[13px] text-muted">{description}</p>}
      {(action || secondaryAction) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}{secondaryAction}</div>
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
