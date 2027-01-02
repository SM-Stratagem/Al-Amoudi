/** §6 Data Centre — feeds, uploads, ERP, unmatched items, history, export. */
import { createHash } from "node:crypto";
import type { Ctx, ModuleDef } from "../types.ts";
import { bareCode, indexByBareCode, matchPartCode } from "../../lib/domain/partcode.ts";
import {
  CONNECTOR, FILE_KINDS, MAX_ROWS, ensureWisdomConnector, fileRow, noteStoreSync, publishRows, queueUnmatched,
  stageOutcomes, undoImport, type PublishResult,
} from "../ingest.ts";
import { repriceLedger } from "../amoudi.ts";
import { stripCostColumns } from "./exporter.ts";
import { featuresOff } from "../../lib/domain/features.ts";

const SOURCES = ["wisdom", "erp", "counter", "file", "shipments"];
const DATE_FORMATS = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "none"];

/* What each table may be downloaded by, and how it is scoped. `export` says
   a person may download; the view permission says what they may see. HR
   holds export for its own files and was downloading the sales ledger, with
   cost, and every customer's credit. */
const EXPORTS: Record<string, {
  perm: string;
  /** As in exporter.ts: switched off in /admin, its table goes too. */
  feature?: string;
  sql?: string;
  scope?: { col: string; by: "location" | "customer"; allowNull?: boolean };
  company?: (marks: string) => string;
  /** As in exporter.ts: only for somebody who sees the company's every shop. */
  wholeCompany?: boolean;
}> = {
  /* The catalogue is neither sales nor credit, and its cost column goes
     for anyone without cost.view: anyone who may download may have it. */
  parts: { feature: "parts", perm: "export" },
  fitment: { feature: "parts", perm: "export" },
  vehicles: { feature: "parts", perm: "export" },
  suppliers: { feature: "suppliers", perm: "stock.view" },
  locations: { perm: "dashboard.view", scope: { col: "code", by: "location" } },
  customers: { feature: "customers", perm: "sales.view", scope: { col: "code", by: "customer" } },
  customer_sites: { feature: "customers", perm: "sales.view", scope: { col: "customer_code", by: "customer" } },
  stock_lines: { feature: "stock", perm: "stock.view", scope: { col: "location_code", by: "location" } },
  stock_age: { feature: "stock", perm: "stock.view", scope: { col: "location_code", by: "location" } },
  movements: { feature: "sales", perm: "sales.view", scope: { col: "location_code", by: "location" } },
  fact_month: { feature: "sales", perm: "sales.view", scope: { col: "location_code", by: "location" } },
  lost_sales: { feature: "lostsales", perm: "sales.view", scope: { col: "location_code", by: "location" } },
  cores: { feature: "returns", perm: "sales.view", scope: { col: "location_code", by: "location" } },
  shipments: { feature: "shipments", perm: "shipments.view", scope: { col: "destination", by: "location" } },
  shipment_lines: {
    feature: "shipments",
    perm: "shipments.view",
    sql: "SELECT sl.* FROM shipment_lines sl JOIN shipments s ON s.ref = sl.shipment_ref",
    scope: { col: "s.destination", by: "location" },
  },
  plan_lines: { feature: "ordering", perm: "replenishment.view", scope: { col: "location_code", by: "location" } },
  /* A rule with no store covers every store there is, so it is everyone's. */
  msl_rules: { feature: "stock", perm: "stock.view", scope: { col: "location_code", by: "location", allowNull: true } },
  budgets: { feature: "budgets", perm: "sales.view", company: (m) => `dimension = 'company' AND key IN (${m})` },
  running_costs: { feature: "budgets", perm: "budgets.edit", wholeCompany: true, company: (m) => `company_code IN (${m})` },
};

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "data",
    routes: {
      "GET data/feeds": async (req, _res, q) => {
        u.needAny(req, ["data.upload", "data.manage", "export", "dashboard.view"]);
        const scope = await u.locationScope(req);
        const months = u.monthsBack(24);
        const source = u.str(q.source);

        const rows = await store.query<{ source: string; location_code: string | null; month: string; state: string; received_on: string | null; rows_in: number | null }>(
          `SELECT f.source, f.location_code, f.month, f.state, f.received_on, f.rows_in
             FROM feeds f WHERE f.month >= ?${source ? " AND f.source = ?" : ""}${scope.clause("f.location_code")}`,
          [months[0], ...(source ? [source] : []), ...scope.params],
        );
        const locs = await store.query<{ code: string; name: string; kind: string; region: string | null }>(
          `SELECT code, name, kind, region FROM locations WHERE kind IN ('branch','store') AND active = 1${scope.clause("code")} ORDER BY kind, code`,
          scope.params,
        );

        const grid = locs.map((l) => ({
          code: l.code, name: l.name, kind: l.kind, region: l.region,
          cells: months.map((m) => {
            const f = rows.find((r) => r.location_code === l.code && r.month === m && (!source || r.source === source));
            return {
              month: m,
              state: f?.state ?? "not_started",
              receivedOn: f?.received_on ?? null,
              rowsIn: f?.rows_in ?? null,
            };
          }),
        }));

        const counts: Record<string, number> = {};
        for (const r of rows) counts[r.state] = (counts[r.state] ?? 0) + 1;

        return { months, sources: SOURCES, source: source ?? null, grid, counts, total: grid.length, asOf: ctx.todayIso(), source_: "computed" };
      },

      "GET data/unmatched": async (req, _res, q) => {
        u.needAny(req, ["data.manage", "data.upload"]);
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, source, external_code, description, units, suggested_part, confidence, first_seen, matched_part
             FROM unmatched_items WHERE matched_part IS NULL
            ORDER BY CASE WHEN units IS NULL THEN 1 ELSE 0 END, units DESC, id
            LIMIT ? OFFSET ?`, [limit, offset],
        );
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched_items WHERE matched_part IS NULL");
        const matched = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched_items WHERE matched_part IS NOT NULL");
        /* The units sitting out of the figures, across the whole list — not
           just the page being read. Some feeds send a code without a
           quantity, so count those separately rather than add them in as
           noughts and make the number look smaller than it is. */
        const units = await store.one<{ total: number | null; unknown: number | null }>(
          `SELECT SUM(units) AS total, SUM(CASE WHEN units IS NULL THEN 1 ELSE 0 END) AS unknown
             FROM unmatched_items WHERE matched_part IS NULL`);
        const stillToMatch = Number(total?.n ?? 0);
        return {
          rows: rows.map((r) => ({
            id: r.id, source: r.source, externalCode: r.external_code, description: r.description,
            units: r.units === null ? null : Number(r.units),
            suggestedPart: r.suggested_part,
            confidence: r.confidence === null ? null : Number(r.confidence),
            firstSeen: r.first_seen,
            autoMatch: r.confidence !== null && Number(r.confidence) >= 0.99,
          })),
          total: stillToMatch,
          matched: Number(matched?.n ?? 0),
          unitsTotal: stillToMatch === 0 ? 0
            : units?.total === null || units?.total === undefined ? null : Number(units.total),
          unitsUnknown: Number(units?.unknown ?? 0),
          unitsReason: stillToMatch > 0 && (units?.total === null || units?.total === undefined)
            ? "Not one of these codes arrived with a quantity on it, so there is nothing to add up."
            : null,
          note: "Only an exact code or barcode matches on its own. Everything else is a suggestion for a person to approve.",
        };
      },

      "POST data/unmatched": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { ids?: number[]; partNo?: string; autoExact?: boolean };
        if (b.autoExact) {
          const rows = await store.query<{ id: number; external_code: string }>(
            "SELECT id, external_code FROM unmatched_items WHERE matched_part IS NULL");
          let n = 0;
          for (const r of rows) {
            const p = await store.one<{ part_no: string }>(
              "SELECT part_no FROM parts WHERE part_no = ? OR barcode = ?", [r.external_code, r.external_code]);
            if (!p) continue;
            await store.run("UPDATE unmatched_items SET matched_part = ?, matched_at = ? WHERE id = ?",
              [p.part_no, Date.now(), r.id]);
            n++;
          }
          ctx.markDirty();
          return { ok: true, matched: n, message: `${n} items matched on an exact code. Everything else still needs a person.` };
        }
        const ids = b.ids ?? [];
        const partNo = u.str(b.partNo);
        if (ids.length === 0 || !partNo) bad("Choose the items and the part to match them to.");
        const p = await store.partByNo(partNo);
        if (!p) bad(`We have no part numbered "${partNo}".`);
        for (const id of ids) {
          await store.run("UPDATE unmatched_items SET matched_part = ?, matched_at = ? WHERE id = ?", [partNo, Date.now(), id]);
        }
        ctx.markDirty();
        return { ok: true, matched: ids.length, message: `${u.count(ids.length, "item")} matched to ${partNo}.` };
      },

      "GET data/history": async (req, _res, q) => {
        u.needAny(req, ["data.manage", "data.upload"]);
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, kind, filename, fingerprint, at, by_name, rows_in, rows_accepted, rows_rejected, state, undone_at, note
             FROM imports ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`, [limit, offset],
        );
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM imports");
        return {
          rows: rows.map((r) => ({
            id: r.id, kind: r.kind, filename: r.filename, fingerprint: r.fingerprint,
            at: r.at, byName: r.by_name,
            rowsIn: Number(r.rows_in ?? 0), rowsAccepted: Number(r.rows_accepted ?? 0),
            rowsRejected: Number(r.rows_rejected ?? 0),
            state: r.state, undoneAt: r.undone_at, note: r.note,
            canUndo: r.state === "done",
          })),
          total: Number(total?.n ?? 0),
        };
      },

      "PUT data/history": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { id?: number; action?: string };
        const id = u.int(b.id);
        if (!id || id < 1) bad("Choose an import first.");
        if (b.action !== "undo") bad("The only thing we can do to a finished import is undo it.");
        const imp = await store.one<{ state: string; filename: string; kind: string }>(
          "SELECT state, filename, kind FROM imports WHERE id = ?", [id]);
        if (!imp) bad("We could not find that import.", 404);
        if (imp.state !== "done") bad("That import has already been undone.");

        /* An import can only be undone by somebody who can see every store
           it wrote to: undoing it changes their figures too. */
        const scope = await u.locationScope(req);
        if (scope.codes !== null) {
          const touched = new Set([
            ...(await store.query<{ c: string }>("SELECT DISTINCT location_code AS c FROM movements WHERE import_id = ?", [id])).map((r) => r.c),
            ...(await store.query<{ c: string }>("SELECT DISTINCT location_code AS c FROM stock_lines WHERE import_id = ?", [id])).map((r) => r.c),
            ...(await store.query<{ c: string | null }>("SELECT DISTINCT location_code AS c FROM staged_rows WHERE import_id = ?", [id]))
              .map((r) => r.c).filter((c): c is string => !!c),
          ]);
          const outside = [...touched].filter((c) => !scope.codes!.includes(c));
          if (outside.length) bad(`This import wrote to ${outside.slice(0, 3).join(", ")}, which ${outside.length === 1 ? "is" : "are"} outside your access.`, 403);
        }

        /* The queue this import filled has to come off with it. It used to
           stay: the person was told the figures no longer counted, uploaded
           the right file, and the same codes queued again — so "units not
           counted" roughly doubled while reading like one honest total.
           A row somebody has already matched to a part by hand is their
           work, not this import's, so it stays and the message says so. */
        const queued = await store.one<{ n: number; units: number | null; no_qty: number }>(
          `SELECT COUNT(*) AS n, SUM(units) AS units,
                  SUM(CASE WHEN units IS NULL THEN 1 ELSE 0 END) AS no_qty
             FROM unmatched_items
            WHERE import_id = ? AND matched_part IS NULL`, [id]);
        const kept = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM unmatched_items
            WHERE import_id = ? AND matched_part IS NOT NULL`, [id]);
        const removed = Number(queued?.n ?? 0);
        const keptByHand = Number(kept?.n ?? 0);
        const units = queued?.units === null || queued?.units === undefined ? null : Number(queued.units);
        /* Some files send a code with no quantity on it. The sum is only
           what the rest of them carried, so the message says how many are
           missing from it rather than let them pass as noughts — the same
           care GET data/unmatched takes over the figure on the tab. */
        const noQty = Number(queued?.no_qty ?? 0);

        /* One transaction: the rows it published, what it changed put back,
           the queue it filled, fact_month for the months it touched, and the
           import marked undone. Half an undo is a second import nobody made. */
        const undone = await store.tx(async (t) => {
          const out = await undoImport(t, id);
          if (out.locations.length) {
            /* Ageing that no longer has a stock line under it, as after a
               ledger's undo, describes a shelf that is not there. */
            await t.run(
              `DELETE FROM stock_age WHERE location_code IN (${out.locations.map(() => "?").join(",")})
                 AND NOT EXISTS (SELECT 1 FROM stock_lines s
                                  WHERE s.part_no = stock_age.part_no AND s.location_code = stock_age.location_code)`,
              out.locations);
          }
          if (imp.kind === "amoudi_sales") {
            await t.run("DELETE FROM sales_report_lines WHERE report_id IN (SELECT id FROM sales_reports WHERE import_id = ?)", [id]);
            const r = await t.run("DELETE FROM sales_reports WHERE import_id = ?", [id]);
            out.removed += r.changes;
            await repriceLedger(t);
          }
          if (imp.kind === "kpi_tracker") {
            for (const table of ["kpi_tracker_months", "kpi_tracker_periods", "kpi_tracker_defects"]) {
              out.removed += (await t.run(`DELETE FROM ${table} WHERE import_id = ?`, [id])).changes;
            }
          }
          await t.run("DELETE FROM unmatched_items WHERE import_id = ? AND matched_part IS NULL", [id]);
          await t.run("UPDATE imports SET state = 'undone', undone_at = ? WHERE id = ?", [Date.now(), id]);
          return out;
        });
        ctx.markDirty();
        const rowsBit = undone.removed + undone.restored === 0
          ? "It had published no rows, so no figure changes. "
          : `${u.count(undone.removed, "row")} it added ${undone.removed === 1 ? "has" : "have"} been removed`
            + (undone.restored ? ` and ${u.count(undone.restored, "row")} it changed put back as ${undone.restored === 1 ? "it was" : "they were"}` : "")
            + (undone.months.length ? `; the monthly figures for ${undone.months.length === 1 ? undone.months[0] : `${undone.months[0]} to ${undone.months.at(-1)}`} are worked out again` : "")
            + ". "
            + (undone.kept ? `${u.count(undone.kept, "row")} changed since by a later file or by Wisdom ${undone.kept === 1 ? "was" : "were"} left as ${undone.kept === 1 ? "it is" : "they are"}. ` : "");
        return {
          ok: true,
          rowsRemoved: undone.removed,
          rowsRestored: undone.restored,
          rowsKept: undone.kept,
          months: undone.months,
          unmatchedRemoved: removed,
          unmatchedUnitsRemoved: units,
          unmatchedKept: keptByHand,
          message: `"${imp.filename}" is undone. ${rowsBit}`
            /* Not "it had nothing waiting to be matched": an import made
               before the queue recorded which import filled it has no rows
               against its name, and may well have queued plenty. Say what we
               can see rather than what we would like to be true. */
            + (removed === 0
              ? "Nothing on the unmatched list is recorded against it, so the list is unchanged."
              : `${u.count(removed, "code")} it put on the unmatched list `
                + `${removed === 1 ? "has" : "have"} been taken off`
                + (units === null ? "" : `, with the ${u.count(units, "unit")} behind ${removed === 1 ? "it" : "them"}`)
                + ", so uploading the file again will not count them twice."
                + (units !== null && noQty > 0
                  ? ` ${noQty} of those codes never said how many, so they are not in that figure.`
                  : ""))
            + (keptByHand === 0 ? ""
              : ` ${u.count(keptByHand, "code")} from it ${keptByHand === 1 ? "was" : "were"} already matched to a part by hand; that work has been kept.`),
        };
      },

      "GET data/erp": async (req) => {
        u.needAny(req, ["data.manage", "settings.manage"]);
        await ensureWisdomConnector(store);
        const c = await store.one<Record<string, unknown>>("SELECT * FROM connectors WHERE key = ?", [CONNECTOR]);
        const runs = await store.query<Record<string, unknown>>(
          "SELECT id, kind, started_at, finished_at, rows_in, rows_rejected, outcome, reason FROM connector_runs WHERE connector = ? ORDER BY started_at DESC LIMIT 20",
          [CONNECTOR]);
        const coverage = await store.query<{ month: string; n: number }>(
          "SELECT month, COUNT(*) AS n FROM feeds WHERE source = ? AND state IN ('received','bulk') GROUP BY month ORDER BY month DESC LIMIT 24",
          [CONNECTOR]);
        return {
          connector: c ? {
            key: c.key, label: c.label, enabled: Number(c.enabled) === 1,
            status: c.status, lastRunAt: c.last_run_at, lastReason: c.last_reason,
            writeEnabled: Number(c.write_enabled) === 1,
          } : null,
          runs: runs.map((r) => ({
            id: r.id, kind: r.kind, startedAt: r.started_at, finishedAt: r.finished_at,
            rowsIn: r.rows_in, rowsRejected: r.rows_rejected, outcome: r.outcome, reason: r.reason,
          })),
          coverage: coverage.map((c2) => ({ month: c2.month, locations: Number(c2.n) })),
          setupSteps: [
            "Set each store's Wisdom code (its ERP code) on the Wisdom panel, so Wisdom's stores land on ours.",
            "Make an ingest key on the Wisdom panel and put it in the on-premises reader's configuration.",
            "The reader reads Wisdom's SQL Server with a read-only account and sends batches. Each one is checked, and only good rows are published.",
            "Anything held back waits in quarantine with the reason. Fix the reason and retry it.",
          ],
          note: "Wisdom has no API. A reader on Al Amoudi's network pulls from its database and pushes to us; nothing is ever written back to Wisdom.",
        };
      },

      /** One table as it is held, for the people who may see that table, in
       *  their own scope, without costs unless they may see costs. */
      "GET data/export": async (req, _res, q) => {
        u.need(req, "export");
        const off = featuresOff(await store.settings());
        const visible = Object.entries(EXPORTS).filter(([, d]) => u.can(req, d.perm) && !(d.feature && off.includes(d.feature))).map(([k]) => k);
        const dataset = u.str(q.dataset);
        if (!dataset) return { datasets: visible, note: "Choose a dataset to download it as CSV, or take everything as JSON." };
        const d = EXPORTS[dataset];
        if (!d) bad("That is not a dataset we hold.");
        if (!visible.includes(dataset)) bad("You do not have access to this.", 403);
        const { limit } = u.page({ ...q, limit: q.limit ?? "500" });

        let sql = d.sql ?? `SELECT * FROM ${dataset}`;
        const params: Array<string | number> = [];
        const where: string[] = [];
        if (d.scope) {
          const scope = d.scope.by === "customer" ? await u.customerScope(req) : await u.locationScope(req);
          if (scope.codes !== null) {
            const m = scope.codes.map(() => "?").join(",");
            where.push(scope.codes.length === 0 ? "1 = 0"
              : d.scope.allowNull ? `(${d.scope.col} IS NULL OR ${d.scope.col} IN (${m}))` : `${d.scope.col} IN (${m})`);
            params.push(...scope.codes);
          }
        }
        if (d.company) {
          const companies = d.wholeCompany ? await u.wholeCompanies(req) : await u.companyScope(req);
          if (companies !== null) {
            where.push(companies.length ? d.company(companies.map(() => "?").join(",")) : "1 = 0");
            params.push(...companies);
          }
        }
        if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
        const rows = await store.query<Record<string, unknown>>(`${sql} LIMIT ?`, [...params, limit]);
        return {
          dataset,
          rows: u.can(req, "cost.view") ? rows : stripCostColumns(rows),
          total: rows.length,
          note: `Showing the first ${u.count(rows.length, "row")}.`,
        };
      },

      /**
       * The table importer. A preview first, which is the publish itself run
       * inside a transaction that is then rolled back — so what it says would
       * happen is exactly what will. Then, on apply, the same rows through the
       * same pipeline Wisdom's batches use (server/ingest.ts), tagged with the
       * import so it can be undone.
       */
      "POST data/import": async (req) => {
        u.need(req, "data.upload");
        const b = (req.body ?? {}) as {
          kind?: string; filename?: string; rows?: unknown;
          mapping?: Record<string, string>; dateFormat?: string; apply?: boolean;
        };
        const kindIn = u.str(b.kind);
        if (!kindIn) bad("Choose what kind of data this is.");
        const fk = FILE_KINDS[kindIn];
        if (!fk) {
          bad(`We cannot load "${kindIn}" from a table yet. A table can be: ${Object.values(FILE_KINDS).map((k) => k.label.toLowerCase()).join(", ")}.`);
        }
        if (!Array.isArray(b.rows) || b.rows.length === 0) bad("That file has no rows in it.");
        if (b.rows.length > MAX_ROWS) {
          bad(`A table can load at most ${MAX_ROWS.toLocaleString("en-GB")} rows at a time. Split the file.`, 413);
        }
        if (b.rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) bad("Every row must be a set of named columns.");
        const rows = (b.rows as Array<Record<string, unknown>>).map((r) =>
          Object.fromEntries(Object.entries(r).slice(0, 80).map(([k, v]) => [String(k).slice(0, 80), v === null || v === undefined ? "" : String(v).slice(0, 500)])));
        const filename = (u.str(b.filename) ?? "upload.csv").slice(0, 200);
        const dateFormat = u.str(b.dateFormat);
        if (dateFormat && !DATE_FORMATS.includes(dateFormat)) bad(`Choose a date format: ${DATE_FORMATS.join(", ")}.`);
        if (!dateFormat && rows.some((r) => Object.keys(r).some((k) => /date|as.?of/i.test(k)))) {
          bad("Say how the dates are written in this file. We never guess a date format.");
        }

        const fingerprint = createHash("sha256").update(JSON.stringify([fk.kind, rows])).digest("hex").slice(0, 16);
        const seen = await store.one<{ id: number; filename: string }>(
          "SELECT id, filename FROM imports WHERE fingerprint = ? AND state = 'done'", [fingerprint]);
        if (seen) {
          return {
            alreadyImported: true, importId: seen.id,
            message: `This file has already been imported as "${seen.filename}". Nothing has been changed.`,
          };
        }

        /* --------------------------------------- the file, in the contract */
        const locs = await store.query<{ code: string; company_code: string; erp_code: string | null }>(
          "SELECT code, company_code, erp_code FROM locations");
        const companiesAll = (await store.query<{ code: string }>(
          "SELECT code FROM companies WHERE kind <> 'group' ORDER BY sort_order, code")).map((c) => c.code);
        const companyScope = await u.companyScope(req);
        const locScope = await u.locationScope(req);
        /* Our store code first; a Wisdom code only when one store in the
           group carries it, since a file does not say which company's "01". */
        const companyOfStore = (code: string) => {
          const k = code.trim().toUpperCase();
          const own = locs.find((l) => l.code.toUpperCase() === k);
          if (own) return own.company_code;
          const byErp = locs.filter((l) => (l.erp_code ?? "").toUpperCase() === k);
          return byErp.length === 1 ? byErp[0].company_code : null;
        };
        const defaultCompany = companyScope?.length === 1 ? companyScope[0]
          : companyScope === null ? companiesAll[0] ?? null : null;

        const problems: Array<{ row: number; why: string }> = [];
        const unknownLocations = new Set<string>();
        const mapped: unknown[] = [];
        const rowNoOf: number[] = [];
        const nowIso = new Date().toISOString();
        rows.forEach((raw, i) => {
          const out = fileRow(fk.kind, raw as Record<string, string>, {
            dateFormat: dateFormat ?? "none", fileKey: `F${fingerprint}`, rowNo: i + 1,
            companyOfStore, defaultCompany:
              fk.kind === "items" || fk.kind === "suppliers" || fk.kind === "customers" ? defaultCompany : null,
            nowIso,
          });
          if ("error" in out) {
            if (typeof out.storeCode === "string") unknownLocations.add(out.storeCode);
            problems.push({ row: i + 1, why: String(out.error) });
            return;
          }
          if (typeof out.storeCode === "string" && !companyOfStore(out.storeCode)) unknownLocations.add(out.storeCode);
          mapped.push(out);
          rowNoOf.push(i + 1);
        });

        const scope = { companies: companyScope, locations: locScope.codes };
        const today = ctx.todayIso();
        class Preview { pub: PublishResult; constructor(pub: PublishResult) { this.pub = pub; } }

        let pub: PublishResult;
        let importId: number | null = null;
        try {
          pub = await store.tx(async (t) => {
            if (b.apply) {
              importId = (await t.run(
                `INSERT INTO imports (kind, filename, fingerprint, at, by_user, by_name, rows_in, rows_accepted, rows_rejected, state)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'done') ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
                [kindIn, filename, fingerprint, Date.now(), req.user.id, req.user.name, rows.length])).lastId;
            }
            const now = Date.now();
            const p = await publishRows(t, store.dialect, {
              connector: "file", source: "file", kind: fk.kind, rows: mapped, scope, importId, today, now,
            });
            /* Row numbers back to the file's own, so a reason points at the
               line a person can find in their spreadsheet. */
            for (const x of p.outcomes) x.rowNo = rowNoOf[x.rowNo - 1];
            if (!b.apply) throw new Preview(p);

            const runId = (await t.run(
              `INSERT INTO connector_runs (connector, kind, started_at, finished_at, rows_in, rows_rejected, rows_published,
                                           rows_unchanged, rows_quarantined, duration_ms, outcome, batch_id, import_id, reason)
               VALUES ('file', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${store.dialect === "postgres" ? " RETURNING id" : ""}`,
              [fk.kind, now, Date.now(), rows.length, p.quarantined + problems.length, p.published, p.unchanged, p.quarantined,
                Date.now() - now, p.quarantined || problems.length ? "partial" : "published", filename, importId,
                `Uploaded by ${req.user.name}`])).lastId!;
            await stageOutcomes(t, store.dialect, {
              connector: "file", kind: fk.kind, runId, importId, now,
              outcomes: [
                ...p.outcomes,
                ...problems.map((x) => ({
                  rowNo: x.row, state: "quarantined" as const, reason: x.why, key: null, company: null, location: null,
                  period: null, target: null, prior: null, payload: rows[x.row - 1],
                })),
              ],
            });
            await noteStoreSync(t, store.dialect, "file", fk.kind, now, p.outcomes, mapped);
            await t.run(
              "UPDATE imports SET rows_accepted = ?, rows_rejected = ?, note = ? WHERE id = ?",
              [p.published + p.unchanged + p.voided, p.quarantined + problems.length,
                `${p.published} published, ${p.unchanged} unchanged, ${p.quarantined + problems.length} held back.`, importId]);
            return p;
          });
        } catch (e) {
          if (!(e instanceof Preview)) throw e;
          pub = e.pub;
        }

        /* Codes we cannot place: some are only a new spelling of a part we
           hold. 41-110, 41-110., 41-110* and 41-110... stood as four parts on
           four shelves until they were folded into one; 55 codes read empty
           while another spelling held the stock. Name both codes, so the
           person uploading decides it rather than finds out later. */
        const unknownParts = new Set(pub.unknownItems.keys());
        const unknownRows = new Map<string, number[]>();
        for (const x of pub.outcomes) {
          const m = x.state === "quarantined" ? (x.reason ?? "").match(/^unknown item (.+?) — /) : null;
          if (m) (unknownRows.get(m[1]) ?? unknownRows.set(m[1], []).get(m[1])!).push(x.rowNo);
        }
        const spellings: Array<{ given: string; existing: string; rows: number[]; confidence: number; why: string }> = [];
        if (unknownParts.size > 0) {
          /* ponytail: the whole catalogue into a Map once per import. A few
             thousand codes; read it in pages if the catalogue outgrows that. */
          const catalogue = await store.query<{ part_no: string; status: string | null; superseded_by: string | null }>(
            "SELECT part_no, status, superseded_by FROM parts");
          const index = indexByBareCode(catalogue.map((p) => ({
            partNo: p.part_no, status: p.status, supersededBy: p.superseded_by,
          })));
          for (const given of [...unknownParts]) {
            const hit = matchPartCode(given, index);
            if (!hit) continue;
            unknownParts.delete(given);
            spellings.push({
              given, existing: hit.partNo, rows: unknownRows.get(given) ?? [],
              /* Deliberately under the 0.99 that marks an item as safe to
                 match on its own: punctuation is strong evidence, not an
                 exact code, so a person still says yes to it. */
              confidence: 0.95,
              /* Say only what is true of THIS match. Where the catalogue's
                 own spelling has been superseded, the code we end up at is a
                 different part number, and "both read the same" would be a
                 plain lie to the person approving it. */
              why: bareCode(hit.partNo) === hit.bare
                ? `"${given}" is "${hit.partNo}" written differently — both read ${hit.bare} once the punctuation comes off.`
                : `"${given}" reads ${hit.bare} once the punctuation comes off, which is a code we hold. `
                  + `That code has been superseded and "${hit.partNo}" replaces it, so the row belongs there.`,
            });
          }
          spellings.sort((a, b2) => a.given.localeCompare(b2.given));
        }
        const held = pub.outcomes.filter((x) => x.state === "quarantined");
        const allProblems = [...problems, ...held.map((x) => ({ row: x.rowNo, why: x.reason ?? "" }))].sort((a, b2) => a.row - b2.row);
        const accepted = pub.published + pub.unchanged + pub.voided;

        if (!b.apply) {
          return {
            preview: true,
            fingerprint,
            kind: fk.kind,
            rowsIn: rows.length,
            wouldAccept: accepted,
            wouldPublish: pub.published,
            wouldBeUnchanged: pub.unchanged,
            wouldReject: allProblems.length,
            problems: allProblems.slice(0, 50),
            problemsTotal: allProblems.length,
            unknownParts: [...unknownParts].slice(0, 50),
            unknownLocations: [...unknownLocations].slice(0, 50),
            spellings: spellings.slice(0, 50),
            /* The lists above stop at 50 to keep the reply small. The totals
               are what the file actually holds, so the page can count
               honestly instead of counting the shortened list. */
            unknownPartsTotal: unknownParts.size,
            spellingsTotal: spellings.length,
            months: pub.months,
            stores: pub.locations,
            spellingsNote: spellings.length === 0 ? null
              : `${u.count(spellings.length, "code")} in this file ${spellings.length === 1 ? "is" : "are"} a part we already hold, written with different punctuation. `
                + "Each one goes on the Unmatched items list pointing at the code we hold, for you to approve. "
                + "Its rows wait in quarantine until you do, then go in when you retry them.",
            message: "This is a preview. Nothing has been imported yet.",
          };
        }

        /* The import that queued the row, so undoing it can take the row
           off again. One row per code per import. */
        if (importId !== null && pub.unknownItems.size) {
          const sugg = new Map(spellings.map((m) => [m.given, { part: m.existing, confidence: m.confidence, why: m.why }]));
          await store.tx((t) => queueUnmatched(t, "file", importId!, pub.unknownItems, Date.now(), `From ${filename}`, sugg));
        }
        ctx.markDirty();
        const named = spellings.slice(0, 3).map((m) => `"${m.given}" to "${m.existing}"`).join(", ");
        return {
          importId, ok: true,
          accepted, published: pub.published, unchanged: pub.unchanged, rejected: allProblems.length,
          unmatched: unknownParts.size,
          months: pub.months,
          spellings,
          problems: allProblems.slice(0, 50),
          spellingsNote: spellings.length === 0 ? null
            : `${named}${spellings.length > 3 ? ` and ${u.count(spellings.length - 3, "other")}` : ""}. `
              + "They are on the Unmatched items list for you to approve. We have not changed anybody's code.",
          message: `${u.count(pub.published, "row")} published`
            + (pub.unchanged ? `, ${pub.unchanged} already held exactly as written` : "")
            + (allProblems.length ? `, ${allProblems.length} held back — see Quarantine` : "")
            + (spellings.length ? `, ${u.count(spellings.length, "code")} matched to a part we already hold under another spelling` : "")
            + (unknownParts.size ? `, ${u.count(unknownParts.size, "code")} sent to be matched` : "")
            + ". You can undo this from the history.",
        };
      },
    },

    idem: ["POST data/import", "POST data/unmatched"],
  };
};
