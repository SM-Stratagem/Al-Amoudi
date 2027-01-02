"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, PanelLeftClose, PanelLeftOpen, RefreshCcw } from "lucide-react";
import { Icon } from "./Icon";
import { cx, Skeleton, Button } from "@/components/sx";
import { activeHref, visibleNav, type NavSection } from "@/lib/nav";
import { useAccess } from "@/lib/sx/me";

const OPEN_KEY = "sx.nav.open";
const RAIL_KEY = "sx.nav.rail";

export function Sidebar({ productName, logoUrl }: { productName: string; logoUrl: string | null }) {
  const pathname = usePathname();
  const { me, loading } = useAccess();
  const [open, setOpen] = React.useState<Record<string, boolean>>({});
  const [rail, setRail] = React.useState(false);
  const [ready, setReady] = React.useState(false);

  React.useEffect(() => {
    try {
      const saved = localStorage.getItem(OPEN_KEY);
      if (saved) setOpen(JSON.parse(saved));
      setRail(localStorage.getItem(RAIL_KEY) === "1");
    } catch { /* a blocked localStorage is not an error */ }
    setReady(true);
  }, []);

  const sections: NavSection[] = React.useMemo(
    () => visibleNav({ permissions: me?.permissions ?? [], employeeLinked: me?.employeeLinked, off: me?.featuresOff }),
    [me?.permissions, me?.employeeLinked, me?.featuresOff],
  );
  /* One entry stands for a group of pages (its tabs, its detail pages), so
     "where you are" is worked out across the whole menu, not per link. */
  const current = activeHref(pathname, sections);

  /* A closed section still opens on its own when you are on one of its
     pages, unless you closed it yourself — otherwise nothing in the menu
     says where you are. */
  const isOpen = (s: NavSection) => (ready && s.key in open
    ? open[s.key]
    : s.defaultOpen || s.items.some((i) => i.href === current));
  const toggle = (key: string, next: boolean) => {
    const v = { ...open, [key]: next };
    setOpen(v);
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(v)); } catch { /* ignore */ }
  };
  const toggleRail = () => {
    setRail((r) => { try { localStorage.setItem(RAIL_KEY, r ? "0" : "1"); } catch { /* ignore */ } return !r; });
  };

  if (loading) {
    return (
      <nav aria-label="Main menu" className="sx-sidebar hidden w-[240px] shrink-0 border-r border-line p-3 lg:block">
        <div className="flex flex-col gap-2">
          {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} className="h-9 rounded-lg" />)}
        </div>
      </nav>
    );
  }

  if (sections.length === 0) {
    return (
      <nav aria-label="Main menu" className="sx-sidebar hidden w-[240px] shrink-0 border-r border-line p-3 lg:block">
        <p className="text-[13px] text-muted">We couldn&apos;t load your menu.</p>
        <Button size="sm" icon={RefreshCcw} className="mt-2" onClick={() => location.reload()}>Try again</Button>
      </nav>
    );
  }

  return (
    <nav
      aria-label="Main menu"
      className={cx(
        "sx-sidebar hidden shrink-0 flex-col border-r border-line md:flex",
        rail ? "w-[68px]" : "w-[68px] lg:w-[240px]",
      )}
    >
      <div className={cx("flex items-center gap-2 border-b border-line px-3 py-3", rail && "justify-center")}>
        {logoUrl ? (
          /* The company's own mark. It is square and already on the brand
             green, so it needs no chip behind it. */
          <img src={logoUrl} alt="" width={32} height={32}
               className="h-8 w-8 shrink-0 rounded-lg object-cover" />
        ) : (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-on-brand">
            <Icon name="Cog" size={17} strokeWidth={2} />
          </span>
        )}
        {!rail && <span className="hidden truncate text-[14px] font-bold tracking-[-0.2px] lg:block">{productName}</span>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {sections.map((s) => {
          const opened = isOpen(s);
          return (
            <div key={s.key} className="mb-1">
              {!rail && (
                <button
                  type="button"
                  aria-expanded={opened}
                  aria-controls={`nav-${s.key}`}
                  onClick={() => toggle(s.key, !opened)}
                  className="sx-focus hidden w-full items-center justify-between rounded-md px-2 py-1.5 text-[11px] font-bold uppercase tracking-wide text-muted hover:bg-cream lg:flex"
                >
                  {s.label}
                  <ChevronDown size={13} strokeWidth={2.2} className={cx("transition-transform", !opened && "-rotate-90")} aria-hidden="true" />
                </button>
              )}
              <ul id={`nav-${s.key}`} className={cx("flex flex-col gap-0.5", !rail && !opened && "lg:hidden")}>
                {s.items.map((item) => {
                  const active = current === item.href;
                  return (
                    <li key={item.href} className="group/item relative">
                      <Link
                        href={item.href}
                        aria-current={active ? (pathname === item.href ? "page" : "true") : undefined}
                        className={cx(
                          "sx-focus flex min-h-[38px] items-center gap-2.5 rounded-lg px-2 text-[13px] transition-colors",
                          rail && "justify-center",
                          active
                            ? "bg-brand font-semibold text-on-brand"
                            : "text-ink hover:bg-cream",
                        )}
                      >
                        <Icon name={item.icon} className={cx("shrink-0", active ? "text-on-brand" : "text-gold-pale")} />
                        <span className={cx("truncate", rail ? "hidden" : "hidden lg:block")}>{item.label}</span>
                      </Link>
                      {/* on the rail the tooltip is drawn fixed, so the scrolling list cannot clip it */}
                      <span
                        role="tooltip"
                        className={cx(
                          "pointer-events-none fixed z-50 ml-2 hidden whitespace-nowrap rounded-md border border-line bg-surface px-2 py-1 text-[12px] shadow-pop",
                          rail ? "group-hover/item:block group-focus-within/item:block" : "lg:hidden group-hover/item:block",
                        )}
                        style={{ left: rail ? 70 : 70, transform: "translateY(-30px)" }}
                      >
                        {item.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>

      <div className="border-t border-line p-2">
        <button
          type="button"
          onClick={toggleRail}
          aria-label={rail ? "Widen the menu" : "Narrow the menu"}
          className="sx-focus hidden min-h-[38px] w-full items-center gap-2.5 rounded-lg px-2 text-[13px] text-muted hover:bg-cream lg:flex"
        >
          {rail ? <PanelLeftOpen size={17} strokeWidth={1.8} aria-hidden="true" /> : <PanelLeftClose size={17} strokeWidth={1.8} aria-hidden="true" />}
          {!rail && <span className="truncate">Narrow the menu</span>}
        </button>
      </div>
    </nav>
  );
}
