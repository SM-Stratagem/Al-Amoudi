/* §3.1 — branding is read at REQUEST time, so a brand change needs no rebuild. */
export const dynamic = "force-dynamic";

import { Sidebar } from "@/components/dashboard/Sidebar";
import { Topbar } from "@/components/dashboard/Topbar";
import { MobileNav } from "@/components/dashboard/MobileNav";
import { AskAI } from "@/components/dashboard/AskAI";
import { DemoBanner } from "@/components/dashboard/DemoBanner";
import { getBranding } from "@/lib/sx/brand";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const b = await getBranding();
  return (
    <div className="flex min-h-dvh">
      <Sidebar productName={b.productName} logoUrl={b.markUrl} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar companyName={b.companyName} productName={b.productName} />
        {b.demo && <DemoBanner companyName={b.companyName} />}
        <main id="main" className="min-w-0 flex-1 px-3 pb-24 pt-4 md:px-5 md:pb-8">
          {children}
        </main>
      </div>
      <MobileNav />
      <AskAI />
    </div>
  );
}
