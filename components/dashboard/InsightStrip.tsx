"use client";
import * as React from "react";
import Link from "next/link";
import { ChevronRight, RefreshCcw, Sparkles } from "lucide-react";
import { Button, cx, Skeleton } from "@/components/sx";
import { useSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { relativeTime } from "@/lib/sx/format";
import { safeHref } from "@/lib/sx/links";
import { useAccess } from "@/lib/sx/me";

interface Insight { title: string; detail: string; href: string }

/** §4 — 3 to 5 suggested actions for this page and its current filters.
 *  Saved insights show instantly and cost nothing.
 *
 *  It shows only once something has been saved for the page. Empty, it was
 *  85 pixels of "Nothing saved for this page yet" on every page in the
 *  product; insights are made from The board and the Ask button instead.
 *  Somebody without the overview never asks for it at all, rather than
 *  being answered "no access" on every page they open. */
export function InsightStrip({ page, filters }: { page: string; filters?: string }) {
  const { can } = useAccess();
  const { data, refresh } = useSx<{ rows: Insight[]; at: number | null; cached: boolean; message?: string }>(
    "insights", { page, filters }, { enabled: can("dashboard.view") },
  );
  const [busy, setBusy] = React.useState(false);

  const generate = async () => {
    setBusy(true);
    try { await sxSend("POST", "insights", { page, filters }); await refresh(); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  /* Nothing saved, or the read failed: the strip is a suggestion, so it
     steps aside rather than putting an error on every page. */
  const rows = data?.rows ?? [];
  if (rows.length === 0) return null;

  return (
    <section aria-label="Suggested actions" className="sx-card mb-4 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[12px] font-semibold text-muted">
          <Sparkles size={13} strokeWidth={1.9} className="text-brand-deep" aria-hidden="true" />
          What to look at on this page
          {data?.at && <span className="font-normal opacity-80">· saved {relativeTime(data.at)}</span>}
        </p>
        <Button size="sm" variant="ghost" icon={RefreshCcw} loading={busy} onClick={generate}>
          Refresh
        </Button>
      </div>
      {busy ? <Skeleton className="h-10" /> : (
        <ul className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap">
          {rows.slice(0, 5).map((r, i) => {
            const href = safeHref(r.href);
            const body = (
              <>
                <span className="block text-[13px] font-semibold">{r.title}</span>
                <span className="mt-0.5 block text-[12px] text-muted">{r.detail}</span>
              </>
            );
            return (
              <li key={i} className={cx("min-w-0 flex-1 sm:basis-[15rem]")}>
                {href ? (
                  <Link href={href}
                    className="sx-focus group flex min-h-[44px] items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 hover:bg-cream">
                    <span className="min-w-0">{body}</span>
                    <ChevronRight size={15} strokeWidth={2} aria-hidden="true" className="shrink-0 text-muted group-hover:text-brand-deep" />
                  </Link>
                ) : (
                  <div className="rounded-lg border border-line px-3 py-2">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
