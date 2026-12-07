"use client";
import * as React from "react";
import { Info, X } from "lucide-react";

/** §0 hard rule 9 — nothing invented in the demo data is presented as real. */
export function DemoBanner({ companyName }: { companyName: string }) {
  const [hidden, setHidden] = React.useState(false);
  if (hidden) return null;
  return (
    <div role="note" className="flex items-start gap-2 border-b border-line bg-info-soft px-3 py-2 text-[12px] text-info-ink md:px-5">
      <Info size={14} strokeWidth={2} aria-hidden="true" className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">Demo data.</span>{" "}
        {companyName} is a made-up company. Every part, customer, supplier, person and figure
        on these pages was generated for the demonstration. None of it is real.
      </p>
      <button type="button" onClick={() => setHidden(true)} aria-label="Hide this notice"
        className="sx-focus sx-tap -my-1 shrink-0 rounded p-1 opacity-70 hover:opacity-100">
        <X size={14} strokeWidth={2.2} aria-hidden="true" />
      </button>
    </div>
  );
}
