"use client";
import * as React from "react";
import { Check, FileSpreadsheet, Upload } from "lucide-react";
import { cx } from "./primitives";
import { formatBytes } from "@/lib/sx/format";

/** Validates type, size and emptiness BEFORE calling onFile, in plain words. */
export function FileDropzone({
  onFile, accept = [".csv", ".xlsx", ".xls"], maxSizeMB = 20, busy, label = "Choose a file",
}: {
  onFile: (file: File) => void;
  accept?: string[];
  maxSizeMB?: number;
  busy?: boolean;
  label?: string;
}) {
  const [over, setOver] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const id = React.useId();

  const check = (file: File) => {
    const ext = `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`;
    if (!accept.includes(ext)) {
      setProblem(`"${file.name}" is a ${ext} file. Choose ${accept.join(", ")}.`);
      return;
    }
    if (file.size === 0) {
      setProblem(`"${file.name}" is empty. Choose a file with rows in it.`);
      return;
    }
    if (file.size > maxSizeMB * 1024 * 1024) {
      setProblem(`"${file.name}" is ${formatBytes(file.size)}. The limit is ${maxSizeMB} MB.`);
      return;
    }
    setProblem(null);
    onFile(file);
  };

  return (
    <div>
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault(); setOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) check(f);
        }}
        className={cx(
          "flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors",
          over ? "border-primary bg-primary-soft" : "border-line-strong bg-surface",
          busy && "opacity-60",
        )}
      >
        <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-primary-soft">
          <Upload size={20} strokeWidth={1.7} className="text-brand-deep" aria-hidden="true" />
        </span>
        <p className="hidden text-[14px] font-semibold md:block">Drag a file here</p>
        <p className="text-[13px] text-muted md:mt-1">
          <span className="md:hidden">Tap to choose a file</span>
          <span className="hidden md:inline">or</span>
        </p>
        <label htmlFor={id}
          className={cx(
            "sx-focus mt-3 inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg",
            "border border-line-strong bg-surface px-4 text-[13px] font-semibold hover:bg-cream md:min-h-[40px]",
          )}>
          <FileSpreadsheet size={15} strokeWidth={1.9} aria-hidden="true" />
          {label}
        </label>
        <input
          ref={input} id={id} type="file" className="sr-only" disabled={busy}
          accept={accept.join(",")}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) check(f); e.target.value = ""; }}
        />
        <p className="mt-2 text-[12px] text-muted">{accept.join(", ")} · up to {maxSizeMB} MB</p>
      </div>
      {problem && (
        <p role="alert" className="mt-2 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{problem}</p>
      )}
    </div>
  );
}

export interface Step { key: string; label: string; description?: string }

export function Stepper({ steps, current }: { steps: Step[]; current: number }) {
  const safe = Math.max(0, Math.min(current, steps.length - 1));
  return (
    <div>
      {/* phone: "Step 2 of 4: Check" with a bar */}
      <div className="md:hidden">
        <p className="text-[13px] font-semibold" aria-live="polite">
          Step {safe + 1} of {steps.length}: {steps[safe]?.label}
        </p>
        {steps[safe]?.description && <p className="mt-0.5 text-[12px] text-muted">{steps[safe].description}</p>}
        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-cream"
          role="progressbar" aria-valuenow={safe + 1} aria-valuemin={1} aria-valuemax={steps.length}>
          <div className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${((safe + 1) / steps.length) * 100}%` }} />
        </div>
      </div>

      {/* desktop: numbered */}
      <ol className="hidden items-center gap-2 md:flex">
        {steps.map((s, i) => {
          const done = i < safe, on = i === safe;
          return (
            <li key={s.key} className="flex min-w-0 flex-1 items-center gap-2">
              <span
                aria-current={on ? "step" : undefined}
                className={cx(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-bold",
                  done ? "bg-primary-soft text-ink" : on ? "bg-primary text-white" : "bg-cream text-muted",
                )}>
                {done ? <Check size={14} strokeWidth={2.4} aria-hidden="true" /> : i + 1}
              </span>
              <span className={cx("min-w-0 truncate text-[13px]", on ? "font-semibold" : "text-muted")}>{s.label}</span>
              {i < steps.length - 1 && <span aria-hidden="true" className="h-px flex-1 bg-line" />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export const UploadStepper = Stepper;
