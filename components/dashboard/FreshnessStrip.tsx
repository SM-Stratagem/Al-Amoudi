"use client";
import { AsOfChip, cx } from "@/components/sx";
import type { Cadence } from "@/lib/sx/format";

export interface Feed { key: string; label: string; asOf: string | null; cadence: string; source: string; note?: string | null }

/** §6 Today — one chip per source with its status and as-of date. */
export function FreshnessStrip({ rows }: { rows: Feed[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="How fresh each source is">
      {rows.map((f) => (
        <span key={f.key} className={cx("inline-flex", f.note && "relative")} title={f.note ?? undefined}>
          <AsOfChip asOf={f.asOf} sourceName={f.label} cadence={f.cadence as Cadence} />
        </span>
      ))}
    </div>
  );
}
