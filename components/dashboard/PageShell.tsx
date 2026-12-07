"use client";
import * as React from "react";
import { usePathname } from "next/navigation";
import { HelpTip, PageHeader, type PageHeaderProps } from "@/components/sx";
import { InsightStrip } from "./InsightStrip";
import { sxHref } from "@/lib/sx/links";

/**
 * Every page in §6 is: one PageHeader with a `?` explainer, breadcrumbs,
 * an AI insights strip, then its own content. This wraps that so no page
 * re-types it and none can forget the explainer.
 */
export function PageShell({
  title, subtitle, explain, section, meta, actions, breadcrumbs, filters, children, noInsights,
}: Omit<PageHeaderProps, "help"> & {
  explain: React.ReactNode;
  section?: string;
  filters?: string;
  children: React.ReactNode;
  noInsights?: boolean;
}) {
  const pathname = usePathname();
  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        meta={meta}
        actions={actions}
        breadcrumbs={breadcrumbs ?? (section ? [{ label: section }, { label: title }] : undefined)}
        help={<HelpTip label={`What "${title}" shows`} href={sxHref.help()}>{explain}</HelpTip>}
      />
      {!noInsights && <InsightStrip page={pathname} filters={filters} />}
      {children}
    </>
  );
}
