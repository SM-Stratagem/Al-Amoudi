"use client";
import * as React from "react";
import { usePathname } from "next/navigation";
import { PowerOff } from "lucide-react";
import { EmptyState } from "@/components/sx";
import { pageOff } from "@/lib/domain/features";
import { useAccess } from "@/lib/sx/me";

/** An old link or a bookmark to a feature switched off in /admin → Features
 *  says so, instead of a page full of reads the server refuses. */
export function FeatureGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { me } = useAccess();
  const off = pageOff(pathname, me?.featuresOff);
  if (!off) return <>{children}</>;
  return <EmptyState icon={PowerOff} title={`${off.label}: switched off`} description="Nothing has been deleted. Whoever looks after the system can switch it on." />;
}
