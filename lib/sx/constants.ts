/**
 * Shared vocabulary: statuses, tones, chart palette, permissions.
 * Status is always word + icon + colour (hard rule 6), so the word lives here
 * next to the tone and nothing re-invents it per page.
 */

export type Tone = "good" | "warn" | "bad" | "info" | "neutral";

export interface StatusDef { label: string; tone: Tone; help?: string }

/* ------------------------------------------------------------ status maps */

export const STATUS: Record<string, Record<string, StatusDef>> = {
  employee: {
    active: { label: "Active", tone: "good" },
    on_leave: { label: "On leave", tone: "info" },
    left: { label: "Left", tone: "neutral" },
  },
  leave: {
    requested: { label: "Waiting", tone: "warn" },
    approved: { label: "Approved", tone: "good" },
    refused: { label: "Refused", tone: "bad" },
    cancelled: { label: "Cancelled", tone: "neutral" },
  },
  stock: {
    out:       { label: "Out of stock", tone: "bad",  help: "Nothing on the shelf." },
    critical:  { label: "Critical",     tone: "bad",  help: "Under 2 weeks of stock left." },
    low:       { label: "Running low",  tone: "warn", help: "Under 4 weeks of stock left." },
    ok:        { label: "In stock",     tone: "good" },
    over:      { label: "Overstocked",  tone: "info", help: "More than 26 weeks of stock." },
    unknown:   { label: "Not known",    tone: "neutral", help: "This location's balance is not tracked." },
    negative:  { label: "Negative",     tone: "bad",  help: "The balance is below zero — a counting error." },
  },
  supersession: {
    current:    { label: "Current",     tone: "good" },
    superseded: { label: "Superseded",  tone: "info", help: "Replaced by a newer part. Stock is still sellable." },
    obsolete:   { label: "Obsolete",    tone: "warn", help: "The supplier has stopped it. Sell down only." },
    nla:        { label: "No longer available", tone: "bad", help: "Nobody supplies it. Stock is finite." },
    upcoming:   { label: "Upcoming",    tone: "info", help: "Not launched yet." },
  },
  shipment: {
    draft:       { label: "Draft",          tone: "neutral" },
    approved:    { label: "Approved",       tone: "info" },
    ordered:     { label: "Ordered",        tone: "info" },
    production:  { label: "In production",  tone: "info" },
    transit:     { label: "In transit",     tone: "info" },
    customs:     { label: "At customs",     tone: "warn" },
    arriving:    { label: "Arriving",       tone: "good" },
    received:    { label: "Received",       tone: "good" },
    cancelled:   { label: "Cancelled",      tone: "neutral" },
  },
  task: {
    todo:        { label: "To do",        tone: "neutral" },
    in_progress: { label: "In progress",  tone: "info" },
    done:        { label: "Done",         tone: "good" },
    cancelled:   { label: "Cancelled",    tone: "neutral" },
  },
  priority: {
    urgent: { label: "Urgent", tone: "bad" },
    high:   { label: "High",   tone: "warn" },
    normal: { label: "Normal", tone: "info" },
    low:    { label: "Low",    tone: "neutral" },
  },
  severity: {
    critical: { label: "Critical", tone: "bad" },
    high:     { label: "High",     tone: "warn" },
    medium:   { label: "Medium",   tone: "info" },
    low:      { label: "Low",      tone: "neutral" },
  },
  customer: {
    active:    { label: "Active",        tone: "good" },
    at_risk:   { label: "Needs attention", tone: "warn", help: "Ordering less than they used to." },
    dormant:   { label: "Dormant",       tone: "bad",  help: "No order for three months or more." },
    over_credit: { label: "Over credit limit", tone: "bad" },
    new:       { label: "New",           tone: "info" },
    closed:    { label: "Closed",        tone: "neutral" },
  },
  feed: {
    received:  { label: "Received",      tone: "good" },
    bulk:      { label: "Bulk load",     tone: "good" },
    late:      { label: "Late",          tone: "warn" },
    missing:   { label: "Missing",       tone: "bad" },
    not_due:   { label: "Not due",       tone: "neutral" },
    not_started: { label: "Not started", tone: "neutral" },
    quiet:     { label: "No activity",   tone: "neutral" },
  },
  claim: {
    open:      { label: "Open",        tone: "warn" },
    submitted: { label: "Submitted",   tone: "info" },
    approved:  { label: "Approved",    tone: "good" },
    rejected:  { label: "Rejected",    tone: "bad" },
    credited:  { label: "Credited",    tone: "good" },
  },
  transfer: {
    requested: { label: "Requested",  tone: "neutral" },
    agreed:    { label: "Agreed",     tone: "info" },
    picked:    { label: "Picked",     tone: "info" },
    sent:      { label: "On its way", tone: "info" },
    received:  { label: "Received",   tone: "good" },
    refused:   { label: "Refused",    tone: "bad" },
  },
  movement: {
    normal:  { label: "Selling normally", tone: "good" },
    slow:    { label: "Slow-moving",      tone: "warn" },
    excess:  { label: "Excess",           tone: "warn" },
    dead:    { label: "Not selling",      tone: "bad" },
    unknown: { label: "Can't tell",       tone: "neutral", help: "No demand on record, so we cannot judge it." },
  },
  fresh: {
    fresh:  { label: "Up to date",  tone: "good" },
    ageing: { label: "Getting old", tone: "warn" },
    stale:  { label: "Out of date", tone: "bad" },
    none:   { label: "No data yet", tone: "neutral" },
  },
  connector: {
    connected:    { label: "Connected",      tone: "good" },
    disconnected: { label: "Not connected",  tone: "neutral" },
    error:        { label: "Last run failed", tone: "bad" },
    unconfigured: { label: "Not set up yet", tone: "neutral" },
  },
  job: {
    ok:          { label: "Ran fine",    tone: "good" },
    failed:      { label: "Failed",      tone: "bad" },
    running:     { label: "Running",     tone: "info" },
    not_started: { label: "Not started", tone: "neutral" },
  },
  /* The reward scheme's discipline gate. It is a pass or a fail, never a
     number: stored as 1 and 0 something would one day average it, and the
     average of a gate means nothing. A status is word + icon + colour, which
     is exactly what a gate is, so it lives here and not in KPI_DEFS. */
  gate: {
    pass: { label: "Pass", tone: "good", help: "The month's discipline gate was passed." },
    fail: { label: "Fail", tone: "bad",  help: "The month's discipline gate was failed. A fail is a fail — it does not average away against the months either side of it." },
  },
  /* What the business decided about a month, which is NOT worked out from the
     columns beside it: a month can be better on target, on the gate and on
     margin than another and still be the one marked for review. The rule lives
     outside this system until somebody writes it down, so we store the
     decision and say whose it was. */
  reward_month: {
    eligible: { label: "Eligible", tone: "good", help: "The business marked this month eligible. The rule behind that decision is not written down anywhere in the system." },
    review:   { label: "Review",   tone: "warn", help: "The business marked this month for review. The rule behind that decision is not written down anywhere in the system." },
  },
};

export function statusDef(kind: string, status: string | null | undefined): StatusDef {
  if (!status) return { label: "Not known", tone: "neutral" };
  return STATUS[kind]?.[status] ?? { label: titleise(status), tone: "neutral" };
}

export function titleise(s: string): string {
  return s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/* ------------------------------------------------------------- lost sales */

export const LOST_SALE_REASONS: Record<string, string> = {
  no_stock: "We stock it, the shelf was empty",
  not_stocked: "We do not range this part",
  no_fitment_match: "We could not find a part that fits",
  price: "The customer said the price was too high",
  lead_time: "The wait was too long",
};

export const RETURN_KINDS: Record<string, string> = {
  wrong_part: "Wrong or unwanted part",
  core: "Core return",
};

/* -------------------------------------------------------- movement class  */

export const MOVEMENT_CLASSES: Record<string, { label: string; help: string; service: number }> = {
  A: { label: "A — fast", help: "12 or more separate demands a year and in the busiest half.", service: 0.98 },
  B: { label: "B — steady", help: "6 or more separate demands a year.", service: 0.95 },
  C: { label: "C — slow", help: "2 or more separate demands a year.", service: 0.90 },
  D: { label: "D — rare", help: "One demand a year.", service: 0.85 },
  N: { label: "N — none", help: "No demand on record. A candidate for excess and obsolete.", service: 0.80 },
};

/* ------------------------------------------------------------ part groups */

export const PART_GROUPS = [
  "Filters", "Brakes", "Suspension & Steering", "Engine & Timing",
  "Transmission & Clutch", "Cooling & Heating", "Electrical & Sensors", "Batteries",
  "Ignition & Glow", "Fuel System", "Exhaust & Emissions", "Body & Trim",
  "Glass & Mirrors", "Lighting", "Wipers & Washers", "Lubricants & Fluids",
  "Tyres & Wheels", "Consumables & Workshop",
] as const;

export type PartGroup = (typeof PART_GROUPS)[number];

/* ------------------------------------------------------------- shipping   */

export const SHIP_MODES: Record<string, { label: string; help: string }> = {
  sea: { label: "Sea", help: "The usual, cheapest way. About 20 days to the distribution centre." },
  air: { label: "Air", help: "Faster and dearer. About 5 days to the distribution centre." },
  road: { label: "Road", help: "Between our own locations. One to four days." },
  vor: { label: "VOR / emergency", help: "Vehicle off road — the fastest we can manage, at a premium." },
};

/* --------------------------------------------------------------- charts   */

/**
 * §3.4 — a fixed 8-slot earth-tone palette, validated for colour-blind
 * readers. An entity keeps the same slot in every chart on every page, so
 * slot order must never be shuffled.
 */
export const CHART_SLOTS = 8;

export const CHART_COLORS = [
  "var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)",
  "var(--chart-5)", "var(--chart-6)", "var(--chart-7)", "var(--chart-8)",
] as const;

export const CHART_LABELS = [
  "green", "gold", "slate blue", "teal", "terracotta", "rose", "lavender", "plum",
] as const;

export const DASHES = ["", "6 3", "2 3", "8 3 2 3", "1 3", "10 4", "4 2 1 2", "3 3"] as const;
export const MARKERS = ["circle", "square", "triangle", "diamond", "cross", "star", "wye", "circle"] as const;

export function seriesColor(i: number): string { return CHART_COLORS[i % CHART_SLOTS]; }
export function seriesDash(i: number): string { return DASHES[i % DASHES.length]; }
export function seriesLabel(i: number): string { return CHART_LABELS[i % CHART_LABELS.length]; }

export const AXIS_PROPS = {
  tick: { fontSize: 11 },
  tickLine: false,
  axisLine: false,
  stroke: "var(--muted)",
} as const;

export const GRID_PROPS = {
  stroke: "var(--line)",
  strokeDasharray: "3 3",
  vertical: false,
} as const;

export const CHART_MARGIN = { top: 8, right: 12, bottom: 4, left: 4 } as const;

/* ---------------------------------------------------------- permissions   */

export const PERMISSIONS = [
  "dashboard.view", "stock.view", "replenishment.view", "replenishment.approve",
  "shipments.view", "shipments.edit", "sales.view", "cost.view", "export",
  "budgets.edit", "crm.edit", "lostsale.capture", "data.upload", "data.manage",
  "tasks.work", "tasks.assign", "tasks.viewall", "users.manage", "settings.manage",
  "audit.view", "ai.use",
  "hr.view", "hr.manage", "self.service", "people.networks", "mail.use",
  "agent.connect", "platform.admin",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/* Held by a machine, never by a role. The Wisdom reader's ingest key carries
   ingest.push and nothing else (server/session.ts), so it is kept out of
   PERMISSIONS: every built-in role is a filter over that list, and a person
   has no reason to push ERP batches by hand. */
export const MACHINE_PERMISSIONS = ["ingest.push"] as const;

export const PERMISSION_LABELS: Record<string, string> = {
  "dashboard.view": "Today and overview",
  "stock.view": "See stock levels",
  "replenishment.view": "See reorder suggestions",
  "replenishment.approve": "Approve orders",
  "shipments.view": "See shipments",
  "shipments.edit": "Add and update shipments, transfers",
  "sales.view": "See sales and customer figures",
  "cost.view": "See costs, margins, stock value, E&O provision",
  "export": "Download figures as files",
  "budgets.edit": "Set and change budgets",
  "crm.edit": "Keep customer accounts",
  "lostsale.capture": "Log a lost sale at the counter",
  "data.upload": "Upload sales and stock files",
  "data.manage": "Match items, fix and undo imports",
  "tasks.work": "Work on their own tasks",
  "tasks.assign": "Create and assign tasks",
  "tasks.viewall": "See everyone's tasks",
  "users.manage": "Manage people and roles",
  "settings.manage": "Change company settings and locations",
  "audit.view": "See the activity log",
  "hr.view": "See headcount, attendance and leave",
  "hr.manage": "Approve leave and papers, keep records, set check-in rules",
  "self.service": "My workplace: check in and out, book leave, ask for papers",
  "people.networks": "Register a shop's Wi-Fi and position for check-in (a store manager, on site)",
  "ai.use": "Use the AI analyst",
  "mail.use": "Read and send email from their own mailbox",
  "agent.connect": "Create API keys and connect an outside AI agent",
  "platform.admin": "The developer console at /admin",
  "ingest.push": "Send Wisdom batches (the on-premises reader's key only)",
};

export const SENSITIVE_PERMISSIONS = new Set([
  "cost.view", "users.manage", "settings.manage", "agent.connect", "platform.admin",
]);

/** The fields the server strips for anyone without cost.view. */
export const COST_FIELDS = [
  "cost", "unitCost", "margin", "marginPct", "netMargin", "stockValue",
  "provision", "provisionValue", "costValue", "landedCost", "valueAtCost",
  "totalCost", "orderCost", "freightCost", "costOfSales", "purchaseCost",
] as const;

/* ESSAY Group's eight people, in five roles. Access is by permission
   everywhere — nothing in this product branches on a role key — so these are
   bundles of permissions with a name, and Settings → Team changes them
   without touching code. */
export const ROLES = [
  { key: "owner", label: "Owner" },
  { key: "super_owner", label: "Super owner" },
  { key: "ops", label: "Operations" },
  { key: "accounts", label: "Accounts" },
  { key: "hr", label: "HR" },
  /* Somebody who works in a shop and signs in for themselves only: their own
     check-in, their own leave, their own papers, their own tasks. Sees no
     stock, no sales, no other person. */
  { key: "employee", label: "Employee" },
  /* Whoever builds and looks after the platform. Not a job in the shop:
     it is the one account that can see the error log, the keys and the
     settings of every company at once, and it is the only role /admin
     opens for. Kept last so it never reads as a rung above the owner in
     the business — it is beside it, not above it. */
  { key: "developer", label: "Developer" },
] as const;

export const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  /* The proprietor. Everything about the business, including who else gets
     in and the keys an outside agent connects with — but not the developer
     console, which is about the software rather than the trade. */
  owner: PERMISSIONS.filter((p) => p !== "platform.admin"),

  /* The person who builds and runs the platform. Everything the owner has,
     plus the console: the error log, the settings of every company, the
     keys. One account, and every write it makes is in the audit log under
     its own name. */
  developer: [...PERMISSIONS],

  /* Sees every figure the owner sees, across every company — but does not
     hand out access or change how the group is configured. That is the only
     difference, and it is the one that matters in an audit. */
  super_owner: PERMISSIONS.filter(
    (p) => p !== "users.manage" && p !== "settings.manage" && p !== "platform.admin" && p !== "agent.connect"),

  /* Runs the stock: orders, transfers, shipments, the counter. Holds
     cost.view because you cannot order to a budget without it. */
  ops: ["dashboard.view", "stock.view", "replenishment.view", "replenishment.approve",
        "shipments.view", "shipments.edit", "sales.view", "cost.view", "export",
        "crm.edit", "lostsale.capture", "data.upload", "data.manage",
        "tasks.work", "tasks.assign", "tasks.viewall", "ai.use", "self.service", "mail.use"],

  /* The money: cost, margin, stock value, provision, budgets, and the audit
     log. No approving of orders — that is operations' job, and keeping the
     two apart is the point. */
  accounts: ["dashboard.view", "stock.view", "replenishment.view", "shipments.view",
             "sales.view", "cost.view", "export", "budgets.edit",
             "tasks.work", "tasks.assign", "audit.view", "self.service", "mail.use"],

  /* People only. No stock, no sales, no costs — an HR administrator has no
     business in the margin, and the product should not offer it. That is
     also why there is no dashboard.view here: it opens Today, The group and
     The board, which are sales. HR's home is People. */
  hr: ["hr.view", "hr.manage", "tasks.work", "tasks.assign", "export", "self.service", "people.networks", "mail.use"],

  /* Their own day and nothing else. Every route behind self.service answers
     only for the employee record linked to the person signed in. */
  employee: ["self.service", "tasks.work", "mail.use"],
};

/* Permissions a release took AWAY from a built-in role. Syncing the roles
   only ever adds (an administrator's choices in Team & access are theirs),
   so a removal has to be named to reach a database that already exists. Each
   is taken away once per database and remembered, so an administrator who
   gives it back on purpose keeps it. */
export const ROLE_REVOKED: Record<string, Permission[]> = {
  /* HR saw the group's sales through Today, The group and The board. */
  hr: ["dashboard.view"],
};

/* ------------------------------------------------------------------ KPIs  */

/**
 * A measure somebody can be held to.
 *
 * `better` has three values, not two. "neither" is for a figure that is read
 * rather than driven: cost of sales and purchases are not costs to push to
 * zero — a shop that buys nothing has stopped trading — so calling them
 * "lower is better" would paint a dying branch green. Anything with
 * better "neither" carries `help` saying so, and nothing may set it a target.
 */
export interface KpiDef {
  key: string;
  label: string;
  unit: "pct" | "money" | "days" | "count";
  better: "higher" | "lower" | "neither";
  target: number | null;
  help?: string;
}

export const KPI_DEFS: readonly KpiDef[] = [
  { key: "branch_fill_rate", label: "Branch fill rate", unit: "pct", better: "higher", target: 90 },
  { key: "first_pick_rate", label: "First-pick rate", unit: "pct", better: "higher", target: 85 },
  { key: "depot_fill_rate", label: "Depot fill rate", unit: "pct", better: "higher", target: 95 },
  { key: "depot_cover_days", label: "Depot days of cover", unit: "days", better: "higher", target: 90 },
  { key: "ageing_share", label: "Share of stock that is ageing", unit: "pct", better: "lower", target: 15 },
  { key: "eo_value", label: "E&O value", unit: "money", better: "lower", target: null },
  { key: "counter_vs_budget", label: "Counter sales vs budget", unit: "pct", better: "higher", target: 100 },
  { key: "invoiced_vs_budget", label: "Invoiced sales vs budget (on pace)", unit: "pct", better: "higher", target: 100 },
  { key: "lines_lost", label: "Lines lost per month", unit: "count", better: "lower", target: null },
  { key: "cores_outstanding", label: "Cores outstanding", unit: "count", better: "lower", target: null },
  { key: "my_overdue_tasks", label: "My overdue tasks", unit: "count", better: "lower", target: 0 },

  /* ---------------------------------------------------- the reward scheme
     The four measures the monthly reward scheme actually runs on. The fifth
     thing it runs on is the discipline gate, which is a pass or a fail and
     lives in STATUS.gate above, not here. */

  { key: "sales_target_achieved", label: "Sales against target", unit: "pct", better: "higher", target: 100,
    help: "The month's sales as a share of the month's target. 100% is the target met." },

  /* No target, and not for want of looking. On the scheme's own figures the
     eligible months run 15.64% to 23.39% and the months put up for review run
     15.51% to 20.46% — they overlap, so there is no line in the data to draw.
     Putting a number here would be inventing the threshold. */
  { key: "rolling_3m_margin", label: "Margin, rolling three months", unit: "pct", better: "higher", target: null,
    help: "The margin over the last three months together. There is no pass mark: nobody has written down what good looks like, and the figures so far do not say." },

  { key: "cost_of_sales", label: "Cost of sales", unit: "money", better: "neither", target: null,
    help: "What the goods sold in the month cost us. Neither up nor down is good on its own — read it against what was sold." },

  { key: "purchases_made", label: "Purchases made", unit: "money", better: "neither", target: null,
    help: "What was bought in during the month, at cost. Neither up nor down is good on its own: buying nothing is not a saving, it is a shop that has stopped trading." },
];

/* Keyed by the `role` on a sign-in user. The six roles that exist are the ones
   in ROLES above; the keys below them (depot, branch, sales, finance, counter,
   viewer) are from an older set and match nobody in `users` today. They are
   left alone rather than tidied away here. */
export const ROLE_KPIS: Record<string, string[]> = {
  /* The scheme is the owner's scheme, so the owner carries the two measures
     that decide it: did the month make target, and what did it make. */
  owner: ["branch_fill_rate", "first_pick_rate", "depot_fill_rate", "invoiced_vs_budget", "ageing_share",
          "sales_target_achieved", "rolling_3m_margin"],
  /* The developer looks at the same as the owner: the console is for
     the software, and Today is still the business. */
  developer: ["branch_fill_rate", "first_pick_rate", "depot_fill_rate", "invoiced_vs_budget", "ageing_share",
              "sales_target_achieved", "rolling_3m_margin"],
  /* Sees every figure the owner sees — including these. Had no standard set
     at all before, which is why the whole list appears here rather than two
     keys appended to one. */
  super_owner: ["branch_fill_rate", "first_pick_rate", "depot_fill_rate", "invoiced_vs_budget", "ageing_share",
                "sales_target_achieved", "rolling_3m_margin"],
  /* Runs the counter and does the buying, so carries the target it is held to
     and what it spent. Not margin — that is the money's job. */
  ops: ["depot_fill_rate", "depot_cover_days", "ageing_share", "my_overdue_tasks",
        "sales_target_achieved", "purchases_made"],
  /* The money. Margin, what the goods cost and what was bought — the three
     the scheme turns on that are not a sales figure. Also had no standard set
     before, despite being the role that holds cost.view. */
  accounts: ["rolling_3m_margin", "cost_of_sales", "purchases_made", "my_overdue_tasks"],
  /* HR is deliberately absent: an HR administrator has no business in the
     margin, and giving them the scheme's money measures would put them there. */
  depot: ["depot_fill_rate", "depot_cover_days", "ageing_share", "my_overdue_tasks"],
  branch: ["branch_fill_rate", "first_pick_rate", "lines_lost", "counter_vs_budget", "my_overdue_tasks"],
  sales: ["branch_fill_rate", "counter_vs_budget", "invoiced_vs_budget", "cores_outstanding", "my_overdue_tasks"],
  finance: ["invoiced_vs_budget", "eo_value", "ageing_share", "my_overdue_tasks"],
  counter: ["lines_lost", "my_overdue_tasks"],
  viewer: [],
};
