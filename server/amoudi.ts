/**
 * Al Amoudi's own figures, read out of the reports their ERP exports, and
 * nothing else.
 *
 *   IN-OUT LEDGER          every stock movement, part by part
 *   Profitability Report   sales and cost by division and salesman
 *
 * Both arrive as Crystal Reports exports in old Excel formats, which
 * server/sheets.ts reads without any outside program. This file turns the
 * cells into the company's figures. It is shared by the Data Centre upload
 * (server/modules/uploads.ts) and the command line (scripts/import-amoudi.ts),
 * so a file loads the same way whichever door it comes in by.
 *
 * Two defects in the exports, handled rather than ignored:
 *
 *  1. Crystal writes the ledger's dates one byte out of place, so every
 *     reader shows nonsense like -4.2E+185. Putting the byte back gives the
 *     exact Excel day number: see crystalDate(). Every recovered date has to
 *     be a whole day and fall inside the period the ledger's own header
 *     states, or the file is refused.
 *
 *  2. Excel 5 stops at 16,384 rows, so a long ledger is cut short. Nothing
 *     here scales a short ledger up; the import note says how much is there.
 *
 * Loading the ledger REPLACES everything held for Al Amoudi's shops —
 * including any demonstration figures — so what the screens show for the
 * company is what its own files say, and nothing invented beside it.
 */
import type { Param, Querier, Store } from "./db.ts";
import { cellNumber, cellText, type Sheet, type Workbook } from "./sheets.ts";
import { ageOnHand } from "../lib/domain/ageing.ts";

export const COMPANY = "ALA";
/** The ledger's two divisions are the company's two shops. */
const DIVISION: Record<string, string> = { SH: "ALA-01", BR: "ALA-BR" };
const MAIN = "ALA-01";

export class AmoudiError extends Error {}

/* ------------------------------------------------------- which file is it */

export type FileKind = "amoudi_ledger" | "amoudi_sales" | "kpi_tracker" | "table";

export function detect(wb: Workbook): { kind: FileKind; sheet: Sheet; label: string } {
  const names = wb.sheets.map((s) => s.name);
  if (names.includes("Monthly KPI Tracker") && names.includes("Reward Eligibility Summary")) {
    return { kind: "kpi_tracker", sheet: wb.sheets[0], label: "The staff reward scheme (KPI tracker)" };
  }
  for (const sheet of wb.sheets) {
    const head = sheet.rows.slice(0, 12).flat().map((c) => cellText(c).toUpperCase());
    if (head.includes("IN-OUT LEDGER")) return { kind: "amoudi_ledger", sheet, label: "Al Amoudi's in-out stock ledger" };
    if (head.includes("PROFITABILITY REPORT")) return { kind: "amoudi_sales", sheet, label: "Al Amoudi's sales report" };
  }
  const first = wb.sheets.find((s) => s.rows.length > 0) ?? wb.sheets[0];
  return { kind: "table", sheet: first, label: "A table of rows" };
}

/* ------------------------------------------------------------ the dates */

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const serialToIso = (n: number) => new Date(EXCEL_EPOCH + n * 86_400_000).toISOString().slice(0, 10);
const ddmmyyyy = (s: string) => {
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
};

/**
 * A Crystal ledger date, put right.
 *
 * The eight bytes of each date are written one byte late: the top byte of
 * the real number (0x40 for every date this century) is lost and everything
 * else slides down one place. Read as written, 1 January 2026 comes out as
 * -4.2E+185. Shifting the bytes back gives 46023, which is exactly Excel's
 * day number for 1 January 2026. The last byte of the real number is lost,
 * and for a whole day number it is always zero, so the repair is exact —
 * which is also the test: a repaired value that is not a whole number was
 * not a shifted date, and the file is refused rather than guessed at.
 */
export function crystalDate(v: number): string | null {
  if (!Number.isFinite(v)) return null;
  const raw = new DataView(new ArrayBuffer(8));
  raw.setFloat64(0, v);
  const fixed = new DataView(new ArrayBuffer(8));
  fixed.setUint8(0, 0x40);
  for (let i = 0; i < 7; i++) fixed.setUint8(i + 1, raw.getUint8(i));
  const serial = fixed.getFloat64(0);
  if (!Number.isFinite(serial) || Math.abs(serial - Math.round(serial)) > 1e-6) return null;
  if (serial < 20_000 || serial > 80_000) return null;
  return serialToIso(Math.round(serial));
}

/** A date cell however it was written: a real Excel day, a shifted one, or text. */
function ledgerDate(v: unknown): string | null {
  if (typeof v === "number") {
    if (v > 20_000 && v < 80_000 && Number.isInteger(v)) return serialToIso(v);
    return crystalDate(v);
  }
  return typeof v === "string" ? ddmmyyyy(v.trim()) : null;
}

/* ------------------------------------------------------------ the ledger */

export interface Move {
  date: string; type: string; location: string;
  docType: string; docNo: string; party: string;
  cost: number | null; qty: number;
  /** The running total the ledger itself printed on this line. */
  balance: number | null;
}
export interface LedgerPart { code: string; name: string; partNo: string; brand: string; moves: Move[] }
export interface Ledger {
  parts: LedgerPart[];
  from: string; to: string;
  /** first and last day a movement actually falls on */
  span: [string, string];
  rows: number;
  moves: number;
}

export function readLedger(sheet: Sheet): Ledger {
  let from: string | null = null, to: string | null = null;
  for (const r of sheet.rows.slice(0, 12)) {
    const m = r.map(cellText).join(" ").match(/From\s+(\d{1,2}\/\d{1,2}\/\d{4})\s+To\s+(\d{1,2}\/\d{1,2}\/\d{4})/i);
    if (m) { from = ddmmyyyy(m[1]); to = ddmmyyyy(m[2]); break; }
  }
  if (!from || !to) throw new AmoudiError("The ledger's header does not say which dates it covers (\"Date From … To …\"), so its dates cannot be checked.");

  const parts: LedgerPart[] = [];
  let cur: LedgerPart | null = null;
  let bad = 0;
  const badExamples: string[] = [];
  let first = "9999-99-99", last = "0000-00-00", moves = 0;

  for (let i = 0; i < sheet.rows.length; i++) {
    const r = sheet.rows[i];
    const t = (k: number) => cellText(r[k]);
    /* A part header carries a name and a part number but no movement type.
       Part codes are alphanumeric — 0417P-CU2, 8126500-T — so testing for
       digits silently folds those parts into the one above them. */
    if (!t(1) && t(2) && t(5) && typeof r[0] === "string") {
      cur = { code: t(0), name: t(2), partNo: t(5), brand: t(8), moves: [] };
      parts.push(cur);
      continue;
    }
    if (!t(1) || t(1) === "Type" || !cur || r[0] === null || r[0] === undefined) continue;
    const date = ledgerDate(r[0]);
    if (date === null || date < from || date > to) {
      bad++;
      if (badExamples.length < 3) badExamples.push(`row ${i + 1} reads ${String(r[0])}`);
      continue;
    }
    if (date < first) first = date;
    if (date > last) last = date;
    moves++;
    cur.moves.push({
      date, type: t(1), location: DIVISION[t(2)] ?? "",
      docType: t(3), docNo: t(4), party: t(5),
      cost: cellNumber(r[7]), qty: cellNumber(r[8]) ?? 0, balance: cellNumber(r[10]),
    });
  }
  if (bad > 0) {
    throw new AmoudiError(`${bad} ledger lines have a date we cannot read as a day between ${from} and ${to} `
      + `(${badExamples.join("; ")}). Nothing was loaded.`);
  }
  if (moves === 0) throw new AmoudiError("The ledger has no movement lines in it.");

  /* The ledger prints its own running Balance against every line. Adding our
     quantities up has to land on that number for every part, or the file is
     being misread — and loading a misread ledger is worse than loading
     nothing, because the figures would look plausible. */
  let off = 0;
  const examples: string[] = [];
  for (const p of parts) {
    if (p.moves.length === 0) continue;
    const run = p.moves.reduce((a, m) => a + m.qty, 0);
    const printed = [...p.moves].reverse().find((m) => m.balance !== null)?.balance ?? null;
    if (printed !== null && Math.abs(run - printed) > 0.001) {
      off++;
      if (examples.length < 3) examples.push(`${p.partNo}: we make it ${run}, the ledger says ${printed}`);
    }
  }
  if (off > 0) {
    throw new AmoudiError(`${off} of ${parts.length} parts do not add up to the ledger's own Balance column, `
      + `so the file is being misread. ${examples.join("; ")}`);
  }
  return { parts, from, to, span: [first, last], rows: sheet.rows.length, moves };
}

/* ------------------------------------------------- the profit report ---- */

export interface SalesLine { code: string; name: string; location: string; qty: number; sales: number; cost: number }
export interface SalesReport {
  from: string; to: string;
  lines: SalesLine[];
  total: { qty: number; sales: number; cost: number };
  /** said when the lines and the printed total disagree by a little */
  mismatch: string | null;
}

export function readSalesReport(sheet: Sheet): SalesReport {
  const lines: SalesLine[] = [];
  let division = "";
  let from = "", to = "";
  let total: SalesReport["total"] | null = null;
  const NAME = /^[A-Z][A-Z .'-]+$/;

  for (const r0 of sheet.rows) {
    const r = Array.from({ length: Math.max(16, r0.length) }, (_, k) => r0[k]);
    const t = (k: number) => cellText(r[k]);
    const period = r.map(cellText).join(" ").match(/Between\*?:\s*(\d{1,2}\/\d{1,2}\/\d{4})\s+and\s+(\d{1,2}\/\d{1,2}\/\d{4})/i);
    if (period) { from = ddmmyyyy(period[1]) ?? ""; to = ddmmyyyy(period[2]) ?? ""; }

    /* A division opens with its code: "SH" over SHOP, "BR" beside BRANCH. */
    if (t(0) === "SH" || t(1) === "SH" || t(4) === "SHOP" || t(1) === "SHOP") division = DIVISION.SH;
    if (t(0) === "BR" || t(1) === "BR" || t(1) === "BRANCH") division = DIVISION.BR;

    const code = t(0), name = t(1);
    const qty = cellNumber(r[8]), sales = cellNumber(r[10]), cost = cellNumber(r[11]);
    if (qty === null || sales === null || cost === null) continue;
    if (code && name && NAME.test(name)) {
      if (name === "SHOP" || name === "BRANCH") continue;
      lines.push({ code, name, location: division || MAIN, qty, sales, cost });
      continue;
    }
    /* Every division prints a subtotal in the same shape as the grand total
       — no code, no name, three figures — and the grand total is the last. */
    if (!code) total = { qty, sales, cost };
  }
  if (!from || !to) throw new AmoudiError("The sales report does not say which dates it covers (\"InvoiceDate Between … and …\").");
  if (lines.length === 0) throw new AmoudiError("The sales report has no salesman lines in it.");
  const sum = lines.reduce((a, l) => ({ qty: a.qty + l.qty, sales: a.sales + l.sales, cost: a.cost + l.cost }),
    { qty: 0, sales: 0, cost: 0 });
  /* The lines have to add up to the report's own grand total, or a line was
     missed or read twice. A few dirhams out is the report's own rounding
     (Al Amoudi's Branch lines come to AED 23.81 and one unit more than the
     subtotal it prints), and is said rather than hidden; more than half a
     percent is a misread, and the file is refused. */
  const ref = total ?? sum;
  const gap = sum.sales - ref.sales;
  if (Math.abs(gap) > Math.max(5, Math.abs(ref.sales) * 0.005)) {
    throw new AmoudiError(`The salesman lines add up to AED ${Math.round(sum.sales).toLocaleString("en-GB")}, `
      + `but the report's own total is AED ${Math.round(ref.sales).toLocaleString("en-GB")}. The file is being misread.`);
  }
  const mismatch = Math.abs(gap) >= 0.01 || Math.abs(sum.qty - ref.qty) >= 0.5
    ? `The salesman lines come to AED ${(sum.sales).toLocaleString("en-GB", { maximumFractionDigits: 2 })} and ${sum.qty.toLocaleString("en-GB")} units; `
      + `the report's own total says AED ${(ref.sales).toLocaleString("en-GB", { maximumFractionDigits: 2 })} and ${ref.qty.toLocaleString("en-GB")}. `
      + "The total is the report's, as printed."
    : null;
  return { from, to, lines, total: ref, mismatch };
}

/* ------------------------------------------------------------ groups --- */

/** The ERP does not say which part group a part is in, so this reads the
 *  description — the same judgement a storeman makes, written down.
 *  Anything unrecognised goes to General, which is visible on screen. */
const GROUP_WORDS: Array<[string, RegExp]> = [
  ["Filters", /\bFILTER|ELEMENT\b/],
  ["Brakes", /\bBRAKE|PAD|ROTOR|DISC|CALIPER|SHOE|DRUM\b/],
  ["Suspension & Steering", /\bSHOCK|STRUT|ARM|BALL JOINT|TIE ROD|BUSH|LINK|SPRING|STABILIZER|STEERING|RACK|KNUCKLE|HUB|BEARING\b/],
  ["Engine & Timing", /\bGASKET|PISTON|VALVE|CAM|TIMING|CHAIN|CRANK|HEAD|ENGINE|MOUNT|SEAL|PULLEY|TENSIONER\b/],
  ["Transmission & Clutch", /\bCLUTCH|TRANS|GEAR|AXLE|CV |DRIVE SHAFT|DIFFERENTIAL|BOOT\b/],
  ["Cooling & Heating", /\bRADIATOR|COOLANT|THERMOSTAT|WATER PUMP|FAN|HOSE|CONDENSER|COMPRESSOR|EVAPORATOR|HEATER\b/],
  ["Electrical & Sensors", /\bSENSOR|SWITCH|RELAY|SOLENOID|MODULE|ALTERNATOR|STARTER|MOTOR|WIRE|HARNESS|ACTUATOR\b/],
  ["Batteries", /\bBATTERY\b/],
  ["Ignition & Glow", /\bSPARK|PLUG|COIL|IGNITION|GLOW\b/],
  ["Fuel System", /\bFUEL|INJECTOR|CARB|THROTTLE|PUMP ASSY\b/],
  ["Exhaust & Emissions", /\bEXHAUST|MUFFLER|CATALYTIC|MANIFOLD|EGR|OXYGEN|O2\b/],
  ["Body & Trim", /\bBUMPER|FENDER|GRILLE|HOOD|DOOR|PANEL|MOULDING|TRIM|HANDLE|COVER|BRACKET|CLIP\b/],
  ["Glass & Mirrors", /\bGLASS|MIRROR|WINDSHIELD|WINDOW\b/],
  ["Lighting", /\bLAMP|LIGHT|HEADLAMP|BULB|LENS\b/],
  ["Wipers & Washers", /\bWIPER|WASHER BLADE|BLADE\b/],
  ["Lubricants & Fluids", /\bOIL\b(?!.*FILTER)|GREASE|FLUID|COOLANT\b/],
];
const groupOf = (name: string) => {
  const up = name.toUpperCase();
  for (const [group, re] of GROUP_WORDS) if (re.test(up)) return group;
  return "General";
};

const KIND: Record<string, string> = {
  /* PRET is stock sent back to a supplier: a receipt undone (its quantity is
     negative), never a customer's return. Filed as a return it was priced
     and added to sales. */
  OPEN: "", PURC: "receipt", SALE: "sale", SRET: "return", PRET: "receipt", ADJT: "adjust",
};
const kindOf = (type: string) => KIND[type.split("/")[0]] ?? "adjust";
const CASH = /CASH ON HAND/i;
const round2 = (n: number) => Math.round(n * 100) / 100;

/* ------------------------------------------------------------- writing - */

async function insertMany(t: Querier, dialect: Store["dialect"], table: string, cols: string[], rows: Param[][]) {
  if (rows.length === 0) return;
  /* Postgres takes at most 65,535 parameters a statement; SQLite 32,766. */
  const chunk = Math.max(1, Math.floor((dialect === "postgres" ? 60_000 : 30_000) / cols.length));
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const one = `(${cols.map(() => "?").join(",")})`;
    await t.run(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${slice.map(() => one).join(",")}`, slice.flat());
  }
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

async function companyLocations(t: Querier): Promise<string[]> {
  return (await t.query<{ code: string }>("SELECT code FROM locations WHERE company_code = ?", [COMPANY])).map((r) => r.code);
}

/**
 * Everything held for Al Amoudi's shops that did not come from its own
 * files: the stock, the trade, the plan, shipments into the shops, transfers
 * in and out, lost sales, cores, rules, budgets, lists and the tasks that
 * point at them. What is left after this and a ledger load is the ledger.
 *
 * The places themselves stay (a shop is not a figure), and so do the KPI
 * tracker's tables, which come from the company's own spreadsheet.
 */
export async function purgeOperational(t: Querier): Promise<Record<string, number>> {
  const L = await companyLocations(t);
  if (L.length === 0) return {};
  const m = marks(L.length);
  const gone: Record<string, number> = {};
  const del = async (label: string, sql: string, params: Param[]) => {
    const r = await t.run(sql, params);
    gone[label] = (gone[label] ?? 0) + r.changes;
  };
  /* What Wisdom or an uploaded table sent for these shops is not this file's
     to delete (the reader would never send it again). Everything else goes:
     an older ledger, demonstration figures, lines with no source at all. */
  for (const table of ["movements", "stock_lines"]) {
    await del(table, `DELETE FROM ${table} WHERE location_code IN (${m}) AND (source IS NULL OR source NOT IN ('wisdom', 'file'))`, L);
  }
  for (const table of ["fact_month", "stock_age", "plan_lines", "reorder_drafts", "lost_sales", "cores", "msl_rules", "feeds"]) {
    await del(table, `DELETE FROM ${table} WHERE location_code IN (${m})`, L);
  }
  await del("shipment_lines", `DELETE FROM shipment_lines WHERE shipment_ref IN (SELECT ref FROM shipments WHERE destination IN (${m}))`, L);
  await del("shipments", `DELETE FROM shipments WHERE destination IN (${m})`, L);
  await del("transfer_lines", `DELETE FROM transfer_lines WHERE transfer_ref IN (SELECT ref FROM transfers WHERE from_code IN (${m}) OR to_code IN (${m}))`, [...L, ...L]);
  await del("transfers", `DELETE FROM transfers WHERE from_code IN (${m}) OR to_code IN (${m})`, [...L, ...L]);
  /* only the demonstration's: one a person set carries their id */
  await del("budgets", "DELETE FROM budgets WHERE dimension = 'company' AND key = ? AND updated_by IS NULL", [COMPANY]);
  await del("sku_list_items", "DELETE FROM sku_list_items WHERE list_code IN (SELECT code FROM sku_lists WHERE company_code = ?)", [COMPANY]);
  await del("sku_lists", "DELETE FROM sku_lists WHERE company_code = ?", [COMPANY]);
  await del("tasks", `DELETE FROM tasks WHERE link_kind = 'location' AND link_ref IN (${m})`, L);
  /* Cached readings of the old figures. Both are worked out again on read. */
  await del("insights", "DELETE FROM insights", []);
  await del("kpi_snapshots", "DELETE FROM kpi_snapshots", []);
  return gone;
}

/**
 * The people who were on file for Al Amoudi without coming from its files:
 * the demonstration staff. Anyone loaded from a sales report, or added by a
 * person in the app, stays.
 */
export async function purgeDemoStaff(t: Querier): Promise<number> {
  const codes = (await t.query<{ code: string }>(
    "SELECT code FROM employees WHERE company_code = ? AND source IS NULL", [COMPANY])).map((r) => r.code);
  if (codes.length === 0) return 0;
  const m = marks(codes.length);
  for (const table of ["attendance", "leave_requests", "clock_events", "doc_requests"]) {
    await t.run(`DELETE FROM ${table} WHERE employee_code IN (${m})`, codes);
  }
  await t.run(`UPDATE users SET employee_code = NULL WHERE employee_code IN (${m})`, codes);
  await t.run(`DELETE FROM employees WHERE code IN (${m})`, codes);
  return codes.length;
}

/** Each shop's markup on cost, from the latest sales report — the one
 *  measured figure that turns the ledger's costs into selling prices. */
async function markups(t: Querier): Promise<Map<string, number> | null> {
  const rep = await t.one<{ id: number }>(
    "SELECT id FROM sales_reports WHERE company_code = ? ORDER BY period_to DESC, id DESC LIMIT 1", [COMPANY]);
  if (!rep) return null;
  const rows = await t.query<{ location_code: string; sales: number; cost: number }>(
    `SELECT location_code, SUM(sales) AS sales, SUM(cost) AS cost
       FROM sales_report_lines WHERE report_id = ? GROUP BY location_code`, [rep.id]);
  const out = new Map<string, number>();
  for (const r of rows) if (Number(r.cost) > 0) out.set(r.location_code, Number(r.sales) / Number(r.cost));
  return out.size > 0 ? out : null;
}

/** Price the ledger's sales again from whatever sales report is now held —
 *  after undoing one, the ledger falls back to the one before it, or to no
 *  selling value at all rather than the undone report's. */
export async function repriceLedger(t: Querier): Promise<void> { await reprice(t); }

/** Put a selling value on every ledger sale, from the sales report's markups. */
async function reprice(t: Querier): Promise<Map<string, number> | null> {
  const up = await markups(t);
  for (const loc of Object.values(DIVISION)) {
    const k = up?.get(loc) ?? null;
    await t.run(
      /* a return's cost is stored negative, so its value comes out negative: it takes sales away */
      "UPDATE movements SET value = cost_value * ? WHERE location_code = ? AND kind IN ('sale','return') AND source = 'erp'",
      [k, loc]);
    /* The month's value is summed again from its movements, so a sale that
       carries its real price (a sales table, Wisdom) keeps it: only the
       ledger's own sales take the markup. */
    await t.run(
      `UPDATE fact_month SET value = (SELECT SUM(m.value) FROM movements m
          WHERE m.month = fact_month.month AND m.part_no = fact_month.part_no
            AND m.location_code = fact_month.location_code AND m.kind IN ('sale','issue','return'))
        WHERE location_code = ?`, [loc]);
  }
  return up;
}

export interface LoadResult { importId: number | null; note: string; summary: Array<[string, string]> }

const fmt = (n: number) => Math.round(n).toLocaleString("en-GB");

/* ---------------------------------------------------------- sales report */

export async function loadSalesReport(store: Store, rep: SalesReport, o: { filename: string; by: string; byUser?: number | null }): Promise<LoadResult> {
  return store.tx(async (t) => {
    const staffGone = await purgeDemoStaff(t);

    /* A person is listed once per division they sell in, and one sells in
       both. An employee belongs to one shop, so they are recorded once, at
       the shop they sell more through. */
    const byCode = new Map<string, { name: string; location: string; best: number }>();
    for (const l of rep.lines) {
      const seen = byCode.get(l.code);
      if (!seen || l.sales > seen.best) byCode.set(l.code, { name: l.name, location: l.location, best: l.sales });
    }
    const empCode = (code: string) => `${COMPANY}-${code.replace(/\s+/g, "")}`;
    const have = new Set((await t.query<{ code: string }>(
      "SELECT code FROM employees WHERE company_code = ?", [COMPANY])).map((r) => r.code));
    const add: Param[][] = [];
    for (const [code, p] of byCode) {
      const ec = empCode(code);
      if (have.has(ec)) {
        /* HR's record wins: the report only marks them a salesman, and places
           someone nobody has placed. It used to put the name and shop back. */
        await t.run("UPDATE employees SET is_salesman = 1, location_code = COALESCE(location_code, ?) WHERE code = ?", [p.location, ec]);
      } else {
        /* No target and no start date: the report does not give either,
           and an invented target would put a made-up percentage on screen. */
        add.push([ec, p.name, COMPANY, p.location, "salesman", 1, null, null, "active", null, null, 30, 0, null, null, null, "sales_report"]);
      }
    }
    await insertMany(t, store.dialect, "employees",
      ["code", "name", "company_code", "location_code", "role", "is_salesman", "started_on", "ended_on", "status",
        "monthly_target", "pay_band", "leave_days_year", "leave_days_taken", "visa_expires_on", "phone", "manager_code", "source"],
      add);

    const margin = rep.total.cost > 0 ? 100 * (rep.total.sales - rep.total.cost) / rep.total.sales : 0;
    const note = `Sales report ${rep.from} to ${rep.to}: ${fmt(rep.total.qty)} units sold for AED ${fmt(rep.total.sales)}`
      + ` at a ${margin.toFixed(1)}% margin, by ${byCode.size} salesmen across ${new Set(rep.lines.map((l) => l.location)).size} shops.`
      + (rep.mismatch ? ` ${rep.mismatch}` : "");
    await t.run("UPDATE imports SET state = 'superseded' WHERE kind = ? AND state = 'done'", ["amoudi_sales"]);
    const importId = (await t.run(
      `INSERT INTO imports (kind, filename, at, by_user, by_name, rows_in, rows_accepted, rows_rejected, state, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'done', ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
      ["amoudi_sales", o.filename, Date.now(), o.byUser ?? null, o.by, rep.lines.length, rep.lines.length, note])).lastId;

    /* One report per period: loading the same period again replaces it. */
    const old = await t.query<{ id: number }>(
      "SELECT id FROM sales_reports WHERE company_code = ? AND period_from = ? AND period_to = ?", [COMPANY, rep.from, rep.to]);
    for (const r of old) {
      await t.run("DELETE FROM sales_report_lines WHERE report_id = ?", [r.id]);
      await t.run("DELETE FROM sales_reports WHERE id = ?", [r.id]);
    }
    const reportId = (await t.run(
      `INSERT INTO sales_reports (import_id, company_code, period_from, period_to, filename, qty, sales, cost, loaded_at, loaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
      [importId, COMPANY, rep.from, rep.to, o.filename, rep.total.qty, rep.total.sales, rep.total.cost, Date.now(), o.by])).lastId;
    await insertMany(t, store.dialect, "sales_report_lines",
      ["report_id", "company_code", "location_code", "salesman_code", "salesman_name", "employee_code", "qty", "sales", "cost"],
      rep.lines.map((l) => [reportId, COMPANY, l.location, l.code, l.name, empCode(l.code), l.qty, l.sales, l.cost]));

    const up = await reprice(t);
    return {
      importId, note,
      summary: [
        ["Period", `${rep.from} to ${rep.to}`],
        ["Sales", `AED ${fmt(rep.total.sales)} from ${fmt(rep.total.qty)} units`],
        ["Margin", `${margin.toFixed(2)}%`],
        ["Salesmen", `${byCode.size} on file (${add.length} new)`],
        ...(staffGone ? [["Demo staff removed", String(staffGone)] as [string, string]] : []),
        ["Ledger sales priced", up ? [...up].map(([l, k]) => `${l} at ${(100 * (k - 1)).toFixed(1)}% on cost`).join(", ") : "no ledger yet"],
      ],
    };
  });
}

/* ---------------------------------------------------------------- ledger */

export async function loadLedger(store: Store, ledger: Ledger, o: { filename: string; by: string; byUser?: number | null }): Promise<LoadResult> {
  return store.tx(async (t) => {
    const gone = await purgeOperational(t);
    const now = Date.now();

    /* ------------------------------------------------------------ parts */
    const have = new Set((await t.query<{ part_no: string }>("SELECT part_no FROM parts")).map((r) => r.part_no));
    const byPart = new Map<string, LedgerPart[]>();
    for (const p of ledger.parts) {
      if (!p.partNo) continue;
      (byPart.get(p.partNo) ?? byPart.set(p.partNo, []).get(p.partNo)!).push(p);
    }
    const added = new Set<string>();
    const newParts: Param[][] = [];
    for (const [partNo, group] of byPart) {
      if (have.has(partNo)) continue;
      const first = group[0];
      const cost = group.flatMap((g) => g.moves).filter((m) => (m.cost ?? 0) > 0).at(-1)?.cost ?? null;
      /* Selling prices are not in the ledger. They are left empty rather
         than made up; the sales report prices the trade, not the catalogue. */
      newParts.push([partNo, first.name || partNo, groupOf(first.name), first.brand || null, cost, null, null, null, now]);
      added.add(partNo);
    }
    await insertMany(t, store.dialect, "parts",
      ["part_no", "name", "part_group", "brand", "cost", "trade_price", "list_price", "movement_class", "created_at"], newParts);
    const groupsHave = new Set((await t.query<{ name: string }>("SELECT name FROM part_groups")).map((r) => r.name));
    if (!groupsHave.has("General")) {
      await t.run(
        "INSERT INTO part_groups (name, production_days, transit_days, service_level, ageing_days, service_frequency) VALUES (?, ?, ?, ?, ?, ?)",
        ["General", 40, 20, 0.95, 365, 0.3]);
    }

    const allMoves = ledger.parts.flatMap((p) => p.moves);

    /* -------------------------------------------------------- suppliers */
    const supplierName = (party: string) => CASH.test(party) ? "Cash purchase — no named supplier" : party;
    const supByName = new Map((await t.query<{ code: string; name: string }>("SELECT code, name FROM suppliers")).map((r) => [r.name, r.code]));
    const supCodes = new Set(supByName.values());
    const supRows: Param[][] = [];
    for (const m of allMoves) {
      if (kindOf(m.type) !== "receipt" || !m.party || m.party === "OPENING STOCK") continue;
      const name = supplierName(m.party);
      if (supByName.has(name)) continue;
      let code = name.replace(/[^A-Za-z]/g, "").slice(0, 6).toUpperCase() || "SUP";
      let n = 1;
      while (supCodes.has(code)) code = `${code.slice(0, 5)}${n++}`;
      supCodes.add(code); supByName.set(name, code);
      supRows.push([code, name, "AE", "road", 1]);
    }
    await insertMany(t, store.dialect, "suppliers", ["code", "name", "country", "usual_mode", "active"], supRows);

    /* Point each part at whoever last supplied it, in a few statements
       rather than one per part: one per part took minutes on the server. */
    const lastSupplier = new Map<string, string>();
    for (const p of ledger.parts) {
      if (!p.partNo) continue;
      for (const m of p.moves) {
        if (kindOf(m.type) !== "receipt" || !m.party || m.party === "OPENING STOCK") continue;
        const code = supByName.get(supplierName(m.party));
        if (code) lastSupplier.set(p.partNo, code);
      }
    }
    const unsupplied = new Set((await t.query<{ part_no: string }>("SELECT part_no FROM parts WHERE supplier_code IS NULL")).map((r) => r.part_no));
    const toSet = [...lastSupplier].filter(([p]) => added.has(p) || unsupplied.has(p));
    for (let i = 0; i < toSet.length; i += 300) {
      const slice = toSet.slice(i, i + 300);
      await t.run(
        `UPDATE parts SET supplier_code = CASE part_no ${slice.map(() => "WHEN ? THEN ?").join(" ")} END WHERE part_no IN (${marks(slice.length)})`,
        [...slice.flat(), ...slice.map(([p]) => p)]);
    }

    /* -------------------------------------------------------- customers */
    const custByName = new Map((await t.query<{ code: string; name: string }>("SELECT code, name FROM customers")).map((r) => [r.name, r.code]));
    const custCodes = new Set(custByName.values());
    const custRows: Param[][] = [];
    const custOf = new Map<string, string>();
    for (const m of allMoves) {
      const k = kindOf(m.type);
      if ((k !== "sale" && k !== "return") || !m.party || m.party === "OPENING STOCK" || custOf.has(m.party)) continue;
      const counter = CASH.test(m.party);
      const shown = counter ? "Counter — cash sale, no account" : m.party;
      const existing = custByName.get(shown);
      if (existing) { custOf.set(m.party, existing); continue; }
      let code = counter ? "ALA-COUNTER" : (m.party.replace(/[^A-Za-z]/g, "").slice(0, 7).toUpperCase() || "CUS");
      let n = 1;
      while (custCodes.has(code)) code = `${code.slice(0, 6)}${n++}`;
      custCodes.add(code); custByName.set(shown, code); custOf.set(m.party, code);
      /* No credit figure: the ledger says what they bought, not what they owe. */
      custRows.push([code, shown, counter ? "counter_cash" : "workshop", "Sharjah", "active", now, "erp", null]);
    }
    await insertMany(t, store.dialect, "customers",
      ["code", "name", "type", "region", "status", "created_at", "source", "credit_used"], custRows);

    /* -------------------------------------------------------- movements */
    const moveRows: Param[][] = [];
    const stock = new Map<string, { on: number; lastIn: string | null; lastOut: string | null }>();
    const lots = new Map<string, Array<{ date: string; qty: number }>>();
    for (const p of ledger.parts) {
      if (!p.partNo) continue;
      const home = p.moves.find((x) => x.location)?.location || MAIN;
      for (const m of p.moves) {
        /* Opening stock is a balance, not a movement. The ledger does not
           split it by shop, so it sits with the first shop the part traded
           in, and the main shop when it never traded. */
        const loc = m.location || home;
        const key = `${p.partNo}|${loc}`;
        const s = stock.get(key) ?? { on: 0, lastIn: null, lastOut: null };
        s.on += m.qty;
        (lots.get(key) ?? lots.set(key, []).get(key)!).push({ date: m.date, qty: m.type === "OPEN" ? 0 : m.qty });
        if (m.qty > 0) s.lastIn = m.date; else if (m.qty < 0) s.lastOut = m.date;
        stock.set(key, s);
        if (m.type === "OPEN") continue;
        const kind = kindOf(m.type);
        /* A customer's return carries its cost negative, as a credit note does
           everywhere (server/ingest.ts): value and cost then net off sales. */
        const costValue = m.cost === null ? null : round2(Math.abs(m.qty) * m.cost) * (kind === "return" ? -1 : 1);
        const traded = kind === "sale" || kind === "return";
        moveRows.push([
          m.date, m.date.slice(0, 7), p.partNo, loc, kind, m.qty,
          null,                       // priced below, from the sales report
          costValue,
          traded ? (custOf.get(m.party) ?? null) : null,
          null,                       // the ledger does not name the salesman
          `${m.docType}${m.docNo}`.trim() || null,
          "erp",
        ]);
      }
    }
    /* One source per shop: days Wisdom already holds are Wisdom's (server/ingest.ts wisdomFrom). */
    let skippedForWisdom = 0;
    {
      const { wisdomFrom, TRADE_KINDS, SHELF_KINDS } = await import("./ingest.ts");
      const shopsNow = await companyLocations(t);
      const trade = await wisdomFrom(t, TRADE_KINDS, shopsNow), shelf = await wisdomFrom(t, SHELF_KINDS, shopsNow);
      if (trade.size || shelf.size) {
        const keep = moveRows.filter((r) => {
          const since = (TRADE_KINDS.includes(String(r[4])) ? trade : shelf).get(String(r[3]));
          return !since || String(r[0]) < since;
        });
        skippedForWisdom = moveRows.length - keep.length;
        moveRows.length = 0; moveRows.push(...keep);
      }
    }
    await insertMany(t, store.dialect, "movements",
      ["date", "month", "part_no", "location_code", "kind", "qty", "value", "cost_value", "customer_code", "salesman_code", "ref", "source"],
      moveRows);

    /* ------------------------------------------------------------ stock */
    const asOf = ledger.to;
    const heldElsewhere = new Set((await t.query<{ part_no: string; location_code: string }>(
      "SELECT part_no, location_code FROM stock_lines WHERE source IN ('wisdom', 'file')")).map((r) => `${r.part_no}|${r.location_code}`));
    await insertMany(t, store.dialect, "stock_lines",
      ["part_no", "location_code", "on_hand", "on_order", "allocated", "counted_on", "last_demand_on", "last_receipt_on", "carries", "source", "as_of"],
      /* a shelf line another source holds (Wisdom's count) stands */
      [...stock].filter(([key]) => !heldElsewhere.has(key)).map(([key, s]) => {
        const [partNo, loc] = key.split("|");
        return [partNo, loc, s.on, 0, 0, asOf, s.lastOut, s.lastIn, 1, "erp", asOf];
      }));
    const onHand = [...stock.values()].reduce((a, b) => a + b.on, 0);

    /* Ageing, first in first out, from the ledger's own receipt dates. */
    const ageRows: Param[][] = [];
    for (const [key, s] of stock) {
      const [partNo, loc] = key.split("|");
      const aged = ageOnHand({ onHand: s.on, movements: lots.get(key) ?? [], asOf, knownFrom: ledger.from });
      for (const b of aged.buckets) ageRows.push([partNo, loc, b.bucket, b.units, aged.basis]);
    }
    await insertMany(t, store.dialect, "stock_age", ["part_no", "location_code", "bucket", "units", "basis"], ageRows);

    /* ------------------------------------------------------- fact_month */
    /* Summed from every movement held for these shops, by the one function
       that does it everywhere: a line Wisdom or a table sent is counted too. */
    {
      const { rebuildFactMonth } = await import("./ingest.ts");
      const shopsNow = await companyLocations(t);
      const months = (await t.query<{ month: string }>(
        `SELECT DISTINCT month FROM movements WHERE location_code IN (${marks(shopsNow.length)})`, shopsNow)).map((r) => r.month);
      if (shopsNow.length && months.length) await rebuildFactMonth(t, { months, locations: shopsNow });
    }

    /* ------------------------------------------------- the feed calendar */
    const lastDayOf = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const perMonth = new Map<string, number>();
    for (const r of moveRows) perMonth.set(`${r[3]}|${r[1]}`, (perMonth.get(`${r[3]}|${r[1]}`) ?? 0) + 1);
    await insertMany(t, store.dialect, "feeds", ["source", "location_code", "month", "state", "received_on", "rows_in"],
      [...perMonth].map(([k, n]) => { const [loc, m] = k.split("|"); return ["erp", loc, m, "received", lastDayOf(m), n]; }));

    const up = await reprice(t);

    /* -------------------------------------------------------- the note */
    const sold = moveRows.filter((r) => r[4] === "sale").reduce((a, r) => a + Math.abs(Number(r[5])), 0);
    const rep = await t.one<{ qty: number; period_from: string; period_to: string }>(
      "SELECT qty, period_from, period_to FROM sales_reports WHERE company_code = ? ORDER BY period_to DESC, id DESC LIMIT 1", [COMPANY]);
    const cutShort = ledger.rows >= 16_000;
    const share = rep && Number(rep.qty) > 0 ? Math.round(100 * sold / Number(rep.qty)) : null;
    const note = [
      `Ledger ${ledger.from} to ${ledger.to}: ${fmt(moveRows.length)} movements over ${fmt(byPart.size)} parts, ${fmt(onHand)} units on the shelf at the end.`,
      cutShort
        ? `The export stopped at ${fmt(ledger.rows)} rows, Excel 5's limit, so it ends at part ${ledger.parts.at(-1)?.code}`
          + (share !== null ? ` and holds ${share}% of the units the sales report counts` : "")
          + ". Export it as .xlsx, or in date slices, to load the rest."
        : "",
      up ? "Sale values are the ledger's cost times the markup the sales report measured for that shop."
        : "No sales report is loaded yet, so ledger sales carry a cost and no selling value until one is.",
      "The ledger does not name the salesman on a line, so no movement claims one.",
    ].filter(Boolean).join(" ");

    await t.run("UPDATE imports SET state = 'superseded' WHERE kind = ? AND state = 'done'", ["erp_ledger"]);
    const importId = (await t.run(
      `INSERT INTO imports (kind, filename, at, by_user, by_name, rows_in, rows_accepted, rows_rejected, state, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'done', ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
      ["erp_ledger", o.filename, now, o.byUser ?? null, o.by, ledger.rows, moveRows.length, note])).lastId;
    /* Every row this load wrote carries its import, so undoing the ledger
       removes them instead of leaving the figures in place behind an
       "undone" label. The purge above emptied these shops first, so
       everything at them now is this ledger's. */
    const shops = await companyLocations(t);
    if (importId !== null && shops.length) {
      for (const table of ["movements", "stock_lines"]) {
        await t.run(`UPDATE ${table} SET import_id = ? WHERE location_code IN (${marks(shops.length)})${table === "movements" ? " AND source = 'erp'" : ""}`,
          [importId, ...shops]);
      }
    }

    const replaced = Object.entries(gone)
      .filter(([k]) => k !== "insights" && k !== "kpi_snapshots")
      .reduce((a, [, n]) => a + n, 0);
    return {
      importId, note,
      summary: [
        ["Period", `${ledger.from} to ${ledger.to} (trading ${ledger.span[0]} to ${ledger.span[1]})`],
        ["Movements", fmt(moveRows.length)],
        ["Parts", `${fmt(byPart.size)} (${fmt(newParts.length)} new to the catalogue)`],
        ["On the shelf", `${fmt(onHand)} units over ${fmt(stock.size)} lines`],
        ["Suppliers / customers added", `${supRows.length} / ${custRows.length}`],
        ["Previous rows replaced", fmt(replaced)],
        ["Sales priced", up ? "from the sales report" : "not yet: upload the sales report"],
      ],
    };
  });
}

/* --------------------------------------------------------------- preview */

export function previewLedger(l: Ledger): Array<[string, string]> {
  const kinds = new Map<string, number>();
  for (const p of l.parts) for (const m of p.moves) kinds.set(kindOf(m.type) || "opening", (kinds.get(kindOf(m.type) || "opening") ?? 0) + 1);
  return [
    ["Period", `${l.from} to ${l.to}`],
    ["Trading days", `${l.span[0]} to ${l.span[1]}`],
    ["Parts", fmt(l.parts.length)],
    ["Lines", [...kinds].map(([k, n]) => `${fmt(n)} ${k}`).join(", ")],
    ["Balance check", "every part adds up to the ledger's own Balance column"],
    ...(l.rows >= 16_000 ? [["Warning", `the export stops at ${fmt(l.rows)} rows (Excel 5's limit), at part ${l.parts.at(-1)?.code}`] as [string, string]] : []),
  ];
}

export function previewSales(r: SalesReport): Array<[string, string]> {
  const by = new Map<string, number>();
  for (const l of r.lines) by.set(l.location, (by.get(l.location) ?? 0) + l.sales);
  return [
    ["Period", `${r.from} to ${r.to}`],
    ["Sales", `AED ${fmt(r.total.sales)} from ${fmt(r.total.qty)} units`],
    ["Margin", `${(100 * (r.total.sales - r.total.cost) / r.total.sales).toFixed(2)}%`],
    ["By shop", [...by].map(([l, s]) => `${l} AED ${fmt(s)}`).join(", ")],
    ["Salesmen", [...new Set(r.lines.map((l) => l.name))].join(", ")],
    ...(r.mismatch ? [["Note", r.mismatch] as [string, string]] : []),
  ];
}
