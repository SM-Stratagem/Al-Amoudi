"use client";
/* The console's own few pieces, shared by its tabs. The console is dark on
   purpose (see layout.tsx), so these are the kit's shapes in the console's
   palette. Where a state needs the kit itself, such as a read that failed, the
   kit's ErrorState is used on a kit Card, so it reads the same as anywhere
   else in the product. */
import * as React from "react";
import { Card, ErrorState } from "@/components/sx";
import type { SxError } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";

export function Panel({ title, note, children, action }: {
  title: string; note?: string; children: React.ReactNode; action?: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-[var(--console-line)] bg-[var(--console-panel)] p-4">
      <div className="mb-3 flex flex-wrap items-baseline gap-2">
        {/* globals.css colours every h1-h4 with --text, which is the light
            theme's near-black: on this surface that is invisible. The console
            is the one place in the product that is dark, so it says so. */}
        <h2 className="text-[13px] font-semibold tracking-tight text-[var(--console-ink)]">{title}</h2>
        {note && <p className="text-[12px] text-[var(--console-muted)]">{note}</p>}
        {action && <span className="ml-auto flex flex-wrap gap-2">{action}</span>}
      </div>
      {children}
    </section>
  );
}

export function Row({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "good" | "bad" | "warn" }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-[var(--console-hair)] py-1.5 last:border-0">
      <span className="text-[12px] text-[var(--console-muted)]">{label}</span>
      <span className={
        "text-right font-mono text-[12px] " +
        (tone === "good" ? "text-[var(--console-accent)]" : tone === "bad" ? "text-[var(--console-bad)]" : tone === "warn" ? "text-[var(--console-warn)]" : "")
      }>{value}</span>
    </div>
  );
}

export function Btn({ children, onClick, busy, tone, icon: Icon, type = "button", disabled }: {
  children: React.ReactNode; onClick?: () => void; busy?: boolean;
  tone?: "primary" | "danger"; icon?: React.ElementType; type?: "button" | "submit"; disabled?: boolean;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={busy || disabled}
      className={
        "sx-focus inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 text-[12px] disabled:opacity-60 " +
        (tone === "primary" ? "border-[var(--console-accent-line)] bg-[var(--console-accent-bg)] text-[var(--console-accent-ink)] hover:bg-[var(--console-accent-hover)]"
          : tone === "danger" ? "border-[var(--console-bad-line)] bg-[var(--console-bad-bg)] text-[var(--console-bad)] hover:bg-[var(--console-bad-hover)]"
          : "border-[var(--console-line-strong)] bg-[var(--console-raise)] hover:bg-[var(--console-hover)]")
      }
    >
      {Icon && <Icon size={13} aria-hidden="true" />}
      {busy ? "Working…" : children}
    </button>
  );
}

export function Waiting() {
  return <p className="py-6 text-center text-[12px] text-[var(--console-muted)]" aria-live="polite">Reading…</p>;
}

/** A read that failed, with a way to try again. */
export function Failed({ error, retry }: { error: SxError | null; retry: () => void }) {
  return (
    <Card>
      <ErrorState message={error} onRetry={retry} compact />
    </Card>
  );
}

/** Loading, failed or ready: the three states every console read has. */
export function Loadable<T>({ q, children }: {
  q: { data: T | undefined; error: SxError | null; loading: boolean; refresh: () => Promise<void> };
  children: (data: T) => React.ReactNode;
}) {
  if (q.data !== undefined) return <>{children(q.data)}</>;
  if (q.error) return <Failed error={q.error} retry={() => void q.refresh()} />;
  return <Waiting />;
}

export const inputClass =
  "sx-focus min-h-[34px] w-full rounded-lg border border-[var(--console-line-strong)] bg-[var(--console-field)] px-2.5 text-[12px]";

export function useCopy() {
  return React.useCallback(async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied.`);
    } catch {
      toast.error("Your browser would not let us copy. Select it and copy by hand.");
    }
  }, []);
}
