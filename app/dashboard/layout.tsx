/* §3.1 — branding is read at REQUEST time, so a brand change needs no rebuild. */
export const dynamic = "force-dynamic";

import { Sidebar } from "@/components/dashboard/Sidebar";
import { Topbar } from "@/components/dashboard/Topbar";
import { MobileNav } from "@/components/dashboard/MobileNav";
import { FeatureGate } from "@/components/dashboard/FeatureGate";
import { AskAI } from "@/components/dashboard/AskAI";
import { getBranding } from "@/lib/sx/brand";
import { currentSession } from "@/lib/sx/auth";
import { redirect } from "next/navigation";
import { maintenanceGate } from "@/app/maintenance/state";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  /* Checked on the server, before anything renders. The pages were already
     safe — every handler starts with u.need() — but a signed-out visitor saw
     the menu, the company name and an empty shell, which reads like a broken
     app rather than a sign-in prompt. */
  const me = await currentSession();
  if (!me) redirect("/login");
  /* A temporary password from an administrator: their own comes first. */
  if (me.mustChangePassword) redirect("/change-password");
  await maintenanceGate(me);
  const b = await getBranding();
  return (
    <div className="flex min-h-dvh">
      <Sidebar productName={b.productName} logoUrl={b.markUrl} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar companyName={b.companyName} productName={b.productName} />
        <main id="main" className="min-w-0 flex-1 px-3 pb-24 pt-4 md:px-5 md:pb-8">
          <FeatureGate>{children}</FeatureGate>
        </main>
      </div>
      <MobileNav />
      <AskAI />
    </div>
  );
}
