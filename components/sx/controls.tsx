"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, Check, Copy, LoaderCircle, Search, X } from "lucide-react";
import { parseTyped } from "@/lib/sx/format";
import { cx } from "./primitives";

/* ===============================================================  Button  */

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-primary text-white hover:bg-primary-deep active:bg-primary-deep border border-transparent",
  secondary: "bg-surface text-ink border border-line-strong hover:bg-cream",
  ghost: "bg-transparent text-brand-deep border border-transparent hover:bg-cream",
  danger: "bg-bad text-white hover:brightness-90 border border-transparent",
};

/* every size is >= 44px tall on phones */
const SIZE: Record<ButtonSize, string> = {
  sm: "min-h-[44px] md:min-h-[32px] px-3 text-[13px] gap-1.5",
  md: "min-h-[44px] md:min-h-[40px] px-4 text-[13px] gap-2",
  lg: "min-h-[48px] px-5 text-[14px] gap-2",
};

export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md", full?: boolean) {
  return cx(
    "sx-btn sx-focus inline-flex shrink-0 items-center justify-center rounded-lg font-semibold",
    "transition-colors disabled:cursor-not-allowed disabled:opacity-55 whitespace-nowrap",
    VARIANT[variant], SIZE[size], full && "w-full",
  );
}

export function toggleClass(on: boolean, size: ButtonSize = "sm") {
  return cx(
    "sx-btn sx-focus inline-flex items-center justify-center rounded-lg font-semibold transition-colors whitespace-nowrap",
    SIZE[size],
    on ? "bg-primary text-white" : "bg-surface text-ink border border-line-strong hover:bg-cream",
  );
}

export interface ButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: React.ElementType;
  iconRight?: React.ElementType;
  loading?: boolean;
  full?: boolean;
  href?: string;
  type?: "button" | "submit" | "reset";
}

export function Button({
  variant = "secondary", size = "md", icon: Icon, iconRight: IconRight,
  loading, full, href, children, className, disabled, type = "button", ...rest
}: ButtonProps) {
  const cls = cx(buttonClass(variant, size, full), className);
  const inner = (
    <>
      {loading ? (
        <LoaderCircle size={15} strokeWidth={2.2} className="animate-spin" aria-hidden="true" />
      ) : Icon ? (
        <Icon size={15} strokeWidth={1.9} aria-hidden="true" />
      ) : null}
      {children}
      {IconRight && !loading && <IconRight size={15} strokeWidth={1.9} aria-hidden="true" />}
    </>
  );
  if (href && !disabled && !loading) {
    /* <Link> prefetches, which is right for a page and wrong for everything
       else. The CSV buttons point at /api/data/export/csv, so prefetching
       RAN the export when the button merely scrolled into view — including
       the audit log — and logged a 400 for the prefetch that arrived without
       the dataset parameter. A download is not a navigation. */
    const isPage = href.startsWith("/") && !href.startsWith("/api/");
    if (!isPage) {
      return <a href={href} className={cls} rel="noopener">{inner}</a>;
    }
    return <Link href={href} className={cls}>{inner}</Link>;
  }
  return (
    <button type={type} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {inner}
    </button>
  );
}

/* ================================================================  Field  */

export interface FieldShellProps {
  label: string;
  help?: React.ReactNode;
  hint?: string;
  error?: string | null;
  required?: boolean;
  id?: string;
  className?: string;
  children: React.ReactNode;
}

export function Field({ label, hint, error, required, id, className, children }: FieldShellProps) {
  return (
    <div className={cx("sx-noprint min-w-0", className)}>
      <label htmlFor={id} className="mb-1 block text-[12px] font-semibold">
        {label}
        {required && <span className="ml-0.5 text-bad-ink" aria-hidden="true">*</span>}
      </label>
      {children}
      {error ? (
        <p className="mt-1 text-[12px] font-medium text-bad-ink">{error}</p>
      ) : hint ? (
        <p className="mt-1 text-[12px] text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

const CONTROL =
  "sx-focus w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] " +
  "min-h-[44px] md:min-h-[40px] placeholder:text-muted disabled:bg-cream disabled:opacity-70";

export interface TextFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> {
  label: string;
  hint?: string;
  error?: string | null;
}

export const TextField = React.forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, hint, error, className, id, required, ...rest }, ref,
) {
  const autoId = React.useId();
  const fieldId = id ?? autoId;
  return (
    <Field label={label} hint={hint} error={error} required={required} id={fieldId} className={className}>
      <input
        ref={ref}
        id={fieldId}
        required={required}
        aria-invalid={error ? true : undefined}
        className={cx(CONTROL, error && "border-bad")}
        {...rest}
      />
    </Field>
  );
});

export interface SelectFieldProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  hint?: string;
  error?: string | null;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  placeholder?: string;
}

export const SelectField = React.forwardRef<HTMLSelectElement, SelectFieldProps>(function SelectField(
  { label, hint, error, options, placeholder, className, id, required, ...rest }, ref,
) {
  const autoId = React.useId();
  const fieldId = id ?? autoId;
  return (
    <Field label={label} hint={hint} error={error} required={required} id={fieldId} className={className}>
      {/* native picker on phones by design — it is faster and reachable */}
      <select
        ref={ref}
        id={fieldId}
        required={required}
        aria-invalid={error ? true : undefined}
        className={cx(CONTROL, "appearance-none bg-[length:16px] pr-9", error && "border-bad")}
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%236B665C' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
          backgroundRepeat: "no-repeat",
          backgroundPosition: "right 10px center",
        }}
        {...rest}
      >
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>
        ))}
      </select>
    </Field>
  );
});

/**
 * NumberField — accepts "1.5", "1,5" and "50,000", keeps "1." as typed, arrow keys step,
 * unit sits inside the box, empty means null (never 0), decimal keypad on phones.
 */
export function NumberField({
  label, value, onChange, unit, step = 1, min, max, hint, error, required, className, placeholder, disabled,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  unit?: string;
  step?: number;
  min?: number;
  max?: number;
  hint?: string;
  error?: string | null;
  required?: boolean;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const id = React.useId();
  const [text, setText] = React.useState(value === null ? "" : String(value));
  const lastPushed = React.useRef(value);

  React.useEffect(() => {
    if (value !== lastPushed.current) {
      setText(value === null ? "" : String(value));
      lastPushed.current = value;
    }
  }, [value]);

  const push = (raw: string) => {
    setText(raw);
    const n = parseTyped(raw);
    if (n === undefined) return;
    lastPushed.current = n;
    onChange(n);
  };

  const bump = (dir: 1 | -1) => {
    const base = value ?? 0;
    let next = base + dir * step;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    next = Number(next.toFixed(6));
    lastPushed.current = next;
    setText(String(next));
    onChange(next);
  };

  /* what is in the box is not what would be saved: say so */
  const problem = error ?? (text.trim() !== "-" && parseTyped(text) === undefined ? "Type a number, such as 1500." : null);

  return (
    <Field label={label} hint={hint} error={problem} required={required} id={id} className={className}>
      <div className="relative">
        <input
          id={id}
          inputMode="decimal"
          type="text"
          value={text}
          disabled={disabled}
          placeholder={placeholder}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => push(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") { e.preventDefault(); bump(1); }
            if (e.key === "ArrowDown") { e.preventDefault(); bump(-1); }
          }}
          className={cx(CONTROL, "sx-tabular", unit && "pr-14", problem && "border-bad")}
        />
        {unit && (
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] font-semibold text-muted">
            {unit}
          </span>
        )}
      </div>
    </Field>
  );
}

/** role="switch" with the state written as On/Off; the whole row is the target. */
export function Toggle({
  label, description, checked, onChange, disabled, className,
}: {
  label: string; description?: React.ReactNode; checked: boolean;
  onChange: (v: boolean) => void; disabled?: boolean; className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "sx-focus flex w-full min-h-[44px] items-center justify-between gap-3 rounded-lg px-2 py-2 text-left transition-colors",
        "hover:bg-cream disabled:opacity-60", className,
      )}
    >
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold">{label}</span>
        {description && <span className="mt-0.5 block text-[12px] text-muted">{description}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className={cx("text-[12px] font-semibold", checked ? "text-good-ink" : "text-muted")}>
          {checked ? "On" : "Off"}
        </span>
        <span
          aria-hidden="true"
          className={cx(
            "relative h-6 w-11 rounded-full border transition-colors",
            checked ? "border-transparent bg-primary" : "border-line-strong bg-cream",
          )}
        >
          <span
            className={cx(
              "absolute top-0.5 h-4.5 w-4.5 rounded-full bg-surface shadow-sm transition-all",
              checked ? "left-[22px]" : "left-0.5",
            )}
            style={{ height: 18, width: 18 }}
          />
        </span>
      </span>
    </button>
  );
}

/* ============================================================  Segmented  */

export interface SegmentedOption { value: string; label: string; icon?: React.ElementType; count?: number }

export function Segmented({
  options, value, onChange, ariaLabel, size = "sm", className,
}: {
  options: SegmentedOption[]; value: string; onChange: (v: string) => void;
  ariaLabel: string; size?: ButtonSize; className?: string;
}) {
  const refs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const idx = Math.max(0, options.findIndex((o) => o.value === value));

  const onKey = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = (idx + d + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onKey}
      className={cx("inline-flex flex-wrap gap-1 rounded-lg border border-line bg-cream p-1", className)}
    >
      {options.map((o, i) => {
        const on = o.value === value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            ref={(el) => { refs.current[i] = el; }}
            role="tab"
            type="button"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cx(
              "sx-focus inline-flex items-center gap-1.5 rounded-md font-semibold transition-colors whitespace-nowrap",
              SIZE[size],
              on ? "bg-primary text-white" : "text-muted hover:bg-surface hover:text-ink",
            )}
          >
            {Icon && <Icon size={14} strokeWidth={1.9} aria-hidden="true" />}
            {o.label}
            {o.count !== undefined && (
              <span className={cx("sx-tabular rounded-full px-1.5 text-[11px]", on ? "bg-white/25" : "bg-surface")}>
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ======================================================  StoreKindFilter  */

/** The values ?stores= takes on any data request: the server narrows the
 *  reader's scope to main stores or to branches (server/util.ts). */
export const STORE_KIND_OPTIONS: SegmentedOption[] = [
  { value: "", label: "All stores" },
  { value: "main", label: "Main store" },
  { value: "branch", label: "Branch" },
];

/** Main store / Branch / All — the one filter every sales page shares, so the
 *  words and the order never differ from page to page. The page keeps the
 *  value in the URL as `stores` and passes it on its data requests. */
export function StoreKindFilter({ value, onChange, className }:
  { value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <Segmented ariaLabel="Which stores" options={STORE_KIND_OPTIONS}
      value={value === "main" || value === "branch" ? value : ""}
      onChange={onChange} className={className} />
  );
}

/* ============================================================  SearchBox  */

export function SearchBox({
  onSearch, defaultValue = "", delay = 300, placeholder = "Search", label, className,
}: {
  onSearch: (v: string) => void; defaultValue?: string; delay?: number;
  placeholder?: string; label?: string; className?: string;
}) {
  const [v, setV] = React.useState(defaultValue);
  const id = React.useId();
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = React.useRef(onSearch);
  latest.current = onSearch;

  React.useEffect(() => { setV(defaultValue); }, [defaultValue]);

  const schedule = (next: string) => {
    setV(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => latest.current(next), delay);
  };
  const fire = (next: string) => {
    if (timer.current) clearTimeout(timer.current);
    latest.current(next);
  };

  return (
    <div className={cx("sx-noprint relative min-w-0 flex-1", className)}>
      <label htmlFor={id} className="sx-sr">{label ?? placeholder}</label>
      <Search size={15} strokeWidth={1.9} aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
      <input
        id={id}
        type="search"
        value={v}
        placeholder={placeholder}
        onChange={(e) => schedule(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); fire(v); }
          if (e.key === "Escape") { setV(""); fire(""); }
        }}
        className={cx(CONTROL, "pl-9", v && "pr-9")}
      />
      {v && (
        <button
          type="button"
          aria-label="Clear the search"
          onClick={() => { setV(""); fire(""); }}
          className="sx-focus absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted hover:bg-cream"
        >
          <X size={14} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/* ============================================================  FilterBar  */

/** The filter card. Never nested inside another card. */
export function FilterBar({
  children, onReset, className,
}: { children: React.ReactNode; onReset?: () => void; className?: string }) {
  return (
    <div className={cx("sx-noprint sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:flex-wrap md:items-end", className)}>
      {children}
      {onReset && (
        <Button variant="ghost" size="sm" icon={X} onClick={onReset} className="md:ml-auto">
          Clear filters
        </Button>
      )}
    </div>
  );
}

/* =================================================================  Tabs  */

export interface TabDef { key: string; label: string; count?: number; icon?: React.ElementType; hidden?: boolean }

/** The active tab lives in the URL, so refresh, back and shared links work. */
export function Tabs({
  tabs, ariaLabel, param = "tab", children, className,
}: {
  tabs: TabDef[]; ariaLabel: string; param?: string;
  children: (active: string) => React.ReactNode; className?: string;
}) {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const visible = tabs.filter((t) => !t.hidden);
  const fallback = visible[0]?.key ?? "";
  const fromUrl = sp.get(param);
  const active = visible.some((t) => t.key === fromUrl) ? fromUrl! : fallback;

  const go = (key: string) => {
    const next = new URLSearchParams(sp.toString());
    if (key === fallback) next.delete(param); else next.set(param, key);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const refs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const idx = Math.max(0, visible.findIndex((t) => t.key === active));

  return (
    <div className={className}>
      <div className="sx-scroll-x mb-4 -mx-1 px-1">
        <div
          role="tablist"
          aria-label={ariaLabel}
          className="flex w-max gap-1 border-b border-line"
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            const n = (idx + d + visible.length) % visible.length;
            go(visible[n].key);
            refs.current[n]?.focus();
          }}
        >
          {visible.map((t, i) => {
            const on = t.key === active;
            const Icon = t.icon;
            return (
              <button
                key={t.key}
                ref={(el) => { refs.current[i] = el; }}
                role="tab"
                type="button"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                onClick={() => go(t.key)}
                className={cx(
                  "sx-focus -mb-px inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-[13px] font-semibold transition-colors",
                  on ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink",
                )}
              >
                {Icon && <Icon size={15} strokeWidth={1.9} aria-hidden="true" />}
                {t.label}
                {t.count !== undefined && (
                  <span className={cx("sx-tabular rounded-full px-1.5 py-0.5 text-[11px]", on ? "bg-primary-soft text-ink" : "bg-cream text-muted")}>
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <div role="tabpanel" aria-label={visible.find((t) => t.key === active)?.label}>
        {children(active)}
      </div>
    </div>
  );
}

/* ==========================================================  ReorderList  */

export function ReorderList<T>({
  items, getKey, render, onMove, label,
}: {
  items: T[];
  getKey: (item: T) => string;
  render: (item: T, index: number) => React.ReactNode;
  onMove: (from: number, to: number) => void;
  label: string;
}) {
  const [announcement, setAnnouncement] = React.useState("");
  const move = (i: number, dir: -1 | 1, name: string) => {
    const to = i + dir;
    if (to < 0 || to >= items.length) return;
    onMove(i, to);
    setAnnouncement(`${name} moved to position ${to + 1} of ${items.length}`);
  };
  return (
    <>
      <ul aria-label={label} className="flex flex-col gap-2">
        {items.map((item, i) => {
          const name = getKey(item);
          return (
            <li key={name} className="flex items-center gap-2 rounded-lg border border-line bg-surface p-2">
              <div className="min-w-0 flex-1">{render(item, i)}</div>
              <div className="flex shrink-0 gap-1">
                <button type="button" aria-label={`Move ${name} up`} disabled={i === 0}
                  onClick={() => move(i, -1, name)}
                  className="sx-focus flex h-11 w-11 items-center justify-center rounded-md border border-line-strong disabled:opacity-40 md:h-8 md:w-8">
                  <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
                </button>
                <button type="button" aria-label={`Move ${name} down`} disabled={i === items.length - 1}
                  onClick={() => move(i, 1, name)}
                  className="sx-focus flex h-11 w-11 items-center justify-center rounded-md border border-line-strong disabled:opacity-40 md:h-8 md:w-8">
                  <ArrowDown size={15} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <p aria-live="polite" className="sx-sr">{announcement}</p>
    </>
  );
}

/* ===========================================================  CopyButton  */

export function CopyButton({ value, label = "Copy", size = "sm" }:
  { value: string; label?: string; size?: ButtonSize }) {
  const [state, setState] = React.useState<"idle" | "done" | "failed">("idle");
  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); }
      else {
        const ta = document.createElement("textarea");
        ta.value = value; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (!ok) throw new Error("copy refused");
      }
      setState("done");
      setTimeout(() => setState("idle"), 2000);
    } catch {
      setState("failed");
    }
  };
  return (
    <span className="inline-flex items-center gap-2">
      <Button size={size} icon={state === "done" ? Check : Copy} onClick={copy}>
        {state === "done" ? "Copied" : label}
      </Button>
      {state === "failed" && (
        <span className="text-[12px] text-bad-ink">We could not copy it. Select the text and copy it by hand.</span>
      )}
      <span aria-live="polite" className="sx-sr">{state === "done" ? "Copied" : ""}</span>
    </span>
  );
}

/* ============================================================  ColorField */

export function ColorField({
  label, value, onChange, hint,
}: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const id = React.useId();
  const ratio = React.useMemo(() => contrastWithWhite(value), [value]);
  return (
    <Field label={label} hint={hint} id={id}>
      <div className="flex items-center gap-2">
        <input
          type="color" id={`${id}-sw`} value={normaliseHex(value)} aria-label={`${label} swatch`}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="sx-focus h-11 w-14 shrink-0 cursor-pointer rounded-lg border border-line-strong bg-surface p-1 md:h-10"
        />
        <input
          id={id} value={value} onChange={(e) => onChange(e.target.value.toUpperCase())}
          className={cx(CONTROL, "sx-tabular uppercase")} spellCheck={false}
        />
      </div>
      <p className="mt-1 text-[12px] text-muted">
        White text on this colour is <span className="sx-tabular font-semibold">{ratio.toFixed(1)}:1</span>
        {ratio < 4.5
          ? " — too faint to read, so buttons will use dark ink on it."
          : " — readable."}
      </p>
    </Field>
  );
}

function normaliseHex(v: string) {
  const m = v.trim().match(/^#?([0-9a-fA-F]{6})$/);
  return m ? `#${m[1]}` : "#076633"; // allow-hex: what a <input type="color"> shows for an unreadable value
}
function contrastWithWhite(v: string) {
  const h = normaliseHex(v).slice(1);
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return 1.05 / (L + 0.05);
}

/* ===========================================================  SecretField */

export function SecretField({
  label, hasValue, onChange, hint,
}: {
  label: string;
  hasValue: boolean;
  /** undefined = leave alone, "" = remove on save, text = replace */
  onChange: (v: string | undefined) => void;
  hint?: string;
}) {
  const [mode, setMode] = React.useState<"kept" | "replacing" | "clearing">(hasValue ? "kept" : "replacing");
  const [text, setText] = React.useState("");
  const id = React.useId();

  React.useEffect(() => { setMode(hasValue ? "kept" : "replacing"); }, [hasValue]);

  if (mode === "kept") {
    return (
      <Field label={label} hint={hint} id={id}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="sx-chip bg-cream text-muted">Saved (hidden for safety)</span>
          <Button size="sm" onClick={() => { setMode("replacing"); onChange(""); setText(""); }}>Replace</Button>
          <Button size="sm" variant="ghost" onClick={() => { setMode("clearing"); onChange(""); }}>Clear</Button>
        </div>
      </Field>
    );
  }
  if (mode === "clearing") {
    return (
      <Field label={label} hint={hint} id={id}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="sx-chip bg-bad-soft text-bad-ink">Will be removed when you save</span>
          <Button size="sm" onClick={() => { setMode("kept"); onChange(undefined); }}>Keep it after all</Button>
        </div>
      </Field>
    );
  }
  return (
    <Field label={label} hint={hint ?? "It is encrypted and never shown again."} id={id}>
      <input
        id={id} type="password" value={text} autoComplete="off" spellCheck={false}
        onChange={(e) => { setText(e.target.value); onChange(e.target.value); }}
        className={CONTROL}
      />
      {hasValue && (
        <button type="button" onClick={() => { setMode("kept"); onChange(undefined); setText(""); }}
          className="sx-focus mt-1 rounded text-[12px] text-brand-deep underline">
          Leave the saved one alone
        </button>
      )}
    </Field>
  );
}
