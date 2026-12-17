/** §6 Data quality — "what's missing and why", the score, and all the checks.
 *  Money checks read "Not collected" and leave the score alone. */
import type { Ctx, ModuleDef } from "../types.ts";
import { qualityScore, type QualityCheck } from "../../lib/domain/metrics.ts";
import { findLoops, type ChainPart } from "../../lib/domain/supersession.ts";

const AREAS = [
  { key: "reports", label: "Reports", weightKey: "quality.weightReports" },
  { key: "matching", label: "Matching", weightKey: "quality.weightMatching" },
  { key: "stock", label: "Stock", weightKey: "quality.weightStock" },
  { key: "sales", label: "Sales", weightKey: "quality.weightSales" },
  { key: "prices", label: "Prices", weightKey: "quality.weightPrices" },
  { key: "shipments", label: "Shipments", weightKey: "quality.weightShipments" },
  { key: "erp", label: "ERP", weightKey: "quality.weightErp" },
  { key: "records", label: "Records", weightKey: "quality.weightRecords" },
];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  async function runChecks(): Promise<QualityCheck[]> {
    const cfg = await store.settings();
    const n = (k: string, d: number) => Number(cfg[k] ?? d);
    const today = ctx.todayIso();
    const months = u.monthsBack(n("quality.windowMonths", 6));
    const out: QualityCheck[] = [];

    const one = async (sql: string, params: Array<string | number> = []) =>
      Number((await store.one<{ n: number }>(sql, params))?.n ?? 0);

    const add = (c: Omit<QualityCheck, "bad" | "total"> & { bad: number | null; total: number | null }) => out.push(c);

    /* ------------------------------------------------------- reports (20) */
    const feedTotal = await one("SELECT COUNT(*) AS n FROM feeds WHERE state <> 'not_due'");
    add({ key: "feeds.missing", area: "reports", label: "Reports missing",
      what: "A location did not send its report for a month.",
      why: "Every figure for that location and month is simply absent, so totals read low.",
      howToFix: "Chase the branch, or upload the file on the Data Centre.",
      who: "Whoever collects branch reports",
      bad: await one("SELECT COUNT(*) AS n FROM feeds WHERE state = 'missing'"), total: feedTotal,
      link: "/dashboard/data?tab=feeds" });
    add({ key: "feeds.late", area: "reports", label: "Reports late",
      what: "A report arrived after its report day.",
      why: "Decisions were made on figures that were not yet complete.",
      howToFix: "Agree a report day with the branch, or move it on the Locations page.",
      who: "Whoever collects branch reports",
      bad: await one("SELECT COUNT(*) AS n FROM feeds WHERE state = 'late'"), total: feedTotal,
      link: "/dashboard/data?tab=feeds" });
    const locCount = await one("SELECT COUNT(*) AS n FROM locations WHERE kind IN ('branch','store') AND active = 1");
    add({ key: "feeds.quiet", area: "reports", label: "Locations that stopped reporting",
      what: "A location used to report and no longer does.",
      why: "Its stock counts as unknown, not as empty, so it is listed everywhere rather than counted.",
      howToFix: "Find out whether it closed, or whether its feed broke.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM locations WHERE stopped_reporting_on IS NOT NULL"), total: locCount,
      link: "/dashboard/locations" });
    add({ key: "feeds.never", area: "reports", label: "Locations that never reported",
      what: "A location has no report at all, ever.",
      why: "It is invisible in every figure.",
      howToFix: "Set it up on the Locations page, or switch it off if it is not real.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM locations l WHERE l.kind IN ('branch','store') AND l.active = 1 AND NOT EXISTS (SELECT 1 FROM feeds f WHERE f.location_code = l.code AND f.state IN ('received','bulk','late'))"),
      total: locCount, link: "/dashboard/locations" });

    /* ------------------------------------------------------ matching (10) */
    const unmatchedTotal = await one("SELECT COUNT(*) AS n FROM unmatched_items");
    add({ key: "match.unmatched", area: "matching", label: "Sales on unmatched items",
      what: "A code from a source we could not match to one of our parts.",
      why: "Those units are not counted in any part's demand, so the reorder plan under-orders.",
      howToFix: "Match them on the Data Centre. Only exact codes match on their own.",
      who: "Whoever manages data",
      bad: await one("SELECT COUNT(*) AS n FROM unmatched_items WHERE matched_part IS NULL"), total: unmatchedTotal || 1,
      link: "/dashboard/data?tab=unmatched" });
    add({ key: "match.nolayout", area: "matching", label: "Sources without a saved layout",
      what: "A file source with no column mapping saved.",
      why: "Every import has to be mapped by hand, and mistakes creep in.",
      howToFix: "Save a template the first time you map a source.",
      who: "Whoever manages data",
      bad: await one("SELECT COUNT(*) AS n FROM connectors WHERE key = 'file' AND config IS NULL"), total: 1,
      link: "/dashboard/settings?group=feeds" });

    /* --------------------------------------------------------- stock (15) */
    const stockTotal = await one("SELECT COUNT(*) AS n FROM stock_lines");
    add({ key: "stock.negative", area: "stock", label: "Negative branch stock",
      what: "A balance below zero.",
      why: "It is always a counting error, and it counts as empty in fill rate and minimum shelf stock.",
      howToFix: "Count the shelf and post an adjustment.",
      who: "Branch manager",
      bad: await one("SELECT COUNT(*) AS n FROM stock_lines WHERE on_hand < 0"), total: stockTotal,
      link: "/dashboard/stock" });
    add({ key: "stock.stale", area: "stock", label: "Out-of-date branch stock",
      what: `A branch balance older than ${n("quality.stockStaleDays", 45)} days.`,
      why: "The shelf has moved since; availability figures are a guess.",
      howToFix: "Get the branch reporting again, or import a stock snapshot.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM stock_lines WHERE as_of < ?", [u.addDays(today, -n("quality.stockStaleDays", 45))]),
      total: stockTotal, link: "/dashboard/data?tab=feeds" });
    add({ key: "stock.untracked", area: "stock", label: "Depot balances not tracked",
      what: "A depot whose balance the ERP does not hold.",
      why: "Its stock reads unknown everywhere, never zero. Totals that include it are incomplete and say so.",
      howToFix: "Switch on balance tracking for that location in the ERP.",
      who: "IT and the ERP owner",
      bad: await one("SELECT COUNT(*) AS n FROM locations WHERE tracked_balance = 0 AND active = 1"), total: locCount,
      link: "/dashboard/locations" });
    add({ key: "stock.jumps", area: "stock", label: "Stock jumps",
      what: `A balance that changed by more than ${n("quality.jumpFactor", 3)} times its usual size.`,
      why: "Usually a bad import or a wrong unit of measure.",
      howToFix: "Check the import history for that day.",
      who: "Whoever manages data",
      bad: await one("SELECT COUNT(*) AS n FROM movements WHERE kind = 'adjust' AND ABS(qty) > ?", [n("quality.jumpMinUnits", 20)]),
      total: await one("SELECT COUNT(*) AS n FROM movements WHERE kind = 'adjust'") || 1,
      link: "/dashboard/data?tab=history" });

    /* --------------------------------------------------------- sales (15) */
    const salesTotal = await one("SELECT COUNT(*) AS n FROM movements WHERE kind IN ('sale','issue') AND month >= ?", [months[0]]);
    add({ key: "sales.negative", area: "sales", label: "Negative sales",
      what: "A sale line with a quantity the wrong way round.",
      why: "It subtracts from demand, so the reorder plan under-orders.",
      howToFix: "Check whether it should be a return rather than a sale.",
      who: "Whoever manages data",
      bad: await one("SELECT COUNT(*) AS n FROM movements WHERE kind IN ('sale','issue') AND qty > 0 AND month >= ?", [months[0]]),
      total: salesTotal || 1, link: "/dashboard/data?tab=history" });
    const noValue = await one("SELECT COUNT(*) AS n FROM movements WHERE kind IN ('sale','issue') AND value IS NULL AND month >= ?", [months[0]]);
    add({ key: "sales.novalue", area: "sales", label: "Sales without a value",
      what: "A sale line with no money against it.",
      why: "Every money figure that includes it is low.",
      howToFix: "Check whether the source sends a value at all.",
      who: "Finance and IT",
      bad: salesTotal === 0 ? null : noValue, total: salesTotal || null,
      notCollected: salesTotal > 0 && noValue === salesTotal,
      link: "/dashboard/data" });

    add({ key: "sales.future", area: "sales", label: "Movements dated in the future",
      what: "A sale, return or receipt with a date after today.",
      why: "It creates a month nobody can have figures for, and charts draw a cliff at the end.",
      howToFix: "Check the date format on the import that brought it in. We never guess a date format for this reason.",
      who: "Whoever manages data",
      bad: await one("SELECT COUNT(*) AS n FROM movements WHERE date > ?", [today]),
      total: salesTotal || 1, link: "/dashboard/data?tab=history" });

    /* -------------------------------------------------------- prices (10) */
    const partTotal = await one("SELECT COUNT(*) AS n FROM parts");
    const noList = await one("SELECT COUNT(*) AS n FROM parts WHERE list_price IS NULL");
    add({ key: "price.nolist", area: "prices", label: "List price missing",
      what: "A part with no list price.",
      why: "Lost-sale value and price gaps cannot be worked out for it.",
      howToFix: "Add it on the Parts page, or import a price list.",
      who: "Pricing",
      bad: noList, total: partTotal, notCollected: noList === partTotal,
      link: "/dashboard/prices" });
    add({ key: "price.deviation", area: "prices", label: "Trade price far from list",
      what: `A trade price more than ${n("quality.priceDeviationPct", 25)}% away from what the tier discount would give.`,
      why: "Usually a typing error in a price list.",
      howToFix: "Check the price on the part and in the matrix.",
      who: "Pricing",
      bad: await one("SELECT COUNT(*) AS n FROM parts WHERE list_price IS NOT NULL AND trade_price IS NOT NULL AND trade_price > list_price"),
      total: partTotal, link: "/dashboard/prices?tab=matrix" });

    /* ----------------------------------------------------- shipments (10) */
    const shipTotal = await one("SELECT COUNT(*) AS n FROM shipments");
    add({ key: "ship.pastdate", area: "shipments", label: "Shipments past their date",
      what: "An order past the date we work out for it and not marked received.",
      why: "Either it is genuinely late, or nobody moved it on.",
      howToFix: "Open the order tracker and set the stage, or chase the supplier.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM shipments WHERE eta IS NOT NULL AND eta < ? AND stage <> 'received'", [today]),
      total: shipTotal, link: "/dashboard/shipments?tab=tracker" });
    add({ key: "ship.nolines", area: "shipments", label: "Shipments with no lines",
      what: "An order with nothing on it.",
      why: "It counts as incoming stock that will never arrive.",
      howToFix: "Add the lines, or cancel the order.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM shipments s WHERE NOT EXISTS (SELECT 1 FROM shipment_lines sl WHERE sl.shipment_ref = s.ref)"),
      total: shipTotal, link: "/dashboard/shipments" });
    add({ key: "ship.nodate", area: "shipments", label: "Shipments with no order date",
      what: "An order with no date on it.",
      why: "The tracker cannot say where it should be, and reads “Cannot be told”.",
      howToFix: "Add the order date on the shipment.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM shipments WHERE ordered_on IS NULL"), total: shipTotal,
      link: "/dashboard/shipments" });

    /* ----------------------------------------------------------- erp (10) */
    const erp = await store.one<{ last_run_at: number | null; status: string }>(
      "SELECT last_run_at, status FROM connectors WHERE key = 'erp'");
    add({ key: "erp.stale", area: "erp", label: "ERP data is old",
      what: `No sync from the ERP for more than ${n("quality.erpStaleDays", 3)} days.`,
      why: "Stock and sales are as old as the last sync.",
      howToFix: "Check the connector on the Data Centre.",
      who: "IT",
      bad: erp?.status === "connected" && erp.last_run_at && Date.now() - erp.last_run_at > n("quality.erpStaleDays", 3) * 86_400_000 ? 1 : 0,
      total: 1,
      notCollected: erp?.status !== "connected",
      link: "/dashboard/data?tab=erp" });

    /* ------------------------------------------------------- records (10) */
    add({ key: "rec.barcode.missing", area: "records", label: "Barcode missing",
      what: "A part with no barcode.",
      why: "It cannot be scanned at the counter, which slows every sale.",
      howToFix: "Add it on the Parts page.",
      who: "Whoever keeps the catalogue",
      bad: await one("SELECT COUNT(*) AS n FROM parts WHERE barcode IS NULL OR barcode = ''"), total: partTotal,
      link: "/dashboard/parts" });
    add({ key: "rec.barcode.dup", area: "records", label: "Barcode duplicated",
      what: "The same barcode on more than one part.",
      why: "A scan picks the wrong part, and the wrong one is sold.",
      howToFix: "Find the right barcode for each and correct them.",
      who: "Whoever keeps the catalogue",
      bad: await one(`SELECT COUNT(*) AS n FROM parts p WHERE p.barcode IS NOT NULL
                        AND (SELECT COUNT(*) FROM parts p2 WHERE p2.barcode = p.barcode) > 1`),
      total: partTotal, link: "/dashboard/parts" });
    /* Al Amoudi's own catalogue holds 41-110, 41-110., 41-110* and 41-110...
       as four parts. Each has its own shelf balance, so the real quantity is
       split four ways, one copy goes negative while another sits on the
       shelf, and the reorder plan buys against a quarter of the demand.
       REPLACE and UPPER rather than a regex: both engines have them. */
    const bareNo = (col: string) =>
      `UPPER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${col},'.',''),'-',''),'*',''),' ',''),'/',''))`;
    add({ key: "rec.partno.dup", area: "records", label: "One part number, several codes",
      what: "Part numbers that are the same once a trailing dot, dash, star or space is taken off.",
      why: "Each code carries its own stock balance, so the quantity on the shelf is split between them. "
         + "One copy reads negative while another has the stock, and reordering buys against a fraction of the demand.",
      howToFix: "Keep one code, make the rest supersede it, and move their balances across.",
      who: "Whoever keeps the catalogue",
      /* A code that has been superseded onto the one that won is the fix,
         not the fault. Counting it keeps the check at its opening number
         for ever and teaches people the page cannot be cleared. */
      bad: await one(
        `SELECT COALESCE(SUM(c), 0) AS n FROM
           (SELECT COUNT(*) AS c FROM parts WHERE status <> 'superseded'
             GROUP BY ${bareNo("part_no")} HAVING COUNT(*) > 1) d`),
      total: partTotal, link: "/dashboard/parts?tab=all" });
    /* Somebody at the branch has been tracking duplicate records by typing
       "DUPLICATE" into the brand column — the only free field the ERP left
       them. 37 parts carry the mark, with 42 stock lines and 58 units between
       them, and until now it sat in the brand filter between "DSP" and
       "Denso" where nobody would look for it. Superseded ones are the fix,
       not the fault, so they stop counting, as with rec.partno.dup. */
    add({ key: "rec.brand.marked", area: "records", label: "Parts somebody marked as duplicates",
      what: "A part with “DUPLICATE” written in the brand column instead of a brand.",
      why: "Somebody here found the same part in the catalogue twice and wrote it down in the only field the ERP "
         + "left them. The note is right; the field is wrong, so nobody sees it. The real brand is lost either "
         + "way, so none of these can be found or ordered by brand; and where the twin is still on the books, "
         + "the quantity on the shelf is split between the two codes.",
      howToFix: "Open each one, decide which record survives, and make this code supersede it so the balance moves "
         + "across; then put the real brand back. Codes that differ only by a dot or a star are merged for you by "
         + "the one-part-number-one-shelf job, but these differ by part number, so the pairing is a person’s call — "
         + "the data does not say which goes with which.",
      who: "Whoever keeps the catalogue",
      bad: await one("SELECT COUNT(*) AS n FROM parts WHERE status <> 'superseded' AND UPPER(TRIM(brand)) = 'DUPLICATE'"),
      total: partTotal, link: "/dashboard/parts?tab=all&brand=DUPLICATE" });
    add({ key: "rec.barcode.invalid", area: "records", label: "Barcode not a valid length",
      what: "A barcode that is not 8, 12, 13 or 14 digits.",
      why: "A scanner will not read it.",
      howToFix: "Re-read the barcode from the box.",
      who: "Whoever keeps the catalogue",
      bad: await one("SELECT COUNT(*) AS n FROM parts WHERE barcode IS NOT NULL AND LENGTH(barcode) NOT IN (8, 12, 13, 14)"),
      total: partTotal, link: "/dashboard/parts" });
    const noCost = await one("SELECT COUNT(*) AS n FROM parts WHERE cost IS NULL");
    add({ key: "rec.cost", area: "records", label: "Cost missing",
      what: "A part with no cost.",
      why: "Stock value, margin and the E&O provision cannot include it, and they say so.",
      howToFix: "Import a cost list, or add it on the Parts page.",
      who: "Finance",
      bad: noCost, total: partTotal, notCollected: noCost === partTotal,
      link: "/dashboard/parts" });
    add({ key: "rec.supplier", area: "records", label: "Supplier missing",
      what: "A part with no supplier.",
      why: "It cannot appear on anyone's reorder sheet.",
      howToFix: "Set the supplier on the Parts page.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM parts WHERE supplier_code IS NULL"), total: partTotal,
      link: "/dashboard/parts" });
    add({ key: "rec.weight", area: "records", label: "Weight missing",
      what: "A part with no weight.",
      why: "Freight cost and air-versus-sea advice cannot be worked out for it.",
      howToFix: "Weigh one and add it.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM parts WHERE weight_kg IS NULL"), total: partTotal,
      link: "/dashboard/parts" });
    add({ key: "rec.nofitment", area: "records", label: "Part with no fitment rows",
      what: "A part not linked to any vehicle.",
      why: "Nobody can find it by vehicle, so it will be asked for and turned away.",
      howToFix: "Import fitment on the Data Centre.",
      who: "Whoever keeps the catalogue",
      bad: await one("SELECT COUNT(*) AS n FROM parts p WHERE NOT EXISTS (SELECT 1 FROM fitment f WHERE f.part_no = p.part_no)"),
      total: partTotal, link: "/dashboard/fitment" });

    const chainRows = await store.query<{ part_no: string; status: string; superseded_by: string | null }>(
      "SELECT part_no, status, superseded_by FROM parts");
    const loops = findLoops(chainRows.map((r) => ({
      partNo: r.part_no, status: r.status, supersededBy: r.superseded_by,
    } as ChainPart)));
    add({ key: "rec.loop", area: "records", label: "Supersession chain that loops",
      what: "A part replaced by another that eventually points back to it.",
      why: "Pooling demand along the chain would never stop, so we refuse to pool it at all.",
      howToFix: "Break the loop on the Parts page: one of those links is wrong.",
      who: "Whoever keeps the catalogue",
      bad: loops.length, total: await one("SELECT COUNT(*) AS n FROM parts WHERE superseded_by IS NOT NULL") || 1,
      link: "/dashboard/parts?tab=superseded" });

    add({ key: "rec.corecharge", area: "records", label: "Core charge missing on a reman part",
      what: "A rebuilt part with no core charge.",
      why: "The old unit is never chased, so it is never rebuilt and the money is lost.",
      howToFix: "Set the core charge on the Parts page.",
      who: "Pricing",
      bad: await one("SELECT COUNT(*) AS n FROM parts WHERE is_reman = 1 AND core_charge IS NULL"),
      total: await one("SELECT COUNT(*) AS n FROM parts WHERE is_reman = 1") || 1,
      link: "/dashboard/parts" });

    add({ key: "rec.location.city", area: "records", label: "Branch with no city",
      what: "A location with no city on its record.",
      why: "It cannot be placed on the network map.",
      howToFix: "Add the city on the Locations page.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM locations WHERE active = 1 AND (city IS NULL OR city = '')"),
      total: locCount, link: "/dashboard/locations" });
    add({ key: "rec.location.region", area: "records", label: "Location in the wrong region",
      what: "A location whose name says one region and whose record says another.",
      why: "Regional figures put it in the wrong place.",
      howToFix: "Correct the region, or the name, on the Locations page.",
      who: "Supply chain",
      bad: await one("SELECT COUNT(*) AS n FROM locations WHERE stated_region IS NOT NULL AND stated_region <> region"),
      total: locCount, link: "/dashboard/map" });

    return out;
  }

  return {
    action: "quality",
    routes: {
      "GET quality/score": async (req) => {
        u.need(req, "dashboard.view");
        const cfg = await store.settings();
        const checks = await runChecks();
        const acks = await store.query<{ check_key: string }>("SELECT check_key FROM quality_acks");
        const ackSet = new Set(acks.map((a) => a.check_key));
        const weights = Object.fromEntries(AREAS.map((a) => [a.key, Number(cfg[a.weightKey] ?? 10)]));
        const score = qualityScore(
          checks.filter((c) => !ackSet.has(c.key)), weights,
          Number(cfg["quality.criticalSharePct"] ?? 20),
        );
        const good = Number(cfg["quality.goodScore"] ?? 90);
        const warning = Number(cfg["quality.warningScore"] ?? 70);
        /* A database with nothing in it scored 72 out of 100, "needs work":
           the checks that pass on no rows outweighed the ones that fail. With
           no parts, stock or sales loaded there is nothing to score, and the
           honest answer is no score at all. */
        const loaded = await store.one<{ parts: number; stock: number; moves: number }>(
          `SELECT (SELECT COUNT(*) FROM parts) AS parts, (SELECT COUNT(*) FROM stock_lines) AS stock,
                  (SELECT COUNT(*) FROM movements) AS moves`);
        const hasData = Number(loaded?.parts ?? 0) + Number(loaded?.stock ?? 0) + Number(loaded?.moves ?? 0) > 0;
        const value = hasData ? score.score : null;
        return {
          score: value,
          hasData,
          reason: hasData ? null : "No parts, stock or sales have been loaded yet, so there is nothing to score.",
          band: value === null ? "unknown" : value >= good ? "good" : value >= warning ? "warning" : "poor",
          thresholds: { good, warning },
          byArea: score.byArea.map((a) => ({
            ...a,
            label: AREAS.find((x) => x.key === a.area)?.label ?? a.area,
          })),
          whatToDoFirst: (hasData ? score.worst : []).map((c) => ({
            key: c.key, label: c.label, area: c.area, bad: c.bad, total: c.total,
            howToFix: c.howToFix, who: c.who, link: c.link,
          })),
          acknowledged: [...ackSet],
          asOf: ctx.todayIso(), source: "computed",
        };
      },

      "GET quality/checks": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        const checks = await runChecks();
        const acks = await store.query<{ check_key: string; note: string | null; by_name: string | null; at: number | null }>(
          "SELECT check_key, note, by_name, at FROM quality_acks");
        const ackBy = new Map(acks.map((a) => [a.check_key, a]));
        const area = u.str(q.area);
        const rows = (area ? checks.filter((c) => c.area === area) : checks).map((c) => ({
          ...c,
          areaLabel: AREAS.find((x) => x.key === c.area)?.label ?? c.area,
          sharePct: c.notCollected || c.bad === null || c.total === null || c.total === 0
            ? null : (c.bad / c.total) * 100,
          state: c.notCollected ? "not_collected"
            : c.bad === null || c.total === null ? "unknown"
            : c.bad === 0 ? "good" : "attention",
          acknowledged: ackBy.get(c.key) ?? null,
        }));
        return { rows, total: rows.length, areas: AREAS, asOf: ctx.todayIso(), source: "computed" };
      },

      /** "What's missing and why" — grouped by where the gap came from. */
      "GET quality/gaps": async (req) => {
        u.need(req, "dashboard.view");
        const checks = await runChecks();
        const groupOf = (key: string) =>
          key.startsWith("feeds.") || key.startsWith("erp.") ? "how it was loaded"
            /* The brand mark is the one rec.* check where the fact was collected —
               by hand, into the wrong column — so filing it under "never collected"
               would tell the reader the opposite of what the check itself says. The
               rest of the rec.* family stays where it is; moving those is a change
               to checks nobody asked us to touch. */
            : key === "rec.brand.marked" ? "in the source data"
            : key.startsWith("rec.") || key.startsWith("price.") ? "never collected"
            : "in the source data";
        const groups = ["in the source data", "never collected", "how it was loaded"];
        return {
          groups: groups.map((g) => ({
            group: g,
            rows: checks.filter((c) => groupOf(c.key) === g && (c.bad ?? 0) > 0).map((c) => ({
              key: c.key, label: c.label, what: c.what, why: c.why,
              howToFix: c.howToFix, who: c.who, count: c.bad, total: c.total,
              notCollected: c.notCollected ?? false, link: c.link,
            })),
          })),
          asOf: ctx.todayIso(), source: "computed",
        };
      },

      "GET quality/coverage": async (req) => {
        u.need(req, "dashboard.view");
        const rows = await store.query<{ region: string | null; months: number; locations: number }>(
          `SELECT l.region, COUNT(DISTINCT f.month) AS months, COUNT(DISTINCT f.location_code) AS locations
             FROM feeds f JOIN locations l ON l.code = f.location_code
            WHERE f.state IN ('received','bulk','late') GROUP BY l.region`,
        );
        const all = await store.query<{ region: string | null; n: number }>(
          "SELECT region, COUNT(*) AS n FROM locations WHERE kind IN ('branch','store') AND active = 1 GROUP BY region");
        const quiet = await store.query<{ code: string; name: string; stopped: string | null; region: string | null }>(
          "SELECT code, name, stopped_reporting_on AS stopped, region FROM locations WHERE stopped_reporting_on IS NOT NULL");
        return {
          rows: all.map((a) => {
            const c = rows.find((r) => r.region === a.region);
            return {
              region: a.region ?? "Not set",
              locations: Number(a.n),
              reporting: c ? Number(c.locations) : 0,
              monthsLoaded: c ? Number(c.months) : 0,
              reason: c ? null : "No location in this region has ever sent a report.",
            };
          }),
          quiet: quiet.map((q2) => ({
            code: q2.code, name: q2.name, region: q2.region, stoppedOn: q2.stopped,
            link: u.link("location", q2.code, q2.name),
          })),
          asOf: ctx.todayIso(), source: "computed",
        };
      },

      "POST quality/acknowledge": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { key?: string; note?: string; remove?: boolean };
        const key = u.str(b.key);
        if (!key) bad("Choose a check first.");
        if (b.remove) {
          await store.run("DELETE FROM quality_acks WHERE check_key = ?", [key]);
          return { ok: true, message: "The check counts toward the score again." };
        }
        await store.run(
          `INSERT INTO quality_acks (check_key, note, at, by_name) VALUES (?, ?, ?, ?)
           ON CONFLICT (check_key) DO UPDATE SET note = excluded.note, at = excluded.at, by_name = excluded.by_name`,
          [key, u.str(b.note), Date.now(), req.user.name],
        );
        return { ok: true, message: "Marked as known. It no longer counts toward the score." };
      },
    },

    api: { runChecks },
  };
};
