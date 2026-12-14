/**
 * The staff reward scheme, read out of the spreadsheet it is kept in.
 *
 *   KPI Sales .xlsx   "Monthly KPI Tracker" + "Reward Eligibility Summary"
 *
 * The file is git-ignored and stays that way: it names a real employee and
 * carries their bonus. Nothing in this script holds their data — it reads it.
 *
 *   node --experimental-strip-types scripts/import-kpis.ts            -- dry run
 *   node --experimental-strip-types scripts/import-kpis.ts --apply    -- write it
 *   node --experimental-strip-types scripts/import-kpis.ts --apply --neon
 *
 * A dry run reads the file, measures it and prints everything it would write,
 * and touches nothing.
 *
 * The sheet has three things wrong with it, and the job here is to find them
 * by measuring rather than by being told, and to store them where a person
 * reading the figures will meet them:
 *
 *   1. Two reward rows with the same person, the same dates and the same
 *      counts reach opposite answers.
 *   2. The money columns step eightfold at one month while the sales column
 *      beside them does not move — two different measurements in one column.
 *   3. The monthly Eligible/Review status does not follow from the three
 *      columns printed beside it.
 *
 * None of that is hard-coded. See lib/domain/kpisheet.ts for the measurements
 * and lib/domain/kpisheet.test.ts for the proof that each one finds its defect
 * without being shown where to look.
 */
import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openStore, type Param, type Store } from "../server/db.ts";
import { KPI_DEFS } from "../lib/sx/constants.ts";
import {
  contradictions, basisBreak, statusRule, spanMonths,
  type Defect, type TrackerMonth, type TrackerPeriod,
} from "../lib/domain/kpisheet.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const FILE = "KPI Sales .xlsx";
const SOURCE = "kpi_sales_xlsx";
const TRACKER = "Monthly KPI Tracker";
const SUMMARY = "Reward Eligibility Summary";

/* ------------------------------------------------------- reading an xlsx */

/**
 * An .xlsx is a zip of XML, and node:zlib already inflates the one
 * compression method a spreadsheet uses. The Al Amoudi importer shells out to
 * LibreOffice because its files are Excel 5, which nothing in Node can read;
 * this one needs no such thing, and no dependency either.
 *
 * ponytail: no zip64, no encryption, no data descriptors — a workbook that
 * needs any of those is a workbook to convert before importing, and the
 * central directory check below says so rather than reading rubbish.
 */
function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66_000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${FILE} is not a zip — an .xlsx always is.`);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);

  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("the workbook's central directory is damaged");
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const local = buf.readUInt32LE(p + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compressed);
    if (method !== 0 && method !== 8) throw new Error(`${name} uses a compression this cannot read`);
    out.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const unescape = (s: string) => s
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
  .replace(/&amp;/g, "&");

/** Shared strings, each one possibly broken into runs of rich text. */
function sharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescape(t[1])).join(""));
}

interface Cell { col: string; value: string | number | null; formula: string | null }
interface SheetRow { n: number; cells: Cell[] }

function readSheet(xml: string, strings: string[]): SheetRow[] {
  const out: SheetRow[] = [];
  for (const row of xml.matchAll(/<row[^>]*\br="(\d+)"[^>]*(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells: Cell[] = [];
    for (const c of (row[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+)\d+"/.exec(c[1])?.[1];
      if (!ref) continue;
      const type = /\bt="([a-z]+)"/.exec(c[1])?.[1] ?? "n";
      const body = c[2] ?? "";
      const formula = /<f[^>]*>([\s\S]*?)<\/f>/.exec(body)?.[1];
      const v = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
      const inline = [...body.matchAll(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/g)][0]?.[1];

      let value: string | number | null = null;
      if (inline !== undefined) value = unescape(inline);
      else if (v !== undefined) {
        if (type === "s") value = strings[Number(v)] ?? null;
        else if (type === "str" || type === "e") value = unescape(v);
        else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
        else { const n = Number(v); value = Number.isFinite(n) ? n : null; }
      }
      cells.push({ col: ref, value, formula: formula === undefined ? null : unescape(formula) });
    }
    if (cells.length > 0) out.push({ n: Number(row[1]), cells });
  }
  return out.sort((a, b) => a.n - b.n);
}

/** Workbook → sheet name → its rows. */
function workbook(files: Map<string, Buffer>): Map<string, SheetRow[]> {
  const text = (p: string) => {
    const f = files.get(p);
    if (!f) throw new Error(`${FILE} has no ${p} — it is not a workbook this can read`);
    return f.toString("utf8");
  };
  const strings = files.has("xl/sharedStrings.xml") ? sharedStrings(text("xl/sharedStrings.xml")) : [];
  /* Attributes in either order: Excel writes Id first, but LibreOffice,
     Google Sheets and most libraries write Target first, and a tracker
     re-saved from any of them read as a workbook with no sheets. */
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]+)"`).exec(tag)?.[1];
  const rels = new Map([...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)]
    .map((m) => [attr(m[0], "Id"), attr(m[0], "Target")] as const)
    .filter((p): p is readonly [string, string] => !!p[0] && !!p[1]));
  const out = new Map<string, SheetRow[]>();
  for (const m of text("xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name");
    const target = rels.get(attr(m[0], "r:id") ?? "");
    if (!name || !target) continue;
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    out.set(unescape(name), readSheet(text(path), strings));
  }
  return out;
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
    if (!hit) throw new Error(`the sheet has no "${field}" column — found: ${row.cells.map((c) => c.value).join(", ")}`);
    out.set(field, hit.col);
  }
  return out;
}

interface Stray { ref: string; label: string; value: number | null }

interface Parsed {
  months: TrackerMonth[];
  periods: TrackerPeriod[];
  /** what the sheet says outside its own tables */
  stray: Stray[];
  statusFormula: string | null;
  answerFormula: string | null;
}

function parse(book: Map<string, SheetRow[]>): Parsed {
  const tracker = book.get(TRACKER);
  const summary = book.get(SUMMARY);
  if (!tracker || !summary) {
    throw new Error(`${FILE} must hold "${TRACKER}" and "${SUMMARY}"; it holds ${[...book.keys()].join(", ")}`);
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
    if (iso === null) throw new Error(`row ${row.n} of "${TRACKER}" has no readable month`);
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
    if (start === null || end === null) throw new Error(`row ${row.n} of "${SUMMARY}" has no readable dates`);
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

interface Who {
  employeeCode: string | null;
  companyCode: string | null;
  companyName: string | null;
  why: string;
}

/** The sheet names a store and a person in words. Neither is a code, so both
 *  are looked up rather than assumed — and when the lookup finds nothing the
 *  row is still kept, with the name exactly as the sheet writes it. */
async function identify(store: Store, name: string, storeName: string): Promise<Who> {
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
function snapshotFit(who: Who, breakAt: string | null): Array<{ column: string; kpi: string | null; verdict: string }> {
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

/* ------------------------------------------------------------- the write */

async function insertMany(store: Store, table: string, cols: string[], rows: Param[][]) {
  if (rows.length === 0) return;
  const chunk = store.dialect === "postgres" ? 200 : 500;
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const one = `(${cols.map(() => "?").join(",")})`;
    await store.run(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${slice.map(() => one).join(",")}`, slice.flat());
  }
}

/* ------------------------------------------------------------------ main */

async function main() {
  const apply = process.argv.includes("--apply");
  const toNeon = process.argv.includes("--neon");
  const url = toNeon ? (process.env.DATABASE_URL ?? process.env.POSTGRES_URL) : undefined;
  if (toNeon && !url) throw new Error("--neon needs DATABASE_URL (it lives in .env.neon)");

  const book = workbook(unzip(await readFile(join(root, FILE))));
  const sheet = parse(book);

  const store = await openStore(url ? { url } : undefined);
  await migrate(store, await readFile(join(root, "server", "schema.sql"), "utf8"));
  console.log(`${apply ? "Writing to" : "Reading against"} ${store.dialect}${toNeon ? " (deployed)" : " (local)"}\n`);

  const names = [...new Set(sheet.months.map((m) => m.employee))];
  const stores = [...new Set(sheet.months.map((m) => m.store).filter(Boolean))];
  console.log(`Read     ${sheet.months.length} tracker months and ${sheet.periods.length} reward rows`
    + ` for ${names.length} ${names.length === 1 ? "person" : "people"} at ${stores.join(", ") || "no named store"}`);
  console.log(`         ${sheet.months[0]?.month} to ${sheet.months.at(-1)?.month}`);

  const who = new Map<string, Who>();
  for (const name of names) {
    const storeName = sheet.months.find((m) => m.employee === name)?.store ?? "";
    who.set(name, await identify(store, name, storeName));
  }
  for (const w of who.values()) console.log(`Who      ${w.why}`);

  /* ------------------------------------------------ the sheet's own statement */
  /* The tracker states one month's target calculation off to the side. It is
     attached to the month it actually reproduces, not to the one nearest it
     on the page, and to no month at all if it reproduces none. */
  const stated = {
    target: sheet.stray.find((s) => /^target$/i.test(s.label))?.value ?? null,
    achieved: sheet.stray.find((s) => /achieved/i.test(s.label))?.value ?? null,
  };
  let statedMonth: string | null = null;
  if (stated.target && stated.achieved) {
    const pct = (100 * stated.achieved) / stated.target;
    statedMonth = sheet.months.find((m) => m.targetPct !== null && Math.abs(m.targetPct - pct) < 0.005)?.month ?? null;
    console.log(`Stated   the sheet writes out one target calculation — ${stated.achieved.toLocaleString("en-GB")}`
      + ` against ${stated.target.toLocaleString("en-GB")} is ${pct.toFixed(2)}%, which is `
      + (statedMonth ? `${statedMonth}. Only that month gets a target and an achieved figure; the other `
        + `${sheet.months.length - 1} have a percentage and nothing underneath it.`
        : "no month in the tracker, so it is kept as a note and attached to nothing."));
  }

  /* ----------------------------------------------------- what is wrong with it */
  const MONEY = [
    { key: "costOfSales" as const, label: "cost of sales" },
    { key: "purchases" as const, label: "purchases" },
  ];
  const SANITY = { key: "targetPct" as const, label: "sales target achieved" };

  /* A finding about a column is still a finding about one person's figures,
     so it carries their company — otherwise a scoped page could show nothing
     but the findings whose subject happens to be a name. */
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

  /* The measurement in lib/domain cannot see the sheet's cells, only its
     figures, so it cannot know whether the business ever wrote its rule
     down. This script can. Where the sheet carries a formula behind the
     status, the finding says so — otherwise a rule read back off twelve rows
     is the only rule a reader meets, and it looks like this system's. */
  if (sheet.statusFormula) {
    for (const d of defects) {
      if (d.kind !== "status_rule") continue;
      d.detail += ` The sheet does carry a rule of its own behind this column, kept here word for word`
        + ` and never run, so what the figures say can be read against what the sheet says.`;
    }
  }

  for (const [name, w] of who) {
    if (w.employeeCode !== null) continue;
    defects.push({
      kind: "unmatched", person: name, subject: name, month: null,
      headline: `${name} is on the reward scheme and on nobody's employee file.`,
      detail: `${w.why} Every figure below is stored under the name the sheet gives and belongs to no`
        + ` employee record, so nothing in the product can place this person at a company or a store,`
        + ` and a viewer held to one company will not see these rows at all.`,
      measure: null,
    });
  }

  console.log(`\nWhat measuring the sheet found — ${defects.length} things:\n`);
  for (const d of defects) {
    console.log(`  [${d.kind}${d.month ? ` ${d.month}` : ""}] ${d.headline}`);
    console.log(`      ${d.detail.replace(/\s+/g, " ")}\n`);
  }

  const notes = sheet.months.filter((m) => m.note !== null);
  if (notes.length > 0) {
    console.log(`What the sheet says about itself, in its own margins — ${notes.length}`
      + ` note${notes.length === 1 ? "" : "s"}, kept against the month ${notes.length === 1 ? "it sits" : "they sit"} on:\n`);
    for (const m of notes) console.log(`  ${m.month}  ${m.note}`);
    console.log("");
  }

  if (sheet.statusFormula) {
    console.log(`The sheet's own rule for the monthly status, as written in it:\n  ${sheet.statusFormula}\n`
      + "  It is stored verbatim and never run. This system does not recompute a status;\n"
      + "  it holds the one the business recorded.\n");
  }

  /* ------------------------------------------------------------- snapshots */
  console.log("Into kpi_snapshots, where kpi/mine and kpi/overview would read them:\n");
  let refusals = 0;
  for (const name of names) {
    if (names.length > 1) console.log(`  ${name}`);
    for (const f of snapshotFit(who.get(name)!, breakAt)) {
      console.log(`  ${f.column}${f.kpi ? ` (nearest KPI: ${f.kpi})` : ""}\n      ${f.verdict}`);
      refusals++;
    }
  }
  console.log(`\n  Nothing is written there: ${refusals} columns, ${refusals} reasons not to. The KPIs`
    + `\n  on those keys are measured by the product from the ERP; the sheet's own figures stay in`
    + `\n  its own tables, where the reward scheme page reads them as what the sheet recorded.\n`);

  /* ------------------------------------------------------------- the note */
  const note = [
    `Read from "${FILE}", ${TRACKER} and ${SUMMARY}: ${sheet.months.length} months and`
      + ` ${sheet.periods.length} reward rows, ${sheet.months[0]?.month} to ${sheet.months.at(-1)?.month}.`,
    ...defects.map((d) => d.headline),
    notes.length > 0
      ? `The sheet carries ${notes.length} note${notes.length === 1 ? "" : "s"} of its own against these`
        + ` months, kept with them.`
      : "",
    "These figures were typed into a spreadsheet, not measured by this system, and nothing here"
      + " recalculates the monthly status or the reward answer.",
  ].filter(Boolean).join(" ");

  if (!apply) {
    console.log(`It would write ${sheet.months.length} month rows, ${sheet.periods.length} period rows`
      + ` and ${defects.length} findings, and leave an import note reading:\n\n  ${note}\n`);
    console.log("Dry run — nothing was written. Re-run with --apply.");
    await store.close();
    return;
  }

  const found = Date.now();
  const importId = (await store.run(
    `INSERT INTO imports (kind, filename, at, by_name, rows_in, rows_accepted, rows_rejected, state, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
    ["kpi_tracker", FILE, found, "Import script",
      sheet.months.length + sheet.periods.length, sheet.months.length + sheet.periods.length, 0, note],
  )).lastId;

  /* Re-runnable: this source's rows are replaced wholesale, and the run
     before it no longer describes anything, so it stops claiming to. */
  await store.run("UPDATE imports SET state = 'superseded' WHERE kind = ? AND state = 'done' AND id <> ?",
    ["kpi_tracker", importId ?? -1]);
  for (const table of ["kpi_tracker_months", "kpi_tracker_periods", "kpi_tracker_defects"]) {
    await store.run(`DELETE FROM ${table} WHERE source = ?`, [SOURCE]);
  }

  await insertMany(store, "kpi_tracker_months",
    ["source", "import_id", "employee_name", "employee_code", "company_code", "store_name", "month",
      "target_pct", "sales_target", "sales_achieved", "gate", "margin_3m_pct", "cost_of_sales",
      "purchases", "status", "note", "status_formula"],
    sheet.months.map((m) => {
      const w = who.get(m.employee)!;
      const isStated = statedMonth !== null && m.month === statedMonth;
      return [SOURCE, importId, m.employee, w.employeeCode, w.companyCode, m.store || null, m.month,
        m.targetPct, isStated ? stated.target : null, isStated ? stated.achieved : null,
        m.gate, m.marginPct, m.costOfSales, m.purchases, m.status, m.note, sheet.statusFormula];
    }));

  await insertMany(store, "kpi_tracker_periods",
    ["source", "import_id", "employee_name", "employee_code", "company_code", "period_type",
      "period_start", "period_end", "span_months", "months_observed", "eligible_months",
      "review_months", "recent_status", "reward_eligible", "answer_formula"],
    sheet.periods.map((p) => {
      const w = who.get(p.employee) ?? { employeeCode: null, companyCode: null };
      return [SOURCE, importId, p.employee, w.employeeCode, w.companyCode, p.periodType,
        p.start, p.end, spanMonths(p.start, p.end), p.observed, p.eligible, p.review,
        p.recentStatus, p.answer, sheet.answerFormula];
    }));

  await insertMany(store, "kpi_tracker_defects",
    ["source", "import_id", "kind", "company_code", "employee_name", "subject", "month", "headline", "detail", "measure", "found_at"],
    defects.map((d) => [SOURCE, importId, d.kind, who.get(d.person)?.companyCode ?? null, d.person,
      d.subject, d.month, d.headline, d.detail.replace(/\s+/g, " "), d.measure, found]));

  console.log(`Written  ${sheet.months.length} months, ${sheet.periods.length} reward rows,`
    + ` ${defects.length} findings, import ${importId}.`);
  console.log(`\n${note.replace(/\. /g, ".\n")}`);
  await store.close();
}

await main();
