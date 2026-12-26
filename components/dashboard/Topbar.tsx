"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, BookOpen, CircleUser, LogOut, Smartphone, TriangleAlert, User } from "lucide-react";
import { Button, cx, Badge, ErrorState } from "@/components/sx";
import { useAccess } from "@/lib/sx/me";
import { useSx, clearSxCache, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { relativeTime } from "@/lib/sx/format";
import { safeHref } from "@/lib/sx/links";
import { CompanySwitcher } from "./CompanySwitcher";
import { GlobalSearch } from "./GlobalSearch";
import { HELP_PERMS } from "@/lib/nav";

interface Notice { id: number; at: number; kind: string; title: string; body: string | null; read: boolean; link: { href: string } | null }

export function Topbar({ companyName, productName }: { companyName: string; productName: string }) {
  const { me } = useAccess();
  return (
    <header className="sx-header-wash sticky top-0 z-30 flex h-[60px] shrink-0 items-center gap-3 border-b border-line px-3 md:h-[72px] md:px-5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-bold leading-tight tracking-[-0.2px] md:text-[15px]">{companyName}</p>
        <p className="truncate text-[11px] text-muted md:text-[12px]">
          {productName}
          {me?.scoped ? <> · Showing: {me.scopeLabel}</> : null}
        </p>
      </div>
      <GlobalSearch />
      <CompanySwitcher />
      <OfflineNotice />
      <NotificationBell />
      <AccountMenu />
    </header>
  );
}

function OfflineNotice() {
  const [offline, setOffline] = React.useState(false);
  React.useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    setOffline(navigator.onLine === false);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  if (!offline) return null;
  return (
    <span className="sx-chip bg-warn-soft text-warn-ink">
      <TriangleAlert size={12} strokeWidth={2} aria-hidden="true" />
      <span className="hidden sm:inline">Showing saved data.</span>
      <button type="button" className="sx-focus rounded underline" onClick={() => location.reload()}>Retry</button>
    </span>
  );
}

function NotificationBell() {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const { data, error, refresh } = useSx<{ rows: Notice[]; unread: number }>("notifications", { limit: 20 }, { poll: 30_000 });

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const markAll = async () => {
    try {
      await sxSend("PUT", "notifications", { all: true });
      mutateSx("notifications");
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const unread = data?.unread ?? 0;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="sx-focus relative flex h-11 w-11 items-center justify-center rounded-lg text-ink hover:bg-cream"
      >
        <Bell size={18} strokeWidth={1.8} aria-hidden="true" />
        {unread > 0 && (
          <span className="sx-tabular absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-bad px-1 text-[10px] font-bold text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="sx-card absolute right-0 top-12 z-40 w-[min(22rem,calc(100vw-1.5rem))] p-0 shadow-pop">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <span className="text-[13px] font-semibold">Notifications</span>
            {unread > 0 && (
              <button type="button" onClick={markAll} className="sx-focus rounded text-[12px] text-brand-deep underline">
                Mark all read
              </button>
            )}
          </div>
          <ul className="max-h-[60vh] divide-y divide-line overflow-y-auto">
            {!data && error ? (
              <li><ErrorState compact title="Notifications did not load" message={error} onRetry={() => void refresh()} /></li>
            ) : (data?.rows ?? []).length === 0 && (
              <li className="px-3 py-6 text-center text-[13px] text-muted">Nothing new.</li>
            )}
            {(data?.rows ?? []).map((n) => {
              const href = safeHref(n.link);
              const body = (
                <>
                  <p className={cx("text-[13px]", !n.read && "font-semibold")}>{n.title}</p>
                  {n.body && <p className="mt-0.5 text-[12px] text-muted">{n.body}</p>}
                  <p className="mt-0.5 text-[11px] text-muted">{relativeTime(n.at)}</p>
                </>
              );
              return (
                <li key={n.id} className={cx(!n.read && "bg-primary-soft/40")}>
                  {href
                    ? <Link href={href} onClick={() => setOpen(false)} className="sx-focus block px-3 py-2.5 hover:bg-cream">{body}</Link>
                    : <div className="px-3 py-2.5">{body}</div>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function AccountMenu() {
  const { me, canAny } = useAccess();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const signOut = async () => {
    try { await sxSend("POST", "auth/sign-out"); } catch { /* sign out locally anyway */ }
    clearSxCache();
    router.push("/login");
  };

  const initials = (me?.name ?? "?").split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label="Your account"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="sx-focus flex h-11 items-center gap-2 rounded-lg px-1.5 hover:bg-cream"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand text-[12px] font-bold text-on-brand">
          {initials}
        </span>
        <span className="hidden min-w-0 text-left lg:block">
          <span className="block truncate text-[13px] font-semibold">{me?.name ?? "—"}</span>
          <span className="block truncate text-[11px] text-muted">{me?.roleLabel ?? ""}</span>
        </span>
      </button>
      {open && (
        <div className="sx-card absolute right-0 top-12 z-40 w-64 p-0 shadow-pop">
          <div className="border-b border-line px-3 py-2.5">
            <p className="text-[13px] font-semibold">{me?.name}</p>
            <p className="text-[12px] text-muted">{me?.roleLabel}</p>
            {me?.scoped && (
              <p className="mt-1 text-[12px] text-muted">Showing: <span className="font-medium text-ink">{me.scopeLabel}</span></p>
            )}
          </div>
          <ul className="py-1">
            <li>
              <Link href="/dashboard/account" onClick={() => setOpen(false)}
                className="sx-focus flex min-h-[44px] items-center gap-2 px-3 text-[13px] hover:bg-cream md:min-h-[38px]">
                <User size={15} strokeWidth={1.8} aria-hidden="true" /> My account
              </Link>
            </li>
            <li>
              <Link href="/dashboard/account?tab=install" onClick={() => setOpen(false)}
                className="sx-focus flex min-h-[44px] items-center gap-2 px-3 text-[13px] hover:bg-cream md:min-h-[38px]">
                <Smartphone size={15} strokeWidth={1.8} aria-hidden="true" /> Install the app
              </Link>
            </li>
            {/* The glossary left the menu; every `?` and this are the way in. */}
            {canAny(HELP_PERMS) && (
              <li>
                <Link href="/dashboard/help" onClick={() => setOpen(false)}
                  className="sx-focus flex min-h-[44px] items-center gap-2 px-3 text-[13px] hover:bg-cream md:min-h-[38px]">
                  <BookOpen size={15} strokeWidth={1.8} aria-hidden="true" /> What the words mean
                </Link>
              </li>
            )}
          </ul>
          <div className="border-t border-line p-2">
            <Button variant="secondary" size="sm" icon={LogOut} full onClick={signOut}>Sign out</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export { CircleUser };
