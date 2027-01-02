/**
 * §8 — the whole settings surface. Every entry is READ by the code it claims
 * to govern; a setting nothing reads is a bug, and the settings page links
 * each one to the page it affects.
 */

import { FREE_MODELS, PROVIDERS } from "./ai.ts";
import { FEATURES, featureSetting } from "../lib/domain/features.ts";

/* The free shelf, as a picker. The label carries the context length because
   that is the one number that decides whether a model can hold a question
   about this group's catalogue at all. server/ai.ts owns the list. */
const MODEL_OPTIONS = [
  ...FREE_MODELS.map((m) => ({
    value: m.id,
    label: `${m.label} — free, ${m.contextK}k context`,
  })),
  /* Each other provider's own default, so changing the provider above leaves
     a valid choice here rather than a list of model ids that provider has
     never heard of. Anything else still goes in "Custom model id". */
  ...PROVIDERS.filter((x) => x.value !== "openrouter").map((x) => ({
    value: x.model,
    label: `${x.model} — ${x.label}, billed`,
  })),
];

export interface SettingDef {
  key: string;
  group: string;
  label: string;
  help: string;
  type: "number" | "text" | "bool" | "select" | "secret" | "list";
  default: string;
  options?: Array<{ value: string; label: string }>;
  unit?: string;
  sensitive?: boolean;
  /** Where the value is used, so "a setting nothing reads" is visible. */
  readBy: string;
}

export const SETTING_GROUPS = [
  { key: "features", label: "Features", help: "What is switched on. Changed in the developer console, under Features." },
  { key: "general", label: "General", help: "Currency, connector limits and write-back." },
  { key: "shipping", label: "Shipping and lead times", help: "Modes, production and transit times, VOR rules." },
  { key: "parts", label: "Parts and classes", help: "Movement classes, supersession pooling, images." },
  { key: "stock", label: "Stock levels", help: "What counts as low, overstocked or unreliable." },
  { key: "branch", label: "Branch replenishment", help: "How much each branch keeps on the shelf." },
  { key: "reorder", label: "Reorder and budget", help: "Target cover, netting and budget units." },
  { key: "ageing", label: "Ageing and E&O", help: "When stock counts as old and what it is worth." },
  { key: "feeds", label: "Feeds and reports", help: "File limits, grace days and duplicate handling." },
  { key: "priority", label: "Priority lists", help: "The thresholds behind every priority list." },
  { key: "quality", label: "Data quality", help: "What counts as a jump, a gap or a bad score." },
  { key: "people", label: "People and check-in", help: "Where staff may check in, the shift, lateness and leave rules." },
  { key: "tasks", label: "Tasks and notifications", help: "Automatic tasks, due dates and who is told." },
  { key: "email", label: "Email", help: "How the product sends mail." },
  { key: "messaging", label: "Messages and codes", help: "App notifications, WhatsApp, SMS and one-time codes." },
  { key: "outreach", label: "Customer outreach", help: "Scorecards and follow-up reminders." },
  { key: "security", label: "Security", help: "Passwords, lockout, sessions and backups." },
  { key: "dashboard", label: "Dashboard", help: "Which figures each role sees on Today." },
  { key: "regions", label: "Regions and currencies", help: "Extra regions and currencies." },
  { key: "branding", label: "Branding", help: "Company name, product name, brand colour and logo." },
  { key: "ai", label: "AI assistant", help: "The model, the cap and the key." },
  { key: "planning", label: "Planning", help: "Review cycle, service targets and history." },
] as const;

const S = (
  key: string, group: string, label: string, type: SettingDef["type"],
  def: string, help: string, readBy: string, extra: Partial<SettingDef> = {},
): SettingDef => ({ key, group, label, type, default: def, help, readBy, ...extra });

export const SETTING_DEFS: SettingDef[] = [
  /* ----------------------------------------------------------- features */
  ...FEATURES.map((f) => S(featureSetting(f.key), "features", f.label, "bool", "1", f.what, "server/gateway.ts, server/jobs.ts, the menu")),

  /* ------------------------------------------------------------ general */
  S("general.currency", "general", "Reporting currency", "text", "AED", "Every money figure is shown in this currency.", "format.ts, every money column"),
  S("general.erpStaleHours", "general", "ERP counts as disconnected after", "number", "36", "After this long with no sync, the ERP chip turns red.", "quality checks, Data Centre", { unit: "hours" }),
  S("general.syncRemoveWarnPct", "general", "Warn when a sync removes more than", "number", "20", "A sync that drops this share of rows is held for a person to look at.", "connectors/erp", { unit: "%" }),
  S("general.maxErpFileMb", "general", "Largest ERP file", "number", "100", "Bigger files are refused with a plain message.", "Data Centre upload", { unit: "MB" }),
  S("general.snapshotRetentionDays", "general", "Keep connector snapshots for", "number", "30", "Staged rows older than this are pruned.", "jobs: feed clean-up", { unit: "days" }),
  S("general.writeBackConnector", "general", "Connector allowed to write back", "select", "none", "Nothing is written to a source system unless this names it.", "connectors: write() guard", {
    options: [{ value: "none", label: "None (recommended)" }, { value: "erp", label: "ERP" }, { value: "einvoice", label: "E-invoicing" }],
  }),

  /* ----------------------------------------------------------- shipping */
  S("shipping.usualMode", "shipping", "Usual shipping mode", "select", "sea", "The mode assumed when nothing more specific applies.", "lib/domain/leadtime.ts", {
    options: [{ value: "sea", label: "Sea" }, { value: "air", label: "Air" }, { value: "road", label: "Road" }],
  }),
  S("shipping.productionDays", "shipping", "Production and packing time", "number", "45", "The standard wait before a supplier ships, when nothing else is known.", "lib/domain/leadtime.ts rule 5", { unit: "days" }),
  S("shipping.approvalToOrderDays", "shipping", "Days from approval to supplier order", "number", "0", "Added to every lead time.", "lib/domain/leadtime.ts", { unit: "days" }),
  S("shipping.lateAfterDays", "shipping", "Days before a shipment counts as late", "number", "0", "A shipment past its date by this much is shown as late.", "shipments, priority list", { unit: "days" }),
  S("shipping.useObserved", "shipping", "Use real delivery times when five or more seen", "bool", "0", "Observed times then replace the group, supplier and standard rules.", "lib/domain/leadtime.ts rules 3-5"),
  S("shipping.suggestVor", "shipping", "Suggest VOR when sea would arrive too late", "bool", "1", "The mode advice can raise a line to air.", "lib/domain/replenish.ts"),
  S("shipping.modeOrder", "shipping", "Mode preference order", "list", "sea,air,road", "Tried in this order; the first that arrives in time wins.", "lib/domain/replenish.ts modeAdvice"),
  S("shipping.seaTransitDays", "shipping", "Sea transit to the distribution centre", "number", "20", "", "lib/domain/leadtime.ts", { unit: "days" }),
  S("shipping.airTransitDays", "shipping", "Air transit to the distribution centre", "number", "5", "", "lib/domain/leadtime.ts", { unit: "days" }),
  S("shipping.roadTransitDays", "shipping", "Road transit from the hub to a region", "number", "3", "", "pipeline CDC to depot", { unit: "days" }),
  S("shipping.seaFreightPerKg", "shipping", "Sea freight per kg", "number", "0.9", "", "reorder totals, replenishment advice"),
  S("shipping.airFreightPerKg", "shipping", "Air freight per kg", "number", "4.5", "", "reorder totals, replenishment advice"),
  S("shipping.hubLocation", "shipping", "The hub location", "text", "CDC", "The central distribution centre's code.", "pipeline, transfers"),
  S("shipping.vorBelowFillRate", "shipping", "Send by VOR when branch fill rate is below", "number", "85", "Under this, the pipeline advises air instead of road.", "lib/domain/pipeline.ts", { unit: "%" }),
  S("shipping.trackerStageMode", "shipping", "Order tracker stage", "select", "days", "Whether the tracker believes the days elapsed or the stage a person set.", "tracker module", {
    options: [{ value: "days", label: "Work it out from days since the order" }, { value: "confirmed", label: "Only what a person confirmed" }],
  }),
  S("shipping.customsDays", "shipping", "Customs days", "number", "0", "", "tracker module", { unit: "days" }),
  S("shipping.arrivingDays", "shipping", "Arriving window", "number", "0", "", "tracker module", { unit: "days" }),
  S("shipping.disagreeGraceDays", "shipping", "Days of grace before a disagreement is flagged", "number", "3", "The tracker waits this long before warning that the stage and the days disagree.", "tracker module", { unit: "days" }),

  /* -------------------------------------------------------------- parts */
  S("parts.classMonths", "parts", "Months of demand used for classes", "number", "12", "", "lib/domain/movement-class.ts", { unit: "months" }),
  S("parts.classA", "parts", "Class A from", "number", "12", "Separate demands a year.", "lib/domain/movement-class.ts", { unit: "hits/yr" }),
  S("parts.classB", "parts", "Class B from", "number", "6", "", "lib/domain/movement-class.ts", { unit: "hits/yr" }),
  S("parts.classC", "parts", "Class C from", "number", "2", "", "lib/domain/movement-class.ts", { unit: "hits/yr" }),
  S("parts.imageMaxMb", "parts", "Largest part image", "number", "2", "", "parts module upload", { unit: "MB" }),
  S("parts.poolSupersession", "parts", "Follow the chain when pooling demand", "bool", "1", "Demand for a replaced part counts toward its replacement.", "lib/domain/supersession.ts"),
  S("parts.showSupersededStock", "parts", "Show superseded stock in availability", "bool", "1", "Always labelled, never silently merged.", "stock, fill rate"),

  /* -------------------------------------------------------------- stock */
  S("stock.unreliableNegativeSharePct", "stock", "Depot balance not reliable when negative lines reach", "number", "25", "", "quality checks, stock status", { unit: "%" }),
  S("stock.criticalWeeks", "stock", "Critical below", "number", "2", "", "lib/domain/stock-status.ts", { unit: "weeks" }),
  S("stock.lowWeeks", "stock", "Running low below", "number", "4", "", "lib/domain/stock-status.ts", { unit: "weeks" }),
  S("stock.overstockWeeks", "stock", "Overstocked above", "number", "26", "", "lib/domain/stock-status.ts", { unit: "weeks" }),
  S("stock.demandMonths", "stock", "Months of demand averaged", "number", "3", "", "lib/domain/weeks-of-stock.ts", { unit: "months" }),
  S("stock.weeksPerMonth", "stock", "Weeks in a month", "number", "4.345", "", "lib/domain/weeks-of-stock.ts"),
  S("stock.keyPartsUrgent", "stock", "Key parts are urgent from 'running low'", "bool", "1", "", "priority lists"),
  S("stock.staleAfterDays", "stock", "Branch stock older than this is unreliable", "number", "0", "Zero turns the check off.", "quality checks", { unit: "days" }),
  S("stock.fillRateTarget", "stock", "Fill-rate target", "number", "90", "", "lib/domain/fill-rate.ts", { unit: "%" }),
  S("stock.firstPickTarget", "stock", "First-pick target", "number", "85", "", "lib/domain/fill-rate.ts", { unit: "%" }),
  S("stock.newLineMonths", "stock", "A part counts as new for", "number", "6", "", "fill rate: new lines", { unit: "months" }),
  S("stock.noMovementMonths", "stock", "No movement after", "number", "12", "", "parts: no movement tab", { unit: "months" }),
  S("stock.carriesMonths", "stock", "A location 'carries' a part if it sold or held it in", "number", "6", "The definition behind fill rate.", "lib/domain/fill-rate.ts", { unit: "months" }),

  /* ---------------------------------------------------------- purchases */
  S("purchase.capPctOfSales", "stock", "Purchases should not pass this share of sales", "number", "80",
    "The group's own daily sheet carries a purchase cap of 0.8. A shop over it for the month is flagged on the owner's board.",
    "owner board", { unit: "%" }),

  /* ------------------------------------------------------------- branch */
  S("branch.weeksToKeep", "branch", "Weeks of demand to keep at a branch", "number", "6", "", "lib/domain/replenish.ts", { unit: "weeks" }),
  S("branch.reviewDays", "branch", "Days between branch reviews", "number", "7", "", "lib/domain/replenish.ts", { unit: "days" }),
  S("branch.keyPartFloor", "branch", "Floor for key parts", "number", "6", "", "lib/domain/replenish.ts", { unit: "units" }),
  S("branch.serveEmptiestFirst", "branch", "When a depot runs short, serve the emptiest shelves first", "bool", "1", "", "pipeline allocation"),
  S("branch.companyMinShelf", "branch", "Company-wide minimum shelf stock", "number", "0", "Zero turns it off.", "msl module", { unit: "units" }),
  S("branch.bufferSafetyFactor", "branch", "Buffer safety factor", "number", "0.5", "", "lib/domain/replenish.ts"),
  S("branch.restockDays", "branch", "Days to restock a branch", "number", "0", "Zero uses the part's own lead time.", "lib/domain/replenish.ts", { unit: "days" }),

  /* ------------------------------------------------------------ reorder */
  S("reorder.targetCoverDays", "reorder", "Target cover", "number", "90", "", "lib/domain/replenish.ts fillToTarget", { unit: "days" }),
  S("reorder.includeBranchDemand", "reorder", "Add branch demand to store demand", "select", "add", "", "reorder sheet", {
    options: [{ value: "add", label: "Add them together" }, { value: "larger", label: "Use the larger of the two" }, { value: "store", label: "Store issues only" }],
  }),
  S("reorder.netAcrossNetwork", "reorder", "Net stock across the network", "bool", "1", "Stock in one depot cancels a shortfall in another before anything is ordered.", "reorder sheet netting"),
  S("reorder.budgetUnit", "reorder", "Order budget counts in", "select", "units", "", "reorder: fit to budget", {
    options: [{ value: "units", label: "Units" }, { value: "money", label: "Money (needs costs)" }],
  }),
  S("budgets.costKinds", "reorder", "Kinds of running cost", "list",
    "Salaries,Staff housing and visas,Rent,Electricity and water,Phones and internet,Vehicles and fuel,Delivery and freight,Marketing,Repairs,Insurance and licences,Bank charges,Software and IT,Other",
    "The rows on Budgets → Running costs. Separate them with commas. One taken out still shows while it has figures in the year.", "server/modules/budgets.ts"),

  /* ------------------------------------------------------------- ageing */
  S("ageing.coverDemandDays", "ageing", "Days of demand used for cover", "number", "90", "", "lib/domain/ageing.ts", { unit: "days" }),
  S("ageing.ageingAfterDays", "ageing", "Stock counts as ageing after", "number", "180", "", "lib/domain/ageing.ts", { unit: "days" }),
  S("ageing.recentDemandMonths", "ageing", "Months of recent demand behind the pace", "number", "3", "", "lib/domain/ageing.ts", { unit: "months" }),
  S("ageing.slowMovingMonths", "ageing", "Slow-moving from", "number", "6", "Months to sell what is on hand.", "lib/domain/ageing.ts", { unit: "months" }),
  S("ageing.excessMonths", "ageing", "Excess from", "number", "12", "", "lib/domain/ageing.ts", { unit: "months" }),
  S("ageing.fifoMinReceipts", "ageing", "Ageing from receipts needs", "number", "3", "Fewer receipts and the age reads 'estimated'.", "seed/demand.ts", { unit: "receipts" }),
  S("ageing.fifoMinMonths", "ageing", "...over at least", "number", "2", "", "seed/demand.ts", { unit: "months" }),
  S("ageing.reconcileTolerancePct", "ageing", "Ageing may differ from the shelf by", "number", "2", "Past this the page says the ageing is out of date rather than drawing it.", "ageing module", { unit: "%" }),
  S("ageing.provision180", "ageing", "Provision at 180 days", "number", "25", "", "lib/domain/ageing.ts provision", { unit: "%" }),
  S("ageing.provision365", "ageing", "Provision at 365 days", "number", "50", "", "lib/domain/ageing.ts provision", { unit: "%" }),
  S("ageing.provision730", "ageing", "Provision at 730 days or NLA", "number", "100", "", "lib/domain/ageing.ts provision", { unit: "%" }),

  /* -------------------------------------------------------------- feeds */
  S("feeds.graceDays", "feeds", "Grace days before a feed is late", "number", "0", "", "feeds calendar", { unit: "days" }),
  S("feeds.reportDay", "feeds", "Report day for new sources", "number", "7", "", "feeds calendar"),
  S("feeds.defaultSource", "feeds", "Source of truth when none is chosen", "select", "erp", "", "locations: source rules", {
    options: [{ value: "erp", label: "ERP" }, { value: "crm", label: "CRM" }, { value: "file", label: "File import" }],
  }),
  S("feeds.maxFileMb", "feeds", "Largest import file", "number", "50", "", "Data Centre upload", { unit: "MB" }),
  S("feeds.monthsBack", "feeds", "Months back accepted", "number", "36", "", "import validation", { unit: "months" }),
  S("feeds.monthsForward", "feeds", "Months forward accepted", "number", "0", "", "import validation", { unit: "months" }),
  S("feeds.duplicatesAddUp", "feeds", "Duplicate rows add up", "bool", "1", "Off means the last row wins.", "csvimport"),
  S("feeds.addUnknownLocations", "feeds", "Add unknown locations", "bool", "0", "", "csvimport"),
  S("feeds.maxQty", "feeds", "Largest believable quantity", "number", "100000", "", "import validation", { unit: "units" }),
  S("feeds.readTimeoutSec", "feeds", "File read timeout", "number", "300", "", "csvimport", { unit: "seconds" }),

  /* ----------------------------------------------------------- priority */
  S("priority.reorderCriticalDays", "priority", "Reorder critical when cover falls below", "number", "14", "", "priority: reorder now", { unit: "days" }),
  S("priority.reorderHighDays", "priority", "Reorder high when cover falls below", "number", "30", "", "priority: reorder now", { unit: "days" }),
  S("priority.stockoutCriticalPct", "priority", "Branch stock-out critical share", "number", "20", "", "priority: branch stock-out risk", { unit: "%" }),
  S("priority.stockoutHighPct", "priority", "Branch stock-out high share", "number", "10", "", "priority: branch stock-out risk", { unit: "%" }),
  S("priority.minDemandHits", "priority", "Minimum demands before a part is listed", "number", "2", "", "priority lists", { unit: "hits" }),
  S("priority.reportOverdueDays", "priority", "Report counts as overdue after", "number", "10", "", "priority: unmatched items", { unit: "days" }),
  S("priority.lateShipmentCriticalDays", "priority", "Shipment critical when late by", "number", "14", "", "priority: late shipments", { unit: "days" }),
  S("priority.coreOutstandingDays", "priority", "Core outstanding critical after", "number", "60", "", "priority: cores outstanding", { unit: "days" }),
  S("priority.taskOverdueDays", "priority", "Task critical when overdue by", "number", "7", "", "priority: overdue tasks", { unit: "days" }),
  S("priority.lostSaleHistoryMonths", "priority", "Months of history for estimated lost sales", "number", "3", "", "lib/domain/lost-sales.ts", { unit: "months" }),
  S("priority.lostSaleMinComparable", "priority", "Comparable locations needed", "number", "2", "Below this it reads 'Cannot be measured', never zero.", "lib/domain/lost-sales.ts", { unit: "locations" }),
  S("priority.lostSaleMinUnits", "priority", "Expected units needed", "number", "2", "", "lib/domain/lost-sales.ts", { unit: "units" }),
  S("priority.lostSaleDeadMonths", "priority", "A lost-sale line is dead after", "number", "3", "", "lib/domain/lost-sales.ts", { unit: "months" }),
  S("priority.returnsWarnPct", "priority", "Warn when returns reach", "number", "25", "", "returns module", { unit: "%" }),
  S("priority.eoValueCritical", "priority", "E&O critical value", "number", "50000", "", "priority: E&O candidates"),
  S("priority.overstockWeeks", "priority", "Overstock listed from", "number", "26", "", "priority: overstock", { unit: "weeks" }),
  S("priority.creditWarnPct", "priority", "Credit warning at", "number", "90", "Share of the limit used.", "priority: customers over credit", { unit: "%" }),

  /* ------------------------------------------------------------ quality */
  S("quality.jumpFactor", "quality", "Unusual jump factor", "number", "3", "A figure this many times its usual value is flagged.", "quality checks", { unit: "x" }),
  S("quality.jumpMinUnits", "quality", "Minimum units for a jump", "number", "20", "", "quality checks", { unit: "units" }),
  S("quality.priceDeviationPct", "quality", "Price deviation", "number", "25", "", "quality checks", { unit: "%" }),
  S("quality.stockStaleDays", "quality", "Stock counts as stale after", "number", "45", "", "quality checks", { unit: "days" }),
  S("quality.erpStaleDays", "quality", "ERP counts as stale after", "number", "3", "", "quality checks", { unit: "days" }),
  S("quality.windowMonths", "quality", "Quality window", "number", "6", "", "quality checks", { unit: "months" }),
  S("quality.warnSharePct", "quality", "Warning share", "number", "5", "", "quality score", { unit: "%" }),
  S("quality.criticalSharePct", "quality", "Critical share", "number", "20", "A check scoring 100 x (1 - bad / this).", "quality score", { unit: "%" }),
  S("quality.goodScore", "quality", "Good score from", "number", "90", "", "quality score"),
  S("quality.warningScore", "quality", "Warning score from", "number", "70", "", "quality score"),
  S("quality.weightReports", "quality", "Weight: reports", "number", "20", "", "quality score"),
  S("quality.weightMatching", "quality", "Weight: matching", "number", "10", "", "quality score"),
  S("quality.weightStock", "quality", "Weight: stock", "number", "15", "", "quality score"),
  S("quality.weightSales", "quality", "Weight: sales", "number", "15", "", "quality score"),
  S("quality.weightPrices", "quality", "Weight: prices", "number", "10", "", "quality score"),
  S("quality.weightShipments", "quality", "Weight: shipments", "number", "10", "", "quality score"),
  S("quality.weightErp", "quality", "Weight: ERP", "number", "10", "", "quality score"),
  S("quality.weightRecords", "quality", "Weight: records", "number", "10", "", "quality score"),

  /* -------------------------------------------------------------- tasks */
  /* ------------------------------------------------------------- people */
  S("people.checkInRule", "people", "Who may check in, and from where", "select", "network",
    "A check-in is matched against the store's registered internet connection. A phone's position is the phone's own word, so where it is allowed every such check-in waits for HR to accept it.",
    "people module: clock in and out", {
      options: [
        { value: "network", label: "Only on a store's Wi-Fi (recommended)" },
        { value: "network_or_gps", label: "On a store's Wi-Fi, or near the store by phone position (HR reviews each)" },
        { value: "flag", label: "Anywhere, but flag it for HR when not at a store" },
      ],
    }),
  S("people.ipv6Prefix", "people", "An IPv6 shop network covers", "select", "64",
    "Phones on IPv6 make up a new address every day; every phone on the shop's Wi-Fi shares the first part. /64 is that part on almost every line.",
    "people module: store networks", {
      options: [
        { value: "64", label: "/64 (recommended)" },
        { value: "56", label: "/56" },
        { value: "48", label: "/48" },
      ],
    }),
  S("people.geofenceMeters", "people", "Near the store means within", "number", "200",
    "How far from a store's map position a phone may be and still count as at the store.", "people module: clock in and out", { unit: "metres" }),
  S("people.shiftStart", "people", "The working day starts at", "text", "08:00",
    "Local time, as HH:MM. A check-in after this plus the grace below counts as late.", "people module: attendance from check-ins"),
  S("people.leaveKinds", "people", "Kinds of leave", "list", "annual,sick,unpaid,emergency,maternity,parental,bereavement,hajj,study",
    "The kinds staff and HR can book, in the order shown. Add your own as one word, such as compassionate or marriage; take one off to stop offering it. Annual leave always stays.",
    "server/people.ts (applyHrSettings)"),
  S("people.leaveFromBalance", "people", "Leave that uses up the yearly allowance", "list", "annual",
    "Kinds that come off a person's days a year. The rest are counted but not spent.", "server/people.ts (applyHrSettings)"),
  S("people.leaveBackdated", "people", "Leave that can be booked after the fact", "list", "sick,emergency",
    "Kinds staff may book for days already gone, within the limit below.", "server/people.ts (applyHrSettings)"),
  S("people.annualLeaveDays", "people", "Annual leave for a new employee", "number", "30",
    "The days a year offered when somebody is added. Each person's own figure can be changed on their record.", "People: Add employee", { unit: "days" }),
  S("people.sickFullPayDays", "people", "Sick leave on full pay", "number", "15",
    "Sick days in a calendar year counted as full pay in the monthly report.", "server/modules/hrfile.ts", { unit: "days" }),
  S("people.sickHalfPayDays", "people", "Sick leave on half pay, after that", "number", "30",
    "The next sick days counted as half pay. Any beyond are counted as unpaid.", "server/modules/hrfile.ts", { unit: "days" }),
  S("people.documentKinds", "people", "Papers kept on file", "list", "passport,emirates_id,visa,labour_card,insurance,contract,probation,driving_licence,other",
    "The kinds of paper HR can add to a person's file. Add your own as one word, with _ for a space, such as trade_licence.", "server/people.ts (applyHrSettings)"),
  S("people.requiredDocuments", "people", "Papers every employee must have", "list", "passport,emirates_id,visa,labour_card,insurance,contract",
    "A person's file says which of these are not on it yet.", "server/modules/hrfile.ts"),
  S("people.expiryReminderDays", "people", "Remind HR before a paper runs out", "list", "60,30,14,7",
    "How many days before. HR is told once at each, and once when it has run out.", "server/jobs.ts (paper and visa reminders)", { unit: "days" }),
  S("people.expiryHorizonDays", "people", "Papers tab looks ahead", "number", "90",
    "Papers running out within this many days are listed on People → Papers.", "server/modules/hrfile.ts", { unit: "days" }),
  S("people.paperKinds", "people", "Letters staff can ask HR for", "list", "salary_certificate,employment_letter,salary_transfer,noc_travel,experience_letter,payslip,passport_release",
    "Shown in My workplace → Papers from HR. Add your own as one word, with _ for a space.", "server/people.ts (applyHrSettings)"),
  S("people.jobRoles", "people", "Job roles", "list", "salesman,storeman,driver,manager,admin,accounts,other",
    "The roles offered on an employee's record. Salesman is the one the sales figures use.", "server/people.ts (applyHrSettings)"),
  S("people.joiningChecklist", "people", "Joining checklist", "list",
    "Offer and contract signed,Passport copy filed,Work permit and visa applied,Medical test and Emirates ID,Medical insurance added,Bank account for salary (WPS),Sign-in created,Uniform and tools issued,Safety and store induction",
    "Ticked off on each new person's record. Separate items with commas.", "server/modules/hrfile.ts"),
  S("people.leavingChecklist", "people", "Leaving checklist", "list",
    "Resignation or notice letter filed,Work handed over,Company property returned,Sign-in and access removed,Leave and end-of-service paid,Visa and work permit cancelled,Medical insurance cancelled,Final settlement signed",
    "Ticked off once somebody is leaving. Separate items with commas.", "server/modules/hrfile.ts"),
  S("people.weeklyOff", "people", "Weekly day off", "select", "sun",
    "The day nobody is expected in, unless a person's own record says another. Not counted as absence.", "server/modules/hrfile.ts, server/jobs.ts", {
      options: [{ value: "fri", label: "Friday" }, { value: "sat", label: "Saturday" }, { value: "sun", label: "Sunday" }, { value: "none", label: "No fixed day" }],
    }),
  S("people.standardHours", "people", "A normal working day", "number", "8",
    "Hours worked beyond this in a day count as overtime in the monthly report.", "server/modules/hrfile.ts", { unit: "hours" }),
  S("people.autoAbsent", "people", "Mark a no-show absent", "bool", "0",
    "When on, somebody who uses check-in and did not check in on a working day is marked absent the next morning. "
    + "Their weekly day off, public holidays and leave are never marked. Switch it on once everybody checks in.", "server/jobs.ts (absences)"),
  S("people.lateGraceMinutes", "people", "Late after", "number", "10",
    "Minutes after the start of the day before a check-in counts as late.", "people module: attendance from check-ins", { unit: "minutes" }),
  S("people.leaveCarryMaxDays", "people", "Annual leave carried into the next leave year, at most", "number", "15",
    "On each person's work anniversary, unused annual leave up to this many days rolls into the new year; the rest is dropped.", "jobs: leave year", { unit: "days" }),
  S("people.networkExpiryDays", "people", "Remove a store network nobody has checked in from for", "number", "60",
    "An internet address a shop no longer uses can pass to somebody else, who could then check in as if at the shop. 0 keeps every network until somebody removes it.", "jobs: store network clean-up", { unit: "days" }),
  S("people.sickBackdateDays", "people", "Sick leave may be booked back by", "number", "7",
    "Annual leave is booked ahead; sick leave is often booked after the fact, up to this many days back.", "people module: book leave", { unit: "days" }),

  S("tasks.autoFromPriority", "tasks", "Create tasks from priority lists automatically", "bool", "0", "", "jobs: automatic tasks"),
  S("tasks.autoMinSeverity", "tasks", "Minimum severity for an automatic task", "select", "critical", "", "jobs: automatic tasks", {
    options: [{ value: "critical", label: "Critical" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }],
  }),
  S("tasks.autoRepeatDays", "tasks", "Days before the same issue gets another task", "number", "7", "", "jobs: automatic tasks", { unit: "days" }),
  S("tasks.defaultPriority", "tasks", "Default priority", "select", "normal", "", "tasks module", {
    options: [{ value: "urgent", label: "Urgent" }, { value: "high", label: "High" }, { value: "normal", label: "Normal" }, { value: "low", label: "Low" }],
  }),
  S("tasks.dueUrgentDays", "tasks", "Due in: urgent", "number", "1", "", "tasks module", { unit: "days" }),
  S("tasks.dueHighDays", "tasks", "Due in: high", "number", "3", "", "tasks module", { unit: "days" }),
  S("tasks.dueNormalDays", "tasks", "Due in: normal", "number", "7", "", "tasks module", { unit: "days" }),
  S("tasks.dueLowDays", "tasks", "Due in: low", "number", "14", "", "tasks module", { unit: "days" }),
  S("tasks.defaultBell", "tasks", "Bell on by default", "bool", "1", "", "notifications"),
  S("tasks.defaultEmail", "tasks", "Email on by default", "bool", "1", "", "notifications"),
  S("tasks.kpiAtRiskPct", "tasks", "KPI 'at risk' margin", "number", "10", "", "kpi module", { unit: "%" }),

  /* -------------------------------------------------------------- email */
  S("email.enabled", "email", "Send email", "bool", "0", "The master switch. Off, nothing is sent at all, people's own mailboxes included.", "server/mailer.ts"),
  S("email.transport", "email", "How mail is sent", "select", "smtp",
    "SMTP needs Railway's Pro plan: Railway blocks outbound SMTP on Free, Trial and Hobby. "
    + "The Resend email API works on any plan.", "server/mailer.ts", {
    options: [{ value: "smtp", label: "SMTP" }, { value: "resend", label: "Resend email API" }],
  }),
  S("email.host", "email", "SMTP host", "text", "", "", "server/mailer.ts"),
  S("email.port", "email", "SMTP port", "number", "587", "", "server/mailer.ts"),
  S("email.security", "email", "Security", "select", "starttls", "", "server/mailer.ts", {
    options: [{ value: "starttls", label: "STARTTLS" }, { value: "tls", label: "TLS" }, { value: "none", label: "None" }],
  }),
  S("email.user", "email", "SMTP user", "text", "", "", "server/mailer.ts"),
  S("email.password", "email", "SMTP password", "secret", "", "Encrypted and never shown again.", "server/mailer.ts", { sensitive: true }),
  S("email.apiKey", "email", "Resend API key", "secret", "", "From resend.com → API Keys. Encrypted and never shown again.", "server/mailer.ts", { sensitive: true }),
  S("email.senderName", "email", "Sender name", "text", "ESSAY Control Center", "", "server/mailer.ts"),
  S("email.senderAddress", "email", "Sender address", "text", "", "", "server/mailer.ts"),
  S("email.replyTo", "email", "Reply-to", "text", "", "", "server/mailer.ts"),
  S("email.appAddress", "email", "App address", "text", "", "Used in links inside emails.", "server/mailer.ts"),
  S("email.mailDomain", "email", "Mail domain", "text", "",
    "The domain each person's mailbox is on, such as mail.essaygroup.ae. Receiving on it is set up in Resend → Domains. "
    + "If the main domain already has email, use a subdomain so that email keeps working.", "server/mailbox.ts"),
  S("email.inboundSecret", "email", "Receiving webhook secret", "secret", "",
    "From Resend → Webhooks, for the email.received webhook pointed at <app address>/api/mail/inbound. Starts with whsec_. "
    + "Encrypted and never shown again.", "server/mailbox.ts", { sensitive: true }),
  S("email.digestEnabled", "email", "Daily digest", "bool", "1", "", "server/jobs.ts (daily digest)"),
  S("email.digestHour", "email", "Digest sent at", "text", "07:00", "", "server/jobs.ts (daily digest)"),
  S("email.perHour", "email", "Most emails per hour", "number", "120", "", "server/mailer.ts"),
  S("email.maxTries", "email", "Tries before giving up", "number", "5", "", "server/mailer.ts"),
  S("email.timeoutSec", "email", "Timeout", "number", "30", "", "server/mailer.ts", { unit: "seconds" }),
  S("email.backoffMinutes", "email", "Retry backoff", "list", "1,5,15,60,240", "", "server/mailer.ts", { unit: "minutes" }),
  S("email.digestTasks", "email", "Tasks listed in the digest", "number", "15", "", "server/jobs.ts (daily digest)"),
  S("email.ordersEnabled", "email", "Orders to suppliers", "bool", "1", "Lets whoever manages shipments email an order to its supplier, from the order's page. Never sent on its own.", "server/mailer.ts"),
  S("email.poCc", "email", "Purchase-order copy to", "text", "", "One address that gets a copy of every order emailed to a supplier.", "shipments: email the order"),
  S("email.poSignature", "email", "Purchase-order signature", "text", "", "", "shipments: email the order"),

  /* ---------------------------------------------------------- messaging */
  /* Email does not reach this business's staff, so one-time codes and
     notifications go out by app notification, WhatsApp or SMS
     (server/messaging.ts, server/otp.ts). Set up in /admin → Messages. */
  S("messaging.channelOrder", "messaging", "Order to try", "list", "push,whatsapp,sms",
    "The ways a code or message is sent, first choice first. If one fails the next is tried. "
    + "push is an app notification, whatsapp and sms go to the person's phone number.", "server/messaging.ts"),
  S("messaging.testMode", "messaging", "Test mode", "bool", "0",
    "While this is on, nothing is sent. Each message is written to the message log in /admin → Messages instead, "
    + "with the code showing, so you can try everything before you connect an account. Switch it off before real use.",
    "server/messaging.ts"),
  S("messaging.whatsappProvider", "messaging", "WhatsApp through", "select", "off", "", "server/messaging.ts", {
    options: [{ value: "off", label: "Off" }, { value: "meta", label: "Meta (WhatsApp Cloud API)" }, { value: "twilio", label: "Twilio" }, { value: "msg91", label: "MSG91" }],
  }),
  S("messaging.smsProvider", "messaging", "SMS through", "select", "off", "", "server/messaging.ts", {
    options: [{ value: "off", label: "Off" }, { value: "twilio", label: "Twilio" }, { value: "msg91", label: "MSG91" }],
  }),
  S("messaging.metaPhoneNumberId", "messaging", "Meta: phone number ID", "text", "",
    "From WhatsApp Manager → API setup. A long number, not the phone number itself.", "server/messaging.ts"),
  S("messaging.metaAccessToken", "messaging", "Meta: access token", "secret", "",
    "A permanent token from a system user with whatsapp_business_messaging. Encrypted and never shown again.",
    "server/messaging.ts", { sensitive: true }),
  S("messaging.metaCodeTemplate", "messaging", "Meta: code template", "text", "",
    "The name of an approved Authentication template with a copy-code button.", "server/messaging.ts"),
  S("messaging.metaLinkTemplate", "messaging", "Meta: message template", "text", "",
    "An approved Utility template with one body variable ({{1}}), used for messages that are not codes, such as a set-up link. "
    + "WhatsApp only lets a business start a conversation with a template.", "server/messaging.ts"),
  S("messaging.metaLanguage", "messaging", "Meta: template language", "text", "en",
    "The language code the templates were approved in, such as en or en_US.", "server/messaging.ts"),
  S("messaging.twilioAccountSid", "messaging", "Twilio: account SID", "text", "",
    "Starts with AC. From the Twilio console.", "server/messaging.ts"),
  S("messaging.twilioAuthToken", "messaging", "Twilio: auth token", "secret", "",
    "Encrypted and never shown again.", "server/messaging.ts", { sensitive: true }),
  S("messaging.twilioSmsFrom", "messaging", "Twilio: SMS from", "text", "",
    "A Twilio number such as +14155550123, or a sender ID such as ALAMOUDI. "
    + "In the UAE a sender ID must be registered first, or messages are blocked.", "server/messaging.ts"),
  S("messaging.twilioWhatsappFrom", "messaging", "Twilio: WhatsApp from", "text", "",
    "Your WhatsApp sender number on Twilio, such as +14155550123.", "server/messaging.ts"),
  S("messaging.twilioCodeContentSid", "messaging", "Twilio: code template SID", "text", "",
    "The Content SID (HX…) of an approved WhatsApp authentication template. The code is variable 1.", "server/messaging.ts"),
  S("messaging.twilioLinkContentSid", "messaging", "Twilio: message template SID", "text", "",
    "The Content SID (HX…) of an approved WhatsApp template with one variable, for messages that are not codes.",
    "server/messaging.ts"),
  S("messaging.msg91AuthKey", "messaging", "MSG91: auth key", "secret", "",
    "From the MSG91 dashboard → Authkey. Used for WhatsApp and SMS. Encrypted and never shown again.",
    "server/messaging.ts", { sensitive: true }),
  S("messaging.msg91WhatsappNumber", "messaging", "MSG91: WhatsApp number", "text", "",
    "The WhatsApp Business number connected in MSG91, with the country code, such as 971501234567.", "server/messaging.ts"),
  S("messaging.msg91CodeTemplate", "messaging", "MSG91: code template", "text", "",
    "The name of an approved WhatsApp Authentication template with a copy-code button.", "server/messaging.ts"),
  S("messaging.msg91LinkTemplate", "messaging", "MSG91: message template", "text", "",
    "The name of an approved WhatsApp Utility template with one body variable, for messages that are not codes.",
    "server/messaging.ts"),
  S("messaging.msg91Language", "messaging", "MSG91: template language", "text", "en",
    "The language code the WhatsApp templates were approved in, such as en or en_US.", "server/messaging.ts"),
  S("messaging.msg91SmsCodeTemplate", "messaging", "MSG91: SMS code template ID", "text", "",
    "The ID of an approved SMS template for codes, from MSG91 → SMS → Templates. Its sender ID is set on the template.",
    "server/messaging.ts"),
  S("messaging.msg91SmsTextTemplate", "messaging", "MSG91: SMS message template ID", "text", "",
    "The ID of an approved SMS template for messages that are not codes. Without one they are not sent by SMS.",
    "server/messaging.ts"),
  S("messaging.msg91SmsVariable", "messaging", "MSG91: SMS variable name", "text", "var1",
    "The variable both SMS templates use for the code or the message, as written in the template (##var1## is var1).",
    "server/messaging.ts"),
  S("messaging.vapidPublicKey", "messaging", "App notifications: public key", "text", "",
    "Made by \"Make keys\" in /admin → Messages. Changing it stops every device that has switched notifications on.",
    "server/messaging.ts"),
  S("messaging.vapidPrivateKey", "messaging", "App notifications: private key", "secret", "",
    "Made with the public key. Encrypted and never shown again.", "server/messaging.ts", { sensitive: true }),
  S("messaging.vapidSubject", "messaging", "App notifications: contact", "text", "",
    "A mailto: address or https: link the push services can reach you at, such as mailto:it@example.com.",
    "server/messaging.ts"),
  S("messaging.codeLength", "messaging", "Code length", "number", "6", "", "server/otp.ts", { unit: "digits" }),
  S("messaging.codeMinutes", "messaging", "A code lasts", "number", "10", "", "server/otp.ts", { unit: "minutes" }),
  S("messaging.codeMaxTries", "messaging", "Tries per code", "number", "5",
    "After this many wrong tries the code stops working and the person asks for a new one.", "server/otp.ts"),
  S("messaging.resendSeconds", "messaging", "Wait before a new code", "number", "60", "", "server/otp.ts", { unit: "seconds" }),
  S("messaging.maxPerHour", "messaging", "Most codes per person per hour", "number", "5", "", "server/otp.ts"),

  /* ----------------------------------------------------------- outreach */
  S("outreach.scorecardEnabled", "outreach", "Monthly scorecard", "bool", "0", "", "server/jobs.ts (monthly scorecard)"),
  S("outreach.scorecardDay", "outreach", "Scorecard day", "number", "5", "", "server/jobs.ts (monthly scorecard)"),
  S("outreach.followupReminders", "outreach", "Follow-up reminders", "bool", "1", "", "jobs: follow-up reminders"),

  /* ----------------------------------------------------------- security */
  S("auth.demoSignIns", "security", "Show demo sign-ins on the sign-in page", "bool", "1",
    "While the server holds a shared demo password (PF_DEMO_PASSWORD), the sign-in page lists the demo sign-ins and their password. Switch this off before real people use the site.",
    "account module: GET auth/demo, app/login"),
  S("auth.codeAtSignIn", "security", "Ask for a phone code at sign-in", "list", "",
    "Roles, separated by commas, that must enter a one-time code sent to their phone or app after their password (for example owner,accounts). Leave empty for none. The platform administrator is never asked, so the console cannot be locked out. Someone with an authenticator app uses that instead.",
    "account module"),
  S("security.passwordLength", "security", "Shortest password", "number", "10", "", "account module", { unit: "characters" }),
  S("security.lockoutAttempts", "security", "Lock after wrong attempts", "number", "5", "", "account module"),
  S("security.lockoutMinutes", "security", "Locked for", "number", "15", "", "account module", { unit: "minutes" }),
  S("security.sessionHours", "security", "Session lasts", "number", "12", "", "account module", { unit: "hours" }),
  S("security.twoFactorRoles", "security", "Roles that must use two-step", "list", "owner", "", "account module"),
  S("security.backupRemindDays", "security", "Remind when no backup has been downloaded for", "number", "7",
    "Railway keeps its own backups of the database. This is the copy kept somewhere else: /admin → Maintenance → Download a backup. The platform administrators are reminded once a day when the latest is older than this.", "jobs: backup check", { unit: "days" }),
  S("security.offsiteEnabled", "security", "Off-site copies", "bool", "0", "", "security module"),
  S("security.offsiteEndpoint", "security", "Off-site endpoint", "text", "", "", "security module"),
  S("security.offsiteBucket", "security", "Off-site bucket", "text", "", "", "security module"),
  S("security.offsiteKey", "security", "Off-site key", "secret", "", "", "security module", { sensitive: true }),
  S("security.offsiteKeep", "security", "Keep off-site copies", "number", "60", "", "security module", { unit: "days" }),

  /* ---------------------------------------------------------- dashboard */
  S("dashboard.figures.owner", "dashboard", "Today figures: Owner", "list", "fill_rate,counter_sales,stock_value,eo_provision,lines_lost,reorder_now", "", "Today page"),
  S("dashboard.figures.ops", "dashboard", "Today figures: Supply-chain manager", "list", "fill_rate,reorder_now,parts_at_risk,late_shipments,depot_cover,lines_lost", "", "Today page"),
  S("dashboard.figures.depot", "dashboard", "Today figures: Depot manager", "list", "fill_rate,depot_cover,parts_below_min,units_to_receive,late_shipments", "", "Today page"),
  S("dashboard.figures.branch", "dashboard", "Today figures: Branch manager", "list", "fill_rate,counter_sales,lines_lost,parts_below_min,my_open_tasks", "", "Today page"),
  S("dashboard.figures.sales", "dashboard", "Today figures: Sales manager", "list", "counter_sales,trade_sales,customers_no_order,over_credit,cores_outstanding,lines_lost", "", "Today page"),
  S("dashboard.figures.finance", "dashboard", "Today figures: Finance", "list", "stock_value,eo_provision,trade_sales,over_credit,returns_rate", "", "Today page"),
  S("dashboard.figures.counter", "dashboard", "Today figures: Counter staff", "list", "fill_rate,lines_lost,my_open_tasks", "", "Today page"),
  S("dashboard.figures.viewer", "dashboard", "Today figures: Viewer", "list", "fill_rate,counter_sales,stock_turn", "", "Today page"),
  S("dashboard.customerDropPct", "dashboard", "Customer drop threshold", "number", "15", "", "Today: needs attention", { unit: "%" }),
  S("dashboard.demandDropPct", "dashboard", "Demand drop threshold", "number", "10", "", "Today: in short", { unit: "%" }),
  S("dashboard.shipmentsFreshDays", "dashboard", "Shipments fresh for", "number", "14", "", "Today: freshness strip", { unit: "days" }),
  S("dashboard.planFreshHours", "dashboard", "Plan fresh for", "number", "36", "", "Today: freshness strip", { unit: "hours" }),

  /* ------------------------------------------------------------ regions */
  S("regions.list", "regions", "Regions", "list", "North,Central,East,West,South", "Always listed on Locations.", "locations module"),
  S("regions.currencies", "regions", "Currencies", "list", "AED,SAR,KWD,BHD,OMR,QAR", "", "fx module"),

  /* ----------------------------------------------------------- branding */
  S("branding.companyName", "branding", "Group name", "text", "ESSAY Group (Retail Division)", "The group's name, shown when no company is picked and on every export.", "shell, every export"),
  S("branding.productName", "branding", "Product name", "text", "ESSAY Control Center", "", "shell"),
  S("branding.brand", "branding", "Brand colour", "text", "#DA3B36", "The group red, off the ESSAY wordmark. Written onto <html> at request time; everything else derives from it.", "app/layout.tsx"),
  S("branding.brandInk", "branding", "Ink on the brand colour", "text", "#FFFFFF", "The only text colour allowed on the brand colour.", "app/layout.tsx"),
  S("branding.brandDeep", "branding", "Brand colour as text", "text", "#A8241F", "The same red, darkened so it reads as text, links and icons on white.", "app/layout.tsx"),
  S("branding.hideVendor", "branding", "Hide vendor name", "bool", "0", "", "shell footer"),
  S("branding.logoUrl", "branding", "Logo", "text", "/brands/essay.png", "The full lockup, shown on the sign-in page.", "sign-in"),
  S("branding.markUrl", "branding", "Square mark", "text", "/brands/essay-mark.png", "A square version for the menu and the app icon, where a wide lockup cannot be read.", "shell"),

  /* ------------------------------------------------------------------ ai */
  S("ai.enabled", "ai", "AI assistant", "bool", "1", "", "assistant module"),
  S("ai.provider", "ai", "Model provider", "select", "openrouter",
    "Which company's model answers. Changing it changes which key and model names are valid.", "server/ai.ts", {
    options: [
      { value: "openrouter", label: "OpenRouter (many models, some free)" },
      { value: "anthropic", label: "Claude (Anthropic)" },
      { value: "openai", label: "OpenAI" },
      { value: "gemini", label: "Gemini (Google)" },
    ],
  }),
  S("ai.apiKey", "ai", "API key", "secret", "",
    "The key for the provider above — sk-or-v1-… for OpenRouter, sk-ant-… for Claude, sk-… for OpenAI, AIza… for Gemini. "
    + "Encrypted at rest. You can leave this empty and put the key in the environment instead "
    + "(OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY); a key saved here wins over one there. "
    + "With no key at all the built-in answerer runs, which reads the figures but does not write prose.",
    "assistant module", { sensitive: true }),
  S("ai.questionModel", "ai", "Model for questions", "select", "nvidia/nemotron-3-ultra-550b-a55b:free",
    "The free ones cost nothing and are rate-limited instead of billed. Anything not on this list goes in "
    + "\"Custom model id\" below, which wins over this.",
    "assistant module", { options: MODEL_OPTIONS }),
  S("ai.insightModel", "ai", "Model for insights", "select", "nvidia/nemotron-3.5-lightning:free",
    "Insights are short and there are many of them, so a quick model suits them better than a clever one.",
    "insight module", { options: MODEL_OPTIONS }),
  S("ai.questionEffort", "ai", "Effort for questions", "select", "medium", "", "assistant module", {
    options: [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }],
  }),
  S("ai.insightEffort", "ai", "Effort for insights", "select", "low", "", "insight module", {
    options: [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }],
  }),
  S("ai.maxLookups", "ai", "Most look-ups per answer", "number", "30", "", "assistant module"),
  S("ai.monthlyCapUsd", "ai", "Monthly cap", "number", "0", "Zero means no cap.", "admin: AI usage", { unit: "USD" }),
  /* A cap in dollars never bites on a model that is free, and somebody would
     find that out by being cut off mid-afternoon by the provider with no idea
     why. Free models are rate-limited rather than billed, so the cap that
     matters is how many times a day we call one. */
  S("ai.dailyCallCap", "ai", "Most answers a day", "number", "200",
    "Counts every answer the model writes, whatever it cost. Free models are rate-limited rather than billed, "
    + "so this is the cap that bites on them — the money cap never will. Zero means no cap.",
    "admin: AI usage", { unit: "answers" }),
  S("ai.insightTtlHours", "ai", "Keep page insights", "number", "12", "", "insight module", { unit: "hours" }),
  S("ai.fallbackModel", "ai", "Fallback model", "text", "nvidia/nemotron-3.5-lightning:free",
    "Used when the model above will not answer. Leave it empty to fall back to the built-in answerer instead.",
    "assistant module"),
  S("ai.customModelId", "ai", "Custom model id", "text", "", "", "assistant module"),
  S("ai.apiBase", "ai", "API address", "text", "",
    "Leave empty to use the provider's own address. Set it only for a proxy or a compatible endpoint.",
    "server/ai.ts"),

  /* ------------------------------------------------------------ planning */
  S("planning.reviewDays", "planning", "Review cycle", "number", "7", "", "lib/domain/replenish.ts", { unit: "days" }),
  S("planning.syncLeadTimes", "planning", "Keep the default lead time in step with production plus transit", "bool", "1", "", "jobs: lead-time sync"),
  S("planning.serviceA", "planning", "Service target: class A", "number", "98", "", "lib/domain/replenish.ts", { unit: "%" }),
  S("planning.serviceB", "planning", "Service target: class B", "number", "95", "", "lib/domain/replenish.ts", { unit: "%" }),
  S("planning.serviceC", "planning", "Service target: class C", "number", "90", "", "lib/domain/replenish.ts", { unit: "%" }),
  S("planning.serviceD", "planning", "Service target: class D", "number", "85", "", "lib/domain/replenish.ts", { unit: "%" }),
  S("planning.historyMonths", "planning", "History months", "number", "0", "Zero means all of it.", "lib/domain/forecast.ts", { unit: "months" }),
];

export const SETTING_BY_KEY: Record<string, SettingDef> =
  Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d]));

export const SETTING_DEFAULTS: Record<string, string> =
  Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d.default]));
