/**
 * The product's features, in the order the company switches them on.
 *
 * /admin → Features shows this list, one switch each, grouped by phase. A
 * switch is an ordinary setting ("feature.<key>", on unless saved as off), so
 * it is validated, kept in the settings history and audited like any other.
 *
 * Off means off for everybody, administrators included:
 *   - the gateway refuses the feature's routes (server/gateway.ts);
 *   - its background jobs do not run (server/jobs.ts);
 *   - its pages leave the menu, the tabs, the phone bar and search, and an
 *     old link to one says it is switched off.
 * Nothing is deleted: switched back on, everything is where it was.
 *
 * What is not in the list cannot be switched off: signing in, Your account,
 * Today, Data, Team & access, Settings, Locations, Security and /admin.
 */
export interface Feature {
  key: string;
  label: string;
  phase: 1 | 2 | 3;
  what: string;
  /** Page addresses; the pages underneath each belong to it too. */
  pages: string[];
  /** Gateway paths: exact, or "hr/*" for everything under it. One that two
   *  features list is refused only when both are off, unless it is in
   *  NEEDS_ALL. A path other pages
   *  need (the list of shops, of companies) is left out on purpose:
   *  features.test.ts finds any that is not. */
  routes: string[];
  jobs?: string[];
}

export const PHASES: Array<{ phase: 1 | 2 | 3; label: string; what: string }> = [
  { phase: 1, label: "Phase 1: People and daily work", what: "Needs staff details and each shop's Wi-Fi. Does not need Wisdom." },
  { phase: 2, label: "Phase 2: Sales, customers and stock", what: "Needs sales and stock figures, from Wisdom or from uploaded files." },
  { phase: 3, label: "Phase 3: Buying, mailboxes and automation", what: "Switch on once the phase 2 figures are trusted." },
];

const d = (...names: string[]) => names.map((n) => `/dashboard/${n}`);

/* Asking HR for something, from My workplace: with either one off there is
   nobody to ask, or nowhere to ask from. */
const ASK_HR = ["people/me/leave", "people/me/leave/*", "people/me/papers", "people/me/papers/*"];
const NEEDS_ALL = ["people/me/clock", "skus/lost-sales", ...ASK_HR];

export const FEATURES: Feature[] = [
  /* ------------------------------------------------------------ phase 1 */
  { key: "hr", label: "People (HR)", phase: 1, what: "Employee records, leave, papers, holidays and the monthly report.",
    pages: d("hr", "people/requests"),
    routes: ["hr/*", ...ASK_HR, "people/inbox", "people/papers/update", "people/login"],
    /* not people.leaveyear: My workplace spends the same balance, and a year
       missed while HR was off would be rolled late, with days taken since lost */
    jobs: ["people.visas", "people.documents"] },
  { key: "checkin", label: "Check-in", phase: 1, what: "Staff check in and out at the shop, and the shop's Wi-Fi.",
    pages: d("people/attendance", "people/networks"),
    routes: ["people/me/clock", "people/clock", "people/clock/*", "people/networks", "people/position"],
    jobs: ["people.absent", "people.networks"] },
  { key: "workplace", label: "My workplace", phase: 1, what: "Each person's own page: check-in, leave, papers and their team.",
    pages: d("me"),
    routes: ["people/me", "people/me/clock", ...ASK_HR, "people/me/warning/ack", "people/team", "people/team/*"] },
  { key: "tasks", label: "Tasks and KPIs", phase: 1, what: "Giving out work, reminders, recurring tasks and each person's KPIs.",
    pages: d("tasks"), routes: ["tasks", "tasks/*", "kpi/*"],
    jobs: ["recurring", "tasks.duesoon", "tasks.overdue", "tasks.auto", "kpi.snapshot"] },
  { key: "training", label: "Training videos", phase: 1, what: "A video for each part of the app.",
    pages: d("training"), routes: ["training/*"] },

  /* ------------------------------------------------------------ phase 2 */
  { key: "sales", label: "Sales", phase: 2, what: "Sales, trends, margin, salesmen, and comparing shops and companies.",
    pages: d("sales", "trends", "margin", "salesmen", "compare", "categories", "companies", "group", "insights"),
    routes: ["sales/summary", "sales/reports", "sales/breakdown", "trends/*", "categories/*", "compare", "salesmen/*",
      "companies/one", "companies/overview", "owner/board", "insights/board"] },
  { key: "customers", label: "Customers", phase: 2, what: "The customer list, calls and visits, follow-ups, gone quiet and expected orders.",
    pages: d("accounts", "customers", "lapsed", "expected"),
    routes: ["customers/*", "crm/*", "expected/*"], jobs: ["followups"] },
  { key: "credit", label: "Credit", phase: 2, what: "Who owes what, and credit limits.",
    pages: d("credit"), routes: ["credit/*"] },
  { key: "returns", label: "Returns", phase: 2, what: "Returns, credit notes and cores.",
    pages: d("returns"), routes: ["returns/*"] },
  { key: "prices", label: "Prices", phase: 2, what: "Price lists, tiers, deductions and history.",
    pages: d("prices"), routes: ["prices", "prices/*"] },
  { key: "stock", label: "Stock", phase: 2, what: "Where stock is, what it is worth, ageing, minimum shelf and fill rate.",
    pages: d("stock", "stock-value", "ageing", "msl", "fill-rate", "supply-chain", "map"),
    routes: ["stock/search", "stock/part", "stock/overview", "stock/branch", "stock/value", "ageing/*", "msl/*", "fill-rate/*", "map/*"] },
  { key: "transfers", label: "Transfers", phase: 2, what: "Moving stock between shops.",
    pages: d("transfers"), routes: ["transfers", "transfers/*"] },
  { key: "parts", label: "Parts", phase: 2, what: "The parts catalogue, fitment and part lists.",
    pages: d("parts", "fitment", "skus"),
    routes: ["parts/list", "parts/one", "parts/classes/*", "fitment/*", "skus/*", "supersession/*"] },
  { key: "lostsales", label: "Lost sales", phase: 2, what: "Parts asked for and not there, and the opportunities they show.",
    pages: d("lost-sales", "opportunities"),
    routes: ["lost-sales", "lost-sales/*", "skus/lost-sales", "opportunities/*", "transfers/suggested"] },

  /* ------------------------------------------------------------ phase 3 */
  { key: "ordering", label: "Ordering", phase: 3, what: "What to buy and how much, branch replenishment, and approvals.",
    pages: d("reorder", "replenishment"),
    routes: ["reorder/*", "replenishment/*"] },
  { key: "budgets", label: "Budgets", phase: 3, what: "Sales budgets against actual sales, and running costs such as rent and salaries.",
    pages: d("budgets"), routes: ["budgets", "budgets/*"] },
  { key: "shipments", label: "Shipments", phase: 3, what: "Orders on their way, receiving them, and lead times.",
    pages: d("shipments", "pipeline"),
    routes: ["shipments", "shipments/*", "tracker/*", "suppliers/list", "pipeline/modes", "pipeline/cdc-depot", "pipeline/group-lead-times", "pipeline/buffer"] },
  { key: "suppliers", label: "Suppliers", phase: 3, what: "Supplier details, contacts and lead times.",
    pages: d("suppliers"), routes: ["suppliers/*"] },
  { key: "gaps", label: "Sales gaps", phase: 3, what: "What similar customers and shops buy that this one does not.",
    pages: d("gaps"), routes: ["sales/gaps"] },
  { key: "rewards", label: "Reward scheme", phase: 3, what: "The KPI reward tracker and what each person earns.",
    pages: d("kpis"), routes: ["scheme/*"] },
  { key: "mail", label: "Staff mailboxes", phase: 3, what: "Each person's own email inside ESSAY. While off, arriving mail is still kept, unseen.",
    pages: d("mail"), routes: ["mail", "mail/box", "mail/list", "mail/one", "mail/attachment", "mail/send"] },
  { key: "ai", label: "AI analyst", phase: 3, what: "The Ask button and suggested actions.",
    pages: [], routes: ["assistant/*", "insights"] },
  { key: "agents", label: "Outside AI agents", phase: 3, what: "API keys for other AI apps. Off stops every key at once; Wisdom's own key keeps working.",
    pages: d("agent"), routes: ["keys/create"] },
];

export const featureSetting = (key: string) => `feature.${key}`;

/** The keys switched off, from the settings as saved. */
export function featuresOff(settings: Readonly<Record<string, string | null | undefined>>): string[] {
  return FEATURES.filter((f) => settings[featureSetting(f.key)] === "0").map((f) => f.key);
}

const matches = (path: string, route: string) =>
  route.endsWith("/*") ? path.startsWith(route.slice(0, -1)) : path === route;

/* Team & access links a sign-in to an employee, so it reads this list whatever is switched off. */
const ALWAYS_OPEN = new Set(["hr/people"]);

/** The features a gateway path belongs to; none means it is always there. */
export function routeOwners(path: string): Feature[] {
  return ALWAYS_OPEN.has(path) ? [] : FEATURES.filter((f) => f.routes.some((r) => matches(path, r)));
}

/** The switched-off feature that stops this gateway path, or null when it may run. */
export function routeOff(path: string, off: readonly string[]): Feature | null {
  if (off.length === 0) return null;
  const owners = routeOwners(path);
  const stopped = owners.filter((f) => off.includes(f.key));
  const needed = NEEDS_ALL.some((r) => matches(path, r)) ? 1 : owners.length;
  return stopped.length > 0 && stopped.length >= needed ? stopped[0] : null;
}

/** The switched-off feature a page belongs to, or null when it may open. */
export function pageOff(pathname: string, off: readonly string[] | undefined): Feature | null {
  if (!off?.length) return null;
  return FEATURES.find((f) => off.includes(f.key) && f.pages.some((p) => pathname === p || pathname.startsWith(`${p}/`))) ?? null;
}

/** The switched-off feature a background job belongs to, or null when it may run. */
export function jobOff(job: string, off: readonly string[]): Feature | null {
  return FEATURES.find((f) => off.includes(f.key) && f.jobs?.includes(job)) ?? null;
}

export const offMessage = (f: Feature) => `"${f.label}" is switched off. Whoever looks after the system can switch it on.`;
