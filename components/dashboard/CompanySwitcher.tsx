"use client";
/* The group / company switcher.
 *
 * Changing company changes what every page shows and what colour the product
 * is, and both are decided on the server — the brand is written onto <html>
 * before any client code runs. So this sets a cookie and reloads rather than
 * trying to re-theme in place: one source of truth, and no flash of the
 * previous company's colours. */
import * as React from "react";
import { Building2, Check, ChevronDown, RefreshCcw } from "lucide-react";
import { Button, cx } from "@/components/sx";
import { useAccess } from "@/lib/sx/me";
import { useSx } from "@/lib/sx/hooks";
import { clearSxCache } from "@/lib/sx/hooks";
import { currentCompany, setCurrentCompany } from "@/lib/sx/api";

interface Company {
  code: string; name: string; shortName: string; isGroup: boolean;
  brand: string | null; markUrl: string | null;
}

export function CompanySwitcher() {
  const [open, setOpen] = React.useState(false);
  const [picked, setPicked] = React.useState("");
  const ref = React.useRef<HTMLDivElement>(null);
  const { canAny } = useAccess();
  /* Somebody who only has their own workplace has no companies to switch
     between. HR does: People is kept per company. */
  const { data, error, refresh } = useSx<{ rows: Company[]; canSwitch: boolean; groupCode: string }>("companies/list", undefined,
    { enabled: canAny(["dashboard.view", "hr.view"]) });

  React.useEffect(() => { setPicked(currentCompany()); }, []);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const rows = data?.rows ?? [];
  const group = rows.find((r) => r.isGroup);
  const companies = rows.filter((r) => !r.isGroup);
  const activeCode = picked || group?.code || "";
  const active = rows.find((r) => r.code === activeCode) ?? group;

  const choose = (code: string) => {
    /* The group is "no filter", so it clears rather than sets. */
    setCurrentCompany(code === group?.code ? "" : code);
    clearSxCache();
    window.location.reload();
  };

  /* Somebody who holds one company has nothing to switch between. Show them
     where they are instead of a menu with one item in it. */
  if (!data && error) {
    /* Small, because this sits in the top bar: say it, and offer the retry. */
    return (
      <Button size="sm" variant="ghost" icon={RefreshCcw} onClick={() => void refresh()} title={error.message}>
        Companies did not load
      </Button>
    );
  }
  if (!data) return null;
  if (!data.canSwitch) {
    return (
      <span className="sx-chip hidden bg-cream text-ink sm:inline-flex" title={active?.name}>
        <Building2 size={12} strokeWidth={2} aria-hidden="true" />
        {active?.shortName ?? "—"}
      </span>
    );
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Showing ${active?.name ?? "the group"}. Change company.`}
        onClick={() => setOpen((v) => !v)}
        className="sx-focus flex h-11 items-center gap-2 rounded-lg border border-line px-2.5 hover:bg-cream"
      >
        {active?.markUrl
          ? <img src={active.markUrl} alt="" width={22} height={22} className="h-[22px] w-[22px] shrink-0 rounded object-cover" />
          : <Building2 size={16} strokeWidth={1.8} aria-hidden="true" />}
        <span className="hidden min-w-0 text-left sm:block">
          <span className="block truncate text-[13px] font-semibold leading-tight">{active?.shortName ?? "—"}</span>
          <span className="block truncate text-[11px] leading-tight text-muted">
            {active?.isGroup ? "Whole group" : "One company"}
          </span>
        </span>
        <ChevronDown size={14} strokeWidth={2} aria-hidden="true" className="shrink-0 text-muted" />
      </button>

      {open && (
        <div role="listbox" aria-label="Companies"
             className="sx-card absolute left-0 top-12 z-40 w-[min(19rem,calc(100vw-1.5rem))] p-0 shadow-pop">
          {group && (
            <>
              <Row company={group} active={activeCode === group.code} onPick={choose}
                   note="Every company you can see, added together" />
              <div className="border-t border-line" />
            </>
          )}
          <ul className="max-h-[60vh] overflow-y-auto py-1">
            {companies.map((c) => (
              <li key={c.code}>
                <Row company={c} active={activeCode === c.code} onPick={choose} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Row({ company, active, onPick, note }: {
  company: Company; active: boolean; onPick: (code: string) => void; note?: string;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      onClick={() => onPick(company.code)}
      className={cx(
        "sx-focus flex w-full min-h-[44px] items-center gap-2.5 px-3 py-2 text-left hover:bg-cream",
        active && "bg-primary-soft/50",
      )}
    >
      {company.markUrl
        ? <img src={company.markUrl} alt="" width={26} height={26} className="h-[26px] w-[26px] shrink-0 rounded object-cover" />
        : <span className="h-[26px] w-[26px] shrink-0 rounded bg-cream" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold">{company.shortName}</span>
        <span className="block truncate text-[11px] text-muted">{note ?? company.name}</span>
      </span>
      {active && <Check size={15} strokeWidth={2.2} aria-hidden="true" className="shrink-0 text-brand-deep" />}
    </button>
  );
}
