/**
 * Uploading a spreadsheet: .xlsx, .xls (Excel 5 included) or .csv.
 *
 * A file is recognised by what is in it, not by its name:
 *   - Al Amoudi's in-out ledger and its sales report load as the company's
 *     figures, replacing whatever was held for its shops before;
 *   - the staff reward workbook loads as the reward scheme;
 *   - anything else is a table of rows, handed back to the page for the
 *     ordinary row import (data/import) with its preview and matching.
 *
 * Every load is two calls: the first reads the file and says what would
 * happen; only a second call with ?apply=1 changes anything.
 *
 * Also: the company's own sales reports, for the Sales summary.
 */
import type { Ctx, ModuleDef } from "../types.ts";
import { cellText, readWorkbook, SheetError, type Workbook } from "../sheets.ts";
import {
  AmoudiError, COMPANY, detect, loadLedger, loadSalesReport, previewLedger, previewSales,
  readLedger, readSalesReport,
} from "../amoudi.ts";
import { KpiSheetError, measure, previewKpi, writeKpi } from "../kpitracker.ts";

/** How many rows of a plain table go back to the page for the row import. */
/* The page sends a table on in parts of ingest's MAX_ROWS, so a year of sales lines is one file. */
const TABLE_ROWS = 100_000;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** Replacing a company's figures needs sight of every shop it has. A
   *  person held to one of Al Amoudi's two shops may not wipe the other. */
  const coversCompany = async (req: Parameters<typeof u.locationScope>[0], code: string) => {
    const scope = await u.locationScope(req);
    if (scope.codes === null) return true;
    const shops = (await store.query<{ code: string }>(
      "SELECT code FROM locations WHERE company_code = ? AND kind IN ('store','branch')", [code])).map((r) => r.code);
    return shops.length > 0 && shops.every((c) => scope.codes!.includes(c));
  };

  return {
    action: "data",
    routes: {
      "POST data/upload": async (req, _res, q) => {
        u.need(req, "data.upload");
        const b = (req.body ?? {}) as { filename?: string; data?: unknown };
        if (!(b.data instanceof Uint8Array) || b.data.byteLength === 0) bad("Choose a file to upload.");
        const data = b.data as Uint8Array;
        const filename = u.str(b.filename) ?? "upload";
        const apply = q.apply === "1";

        let wb: Workbook;
        try { wb = readWorkbook(data); }
        catch (e) {
          bad(e instanceof SheetError ? e.message
            : "We could not read that file as a spreadsheet. Save it as .xlsx or .csv and try again.");
        }
        const found = detect(wb);
        const by = { filename, by: req.user.name, byUser: req.user.id };

        try {
          if (found.kind === "amoudi_ledger" || found.kind === "amoudi_sales") {
            if (!(await coversCompany(req, COMPANY))) {
              bad("This is one of Al Amoudi's reports, and your access does not include Al Amoudi.", 403);
            }
            const replaces = "Loading it replaces every figure held for Al Amoudi's shops, including any demonstration figures.";
            if (found.kind === "amoudi_ledger") {
              const ledger = readLedger(found.sheet);
              if (!apply) return { kind: found.kind, label: found.label, filename, preview: previewLedger(ledger), replaces };
              u.need(req, "data.manage");
              const out = await loadLedger(store, ledger, by);
              ctx.markDirty();
              return { kind: found.kind, label: found.label, filename, applied: true, summary: out.summary, note: out.note, importId: out.importId };
            }
            const rep = readSalesReport(found.sheet);
            if (!apply) {
              return { kind: found.kind, label: found.label, filename, preview: previewSales(rep),
                replaces: "Loading it replaces the sales report for the same period, files the salesmen on the employee list, and prices the ledger's sales by each shop's measured markup." };
            }
            u.need(req, "data.manage");
            const out = await loadSalesReport(store, rep, by);
            ctx.markDirty();
            return { kind: found.kind, label: found.label, filename, applied: true, summary: out.summary, note: out.note, importId: out.importId };
          }

          if (found.kind === "kpi_tracker") {
            u.needAny(req, ["data.manage", "hr.manage"]);
            const m = await measure(store, wb, filename);
            for (const w of m.who.values()) {
              if (w.companyCode && !(await coversCompany(req, w.companyCode))) {
                bad(`This workbook is for ${w.companyName ?? w.companyCode}, and your access does not include it.`, 403);
              }
            }
            if (!apply) {
              return { kind: found.kind, label: found.label, filename, preview: previewKpi(m),
                findings: m.defects.map((d) => d.headline),
                replaces: "Loading it replaces the reward scheme's figures with this workbook's." };
            }
            /* A scoped uploader replaces their own companies' tracker rows only (stream B, B13). */
            const scope = await u.locationScope(req);
            let companies: string[] | null = null;
            if (scope.codes !== null) {
              companies = [];
              const touched = scope.codes.length === 0 ? [] : await store.query<{ c: string }>(
                `SELECT DISTINCT company_code AS c FROM locations WHERE code IN (${scope.codes.map(() => "?").join(",")})`, scope.codes);
              for (const r of touched) if (r.c && await coversCompany(req, r.c)) companies.push(r.c);
            }
            const importId = await writeKpi(store, m, { ...by, companies });
            ctx.markDirty();
            return { kind: found.kind, label: found.label, filename, applied: true, summary: previewKpi(m), note: m.note, importId };
          }
        } catch (e) {
          if (e instanceof AmoudiError || e instanceof KpiSheetError) bad(e.message);
          throw e;
        }

        /* A plain table: the first row with three or more filled cells is the
           header, and every row under it goes back as text, exactly as written. */
        const rows = found.sheet.rows;
        const headAt = rows.findIndex((r) => r.filter((c) => cellText(c) !== "").length >= 3);
        if (headAt < 0) bad("We could not find a header row in that file.");
        const header = rows[headAt].map((c, i) => cellText(c) || `Column ${i + 1}`);
        /* Whole or refused: a file cut short loads as if it were complete. */
        if (rows.length - headAt - 1 > TABLE_ROWS) {
          bad(`That file has more than ${TABLE_ROWS.toLocaleString("en-GB")} rows. Export a shorter period and load it in two files.`, 413);
        }
        const body = rows.slice(headAt + 1)
          .filter((r) => r.some((c) => cellText(c) !== ""))
          .map((r) => Object.fromEntries(header.map((h, i) => [h, cellText(r[i])])));
        return {
          kind: "table", label: found.label, filename,
          sheet: found.sheet.name, sheets: wb.sheets.map((s) => s.name),
          header, rows: body, total: body.length, note: null,
        };
      },

      /** The companies' own sales reports, as printed, for the people who may see them. */
      "GET sales/reports": async (req) => {
        u.need(req, "sales.view");
        const scope = await u.locationScope(req);
        const lines = await store.query<{
          report_id: number; company_code: string; location_code: string | null; salesman_code: string | null;
          salesman_name: string | null; employee_code: string | null; qty: number; sales: number; cost: number;
        }>(
          `SELECT l.report_id, l.company_code, l.location_code, l.salesman_code, l.salesman_name, l.employee_code,
                  l.qty, l.sales, l.cost
             FROM sales_report_lines l WHERE 1 = 1${scope.clause("l.location_code")}`,
          scope.params,
        );
        const ids = [...new Set(lines.map((l) => l.report_id))];
        if (ids.length === 0) return { reports: [] };
        const reps = await store.query<{
          id: number; company_code: string; period_from: string; period_to: string; filename: string | null;
          loaded_at: number; loaded_by: string | null;
        }>(
          `SELECT id, company_code, period_from, period_to, filename, loaded_at, loaded_by
             FROM sales_reports WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY period_to DESC, id DESC`, ids);
        const names = new Map((await store.query<{ code: string; name: string }>(
          "SELECT code, name FROM locations")).map((r) => [r.code, r.name]));
        const companies = new Map((await store.query<{ code: string; name: string }>(
          "SELECT code, name FROM companies")).map((r) => [r.code, r.name]));
        const ledger = await store.query<{ location_code: string; month: string; value: number | null; units: number }>(
          `SELECT location_code, month, SUM(value) AS value, SUM(units) AS units
             FROM fact_month f WHERE 1 = 1${scope.clause("f.location_code")} GROUP BY location_code, month`,
          scope.params,
        );

        const margin = (s: number, c: number) => (s > 0 ? (s - c) / s : null);
        return {
          reports: reps.map((r) => {
            const mine = lines.filter((l) => l.report_id === r.id);
            const sum = (xs: typeof mine) => xs.reduce((a, l) => ({
              qty: a.qty + Number(l.qty), sales: a.sales + Number(l.sales), cost: a.cost + Number(l.cost),
            }), { qty: 0, sales: 0, cost: 0 });
            const total = sum(mine);
            const locs = [...new Set(mine.map((l) => l.location_code ?? ""))];
            const months = Math.max(1, Math.round((Date.parse(r.period_to) - Date.parse(r.period_from)) / (30.44 * 86_400_000)));
            const ledgerSales = ledger
              .filter((f) => locs.includes(f.location_code) && f.month >= r.period_from.slice(0, 7) && f.month <= r.period_to.slice(0, 7))
              .reduce((a, f) => a + Number(f.value ?? 0), 0);
            return {
              id: r.id, company: r.company_code, companyName: companies.get(r.company_code) ?? r.company_code,
              from: r.period_from, to: r.period_to, months, filename: r.filename,
              loadedAt: r.loaded_at, loadedBy: r.loaded_by,
              qty: total.qty, sales: total.sales, cost: total.cost, margin: margin(total.sales, total.cost),
              perMonth: total.sales / months,
              byLocation: locs.map((code) => {
                const t = sum(mine.filter((l) => (l.location_code ?? "") === code));
                return { code, name: names.get(code) ?? code, ...t, margin: margin(t.sales, t.cost), share: total.sales > 0 ? t.sales / total.sales : null };
              }).sort((a, b) => b.sales - a.sales),
              bySalesman: mine.map((l) => ({
                code: l.salesman_code, name: l.salesman_name, employee: l.employee_code,
                location: l.location_code, locationName: names.get(l.location_code ?? "") ?? l.location_code,
                qty: Number(l.qty), sales: Number(l.sales), cost: Number(l.cost), margin: margin(Number(l.sales), Number(l.cost)),
              })).sort((a, b) => b.sales - a.sales),
              /* What the stock ledger accounts for in the same months, so a
                 reader sees how much of the trade the ledger actually holds. */
              ledgerSales,
              ledgerShare: total.sales > 0 && ledgerSales > 0 ? ledgerSales / total.sales : null,
            };
          }),
        };
      },
    },
    idem: [],
  };
};
