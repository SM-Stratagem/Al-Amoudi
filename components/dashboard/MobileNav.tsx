"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BookOpen, LogOut, Menu, Smartphone, User, X } from "lucide-react";
import { Icon } from "./Icon";
import { cx, Button } from "@/components/sx";
import { HELP_PERMS, activeHref, phoneBar, visibleNav } from "@/lib/nav";
import { useAccess } from "@/lib/sx/me";
import { clearSxCache } from "@/lib/sx/hooks";
import { sxSend } from "@/lib/sx/api";

export function MobileNav() {
  const pathname = usePathname();
  const router = useRouter();
  const { me, canAny } = useAccess();
  const [open, setOpen] = React.useState(false);

  /* A bar per kind of day: the owner's is Today · Sales · Stock · Customers,
     HR's is People · Requests · Check-ins, and staff get My day · Tasks ·
     Account with no More, because that is everything they have. */
  const reader = { permissions: me?.permissions ?? [], employeeLinked: me?.employeeLinked };
  const bar = phoneBar(reader);
  const sections = visibleNav(reader);
  /* A bar button stays lit on every page its menu entry stands for — a
     Sales tab, one customer's page — unless another button is that exact
     page (HR's Requests is also one of People's tabs). */
  const lit = bar.items.some((i) => i.href === pathname) ? pathname : activeHref(pathname, sections);

  React.useEffect(() => { setOpen(false); }, [pathname]);

  const signOut = async () => {
    try { await sxSend("POST", "auth/sign-out"); } catch { /* sign out locally anyway */ }
    clearSxCache();
    router.push("/login");
  };

  return (
    <>
      <nav
        aria-label="Main menu"
        className="sx-header-wash fixed inset-x-0 bottom-0 z-30 flex border-t border-line pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {me && bar.items.map((i) => {
          const active = lit === i.href;
          return (
            <Link
              key={i.href}
              href={i.href}
              aria-current={active ? (pathname === i.href ? "page" : "true") : undefined}
              className={cx(
                "sx-focus flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px]",
                active ? "font-semibold text-brand-deep" : "text-muted",
              )}
            >
              <Icon name={i.icon} size={19} className={active ? "text-brand-deep" : "text-muted"} />
              {i.label}
            </Link>
          );
        })}
        {/* Without who-am-I there is no bar to choose; More still holds
            the account page and sign-out, so a phone is never stranded. */}
        {(!me || bar.more) && <button
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={open}
          className="sx-focus flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] text-muted"
        >
          <Menu size={19} strokeWidth={1.8} aria-hidden="true" />
          More
        </button>}
      </nav>

      {open && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-label="All pages">
          <div className="absolute inset-0 bg-[rgb(32_28_22/0.42)]" onClick={() => setOpen(false)} />
          <div className="sx-card absolute inset-x-0 bottom-0 max-h-[88dvh] overflow-y-auto rounded-b-none pb-[env(safe-area-inset-bottom)]">
            <div className="sticky top-0 flex items-center justify-between border-b border-line bg-surface px-4 py-3">
              <span className="text-[15px] font-semibold">All pages</span>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close"
                className="sx-focus flex h-11 w-11 items-center justify-center rounded-lg text-muted hover:bg-cream">
                <X size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            <div className="px-4 py-3">
              {sections.map((s) => (
                <div key={s.key} className="mb-4">
                  <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-muted">{s.label}</p>
                  <ul className="grid grid-cols-2 gap-1.5">
                    {s.items.map((i) => (
                      <li key={i.href}>
                        <Link href={i.href}
                          className="sx-focus flex min-h-[44px] items-center gap-2 rounded-lg border border-line px-2.5 text-[13px] hover:bg-cream">
                          <Icon name={i.icon} size={16} className="shrink-0 text-gold-pale" />
                          <span className="truncate">{i.label}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <div className="flex flex-col gap-2 border-t border-line pt-3">
                <Button href="/dashboard/account" icon={User} full>My account</Button>
                {canAny(HELP_PERMS) && <Button href="/dashboard/help" icon={BookOpen} full>What the words mean</Button>}
                <Button href="/dashboard/account?tab=install" icon={Smartphone} full>Install the app</Button>
                <Button variant="secondary" icon={LogOut} full onClick={signOut}>Sign out</Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
