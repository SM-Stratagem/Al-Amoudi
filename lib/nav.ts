/**
 * §4 — the menu, permission-driven. Items a role cannot use are HIDDEN,
 * never disabled.
 *
 * Five sections and about seventeen entries for the owner. It used to be 49
 * entries in seven sections, and nobody could find anything by looking. The
 * pages did not go away: pages that answer the same question are now TABS of
 * one menu entry (TAB_GROUPS below), drawn across the top of each of them by
 * SectionTabs. Every old address still opens; the one page folded into
 * another (/dashboard/customers, now the Buying view of the customer list)
 * is redirected in next.config.ts.
 */
import type { Permission } from "./sx/constants";
import { pageOff } from "./domain/features.ts";

/** One page someone can be sent to: a menu entry, a tab, a phone-bar button. */
export interface NavLink {
  href: string;
  label: string;
  perm?: Permission;
  anyPerm?: Permission[];
}

export interface NavItem extends NavLink {
  icon: string;          // lucide-react icon name
  devOnly?: boolean;
  /** The pages this entry stands for, shown as tabs. Its href is the first one the reader may open. */
  tabs?: string;
  /** Pages that are not tabs and not in the menu, but belong under this entry,
   *  so it is the one marked as where you are. */
  also?: string[];
  /** Your own workplace: only for somebody linked to an employee record (or
   *  somebody for whom it is the whole product). */
  self?: boolean;
}

export interface NavSection {
  key: string;
  label: string;
  defaultOpen: boolean;
  items: NavItem[];
}

export interface TabGroup {
  label: string;
  tabs: NavLink[];
}

/* The permissions are the ones each page itself checks, so a tab is never
   offered that opens on "You don't have access". */
export const TAB_GROUPS: Record<string, TabGroup> = {
  sales: {
    label: "Sales",
    tabs: [
      { href: "/dashboard/sales", label: "Summary", perm: "sales.view" },
      { href: "/dashboard/trends", label: "Trends", perm: "sales.view" },
      { href: "/dashboard/margin", label: "Margin", perm: "sales.view" },
      { href: "/dashboard/gaps", label: "Gaps", perm: "sales.view" },
      { href: "/dashboard/salesmen", label: "By salesman", perm: "sales.view" },
      { href: "/dashboard/compare", label: "Compare", perm: "sales.view" },
    ],
  },
  customers: {
    label: "Customers",
    tabs: [
      { href: "/dashboard/accounts", label: "Customers", perm: "sales.view" },
      { href: "/dashboard/lapsed", label: "Gone quiet", perm: "sales.view" },
      { href: "/dashboard/credit", label: "Credit", perm: "sales.view" },
      { href: "/dashboard/expected", label: "Expected", perm: "sales.view" },
      { href: "/dashboard/returns", label: "Returns", perm: "sales.view" },
      { href: "/dashboard/prices", label: "Prices", perm: "sales.view" },
    ],
  },
  stock: {
    label: "Stock",
    tabs: [
      { href: "/dashboard/stock", label: "Where it is", perm: "stock.view" },
      { href: "/dashboard/transfers", label: "Transfers", perm: "stock.view" },
      { href: "/dashboard/msl", label: "Minimum shelf", perm: "stock.view" },
      { href: "/dashboard/stock-value", label: "Stock value", perm: "stock.view" },
      { href: "/dashboard/ageing", label: "Ageing", perm: "stock.view" },
      { href: "/dashboard/fill-rate", label: "Fill rate", perm: "stock.view" },
    ],
  },
  ordering: {
    label: "Ordering",
    tabs: [
      { href: "/dashboard/reorder", label: "Reorder", perm: "replenishment.view" },
      { href: "/dashboard/replenishment", label: "Replenishment", perm: "replenishment.view" },
      { href: "/dashboard/budgets", label: "Budgets", anyPerm: ["sales.view", "budgets.edit"] },
    ],
  },
  shipments: {
    label: "Shipments",
    tabs: [
      { href: "/dashboard/shipments", label: "Shipments", perm: "shipments.view" },
      { href: "/dashboard/pipeline", label: "Pipeline", anyPerm: ["stock.view", "replenishment.view", "shipments.view"] },
    ],
  },
  parts: {
    label: "Parts",
    tabs: [
      { href: "/dashboard/parts", label: "Parts", perm: "stock.view" },
      { href: "/dashboard/fitment", label: "Fitment", perm: "stock.view" },
      { href: "/dashboard/skus", label: "SKU lists", perm: "stock.view" },
    ],
  },
  people: {
    label: "People",
    tabs: [
      { href: "/dashboard/hr", label: "Overview", perm: "hr.view" },
      { href: "/dashboard/people/requests", label: "Requests", perm: "hr.view" },
      { href: "/dashboard/people/attendance", label: "Check-ins", perm: "hr.view" },
      { href: "/dashboard/people/networks", label: "Store networks", anyPerm: ["hr.manage", "settings.manage"] },
    ],
  },
  data: {
    label: "Data",
    tabs: [
      /* export alone is not enough: HR holds it to download its own lists,
         and has no business in the sales feeds. Everybody who loads or
         exports business data also holds dashboard.view. */
      { href: "/dashboard/data", label: "Data Centre", perm: "dashboard.view", anyPerm: ["data.upload", "data.manage", "export"] },
      { href: "/dashboard/quality", label: "Data quality", perm: "dashboard.view" },
    ],
  },
};

export const NAV: NavSection[] = [
  {
    key: "home", label: "Home", defaultOpen: true,
    items: [
      /* The board, Priority lists and The group are linked from Today
         rather than listed: they are views of the same morning. */
      { href: "/dashboard", label: "Today", icon: "LayoutDashboard", perm: "dashboard.view",
        also: ["/dashboard/group", "/dashboard/priority", "/dashboard/insights"] },
      { href: "/dashboard/tasks", label: "Tasks", icon: "CircleCheckBig", anyPerm: ["tasks.work", "tasks.assign", "tasks.viewall"] },
      { href: "/dashboard/mail", label: "Mail", icon: "Mail", perm: "mail.use" },
      { href: "/dashboard/training", label: "Training", icon: "GraduationCap" },
    ],
  },
  {
    key: "sales", label: "Sales", defaultOpen: true,
    items: [
      { href: "/dashboard/sales", label: "Sales", icon: "ChartColumn", tabs: "sales", also: ["/dashboard/companies"] },
      { href: "/dashboard/accounts", label: "Customers", icon: "Users", tabs: "customers", also: ["/dashboard/customers"] },
      { href: "/dashboard/lost-sales", label: "Lost sales", icon: "TrendingDown", anyPerm: ["sales.view", "lostsale.capture"],
        also: ["/dashboard/opportunities"] },
    ],
  },
  {
    key: "stock", label: "Stock", defaultOpen: true,
    items: [
      { href: "/dashboard/stock", label: "Stock", icon: "Boxes", tabs: "stock",
        also: ["/dashboard/supply-chain", "/dashboard/map"] },
      { href: "/dashboard/reorder", label: "Ordering", icon: "ClipboardList", tabs: "ordering" },
      { href: "/dashboard/shipments", label: "Shipments", icon: "Ship", tabs: "shipments" },
      { href: "/dashboard/parts", label: "Parts", icon: "Cog", tabs: "parts" },
      { href: "/dashboard/suppliers", label: "Suppliers", icon: "Factory", anyPerm: ["shipments.view", "shipments.edit", "settings.manage"] },
    ],
  },
  {
    key: "people", label: "People", defaultOpen: true,
    items: [
      { href: "/dashboard/hr", label: "People", icon: "Users", tabs: "people" },
      { href: "/dashboard/kpis", label: "Reward scheme", icon: "Trophy", perm: "hr.view" },
      { href: "/dashboard/me", label: "My workplace", icon: "BadgeCheck", perm: "self.service", self: true },
    ],
  },
  {
    key: "admin", label: "Admin", defaultOpen: false,
    items: [
      { href: "/dashboard/data", label: "Data", icon: "Database", tabs: "data" },
      { href: "/dashboard/team", label: "Team & access", icon: "UserCog", perm: "users.manage" },
      { href: "/dashboard/settings", label: "Settings", icon: "Settings", perm: "settings.manage" },
      { href: "/dashboard/locations", label: "Locations", icon: "MapPin", perm: "settings.manage" },
      { href: "/dashboard/admin", label: "System status", icon: "Activity", perm: "audit.view" },
      { href: "/dashboard/account", label: "Your account", icon: "CircleUser" },
      { href: "/dashboard/agent", label: "AI agent access", icon: "KeyRound", perm: "agent.connect" },
      { href: "/dashboard/security", label: "Security and audit", icon: "Lock", anyPerm: ["audit.view", "users.manage"] },
    ],
  },
];

/** Who is reading. `employeeLinked` decides whether "My workplace" is any use to them. */
export interface NavReader {
  permissions: readonly string[];
  employeeLinked?: boolean;
  isDev?: boolean;
  /** Features switched off in /admin → Features: their pages are left out. */
  off?: readonly string[];
}

export function allowed(link: NavLink, perms: ReadonlySet<string>): boolean {
  if (link.perm && !perms.has(link.perm)) return false;
  if (link.anyPerm && !link.anyPerm.some((p) => perms.has(p))) return false;
  return true;
}

/** The tabs of a group this reader may open, in order. */
export function visibleTabs(group: string, permissions: readonly string[], off?: readonly string[]): NavLink[] {
  const set = new Set(permissions);
  return (TAB_GROUPS[group]?.tabs ?? []).filter((t) => allowed(t, set) && !pageOff(t.href, off));
}

/** A person's own workplace is worth a menu entry when they are linked to an
 *  employee record, or when it is all the product holds for them — then the
 *  page itself explains that HR has not linked them yet. */
export function showsOwnWorkplace(reader: NavReader): boolean {
  const set = new Set(reader.permissions);
  if (!set.has("self.service")) return false;
  return Boolean(reader.employeeLinked) || (!set.has("dashboard.view") && !set.has("hr.view"));
}

export function visibleNav(reader: NavReader): NavSection[] {
  const set = new Set(reader.permissions);
  const ownWorkplace = showsOwnWorkplace(reader);
  const resolve = (item: NavItem): NavItem | null => {
    if (item.devOnly && !reader.isDev) return null;
    if (item.self && !ownWorkplace) return null;
    if (!allowed(item, set)) return null;
    if (!item.tabs) return pageOff(item.href, reader.off) ? null : item;
    /* A group entry opens on the first of its pages the reader may open,
       and is hidden when they may open none. */
    const tabs = visibleTabs(item.tabs, reader.permissions, reader.off);
    return tabs.length ? { ...item, href: tabs[0].href } : null;
  };
  return NAV
    .map((s) => ({ ...s, items: s.items.map(resolve).filter((i): i is NavItem => i !== null) }))
    .filter((s) => s.items.length > 0);
}

/** Every address an entry stands for: its own, its tabs', and its `also`. */
export function routesOf(item: NavItem): string[] {
  const tabs = item.tabs ? (TAB_GROUPS[item.tabs]?.tabs ?? []).map((t) => t.href) : [];
  return [item.href, ...tabs, ...(item.also ?? [])];
}

function under(pathname: string, route: string): boolean {
  return pathname === route || (route !== "/dashboard" && pathname.startsWith(`${route}/`));
}

/**
 * Which menu entry is "where you are". The longest matching address wins,
 * so a detail page (/dashboard/parts/41-110) marks Parts, and a tab
 * (/dashboard/people/requests) marks People rather than nothing.
 */
export function activeHref(pathname: string, sections: NavSection[]): string | null {
  let best: { href: string; len: number } | null = null;
  for (const s of sections) {
    for (const item of s.items) {
      for (const r of routesOf(item)) {
        if (under(pathname, r) && (!best || r.length > best.len)) best = { href: item.href, len: r.length };
      }
    }
  }
  return best?.href ?? null;
}

/**
 * The tabs to draw across the top of this page, or null. Only on the tab
 * pages themselves: a detail page (one part, one customer) is not one of
 * the group's views, and a row of tabs with none marked would say it was.
 */
export function sectionTabsFor(pathname: string, permissions: readonly string[], off?: readonly string[]):
  { label: string; tabs: NavLink[]; active: string } | null {
  for (const [key, g] of Object.entries(TAB_GROUPS)) {
    if (!g.tabs.some((t) => t.href === pathname)) continue;
    const tabs = visibleTabs(key, permissions, off);
    /* One tab is not a choice. */
    if (tabs.length < 2 || !tabs.some((t) => t.href === pathname)) return null;
    return { label: g.label, tabs, active: pathname };
  }
  return null;
}

/* ------------------------------------------------------------ the phone */

export interface PhoneLink extends NavLink { icon: string; self?: boolean }

/**
 * §4 phone bottom bar. One bar per kind of day, chosen by the first
 * permission in `when` the reader holds: somebody who runs the business,
 * somebody who runs the people, somebody who runs their own day. The bar
 * holds at most four buttons and More; the staff bar has no More, because
 * everything they have is already on it.
 */
const PHONE_BARS: Array<{ when: Permission; more: boolean; items: PhoneLink[] }> = [
  {
    when: "dashboard.view", more: true,
    items: [
      { href: "/dashboard", label: "Today", icon: "LayoutDashboard", perm: "dashboard.view" },
      { href: "/dashboard/sales", label: "Sales", icon: "ChartColumn", perm: "sales.view" },
      { href: "/dashboard/stock", label: "Stock", icon: "Boxes", perm: "stock.view" },
      { href: "/dashboard/accounts", label: "Customers", icon: "Users", perm: "sales.view" },
      { href: "/dashboard/me", label: "Me", icon: "BadgeCheck", perm: "self.service", self: true },
      { href: "/dashboard/tasks", label: "Tasks", icon: "CircleCheckBig", anyPerm: ["tasks.work", "tasks.assign", "tasks.viewall"] },
    ],
  },
  {
    when: "hr.view", more: true,
    items: [
      { href: "/dashboard/hr", label: "People", icon: "Users", perm: "hr.view" },
      { href: "/dashboard/people/requests", label: "Requests", icon: "Inbox", perm: "hr.view" },
      { href: "/dashboard/people/attendance", label: "Check-ins", icon: "Clock", perm: "hr.view" },
      { href: "/dashboard/me", label: "Me", icon: "BadgeCheck", perm: "self.service", self: true },
    ],
  },
  {
    when: "self.service", more: false,
    items: [
      { href: "/dashboard/me", label: "My day", icon: "BadgeCheck", perm: "self.service" },
      { href: "/dashboard/tasks", label: "Tasks", icon: "CircleCheckBig", anyPerm: ["tasks.work", "tasks.assign", "tasks.viewall"] },
      { href: "/dashboard/mail", label: "Mail", icon: "Mail", perm: "mail.use" },
      { href: "/dashboard/training", label: "Training", icon: "GraduationCap" },
      { href: "/dashboard/account", label: "Account", icon: "CircleUser" },
    ],
  },
];

export function phoneBar(reader: NavReader): { items: PhoneLink[]; more: boolean } {
  const set = new Set(reader.permissions);
  const bar = PHONE_BARS.find((b) => set.has(b.when));
  if (!bar) return { items: [], more: true };
  const ownWorkplace = Boolean(reader.employeeLinked);
  const items = bar.items
    .filter((i) => allowed(i, set) && (!i.self || ownWorkplace) && !pageOff(i.href, reader.off))
    .slice(0, bar.more ? 4 : 5);
  return { items, more: bar.more };
}

export function navTitle(pathname: string): string {
  for (const s of NAV) for (const i of s.items) if (i.href === pathname) return i.label;
  for (const g of Object.values(TAB_GROUPS)) for (const t of g.tabs) if (t.href === pathname) return t.label;
  const seg = pathname.split("/").filter(Boolean).pop() ?? "";
  return seg.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Who may open the glossary — and so who is shown a link to it. */
export const HELP_PERMS: Permission[] = ["dashboard.view", "hr.view", "self.service"];
