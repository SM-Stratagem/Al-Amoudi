/**
 * The developer console lives outside the product on purpose.
 *
 * No company switcher, no brand colours, no menu of trading screens: this is
 * the software, not the business, and dressing it in the client's branding
 * would invite someone to read an error log as a report. One role opens it,
 * and the check is here as well as on every route behind it.
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowUpRight, Terminal } from "lucide-react";
import { currentSession } from "@/lib/sx/auth";
import { ToastHost } from "@/components/sx";

export const metadata = { title: "Developer console" };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const me = await currentSession();
  if (!me) redirect("/login?next=/admin");
  if (me.mustChangePassword) redirect("/change-password?next=/admin");
  if (!me.permissions.includes("platform.admin")) {
    /* Not an error page: somebody with a login who is not the developer has
       simply gone to the wrong address, and the product is where they work. */
    redirect("/dashboard");
  }

  return (
    <div className="min-h-dvh bg-[var(--console-bg)] text-[var(--console-ink)]">
      <header className="sticky top-0 z-20 border-b border-[var(--console-line)] bg-[var(--console-panel)]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3 px-4 py-3">
          <Terminal size={18} strokeWidth={1.9} aria-hidden="true" className="text-[var(--console-accent)]" />
          <span className="text-[14px] font-semibold tracking-tight">Developer console</span>
          <span className="rounded-full border border-[var(--console-line-strong)] px-2 py-0.5 text-[11px] text-[var(--console-muted)]">
            {me.name} · {me.roleLabel}
          </span>
          <span className="ml-auto flex items-center gap-3">
            <Link
              href="/dashboard"
              className="sx-focus flex items-center gap-1 rounded-lg border border-[var(--console-line-strong)] px-2.5 py-1.5 text-[12px] hover:bg-[var(--console-hover)]"
            >
              Open the main site <ArrowUpRight size={13} aria-hidden="true" />
            </Link>
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-[1400px] px-4 py-5">{children}</main>
      <ToastHost />
    </div>
  );
}
