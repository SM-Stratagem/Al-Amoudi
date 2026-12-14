/**
 * §4 — the menu, permission-driven. Items a role cannot use are HIDDEN,
 * never disabled. Six sections, Admin collapsed by default.
 */
import type { Permission } from "./sx/constants";

export interface NavItem {
  href: string;
  label: string;
  icon: string;          // lucide-react icon name
  perm?: Permission;
  anyPerm?: Permission[];
  short?: string;        // phone bottom bar
  devOnly?: boolean;
}

export interface NavSection {
  key: string;
  label: string;
  defaultOpen: boolean;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  {
    key: "overview", label: "Overview", defaultOpen: true,
    items: [
      { href: "/dashboard", label: "Today", icon: "LayoutDashboard", perm: "dashboard.view", short: "Today" },
      { href: "/dashboard/group", label: "The group", icon: "Building2", perm: "dashboard.view", short: "Group" },
      { href: "/dashboard/priority", label: "Priority lists", icon: "ListChecks", perm: "dashboard.view" },
      { href: "/dashboard/tasks", label: "Tasks", icon: "CircleCheckBig", anyPerm: ["tasks.work", "tasks.assign", "tasks.viewall"], short: "Tasks" },
      { href: "/dashboard/help", label: "What the words mean", icon: "BookOpen", perm: "dashboard.view" },
    ],
  },
  {
    key: "stock", label: "Stock", defaultOpen: true,
    items: [
      { href: "/dashboard/stock", label: "Where is my stock", icon: "Boxes", perm: "stock.view", short: "Stock" },
      { href: "/dashboard/fitment", label: "Vehicle fitment", icon: "Car", perm: "stock.view" },
      { href: "/dashboard/parts", label: "Parts", icon: "Cog", perm: "stock.view" },
      { href: "/dashboard/skus", label: "SKU lists", icon: "ListChecks", perm: "stock.view", short: "SKUs" },
      { href: "/dashboard/fill-rate", label: "Fill rate", icon: "Gauge", perm: "stock.view" },
      { href: "/dashboard/msl", label: "Minimum shelf stock", icon: "Ruler", perm: "stock.view" },
      { href: "/dashboard/ageing", label: "Cover, ageing and E&O", icon: "Hourglass", perm: "stock.view" },
      { href: "/dashboard/transfers", label: "Transfers & stock locator", icon: "ArrowLeftRight", perm: "stock.view" },
      { href: "/dashboard/shipments", label: "Shipments", icon: "Ship", perm: "shipments.view" },
      { href: "/dashboard/pipeline", label: "Supply pipeline", icon: "Workflow", anyPerm: ["stock.view", "replenishment.view", "shipments.view"] },
      { href: "/dashboard/suppliers", label: "Suppliers", icon: "Factory", anyPerm: ["shipments.view", "shipments.edit", "settings.manage"] },
      { href: "/dashboard/reorder", label: "Reorder sheet", icon: "ClipboardList", perm: "replenishment.view" },
      { href: "/dashboard/replenishment", label: "Replenishment", icon: "RefreshCcw", perm: "replenishment.view" },
    ],
  },
  {
    key: "customers", label: "Customers", defaultOpen: true,
    items: [
      { href: "/dashboard/accounts", label: "Accounts", icon: "Users", perm: "sales.view", short: "Accounts" },
      { href: "/dashboard/customers", label: "Customers", icon: "Building2", perm: "sales.view" },
      { href: "/dashboard/credit", label: "The credit book", icon: "Wallet", perm: "sales.view", short: "Credit" },
      { href: "/dashboard/expected", label: "Expected reorders", icon: "CalendarClock", perm: "sales.view" },
      { href: "/dashboard/compare", label: "Compare", icon: "GitCompare", perm: "sales.view" },
      { href: "/dashboard/prices", label: "Prices", icon: "Tags", perm: "sales.view" },
      { href: "/dashboard/budgets", label: "Budgets", icon: "Target", anyPerm: ["sales.view", "budgets.edit"] },
    ],
  },
  {
    key: "insights", label: "Insights", defaultOpen: true,
    items: [
      { href: "/dashboard/insights", label: "The board", icon: "Sparkles", perm: "dashboard.view", short: "Board" },
      { href: "/dashboard/lost-sales", label: "Lost sales", icon: "TrendingDown", anyPerm: ["sales.view", "lostsale.capture"] },
      { href: "/dashboard/opportunities", label: "Opportunities", icon: "Lightbulb", perm: "sales.view" },
      { href: "/dashboard/salesmen", label: "Daily sales by salesman", icon: "UserRound", perm: "sales.view", short: "Sales" },
      { href: "/dashboard/returns", label: "Returns & cores", icon: "Undo2", perm: "sales.view" },
      { href: "/dashboard/supply-chain", label: "Supply chain", icon: "Network", perm: "stock.view" },
      { href: "/dashboard/map", label: "Network map", icon: "Globe", perm: "stock.view" },
      { href: "/dashboard/trends", label: "Trends", icon: "ChartLine", perm: "sales.view" },
      { href: "/dashboard/sales", label: "Sales summary", icon: "ChartColumn", perm: "sales.view" },
    ],
  },
  {
    key: "data", label: "Data", defaultOpen: true,
    items: [
      { href: "/dashboard/data", label: "Data Centre", icon: "Database", anyPerm: ["data.upload", "data.manage", "export"] },
      { href: "/dashboard/quality", label: "Data quality", icon: "ShieldCheck", perm: "dashboard.view" },
    ],
  },
  {
    key: "people", label: "People", defaultOpen: true,
    items: [
      { href: "/dashboard/me", label: "My workplace", icon: "BadgeCheck", perm: "self.service", short: "Me" },
      { href: "/dashboard/hr", label: "People", icon: "Users", perm: "hr.view" },
      { href: "/dashboard/people/requests", label: "Leave and paper requests", icon: "Inbox", perm: "hr.view" },
      { href: "/dashboard/people/attendance", label: "Check-ins", icon: "Clock", perm: "hr.view" },
      { href: "/dashboard/people/networks", label: "Store networks", icon: "Wifi", anyPerm: ["hr.manage", "settings.manage"] },
      { href: "/dashboard/kpis", label: "The reward scheme", icon: "Trophy", perm: "hr.view", short: "Scheme" },
    ],
  },
  {
    key: "admin", label: "Admin", defaultOpen: false,
    items: [
      { href: "/dashboard/team", label: "Team & access", icon: "UserCog", perm: "users.manage" },
      { href: "/dashboard/locations", label: "Locations", icon: "MapPin", perm: "settings.manage" },
      { href: "/dashboard/settings", label: "Settings", icon: "Settings", perm: "settings.manage" },
      { href: "/dashboard/admin", label: "System status", icon: "Activity", perm: "audit.view" },
      { href: "/dashboard/agent", label: "AI agent access", icon: "KeyRound", perm: "agent.connect" },
      { href: "/dashboard/security", label: "Security and audit", icon: "Lock", anyPerm: ["audit.view", "users.manage"] },
      { href: "/dashboard/account", label: "Your account", icon: "CircleUser" },
      { href: "/dashboard/_ui-kit", label: "UI kit", icon: "Palette", devOnly: true },
    ],
  },
];

export function visibleNav(permissions: string[], isDev = false): NavSection[] {
  const set = new Set(permissions);
  const allowed = (item: NavItem) => {
    if (item.devOnly && !isDev) return false;
    if (item.perm && !set.has(item.perm)) return false;
    if (item.anyPerm && !item.anyPerm.some((p) => set.has(p))) return false;
    return true;
  };
  return NAV
    .map((s) => ({ ...s, items: s.items.filter(allowed) }))
    .filter((s) => s.items.length > 0);
}

/** §4 phone bottom bar: Today · Tasks · Stock · Customers, plus More. */
export const PHONE_NAV: NavItem[] = [
  { href: "/dashboard", label: "Today", icon: "LayoutDashboard", perm: "dashboard.view" },
  { href: "/dashboard/me", label: "Me", icon: "BadgeCheck", perm: "self.service" },
  { href: "/dashboard/tasks", label: "Tasks", icon: "CircleCheckBig", anyPerm: ["tasks.work", "tasks.assign", "tasks.viewall"] },
  { href: "/dashboard/stock", label: "Stock", icon: "Boxes", perm: "stock.view" },
  { href: "/dashboard/accounts", label: "Customers", icon: "Users", perm: "sales.view" },
];

export function navTitle(pathname: string): string {
  for (const s of NAV) for (const i of s.items) if (i.href === pathname) return i.label;
  const seg = pathname.split("/").filter(Boolean).pop() ?? "";
  return seg.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
