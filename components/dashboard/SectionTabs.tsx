"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/components/sx";
import { sectionTabsFor } from "@/lib/nav";
import { useAccess } from "@/lib/sx/me";

/**
 * The pages one menu entry stands for, as tabs across the top: Sales is
 * Summary · Trends · By salesman · Compare, and so on (TAB_GROUPS in
 * lib/nav.ts). They are links between pages, not tabs inside one, so this is
 * a <nav> of links marked with aria-current, and Tab and Enter move through
 * them like any link. It looks like the kit's Tabs so the two read as one
 * kind of thing; it sits above the page title so the page's own tabs, under
 * the title, are never confused with it.
 */
export function SectionTabs() {
  const pathname = usePathname();
  const { me } = useAccess();
  const group = me ? sectionTabsFor(pathname, me.permissions, me.featuresOff) : null;
  const activeRef = React.useRef<HTMLAnchorElement>(null);
  const shown = group !== null;

  /* On a phone the row scrolls sideways; keep the page you are on in view. */
  React.useEffect(() => {
    if (shown) activeRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [pathname, shown]);

  if (!group) return null;
  return (
    <nav aria-label={`${group.label} pages`} className="sx-scroll-x mb-4 -mx-1 px-1">
      <ul className="flex w-max gap-1 border-b border-line">
        {group.tabs.map((t) => {
          const on = t.href === group.active;
          return (
            <li key={t.href}>
              <Link
                ref={on ? activeRef : undefined}
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={cx(
                  "sx-focus -mb-px inline-flex min-h-[44px] items-center whitespace-nowrap border-b-2 px-3 text-[13px] font-semibold transition-colors",
                  on ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink",
                )}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
