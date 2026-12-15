/**
 * The staff reward scheme, read out of the spreadsheet it is kept in
 * ("Monthly KPI Tracker" + "Reward Eligibility Summary").
 *
 * Shared by the Data Centre upload and scripts/import-kpis.ts. The file
 * names a real employee and carries their bonus; nothing here holds their
 * data, it reads it.
 *
 * The sheet has three things wrong with it, found by measuring rather than
 * by being told (lib/domain/kpisheet.ts): two reward rows that contradict
 * each other, money columns whose basis changes eightfold at one month, and
 * a monthly status that does not follow from the columns beside it. They
 * are stored where a person reading the figures will meet them.
 */
import type { Param, Querier, Store } from "./db.ts";
import type { Sheet, Workbook } from "./sheets.ts";
import { colLetters } from "./sheets.ts";
import { KPI_DEFS } from "../lib/sx/constants.ts";
import {
  contradictions, basisBreak, statusRule, spanMonths,
  type Defect, type TrackerMonth, type TrackerPeriod,
} from "../lib/domain/kpisheet.ts";

export class KpiSheetError extends Error {}

export const SOURCE = "kpi_sales_xlsx";
export const TRACKER = "Monthly KPI Tracker";
export const SUMMARY = "Reward Eligibility Summary";

interface Cell { col: string; value: string | number | null; formula: string | null }
interface SheetRow { n: number; cells: Cell[] }

/** server/sheets.ts gives a grid; the parse below reads rows of lettered cells. */
function rowsOf(sheet: Sheet): SheetRow[] {
  const out: SheetRow[] = [];
  sheet.rows.forEach((r, ri) => {
    const cells: Cell[] = [];
    r.forEach((v, ci) => {
      const formula = sheet.formulas.get(`${ri},${ci}`) ?? null;
      if ((v === null || v === undefined || v === "") && formula === null) return;
      const value = typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : (v ?? null);
      cells.push({ col: colLetters(ci), value, formula });
    });
    if (cells.length > 0) out.push({ n: ri + 1, cells });
  });
  return out;
}

export function bookOf(wb: Workbook): Map<string, SheetRow[]> {
  return new Map(wb.sheets.map((s) => [s.name, rowsOf(s)]));
}

/** Excel's serial day to an ISO date. Day 1 is 1900-01-01, with Excel's own
 *  phantom 29 February 1900 built into the offset, as every reader does. */
function serialToIso(n: number): string | null {
  if (!Number.isFinite(n) || n < 20_000 || n > 80_000) return null;
  return new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86_400_000).toISOString().slice(0, 10);
}

/* --------------------------------------------- the two sheets, by header */

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Which column holds which field, read off the header row rather than
 *  assumed, so a column moved in the sheet does not silently shift a figure
 *  into the wrong field. */
function headerMap(row: SheetRow, wanted: Array<[string, RegExp]>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [field, re] of wanted) {
    const hit = row.cells.find((c) => typeof c.value === "string" && re.test(key(c.value)));
    if (!hit) throw new KpiSheetError(`the sheet has no "${field}" column — found: ${row.cells.map((c) => c.value).join(", ")}`);
    out.set(field, hit.col);
  }
  return out;
}

interface Stray { ref: string; label: string; value: number | null }

export interface Parsed {
  months: TrackerMonth[];
  periods: TrackerPeriod[];
  /** what the sheet says outside its own tables */
  stray: Stray[];
  statusFormula: string | null;
  answerFormula: string | null;
}

export function parse(book: Map<string, SheetRow[]>): Parsed {
  const tracker = book.get(TRACKER);
  const summary = book.get(SUMMARY);
  if (!tracker || !summary) {
    throw new KpiSheetError(`The workbook must hold "${TRACKER}" and "${SUMMARY}"; it holds ${[...book.keys()].join(", ")}`);
  }

  const mCols = headerMap(tracker[0], [
    ["employee", /^employee/], ["store", /^store/], ["month", /^monthstart/],
    ["targetPct", /salestargetachieved/], ["gate", /disciplinegate/], ["marginPct", /margin/],
    ["costOfSales", /^costofsales/], ["purchases", /^purchases/], ["status", /status/],
  ]);
  const known = new Set(mCols.values());
  const at = (r: SheetRow, field: string) => r.cells.find((c) => c.col === mCols.get(field));
  const n = (r: SheetRow, field: string) => {
    const v = at(r, field)?.value;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const s = (r: SheetRow, field: string) => {
    const v = at(r, field)?.value;
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  };

  const months: TrackerMonth[] = [];
  const stray: Stray[] = [];
  let statusFormula: string | null = null;

  for (const row of tracker.slice(1)) {
    const employee = s(row, "employee");
    if (employee === null) {
      /* Anything outside the table. A label with a number beside it is the
         sheet stating a calculation; a label on its own is a heading. Both
         are kept, because the only statement of how a figure is worked out
         should not be the one thing an import drops. */
      for (let i = 0; i < row.cells.length; i++) {
        const c = row.cells[i];
        if (typeof c.value !== "string" || c.value.trim() === "") continue;
        const next = row.cells[i + 1];
        stray.push({
          ref: `${c.col}${row.n}`, label: c.value.trim(),
          value: typeof next?.value === "number" ? next.value : null,
        });
      }
      continue;
    }
    const iso = serialToIso(n(row, "month") ?? NaN);
    if (iso === null) throw new KpiSheetError(`row ${row.n} of "${TRACKER}" has no readable month`);
    const f = at(row, "status")?.formula;
    if (f && f.trim() !== "" && statusFormula === null) statusFormula = f.trim();
    /* A note has no column of its own: it is written in whatever cell was
       free. Any text outside the table's columns belongs to its row. */
    const note = row.cells
      .filter((c) => !known.has(c.col) && typeof c.value === "string" && c.value.trim() !== "")
      .map((c) => c.value as string).join(" ").trim() || null;

    months.push({
      employee, store: s(row, "store") ?? "", month: iso.slice(0, 7),
      targetPct: n(row, "targetPct"), gate: s(row, "gate"), marginPct: n(row, "marginPct"),
      costOfSales: n(row, "costOfSales"), purchases: n(row, "purchases"),
      status: s(row, "status"), note,
    });
  }

  const pCols = headerMap(summary[0], [
    ["employee", /^employee/], ["periodType", /^periodtype/], ["start", /^periodstart/],
    ["end", /^periodend/], ["observed", /observed/], ["eligible", /^eligiblemonths/],
    ["review", /^reviewmonths/], ["recentStatus", /mostrecent/], ["answer", /rewardeligible/],
  ]);
  const periods: TrackerPeriod[] = [];
  let answerFormula: string | null = null;
  for (const row of summary.slice(1)) {
    const cell = (field: string) => row.cells.find((c) => c.col === pCols.get(field));
    const employee = cell("employee")?.value;
    if (typeof employee !== "string" || employee.trim() === "") continue;
    const numOf = (field: string) => {
      const v = cell(field)?.value;
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    };
    const strOf = (field: string) => {
      const v = cell(field)?.value;
      return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
    };
    const start = serialToIso(numOf("start") ?? NaN);
    const end = serialToIso(numOf("end") ?? NaN);
    if (start === null || end === null) throw new KpiSheetError(`row ${row.n} of "${SUMMARY}" has no readable dates`);
    const f = cell("answer")?.formula;
    if (f && f.trim() !== "" && answerFormula === null) answerFormula = f.trim();
    periods.push({
      employee: employee.trim(), periodType: strOf("periodType") ?? "", start, end,
      observed: numOf("observed"), eligible: numOf("eligible"), review: numOf("review"),
      recentStatus: strOf("recentStatus"), answer: strOf("answer"),
    });
  }

  return { months, periods, stray, statusFormula, answerFormula };
}

/* ---------------------------------------------------- who, and which company */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface Who {
  employeeCode: string | null;
  companyCode: string | null;
  companyName: string | null;
  why: string;
}

/** The sheet names a store and a person in words. Neither is a code, so both
 *  are looked up rather than assumed — and when the lookup finds nothing the
 *  row is still kept, with the name exactly as the sheet writes it. */
async function identify(store: Querier, name: string, storeName: string): Promise<Who> {
  const companies = await store.query<{ code: string; name: string; short_name: string | null }>(
    "SELECT code, name, short_name FROM companies WHERE active = 1");
  const want = norm(storeName);
  const hits = want.length < 3 ? [] : companies.filter((c) => {
    const candidates = [norm(c.name), norm(c.short_name ?? ""), norm(c.code)].filter(Boolean);
    return candidates.some((cn) => cn.startsWith(want) || want.startsWith(cn));
  });
  const company = hits.length === 1 ? hits[0] : null;

  const people = await store.query<{ code: string; name: string; company_code: string }>(
    "SELECT code, name, company_code FROM employees");
  const matches = people.filter((p) => norm(p.name) === norm(name));
  const inCompany = company ? matches.filter((p) => p.company_code === company.code) : [];
  const chosen = inCompany.length === 1 ? inCompany[0] : matches.length === 1 ? matches[0] : null;

  const why = [
    hits.length === 1
      ? `Store "${storeName}" is ${company!.name} (${company!.code}).`
      : hits.length === 0
        ? `Store "${storeName}" matches no company on file, so the rows carry no company and a scoped viewer will not see them.`
        : `Store "${storeName}" matches ${hits.length} companies (${hits.map((h) => h.code).join(", ")}), which is too many to choose from, so the rows carry no company.`,
    chosen
      ? `${name} is on the employee file as ${chosen.code}.`
      : matches.length > 1
        ? `${matches.length} people on the employee file are called ${name}, so none of them is claimed and the rows carry the name as the sheet writes it.`
        : `Nobody on the employee file is called ${name}. The rows are kept under the name the sheet gives, with no employee behind them.`,
  ].join(" ");

  return {
    employeeCode: chosen?.code ?? null,
    companyCode: company?.code ?? null,
    companyName: company?.name ?? null,
    why,
  };
}

/* -------------------------------------------------------- kpi_snapshots */

/**
 * Which of the tracker's columns may go into `kpi_snapshots`, where the
 * kpi/mine and kpi/overview routes would pick them up.
 *
 * The answer, for this sheet, is none of them — and the reason is printed
 * rather than left out. Those KPIs are measured by the product itself, from
 * the ERP, for each signed-in person (server/kpimeasure.ts), and every
 * snapshot names its source. A sheet figure written on the same key would sit
 * in one series with measured ones, and the next measurement would overwrite
 * it. The sheet keeps its own tables, and the reward scheme page reads them.
 */
export function snapshotFit(who: Who, breakAt: string | null): Array<{ column: string; kpi: string | null; verdict: string }> {
  const def = (k: string) => KPI_DEFS.find((d) => d.key === k)?.key ?? null;
  const nobody = who.employeeCode === null
    ? "the person it belongs to is on nobody's employee file and has no sign-in, and kpi_snapshots is keyed on a user"
    : null;
  const measured = (what: string) =>
    `Not written: ${nobody ?? `the product measures ${what} itself from the ERP, and a typed figure on the same key would be overwritten by the next measurement`}.`;
  return [
    { column: "Sales target achieved (%)", kpi: def("sales_target_achieved"), verdict: measured("sales against target") },
    { column: "Rolling 3-month margin (%)", kpi: def("rolling_3m_margin"), verdict: measured("the rolling margin") },
    { column: "Cost of sales (AED)", kpi: def("cost_of_sales"),
      verdict: measured("cost of sales") + (breakAt ? ` Its basis also changes at ${breakAt}.` : "") },
    { column: "Purchases made (AED)", kpi: def("purchases_made"),
      verdict: measured("purchases") + (breakAt ? ` Its basis also changes at ${breakAt}.` : "") },
    { column: "Discipline gate / monthly status", kpi: null, verdict: "Not written: a pass, a fail and a decision are not a number, and kpi_snapshots holds only numbers." },
  ];
}


async function insertMany(t: Querier, table: string, cols: string[], rows: Param[][]) {
  if (rows.length === 0) return;
  const chunk = 200;
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const one = `(${cols.map(() => "?").join(",")})`;
    await t.run(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${slice.map(() => one).join(",")}`, slice.flat());
  }
}

export interface Measured {
  sheet: Parsed;
  names: string[];
  who: Map<string, Who>;
  defects: Array<Defect & { person: string }>;
  stated: { target: number | null; achieved: number | null };
  statedMonth: string | null;
  breakAt: string | null;
  note: string;
}

/** Read and measure the sheet against who is on file. Changes nothing. */
export async function measure(store: Querier, wb: Workbook, filename: string): Promise<Measured> {
  const sheet = parse(bookOf(wb));
  if (sheet.months.length === 0) throw new KpiSheetError(`"${TRACKER}" has no months in it.`);
  const names = [...new Set(sheet.months.map((m) => m.employee))];
  const who = new Map<string, Who>();
  for (const name of names) {
    const storeName = sheet.months.find((m) => m.employee === name)?.store ?? "";
    who.set(name, await identify(store, name, storeName));
  }

  /* The tracker states one month's target calculation off to the side. It
     is attached to the month it actually reproduces, and to none if none. */
  const stated = {
    target: sheet.stray.find((s) => /^target$/i.test(s.label))?.value ?? null,
    achieved: sheet.stray.find((s) => /achieved/i.test(s.label))?.value ?? null,
  };
  let statedMonth: string | null = null;
  if (stated.target && stated.achieved) {
    const pct = (100 * stated.achieved) / stated.target;
    statedMonth = sheet.months.find((m) => m.targetPct !== null && Math.abs(m.targetPct - pct) < 0.005)?.month ?? null;
  }

  const MONEY = [
    { key: "costOfSales" as const, label: "cost of sales" },
    { key: "purchases" as const, label: "purchases" },
  ];
  const SANITY = { key: "targetPct" as const, label: "sales target achieved" };
  const defects: Array<Defect & { person: string }> = [];
  for (const name of names) {
    const mine = sheet.months.filter((m) => m.employee === name);
    const found = [
      ...contradictions(sheet.periods.filter((p) => p.employee === name)),
      ...basisBreak(mine, MONEY, SANITY),
      ...statusRule(mine).defects,
    ];
    defects.push(...found.map((d) => ({ ...d, person: name })));
  }
  const breakAt = defects.find((d) => d.kind === "basis_break")?.month ?? null;
  if (sheet.statusFormula) {
    for (const d of defects) {
      if (d.kind !== "status_rule") continue;
      d.detail += " The sheet does carry a rule of its own behind this column, kept here word for word"
        + " and never run, so what the figures say can be read against what the sheet says.";
    }
  }
  for (const [name, w] of who) {
    if (w.employeeCode !== null) continue;
    defects.push({
      kind: "unmatched", person: name, subject: name, month: null,
      headline: `${name} is on the reward scheme and on nobody's employee file.`,
      detail: `${w.why} Every figure below is stored under the name the sheet gives and belongs to no`
        + " employee record, so nothing in the product can place this person at a company or a store,"
        + " and a viewer held to one company will not see these rows at all.",
      measure: null,
    });
  }
  const notes = sheet.months.filter((m) => m.note !== null);
  const note = [
    `Read from "${filename}", ${TRACKER} and ${SUMMARY}: ${sheet.months.length} months and`
      + ` ${sheet.periods.length} reward rows, ${sheet.months[0]?.month} to ${sheet.months.at(-1)?.month}.`,
    ...defects.map((d) => d.headline),
    notes.length > 0
      ? `The sheet carries ${notes.length} note${notes.length === 1 ? "" : "s"} of its own against these months, kept with them.`
      : "",
    "These figures were typed into a spreadsheet, not measured by this system, and nothing here"
      + " recalculates the monthly status or the reward answer.",
  ].filter(Boolean).join(" ");
  return { sheet, names, who, defects, stated, statedMonth, breakAt, note };
}

export function previewKpi(m: Measured): Array<[string, string]> {
  return [
    ["People", m.names.join(", ")],
    ["Months", `${m.sheet.months.length}, ${m.sheet.months[0]?.month} to ${m.sheet.months.at(-1)?.month}`],
    ["Reward rows", String(m.sheet.periods.length)],
    ["Matched to the employee file", [...m.who.values()].map((w) => w.employeeCode ?? "nobody").join(", ")],
    ["Problems found in the sheet", String(m.defects.length)],
  ];
}

/**
 * Replace the tracker's rows with this sheet's.
 *
 * `companies` is what the uploader may replace: null for somebody who sees
 * every company, otherwise their companies only. A scoped uploader replaces
 * those companies' rows and nothing else. Rows for another company, or for
 * a name the employee file does not know (no company at all), are left as
 * they were rather than deleted, because deciding them is somebody else's.
 */
export async function writeKpi(store: Store, m: Measured, o: { filename: string; by: string; byUser?: number | null; companies?: string[] | null }): Promise<number | null> {
  const { sheet, defects, stated, statedMonth } = m;
  const scoped = Array.isArray(o.companies);
  const mayWrite = (company: string | null | undefined) => !scoped || (!!company && o.companies!.includes(company));
  const who = m.who;
  const months = sheet.months.filter((mo) => mayWrite(who.get(mo.employee)?.companyCode));
  const periods = sheet.periods.filter((p) => mayWrite(who.get(p.employee)?.companyCode));
  const kept = defects.filter((d) => mayWrite(who.get(d.person)?.companyCode));
  return store.tx(async (t) => {
    const found = Date.now();
    const importId = (await t.run(
      `INSERT INTO imports (kind, filename, at, by_user, by_name, rows_in, rows_accepted, rows_rejected, state, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'done', ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
      ["kpi_tracker", o.filename, found, o.byUser ?? null, o.by,
        sheet.months.length + sheet.periods.length, sheet.months.length + sheet.periods.length, m.note],
    )).lastId;
    if (!scoped) {
      await t.run("UPDATE imports SET state = 'superseded' WHERE kind = ? AND state = 'done' AND id <> ?",
        ["kpi_tracker", importId ?? -1]);
    }
    for (const table of ["kpi_tracker_months", "kpi_tracker_periods", "kpi_tracker_defects"]) {
      if (!scoped) { await t.run(`DELETE FROM ${table} WHERE source = ?`, [SOURCE]); continue; }
      if (o.companies!.length > 0) {
        await t.run(`DELETE FROM ${table} WHERE source = ? AND company_code IN (${o.companies!.map(() => "?").join(",")})`,
          [SOURCE, ...o.companies!]);
      }
      /* The same people under an older row that knew no company: this sheet places them, so it replaces them. */
      const names = [...new Set(months.map((mo) => mo.employee).concat(periods.map((p) => p.employee)))];
      if (names.length > 0) {
        await t.run(`DELETE FROM ${table} WHERE source = ? AND employee_name IN (${names.map(() => "?").join(",")})`,
          [SOURCE, ...names]);
      }
    }
    await insertMany(t, "kpi_tracker_months",
      ["source", "import_id", "employee_name", "employee_code", "company_code", "store_name", "month",
        "target_pct", "sales_target", "sales_achieved", "gate", "margin_3m_pct", "cost_of_sales",
        "purchases", "status", "note", "status_formula"],
      months.map((mo) => {
        const w = who.get(mo.employee)!;
        const isStated = statedMonth !== null && mo.month === statedMonth;
        return [SOURCE, importId, mo.employee, w.employeeCode, w.companyCode, mo.store || null, mo.month,
          mo.targetPct, isStated ? stated.target : null, isStated ? stated.achieved : null,
          mo.gate, mo.marginPct, mo.costOfSales, mo.purchases, mo.status, mo.note, sheet.statusFormula];
      }));
    await insertMany(t, "kpi_tracker_periods",
      ["source", "import_id", "employee_name", "employee_code", "company_code", "period_type",
        "period_start", "period_end", "span_months", "months_observed", "eligible_months",
        "review_months", "recent_status", "reward_eligible", "answer_formula"],
      periods.map((p) => {
        const w = who.get(p.employee) ?? { employeeCode: null, companyCode: null };
        return [SOURCE, importId, p.employee, w.employeeCode, w.companyCode, p.periodType,
          p.start, p.end, spanMonths(p.start, p.end), p.observed, p.eligible, p.review,
          p.recentStatus, p.answer, sheet.answerFormula];
      }));
    await insertMany(t, "kpi_tracker_defects",
      ["source", "import_id", "kind", "company_code", "employee_name", "subject", "month", "headline", "detail", "measure", "found_at"],
      kept.map((d) => [SOURCE, importId, d.kind, who.get(d.person)?.companyCode ?? null, d.person,
        d.subject, d.month, d.headline, d.detail.replace(/\s+/g, " "), d.measure, found]));
    return importId;
  });
}
