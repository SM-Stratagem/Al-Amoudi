"use client";
/** A period for any sales figure: a few named ones, or two dates. */
import * as React from "react";
import { SelectField, TextField } from "@/components/sx";
import { todayIso } from "@/lib/sx/format";

export interface Period { preset: string; from: string; to: string }
export const NO_PERIOD: Period = { preset: "", from: "", to: "" };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

/** The dates a named period means today. "" is the page's own default (the month in hand). */
export function periodDates(preset: string, today = todayIso()): { from: string; to: string } | null {
  const [y, m, d] = today.split("-").map(Number);
  const back = (n: number) => iso(utc(y, m - 1, d - n));
  switch (preset) {
    case "last7": return { from: back(6), to: today };
    case "last30": return { from: back(29), to: today };
    case "lastMonth": return { from: iso(utc(y, m - 2, 1)), to: iso(utc(y, m - 1, 0)) };
    case "quarter": return { from: iso(utc(y, Math.floor((m - 1) / 3) * 3, 1)), to: today };
    case "year": return { from: `${y}-01-01`, to: today };
    case "lastYear": return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    default: return null;
  }
}

const PRESETS = [
  { value: "", label: "This month so far" }, { value: "last7", label: "Last 7 days" }, { value: "last30", label: "Last 30 days" },
  { value: "lastMonth", label: "Last month" }, { value: "quarter", label: "This quarter" }, { value: "year", label: "This year" },
  { value: "lastYear", label: "Last year" }, { value: "custom", label: "Between two dates" },
];

/** What to send the server: nothing for the default, else the two days. */
export function periodParams(p: Period): { from?: string; to?: string } {
  if (p.preset === "custom") return p.from && p.to ? { from: p.from, to: p.to } : {};
  return periodDates(p.preset) ?? {};
}

export function PeriodPicker({ value, onChange, className }: { value: Period; onChange: (p: Period) => void; className?: string }) {
  return (
    <div className={className ?? "flex flex-col gap-2 md:flex-row md:items-end"}>
      <SelectField label="Period" value={value.preset} options={PRESETS} className="md:w-52"
        onChange={(e) => onChange({ ...value, preset: e.target.value })} />
      {value.preset === "custom" && <>
        <TextField label="From" type="date" value={value.from} max={value.to || undefined} onChange={(e) => onChange({ ...value, from: e.target.value })} />
        <TextField label="To" type="date" value={value.to} min={value.from || undefined} onChange={(e) => onChange({ ...value, to: e.target.value })} />
      </>}
    </div>
  );
}
