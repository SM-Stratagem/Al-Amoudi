"use client";
import { AsOfChip, cx } from "@/components/sx";
import type { Cadence } from "@/lib/sx/format";
import { formatNumber, relativeTime } from "@/lib/sx/format";
import { useSx } from "@/lib/sx/hooks";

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
      <WisdomChip />
    </div>
  );
}

interface Freshness {
  connected: boolean; lastSyncAt: number | null; rows: number | null;
  stale: boolean | null; staleHours: number; staleStores: string[];
}

/** When Wisdom last delivered, in the reader's own stores. It fetches for
 *  itself so the home page's payload does not have to know about it, and it
 *  says "out of date" on the same clock the Data Centre uses (the hours set
 *  there), not the day-based clock of the other chips. */
function WisdomChip() {
  const { data } = useSx<Freshness>("ingest/freshness");
  if (!data) return null;
  if (!data.lastSyncAt) {
    return (
      <AsOfChip state="none" showStatus={false}
        label={data.connected ? "Wisdom: nothing for your stores yet" : "Wisdom: not connected yet"} />
    );
  }
  const quiet = data.staleStores.length;
  const label = `Last Wisdom sync: ${relativeTime(data.lastSyncAt)}`
    + (data.rows !== null ? ` (${formatNumber(data.rows)} rows)` : "")
    + (quiet ? ` · ${quiet} ${quiet === 1 ? "store" : "stores"} quiet` : "");
  return (
    <span className="inline-flex"
      title={data.stale || quiet
        ? `Nothing from Wisdom for more than ${data.staleHours} hours${quiet ? ` at ${data.staleStores.slice(0, 8).join(", ")}` : ""}.`
        : undefined}>
      <AsOfChip asOf={data.lastSyncAt} state={data.stale ? "stale" : quiet ? "ageing" : "fresh"} label={label} />
    </span>
  );
}
