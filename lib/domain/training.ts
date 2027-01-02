/**
 * The training videos: one for every part of the product. The videos are
 * recorded later; until a link is saved for a topic (Training page, by
 * someone with settings.manage), its slot says it is coming.
 *
 * Each topic is shown only to people who can open what it is about, by the
 * same permission the menu uses for that page. A topic with no permission is
 * for everyone.
 */
import type { Permission } from "../sx/constants";

export interface TrainingTopic {
  key: string;
  section: string;
  title: string;
  /** What the video shows, in one sentence. */
  covers: string;
  /** The page it is about, for "Open the page". */
  href?: string;
  perm?: Permission;
  anyPerm?: Permission[];
}

const T = (section: string, key: string, title: string, covers: string, extra: Partial<TrainingTopic> = {}): TrainingTopic =>
  ({ section, key, title, covers, ...extra });

export const TRAINING_TOPICS: readonly TrainingTopic[] = [
  /* everyone */
  T("Getting started", "signin", "Signing in and two-step codes", "Signing in with your username or phone, the code that comes by app, WhatsApp or SMS, and what to do if you are locked out."),
  T("Getting started", "install", "The app on your phone, and notifications", "Adding the site to your home screen on Android and iPhone, and switching on notifications.", { href: "/dashboard/account" }),
  T("Getting started", "find", "Finding anything with search", "The search box (Ctrl K): pages, parts, customers, suppliers and people.", ),
  T("Getting started", "account", "Your account", "Changing your password, the devices you are signed in on, and how you are told about things.", { href: "/dashboard/account" }),

  T("Home", "today", "Reading Today", "The figures on Today, what each colour means, and where each one leads.", { href: "/dashboard", perm: "dashboard.view" }),
  T("Home", "tasks", "Working on your tasks", "Starting, commenting on and completing a task, and finding overdue ones.", { href: "/dashboard/tasks", anyPerm: ["tasks.work", "tasks.assign", "tasks.viewall"] }),
  T("Home", "tasks-assign", "Giving out tasks", "Creating a task, choosing who and when, and setting up recurring tasks.", { href: "/dashboard/tasks", perm: "tasks.assign" }),
  T("Home", "mail", "Your mailbox", "Reading, replying to, writing and archiving email from your own address.", { href: "/dashboard/mail", perm: "mail.use" }),
  T("Home", "ask-ai", "Asking the AI analyst", "Asking a question in plain words and reading where its answer came from.", { perm: "ai.use" }),

  T("My workplace", "checkin", "Checking in and out", "Checking in at the shop, what happens when you are late, and checking out.", { href: "/dashboard/me", perm: "self.service" }),
  T("My workplace", "leave", "Booking leave", "Your leave balance, booking annual or sick leave, and seeing what was decided.", { href: "/dashboard/me", perm: "self.service" }),
  T("My workplace", "papers", "Asking for papers", "Asking HR for a salary certificate, an NOC or another letter.", { href: "/dashboard/me", perm: "self.service" }),
  T("My workplace", "my-team", "Your team, if you manage one", "Seeing who is in today and saying whether the shop can cover somebody's leave.", { href: "/dashboard/me?tab=team", perm: "self.service" }),
  T("My workplace", "my-kpis", "Your KPIs", "Your own targets and how the reward scheme measures them.", { href: "/dashboard/tasks?tab=kpis", anyPerm: ["tasks.work", "tasks.assign", "tasks.viewall"] }),

  T("Sales", "sales", "Sales summary", "Sales by company, shop and month, and how to compare periods.", { href: "/dashboard/sales", perm: "sales.view" }),
  T("Sales", "trends", "Trends", "What is growing and shrinking, by part, group and customer.", { href: "/dashboard/trends", perm: "sales.view" }),
  T("Sales", "margin", "Sales and margin by brand, part or customer", "Choosing a period and reading sales and margin by brand, part group, part, customer, salesman or shop.", { href: "/dashboard/margin", perm: "sales.view" }),
  T("Sales", "gaps", "Finding missed sales", "What similar customers buy that one does not, parts missing at a shop, and parts to offer together.", { href: "/dashboard/gaps", perm: "sales.view" }),
  T("Sales", "lapsed", "Customers gone quiet", "Customers who have stopped ordering by their own rhythm, and who to call first.", { href: "/dashboard/lapsed", perm: "sales.view" }),
  T("Sales", "salesmen", "Sales by salesman", "Each salesman's sales and margin, by shop.", { href: "/dashboard/salesmen", perm: "sales.view" }),
  T("Sales", "compare", "Comparing shops and companies", "Putting two shops, companies or periods side by side.", { href: "/dashboard/compare", perm: "sales.view" }),
  T("Sales", "customers", "Customers", "The customer list, the relationship and buying views, and one customer's page.", { href: "/dashboard/accounts", perm: "sales.view" }),
  T("Sales", "followups", "Keeping customer accounts", "Logging a call or visit, setting a follow-up, and contacts.", { href: "/dashboard/accounts", perm: "crm.edit" }),
  T("Sales", "credit", "Credit", "Who owes what, overdue balances and credit limits.", { href: "/dashboard/credit", perm: "sales.view" }),
  T("Sales", "expected", "Expected orders", "Customers who usually order by now and have not.", { href: "/dashboard/expected", perm: "sales.view" }),
  T("Sales", "returns", "Returns", "Returns and credit notes, and the parts that come back most.", { href: "/dashboard/returns", perm: "sales.view" }),
  T("Sales", "prices", "Prices", "Price tiers, price history and price rules.", { href: "/dashboard/prices", perm: "sales.view" }),
  T("Sales", "lost-sales", "Lost sales at the counter", "Logging a part a customer asked for that was not there, and reading the list.", { href: "/dashboard/lost-sales", anyPerm: ["sales.view", "lostsale.capture"] }),

  T("Stock", "stock", "Where stock is", "Finding a part in every shop and the warehouse, and what is low or over.", { href: "/dashboard/stock", perm: "stock.view" }),
  T("Stock", "transfers", "Transfers between shops", "Moving stock from one shop to another and receiving it.", { href: "/dashboard/transfers", perm: "stock.view" }),
  T("Stock", "msl", "Minimum shelf", "The least each shop keeps of a part, and changing it.", { href: "/dashboard/msl", perm: "stock.view" }),
  T("Stock", "stock-value", "What the stock is worth", "The value of the shelf by shop, and the stock that has not sold.", { href: "/dashboard/stock-value", perm: "stock.view" }),
  T("Stock", "ageing", "Ageing and old stock", "How old the stock is and what it is worth.", { href: "/dashboard/ageing", perm: "stock.view" }),
  T("Stock", "fill-rate", "Fill rate", "How often a customer gets what they asked for, by shop.", { href: "/dashboard/fill-rate", perm: "stock.view" }),
  T("Stock", "reorder", "Ordering", "The reorder suggestions, changing quantities, and sending a purchase order.", { href: "/dashboard/reorder", perm: "replenishment.view" }),
  T("Stock", "approve", "Approving orders", "Reviewing and approving an order before it goes to the supplier.", { href: "/dashboard/reorder", perm: "replenishment.approve" }),
  T("Stock", "replenishment", "Branch replenishment", "What each branch needs from the warehouse.", { href: "/dashboard/replenishment", perm: "replenishment.view" }),
  T("Stock", "budgets", "Budgets", "Typing in or suggesting a sales budget, seeing whether you are on pace, and keeping running costs such as rent and salaries.", { href: "/dashboard/budgets", anyPerm: ["sales.view", "budgets.edit"] }),
  T("Stock", "shipments", "Shipments", "Adding a shipment, emailing it to the supplier, tracking it and receiving it.", { href: "/dashboard/shipments", perm: "shipments.view" }),
  T("Stock", "pipeline", "The pipeline", "Everything ordered and on its way, and when it lands.", { href: "/dashboard/pipeline", anyPerm: ["stock.view", "replenishment.view", "shipments.view"] }),
  T("Stock", "parts", "Parts", "Finding a part, its details, prices, stock and history.", { href: "/dashboard/parts", perm: "stock.view" }),
  T("Stock", "fitment", "Fitment", "Which vehicles a part fits.", { href: "/dashboard/fitment", perm: "stock.view" }),
  T("Stock", "skus", "Part lists", "Making and using lists of parts.", { href: "/dashboard/skus", perm: "stock.view" }),
  T("Stock", "suppliers", "Suppliers", "Supplier details, lead times and their orders.", { href: "/dashboard/suppliers", anyPerm: ["shipments.view", "shipments.edit", "settings.manage"] }),

  T("People", "hr", "The people overview", "Headcount, who is in today, and an employee's record: papers, warnings and checklists.", { href: "/dashboard/hr", perm: "hr.view" }),
  T("People", "requests", "Leave and paper requests", "Approving or refusing leave and paper requests.", { href: "/dashboard/people/requests", perm: "hr.view" }),
  T("People", "attendance", "Check-ins", "Who checked in where and when, and lateness.", { href: "/dashboard/people/attendance", perm: "hr.view" }),
  T("People", "networks", "Registering a shop's Wi-Fi", "Standing in the shop and registering its Wi-Fi and position for check-in.", { href: "/dashboard/people/networks", anyPerm: ["hr.manage", "settings.manage"] }),
  T("People", "papers", "Papers and expiry dates", "Keeping each person's passport, Emirates ID, visa and other papers, and what is running out.", { href: "/dashboard/hr?tab=papers", perm: "hr.view" }),
  T("People", "monthly", "The monthly report for payroll", "Reading a month's attendance, leave, lateness and overtime, and downloading it.", { href: "/dashboard/hr?tab=monthly", perm: "hr.view" }),
  T("People", "rewards", "The reward scheme", "How the KPI tracker is read and what each person earns.", { href: "/dashboard/kpis", perm: "hr.view" }),

  T("Administration", "data", "Uploading files in the Data Centre", "Uploading a sales or stock file, reading the preview, and undoing an upload.", { href: "/dashboard/data", anyPerm: ["data.upload", "data.manage"] }),
  T("Administration", "trust", "Checking the figures against the ERP", "Each shop's last day of sales and stock, and our sales beside the ERP's own totals.", { href: "/dashboard/data?tab=trust", perm: "dashboard.view" }),
  T("Administration", "quality", "Data quality", "What the quality checks mean and how to fix what they find.", { href: "/dashboard/quality", perm: "dashboard.view" }),
  T("Administration", "team", "Team & access", "Making a sign-in, choosing a role and shops, giving a mailbox, and switching someone off.", { href: "/dashboard/team", perm: "users.manage" }),
  T("Administration", "settings", "Settings", "Where the company's rules live and how to change one safely.", { href: "/dashboard/settings", perm: "settings.manage" }),
  T("Administration", "locations", "Locations", "The companies, shops and their details.", { href: "/dashboard/locations", perm: "settings.manage" }),
  T("Administration", "security", "Security and the activity log", "Who did what and when, and the security settings.", { href: "/dashboard/security", anyPerm: ["audit.view", "users.manage"] }),
  T("Administration", "agent", "Connecting an AI agent", "Making an API key for an outside AI assistant, and taking it away.", { href: "/dashboard/agent", perm: "agent.connect" }),
  T("Administration", "console", "The developer console", "Switching features and email on and off, health, backups, messages, email and the error log at /admin.", { href: "/admin", perm: "platform.admin" }),
];

/** The topics this person may watch. */
export function topicsFor(perms: ReadonlySet<string>): TrainingTopic[] {
  return TRAINING_TOPICS.filter((t) => t.perm ? perms.has(t.perm) : t.anyPerm ? t.anyPerm.some((p) => perms.has(p)) : true);
}

/** A video link must be https: it opens in a new tab, never on this site. */
export function safeVideoUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" ? u.toString() : null;
  } catch { return null; }
}
