"use client";
import * as React from "react";
import { usePathname } from "next/navigation";
import { HelpTip, PageHeader, type PageHeaderProps } from "@/components/sx";
import { InsightStrip } from "./InsightStrip";
import { SectionTabs } from "./SectionTabs";
import { sxHref } from "@/lib/sx/links";
import { useAccess } from "@/lib/sx/me";
import { HELP_PERMS } from "@/lib/nav";

/**
 * Every page in §6 is: one PageHeader with a `?` explainer, breadcrumbs,
 * an AI insights strip, then its own content. This wraps that so no page
 * re-types it and none can forget the explainer. A page that is one of a
 * menu entry's tabs also gets the row of tabs, above its title.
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
  const { canAny } = useAccess();
  /* The `?` links to the glossary only for somebody who can open it; a link
     that opens on "You don't have access" is worse than none. */
  const helpHref = canAny(HELP_PERMS) ? sxHref.help() : undefined;
  return (
    <>
      <SectionTabs />
      <PageHeader
        title={title}
        subtitle={subtitle}
        meta={meta}
        actions={actions}
        breadcrumbs={breadcrumbs ?? (section ? [{ label: section }, { label: title }] : undefined)}
        help={<HelpTip label={`What "${title}" shows`} href={helpHref}>{explain}</HelpTip>}
      />
      {!noInsights && <InsightStrip page={pathname} filters={filters} />}
      {children}
    </>
  );
}
