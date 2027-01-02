/**
 * The ingestion pipeline: stage, check, publish, quarantine.
 *
 * Wisdom 9 has no API. An on-premises reader pulls from a read-only SQL
 * account and pushes batches here, one kind at a time. The Data Centre's
 * table upload is the same thing by hand, so it comes through the same door:
 * there is one way rows become figures, and it is this file.
 *
 *   1. CHECK    every row against the kind's contract (INGEST_CONTRACT):
 *               required fields, types, lengths, signs.
 *   2. RESOLVE  Wisdom's codes to ours, a batch at a time (never a query per
 *               row): company, store (locations.erp_code, else our code),
 *               item, employee.
 *   3. PUBLISH  the rows that passed into the live tables, inside ONE
 *               transaction, keyed on Wisdom's own ids so a re-sent row
 *               updates what it made instead of adding a second one. A row
 *               that would change nothing is not written at all.
 *   4. STAGE    every row, with what happened to it, in staged_rows — the
 *               ones that failed stay there in quarantine, with the reason a
 *               person can act on, until they are retried or dismissed.
 *   5. REBUILD  fact_month for the months and stores the batch touched, so
 *               every sales page reads the new rows at once.
 *
 * Nothing here knows about HTTP. server/modules/ingest.ts is the door for the
 * reader; server/modules/datacentre.ts the door for a file.
 */
import { createHash } from "node:crypto";
import type { Param, Querier, Store } from "./db.ts";

export const CONNECTOR = "wisdom";
/** A batch may carry this many rows. More is a 413: split it. */
export const MAX_ROWS = 5000;
/** And this many bytes. Vercel refuses a request body over 4.5 MB before
 *  our code sees it, so the limit sits under that with room to spare. */
export const MAX_BYTES = 4 * 1024 * 1024;

export const KINDS = [
  "stores", "items", "stock", "sales", "movements",
  "customers", "suppliers", "employees", "attendance",
] as const;
export type Kind = (typeof KINDS)[number];
export const isKind = (k: unknown): k is Kind => typeof k === "string" && (KINDS as readonly string[]).includes(k);

/* ============================================================ contract */

type FieldType = "text" | "number" | "money" | "date" | "timestamp" | "boolean" | "enum";
export interface FieldDef {
  field: string; type: FieldType; required: boolean; note: string;
  max?: number; values?: readonly string[];
}

const COMPANY: FieldDef = { field: "company", type: "text", required: true, max: 40,
  note: "Which company the row belongs to: our code (RDS, MZY, ALA, MRS) or Wisdom's company id once it is mapped. Send the same value every time." };
const STORE: FieldDef = { field: "storeCode", type: "text", required: true, max: 40,
  note: "Wisdom's store or warehouse code. It must be set as the store's ERP code in Settings → Locations." };
const ITEM: FieldDef = { field: "itemCode", type: "text", required: true, max: 60,
  note: "Wisdom's item code. Matched to our part number, then barcode, then a match made by hand." };
const VOID: FieldDef = { field: "void", type: "boolean", required: false,
  note: "true when Wisdom has deleted or cancelled the row. Only the identifying fields are needed." };
const DOC: FieldDef[] = [
  { field: "docNo", type: "text", required: true, max: 60, note: "The document number. With docType and lineNo, the row's identity." },
  { field: "lineNo", type: "text", required: true, max: 20, note: "The line on the document." },
  { field: "date", type: "date", required: true, note: "YYYY-MM-DD, the document's own date in Dubai time." },
];

export const INGEST_CONTRACT: Record<Kind, { label: string; identity: string[]; fields: FieldDef[] }> = {
  stores: {
    label: "Stores and warehouses",
    identity: ["company", "storeCode"],
    fields: [COMPANY, STORE,
      { field: "name", type: "text", required: false, max: 120, note: "Wisdom's name for it, shown when it is not mapped yet." },
      { field: "active", type: "boolean", required: false, note: "" }],
  },
  items: {
    label: "Items (the part master)",
    identity: ["itemCode"],
    fields: [COMPANY, ITEM,
      { field: "name", type: "text", required: true, max: 200, note: "" },
      { field: "group", type: "text", required: false, max: 80, note: "Product group. New items without one go under General." },
      { field: "brand", type: "text", required: false, max: 80, note: "" },
      { field: "barcode", type: "text", required: false, max: 60, note: "" },
      { field: "unit", type: "text", required: false, max: 10, note: "EA, SET, L, KG." },
      { field: "supplierCode", type: "text", required: false, max: 40, note: "The usual supplier, as in the suppliers batch." },
      { field: "listPrice", type: "money", required: false, note: "" },
      { field: "tradePrice", type: "money", required: false, note: "" },
      { field: "cost", type: "money", required: false, note: "Unit cost. Null where unknown, never zero." },
      { field: "supersededBy", type: "text", required: false, max: 60, note: "The item that replaces it." },
      VOID],
  },
  stock: {
    label: "Stock on hand (a snapshot per store)",
    identity: ["company", "storeCode", "itemCode"],
    fields: [COMPANY, STORE, ITEM,
      { field: "onHand", type: "number", required: true, note: "Signed. A negative balance is kept, not corrected." },
      { field: "onOrder", type: "number", required: false, note: "" },
      { field: "allocated", type: "number", required: false, note: "" },
      { field: "snapshotAt", type: "timestamp", required: true, note: "When the balance was read, with its timezone: 2026-12-15T06:00:00+04:00." },
      VOID],
  },
  sales: {
    label: "Sales invoice and credit note lines",
    identity: ["company", "docType", "docNo", "lineNo"],
    fields: [COMPANY,
      { field: "docType", type: "enum", required: true, values: ["invoice", "credit"], note: "invoice or credit (a credit note)." },
      ...DOC, STORE, ITEM,
      { field: "qty", type: "number", required: true, note: "Signed as the document reads: positive on an invoice, negative on a credit note." },
      { field: "netValue", type: "money", required: false, note: "Excluding VAT, after discount, with the same sign as qty." },
      { field: "cost", type: "money", required: false, note: "The line's cost of goods, with the same sign as qty. Null where unknown." },
      { field: "customerCode", type: "text", required: false, max: 40, note: "As in the customers batch. Empty for a cash sale." },
      { field: "salesmanCode", type: "text", required: false, max: 40, note: "As in the employees batch." },
      VOID],
  },
  movements: {
    label: "Stock movements (receipts, issues, transfers, adjustments)",
    identity: ["company", "docType", "docNo", "lineNo"],
    fields: [COMPANY,
      { field: "docType", type: "text", required: true, max: 20, note: "Wisdom's document type, e.g. GRN, TRF, ADJ." },
      ...DOC, STORE, ITEM,
      { field: "type", type: "enum", required: true, values: ["receipt", "issue", "transfer", "adjust"], note: "" },
      { field: "qty", type: "number", required: true, note: "Signed by its effect on the shelf: + in, − out. A transfer is two lines, one per store." },
      { field: "cost", type: "money", required: false, note: "The line's cost value, unsigned. Null where unknown." },
      VOID],
  },
  customers: {
    label: "Customers",
    identity: ["company", "customerCode"],
    fields: [COMPANY,
      { field: "customerCode", type: "text", required: true, max: 40, note: "Kept as <company>-<code>, so two companies' codes never collide." },
      { field: "name", type: "text", required: true, max: 200, note: "" },
      { field: "type", type: "enum", required: false, values: ["workshop", "garage", "fleet", "dealer", "retail_chain", "counter_cash"], note: "" },
      { field: "region", type: "text", required: false, max: 60, note: "" },
      { field: "creditLimit", type: "money", required: false, note: "Null where no limit is set, never zero." },
      { field: "creditUsed", type: "money", required: false, note: "The balance owed now." },
      { field: "overdue", type: "money", required: false, note: "" },
      { field: "terms", type: "text", required: false, max: 40, note: "" },
      { field: "active", type: "boolean", required: false, note: "" },
      VOID],
  },
  suppliers: {
    label: "Suppliers",
    identity: ["supplierCode"],
    fields: [COMPANY,
      { field: "supplierCode", type: "text", required: true, max: 40, note: "Suppliers are shared by the group, like items." },
      { field: "name", type: "text", required: true, max: 200, note: "" },
      { field: "country", type: "text", required: false, max: 60, note: "" },
      { field: "currency", type: "text", required: false, max: 3, note: "" },
      { field: "terms", type: "text", required: false, max: 40, note: "" },
      { field: "active", type: "boolean", required: false, note: "" },
      VOID],
  },
  employees: {
    label: "Employees",
    identity: ["company", "employeeCode"],
    fields: [COMPANY,
      { field: "employeeCode", type: "text", required: true, max: 40, note: "Kept as <company>-<code>." },
      { field: "name", type: "text", required: true, max: 120, note: "" },
      { field: "storeCode", type: "text", required: false, max: 40, note: "Where they work, as a Wisdom store code." },
      { field: "role", type: "text", required: false, max: 40, note: "salesman, storeman, driver, manager, admin, accounts." },
      { field: "isSalesman", type: "boolean", required: false, note: "" },
      { field: "startedOn", type: "date", required: false, note: "" },
      { field: "endedOn", type: "date", required: false, note: "Set when they leave." },
      { field: "phone", type: "text", required: false, max: 30, note: "" },
      VOID],
  },
  attendance: {
    label: "Attendance days",
    identity: ["company", "employeeCode", "date"],
    fields: [COMPANY,
      { field: "employeeCode", type: "text", required: true, max: 40, note: "As in the employees batch." },
      { field: "date", type: "date", required: true, note: "" },
      { field: "status", type: "enum", required: true, values: ["present", "absent", "leave", "off", "sick"], note: "" },
      { field: "hours", type: "number", required: false, note: "" },
      { field: "lateMinutes", type: "number", required: false, note: "" },
      VOID],
  },
};

/* ============================================================== checking */

export type Value = string | number | boolean | null;
export interface Checked { kind: Kind; key: string; isVoid: boolean; f: Record<string, Value> }
export type CheckResult = { ok: true; row: Checked } | { ok: false; reason: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/* A timestamp must say where it was taken. "06:00" alone is three different
   moments depending on whose clock, and a stock snapshot dated by the wrong
   one sorts before the sale it already includes. */
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const NUM_RE = /^-?\d+(\.\d+)?$/;

function realDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function readValue(def: FieldDef, v: unknown): { ok: true; value: Value } | { ok: false; reason: string } {
  const name = def.field;
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    return def.required ? { ok: false, reason: `${name} is missing` } : { ok: true, value: null };
  }
  switch (def.type) {
    case "text": {
      if (typeof v !== "string" && typeof v !== "number") return { ok: false, reason: `${name} must be text` };
      const s = String(v).trim();
      if (def.max && s.length > def.max) return { ok: false, reason: `${name} is longer than ${def.max} characters` };
      return { ok: true, value: s };
    }
    case "enum": {
      const s = String(v).trim().toLowerCase();
      if (!def.values!.includes(s)) return { ok: false, reason: `${name} must be one of ${def.values!.join(", ")} (it was "${String(v).slice(0, 30)}")` };
      return { ok: true, value: s };
    }
    case "number":
    case "money": {
      /* SQL Server's decimals arrive as strings from most drivers, so a
         plain decimal string is a number. "1,234" is not: whether that comma
         is a thousands mark or a decimal point is exactly the guess we will
         not make. */
      const n = typeof v === "number" ? v : typeof v === "string" && NUM_RE.test(v.trim()) ? Number(v.trim()) : NaN;
      if (!Number.isFinite(n)) return { ok: false, reason: `${name} is not a number ("${String(v).slice(0, 30)}")` };
      if (Math.abs(n) > 1e12) return { ok: false, reason: `${name} is too large to be real (${n})` };
      return { ok: true, value: n };
    }
    case "date": {
      const s = String(v).trim();
      if (!realDate(s)) return { ok: false, reason: `${name} must be a date written YYYY-MM-DD ("${s.slice(0, 30)}")` };
      if (s < "2000-01-01" || s > "2100-01-01") return { ok: false, reason: `${name} ${s} is outside any year we trade in` };
      return { ok: true, value: s };
    }
    case "timestamp": {
      const s = String(v).trim();
      if (!TS_RE.test(s) || Number.isNaN(Date.parse(s))) {
        return { ok: false, reason: `${name} must be a date and time with its timezone, e.g. 2026-12-15T06:00:00+04:00` };
      }
      return { ok: true, value: new Date(Date.parse(s)).toISOString() };
    }
    case "boolean": {
      if (v === true || v === 1 || v === "1" || v === "true") return { ok: true, value: true };
      if (v === false || v === 0 || v === "0" || v === "false") return { ok: true, value: false };
      return { ok: false, reason: `${name} must be true or false` };
    }
  }
}

/** One row against its kind's contract. Pure: no database. */
export function checkRow(kind: Kind, raw: unknown): CheckResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "the row is not an object" };
  const r = raw as Record<string, unknown>;
  const c = INGEST_CONTRACT[kind];
  const voidRead = r.void === undefined ? { ok: true as const, value: false } : readValue(VOID, r.void);
  if (!voidRead.ok) return voidRead;
  const isVoid = voidRead.value === true;

  const f: Record<string, Value> = {};
  const problems: string[] = [];
  for (const def of c.fields) {
    if (def.field === "void") continue;
    /* A voided row needs only what identifies it: the rest of a deleted
       line is whatever Wisdom left behind, and checking it would hold a
       deletion in quarantine for a field nobody will read. */
    const needed = isVoid ? c.identity.includes(def.field) || def.field === "company" : def.required;
    const got = readValue({ ...def, required: needed }, r[def.field]);
    if (!got.ok) { if (needed || !isVoid) problems.push(got.reason); continue; }
    f[def.field] = got.value;
  }
  if (problems.length) return { ok: false, reason: problems.slice(0, 3).join("; ") };

  if (!isVoid) {
    /* The signs that make a sales figure true or false. */
    if (kind === "sales") {
      const qty = Number(f.qty);
      if (qty === 0) return { ok: false, reason: "qty is 0: a line that sold nothing is not a sale" };
      if (f.docType === "invoice" && qty < 0) return { ok: false, reason: "an invoice line has a negative qty — send returns as credit lines" };
      if (f.docType === "credit" && qty > 0) return { ok: false, reason: "a credit note line must have a negative qty" };
      for (const k of ["netValue", "cost"] as const) {
        if (f[k] !== null && Number(f[k]) !== 0 && Math.sign(Number(f[k])) !== Math.sign(qty)) {
          return { ok: false, reason: `${k} has the opposite sign to qty` };
        }
      }
    }
    if (kind === "movements") {
      const qty = Number(f.qty);
      if (qty === 0) return { ok: false, reason: "qty is 0: a movement that moved nothing" };
      if (f.type === "receipt" && qty < 0) return { ok: false, reason: "a receipt with a negative qty — send a reversal as type adjust" };
      if (f.type === "issue" && qty > 0) return { ok: false, reason: "an issue with a positive qty — send it as type adjust" };
      if (f.cost !== null && Number(f.cost) < 0) return { ok: false, reason: "cost must be unsigned on a movement" };
    }
    if (kind === "employees" && f.startedOn && f.endedOn && String(f.endedOn) < String(f.startedOn)) {
      return { ok: false, reason: "endedOn is before startedOn" };
    }
    if (kind === "attendance") {
      if (f.hours !== null && (Number(f.hours) < 0 || Number(f.hours) > 24)) return { ok: false, reason: "hours must be between 0 and 24" };
      if (f.lateMinutes !== null && (Number(f.lateMinutes) < 0 || Number(f.lateMinutes) > 1440)) return { ok: false, reason: "lateMinutes must be between 0 and 1440" };
    }
    for (const k of ["creditLimit", "creditUsed", "overdue", "listPrice", "tradePrice"]) {
      if (f[k] !== undefined && f[k] !== null && Number(f[k]) < 0 && k !== "creditUsed") {
        return { ok: false, reason: `${k} cannot be negative` };
      }
    }
  }

  const key = c.identity.map((k) => String(f[k] ?? "").toUpperCase()).join("|");
  return { ok: true, row: { kind, key, isVoid, f } };
}

/* ============================================================ resolving */

export interface Scope {
  /** Our company codes this caller may write to; null for the whole group. */
  companies: string[] | null;
  /** Our location codes; null for every location of those companies. */
  locations: string[] | null;
}

interface Lookups {
  companyOf: (theirs: string) => string | null;
  /** company → (their store code, upper) → our location code */
  storeOf: (company: string, theirs: string) => string | null;
  locationCompany: Map<string, string>;
  partOf: (code: string) => string | null;
  employees: Map<string, { company: string; location: string | null }>;
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

/** Read in IN-lists of 500 — well under either engine's parameter limit. */
async function inChunks<T>(t: Querier, sql: (m: string) => string, values: string[], extra: Param[] = []): Promise<T[]> {
  const out: T[] = [];
  const uniq = [...new Set(values)];
  for (let i = 0; i < uniq.length; i += 500) {
    const slice = uniq.slice(i, i + 500);
    out.push(...await t.query<T>(sql(marks(slice.length)), [...extra, ...slice]));
  }
  return out;
}

async function lookups(t: Querier, connector: string, rows: Checked[]): Promise<Lookups> {
  const companies = await t.query<{ code: string }>("SELECT code FROM companies WHERE kind <> 'group'");
  const ours = new Set(companies.map((c) => c.code.toUpperCase()));
  /* Wisdom's company id, where it is not simply our code, is a mapping a
     person confirmed on the Wisdom panel: kind 'company', ours → theirs. */
  const mapped = await t.query<{ our_field: string; their_field: string | null }>(
    "SELECT our_field, their_field FROM connector_mappings WHERE connector = ? AND kind = 'company' AND their_field IS NOT NULL",
    [CONNECTOR]);
  const theirsToOurs = new Map(mapped.map((m) => [String(m.their_field).toUpperCase(), m.our_field]));
  const companyOf = (theirs: string) => {
    const k = theirs.trim().toUpperCase();
    return theirsToOurs.get(k) ?? (ours.has(k) ? companies.find((c) => c.code.toUpperCase() === k)!.code : null);
  };

  const locs = await t.query<{ code: string; company_code: string; erp_code: string | null }>(
    /* Closed stores too: Wisdom still sends their history, and "unknown
       store" would send a person looking for a mapping that is already set. */
    "SELECT code, company_code, erp_code FROM locations");
  const byCompany = new Map<string, { erp: Map<string, string>; own: Map<string, string> }>();
  const locationCompany = new Map<string, string>();
  for (const l of locs) {
    locationCompany.set(l.code, l.company_code);
    const m = byCompany.get(l.company_code) ?? { erp: new Map(), own: new Map() };
    if (l.erp_code) m.erp.set(l.erp_code.trim().toUpperCase(), l.code);
    m.own.set(l.code.toUpperCase(), l.code);
    byCompany.set(l.company_code, m);
  }
  /* The ERP code first: it is the mapping somebody set on purpose. Our own
     code second, so a reader that already sends RDS-01 needs no mapping.
     A store is only ever looked for inside its own company, because two
     companies' Wisdom databases can both call their shop "01". */
  const storeOf = (company: string, theirs: string) => {
    const m = byCompany.get(company);
    const k = theirs.trim().toUpperCase();
    return m?.erp.get(k) ?? m?.own.get(k) ?? null;
  };

  const codes = rows.map((r) => r.f.itemCode).filter((v): v is string => typeof v === "string");
  const parts = new Map<string, string>();
  if (codes.length) {
    const exact = await inChunks<{ part_no: string }>(t, (m) => `SELECT part_no FROM parts WHERE part_no IN (${m})`, codes);
    for (const p of exact) parts.set(p.part_no.toUpperCase(), p.part_no);
    const missing = codes.filter((c) => !parts.has(c.toUpperCase()));
    if (missing.length) {
      /* The exact code only: case is the one difference we forgive, since
         SQL Server compares without it. Anything looser is a suggestion for
         a person on the Unmatched list, never a silent match. */
      const upper = await inChunks<{ part_no: string }>(t, (m) => `SELECT part_no FROM parts WHERE UPPER(part_no) IN (${m})`,
        missing.map((c) => c.toUpperCase()));
      for (const p of upper) if (!parts.has(p.part_no.toUpperCase())) parts.set(p.part_no.toUpperCase(), p.part_no);
      const stillMissing = missing.filter((c) => !parts.has(c.toUpperCase()));
      const byBarcode = await inChunks<{ part_no: string; barcode: string }>(t,
        (m) => `SELECT part_no, barcode FROM parts WHERE barcode IN (${m})`, stillMissing);
      for (const p of byBarcode) parts.set(p.barcode.toUpperCase(), p.part_no);
      const byHand = await inChunks<{ external_code: string; matched_part: string }>(t,
        (m) => `SELECT external_code, matched_part FROM unmatched_items WHERE matched_part IS NOT NULL AND external_code IN (${m})`,
        stillMissing);
      for (const p of byHand) if (!parts.has(p.external_code.toUpperCase())) parts.set(p.external_code.toUpperCase(), p.matched_part);
    }
  }
  const partOf = (code: string) => parts.get(code.trim().toUpperCase()) ?? null;

  const empCodes = rows.filter((r) => r.kind === "attendance").map((r) => String(r.f.employeeCode ?? ""));
  const employees = new Map<string, { company: string; location: string | null }>();
  if (empCodes.length) {
    const candidates = new Set<string>();
    for (const r of rows) {
      if (r.kind !== "attendance") continue;
      const co = companyOf(String(r.f.company));
      if (co) candidates.add(nsCode(co, String(r.f.employeeCode), connector));
      candidates.add(String(r.f.employeeCode));
    }
    const found = await inChunks<{ code: string; company_code: string; location_code: string | null }>(t,
      (m) => `SELECT code, company_code, location_code FROM employees WHERE code IN (${m})`, [...candidates]);
    for (const e of found) employees.set(e.code, { company: e.company_code, location: e.location_code });
  }

  return { companyOf, storeOf, locationCompany, partOf, employees };
}

/** Wisdom's customer and employee codes are per company; ours are group-wide.
 *  A file brings codes already in our form, so it keeps them as they are. */
export function nsCode(company: string, code: string, connector: string): string {
  return connector === CONNECTOR ? `${company}-${code.trim()}` : code.trim();
}

/* ============================================================ publishing */

export type RowState = "published" | "unchanged" | "voided" | "quarantined";

export interface RowOutcome {
  rowNo: number;
  state: RowState;
  reason: string | null;
  key: string | null;
  company: string | null;
  location: string | null;
  /** YYYY-MM for a row that lands in fact_month */
  period: string | null;
  /** "table|keycol=value|keycol=value", for an undo to find the row again */
  target: string | null;
  /** The row it replaced, for an undo to put back. Files only. */
  prior: string | null;
  payload: unknown;
}

export interface PublishResult {
  rowsIn: number;
  published: number;
  unchanged: number;
  voided: number;
  quarantined: number;
  /** stock lines a final snapshot set to nought */
  zeroed: number;
  outcomes: RowOutcome[];
  months: string[];
  locations: string[];
  /** unknown item codes put on the Unmatched list */
  unmatched: number;
  /** every item code nobody could place, with the units riding on it */
  unknownItems: Map<string, number>;
}

export interface PublishOptions {
  connector: string;          // "wisdom" | "file"
  source: string;             // movements.source etc.
  kind: Kind;
  rows: unknown[];
  scope: Scope;
  importId: number | null;
  /** A stock batch that ends a snapshot: lines it did not mention go to 0. */
  finalSnapshot?: boolean;
  today: string;
  now: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const monthOf = (d: string) => d.slice(0, 7);

/** Insert or update, chunked under both engines' parameter limits. */
export async function upsertMany(
  t: Querier, dialect: Store["dialect"], table: string, cols: string[], conflict: string[], rows: Param[][],
  update: string[] = cols.filter((c) => !conflict.includes(c)),
): Promise<void> {
  if (rows.length === 0) return;
  const chunk = Math.max(1, Math.floor((dialect === "postgres" ? 60_000 : 30_000) / cols.length));
  const one = `(${cols.map(() => "?").join(",")})`;
  const tail = update.length
    ? ` ON CONFLICT (${conflict.join(", ")}) DO UPDATE SET ${update.map((c) => `${c} = excluded.${c}`).join(", ")}`
    : ` ON CONFLICT (${conflict.join(", ")}) DO NOTHING`;
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    await t.run(`INSERT INTO ${table} (${cols.join(", ")}) VALUES ${slice.map(() => one).join(",")}${tail}`, slice.flat());
  }
}

/** The same row, compared the way a database compares it: a number is a
 *  number whichever engine handed it back. */
function same(a: unknown, b: unknown): boolean {
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === "number" || typeof b === "number") {
    const x = Number(a), y = Number(b);
    return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 1e-9;
  }
  return String(a) === String(b);
}
const differs = (cur: Record<string, unknown>, next: Record<string, unknown>, cols: string[]) =>
  cols.some((c) => !same(cur[c], next[c]));

/* A field the source sent as null, or left out, keeps what we hold. Wisdom
   leaving a barcode blank on one pull is far more often a join that came
   back empty than a barcode that was really taken away. */
const keep = <T>(next: T | null | undefined, cur: T): T => (next === null || next === undefined ? cur : next);

interface Resolved extends Checked {
  rowNo: number;
  company: string;
  location: string | null;
  partNo: string | null;
  payload: unknown;
}

/**
 * Check, resolve and publish one batch of one kind. Call it inside a
 * transaction: every write here commits together or not at all.
 */
export async function publishRows(t: Querier, dialect: Store["dialect"], o: PublishOptions): Promise<PublishResult> {
  const outcomes: RowOutcome[] = [];
  const quarantine = (rowNo: number, payload: unknown, reason: string, extra: Partial<RowOutcome> = {}) =>
    outcomes.push({ rowNo, state: "quarantined", reason, key: null, company: null, location: null,
      period: null, target: null, prior: null, payload, ...extra });

  /* ---------------------------------------------------- 1. the contract */
  const checked: Array<Checked & { rowNo: number; payload: unknown }> = [];
  const firstAt = new Map<string, number>();
  const firstCompany = new Map<string, string | null>();
  o.rows.forEach((raw, i) => {
    const rowNo = i + 1;
    const c = checkRow(o.kind, raw);
    if (!c.ok) { quarantine(rowNo, raw, c.reason); return; }
    /* The same line twice in one batch: the first wins and the second is
       held, because quietly keeping the last would let the order rows
       happened to be read in decide a figure. */
    const seen = firstAt.get(c.row.key);
    const company = c.row.f.company === null || c.row.f.company === undefined ? null : String(c.row.f.company);
    /* Items are one catalogue for the whole group, so Wisdom sending the
       same part once per company is not a mistake: the first row stands
       and the others are the same part, not a line to hold for review. */
    if (seen !== undefined && o.kind === "items" && firstCompany.get(c.row.key) !== company) {
      outcomes.push({ rowNo, state: "unchanged", reason: `the same part as row ${seen}: one catalogue for the whole group`,
        key: c.row.key, company, location: null, period: null, target: null, prior: null, payload: raw });
      return;
    }
    if (seen !== undefined) { quarantine(rowNo, raw, `the same ${INGEST_CONTRACT[o.kind].identity.join(" + ")} as row ${seen} of this batch`); return; }
    firstAt.set(c.row.key, rowNo);
    firstCompany.set(c.row.key, company);
    checked.push({ ...c.row, rowNo, payload: raw });
  });

  /* ---------------------------------------------------- 2. our codes */
  const L = await lookups(t, o.connector, checked);
  const resolved: Resolved[] = [];
  const unknownItems = new Map<string, number>();
  for (const r of checked) {
    const theirs = String(r.f.company ?? "");
    const company = L.companyOf(theirs);
    if (!company) {
      quarantine(r.rowNo, r.payload, `unknown company "${theirs}" — it is not one of our company codes. Map it on the Wisdom panel in the Data Centre.`);
      continue;
    }
    if (o.scope.companies !== null && !o.scope.companies.includes(company)) {
      quarantine(r.rowNo, r.payload, `company ${company} is outside what this key may write to`, { company });
      continue;
    }
    let location: string | null = null;
    const storeCode = typeof r.f.storeCode === "string" ? r.f.storeCode : null;
    if (storeCode) {
      location = L.storeOf(company, storeCode);
      if (!location) {
        quarantine(r.rowNo, r.payload, `unknown store code ${storeCode} — set its ERP code in Settings → Locations`, { company });
        continue;
      }
      if (o.scope.locations !== null && !o.scope.locations.includes(location)) {
        quarantine(r.rowNo, r.payload, `store ${location} is outside what this key may write to`, { company, location });
        continue;
      }
    }
    let partNo: string | null = null;
    if (typeof r.f.itemCode === "string" && o.kind !== "items") {
      partNo = L.partOf(r.f.itemCode);
      if (!partNo && !r.isVoid) {
        unknownItems.set(r.f.itemCode, (unknownItems.get(r.f.itemCode) ?? 0) + Math.abs(Number(r.f.qty ?? r.f.onHand ?? 0)));
        quarantine(r.rowNo, r.payload,
          `unknown item ${r.f.itemCode} — send it in an items batch first, or match it in Data Centre → Unmatched items`,
          { company, location });
        continue;
      }
    }
    resolved.push({ ...r, company, location, partNo });
  }

  /* Codes nobody can place go where people already match codes by hand,
     once each: a code that turns up in every batch must not queue itself
     every batch. Retrying the quarantine after matching it publishes them. */
  let unmatched = 0;
  /* A file queues its own unknown codes against its import, so undoing the
     file takes them off the list again (server/modules/datacentre.ts). */
  if (unknownItems.size && o.connector === CONNECTOR) {
    const have = new Set((await inChunks<{ external_code: string }>(t,
      (m) => `SELECT external_code FROM unmatched_items WHERE source = ? AND import_id IS NULL AND external_code IN (${m})`,
      [...unknownItems.keys()], [o.connector])).map((r) => r.external_code));
    const add = [...unknownItems].filter(([code]) => !have.has(code));
    for (let i = 0; i < add.length; i += 500) {
      const slice = add.slice(i, i + 500);
      await t.run(
        `INSERT INTO unmatched_items (source, external_code, description, units, first_seen) VALUES ${slice.map(() => "(?, ?, ?, ?, ?)").join(",")}`,
        slice.flatMap(([code, units]) => [o.connector, code, `From ${o.connector === CONNECTOR ? "Wisdom" : "a file"}`, units || null, o.now]));
    }
    unmatched = add.length;
  }

  /* ---------------------------------------------------- 3. publish */
  const months = new Set<string>();
  const locations = new Set<string>();
  let zeroed = 0;
  const ok = (r: Resolved, state: RowState, target: string | null, prior: Record<string, unknown> | null, period: string | null = null) => {
    outcomes.push({
      rowNo: r.rowNo, state, reason: null, key: r.key, company: r.company, location: r.location, period,
      target, prior: prior && o.importId !== null ? JSON.stringify(prior) : null, payload: r.payload,
    });
  };

  const P = { t, dialect, o, ok, quarantine, months, locations };
  switch (o.kind) {
    case "stores": for (const r of resolved) ok(r, "unchanged", null, null); break;
    case "items": await publishItems(P, resolved); break;
    case "suppliers": await publishSuppliers(P, resolved); break;
    case "customers": await publishCustomers(P, resolved); break;
    case "employees": await publishEmployees(P, resolved, L); break;
    case "attendance": await publishAttendance(P, resolved, L); break;
    case "stock": zeroed = await publishStock(P, resolved, outcomes.filter((x) => x.state === "quarantined").map((x) => x.payload)); break;
    case "sales":
    case "movements": await publishMovements(P, resolved); break;
  }

  /* fact_month for exactly what moved, so every sales page agrees at once. */
  if ((o.kind === "sales" || o.kind === "movements") && months.size && locations.size) {
    await rebuildFactMonth(t, { locations: [...locations], months: [...months] });
    await refreshFeeds(t, dialect, o.source, [...locations], [...months], o.today);
  }

  outcomes.sort((a, b) => a.rowNo - b.rowNo);
  const n = (s: RowState) => outcomes.filter((x) => x.state === s).length;
  return {
    rowsIn: o.rows.length, published: n("published"), unchanged: n("unchanged"), voided: n("voided"),
    quarantined: n("quarantined"), zeroed, outcomes, unmatched, unknownItems,
    months: [...months].sort(), locations: [...locations].sort(),
  };
}

interface Pub {
  t: Querier; dialect: Store["dialect"]; o: PublishOptions;
  ok: (r: Resolved, state: RowState, target: string | null, prior: Record<string, unknown> | null, period?: string | null) => void;
  quarantine: (rowNo: number, payload: unknown, reason: string, extra?: Partial<RowOutcome>) => void;
  months: Set<string>; locations: Set<string>;
}

/* ----------------------------------------------------------------- items */

async function publishItems(P: Pub, rows: Resolved[]) {
  const { t, dialect, o } = P;
  const cols = ["part_no", "name", "part_group", "brand", "barcode", "unit", "supplier_code",
    "list_price", "trade_price", "cost", "superseded_by", "status", "created_at", "import_id"];
  const cmp = cols.filter((c) => c !== "created_at" && c !== "import_id");
  const codes = rows.map((r) => String(r.f.itemCode));
  const existing = new Map((await inChunks<Record<string, unknown>>(t,
    (m) => `SELECT ${cols.join(", ")} FROM parts WHERE part_no IN (${m})`, codes)).map((p) => [String(p.part_no), p]));
  /* Case is forgiven on the way in, as in lookups(): ABC-1 and abc-1 are
     one part, kept under the spelling we already hold. */
  const upperMap = new Map<string, string>();
  const missing = codes.filter((c) => !existing.has(c));
  if (missing.length) {
    for (const p of await inChunks<Record<string, unknown>>(t,
      (m) => `SELECT ${cols.join(", ")} FROM parts WHERE UPPER(part_no) IN (${m})`, missing.map((c) => c.toUpperCase()))) {
      upperMap.set(String(p.part_no).toUpperCase(), String(p.part_no));
      existing.set(String(p.part_no), p);
    }
  }
  const groupWide = o.scope.companies === null;
  const write: Param[][] = [];
  let needGeneral = false;
  for (const r of rows) {
    const given = String(r.f.itemCode);
    const partNo = existing.has(given) ? given : upperMap.get(given.toUpperCase()) ?? given;
    const cur = existing.get(partNo);
    const target = `parts|part_no=${partNo}`;
    if (cur && !groupWide) {
      /* Items are one catalogue for the whole group. A key held to one
         company may add a part the group has never had, but rewriting one
         every company sells would let one company's Wisdom overwrite
         another's description and price. */
      P.quarantine(r.rowNo, r.payload, `item ${partNo} is shared by every company — only a key with whole-group access may change it`,
        { company: r.company });
      continue;
    }
    if (r.isVoid) {
      if (!cur) { P.ok(r, "unchanged", null, null); continue; }
      if (cur.status === "obsolete") { P.ok(r, "unchanged", target, null); continue; }
      /* A part with history is never deleted: every past sale points at it. */
      write.push(cols.map((c) => (c === "status" ? "obsolete" : c === "import_id" ? o.importId : cur[c]) as Param));
      P.ok(r, "voided", target, cur);
      continue;
    }
    const next: Record<string, unknown> = {
      part_no: partNo,
      name: keep(r.f.name, cur?.name ?? partNo),
      part_group: keep(r.f.group, cur?.part_group ?? "General"),
      brand: keep(r.f.brand, cur?.brand ?? null),
      barcode: keep(r.f.barcode, cur?.barcode ?? null),
      unit: keep(r.f.unit, cur?.unit ?? "EA"),
      supplier_code: keep(r.f.supplierCode, cur?.supplier_code ?? null),
      list_price: keep(r.f.listPrice, cur?.list_price ?? null),
      trade_price: keep(r.f.tradePrice, cur?.trade_price ?? null),
      cost: keep(r.f.cost, cur?.cost ?? null),
      superseded_by: keep(r.f.supersededBy, cur?.superseded_by ?? null),
      status: r.f.supersededBy ? "superseded" : (cur?.status === "obsolete" ? "current" : cur?.status ?? "current"),
      created_at: cur?.created_at ?? o.now,
      import_id: o.importId,
    };
    if (next.part_group === "General") needGeneral = true;
    if (cur && !differs(cur, next, cmp)) { P.ok(r, "unchanged", target, null); continue; }
    write.push(cols.map((c) => next[c] as Param));
    P.ok(r, "published", target, cur ?? null);
  }
  if (needGeneral) {
    await t.run(
      `INSERT INTO part_groups (name, production_days, transit_days, service_level, ageing_days, service_frequency)
       VALUES ('General', 40, 20, 0.95, 365, 0.3) ON CONFLICT (name) DO NOTHING`);
  }
  await upsertMany(t, dialect, "parts", cols, ["part_no"], write, cols.filter((c) => c !== "part_no" && c !== "created_at"));
}

/* ------------------------------------------------------------- suppliers */

async function publishSuppliers(P: Pub, rows: Resolved[]) {
  const { t, dialect, o } = P;
  const cols = ["code", "name", "country", "currency", "terms", "usual_mode", "active", "import_id"];
  const cmp = cols.filter((c) => c !== "import_id");
  const existing = new Map((await inChunks<Record<string, unknown>>(t,
    (m) => `SELECT ${cols.join(", ")} FROM suppliers WHERE code IN (${m})`, rows.map((r) => String(r.f.supplierCode))))
    .map((s) => [String(s.code), s]));
  const groupWide = o.scope.companies === null;
  const write: Param[][] = [];
  for (const r of rows) {
    const code = String(r.f.supplierCode);
    const cur = existing.get(code);
    const target = `suppliers|code=${code}`;
    if (cur && !groupWide) {
      P.quarantine(r.rowNo, r.payload, `supplier ${code} is shared by every company — only a key with whole-group access may change it`, { company: r.company });
      continue;
    }
    if (r.isVoid) {
      if (!cur || Number(cur.active) === 0) { P.ok(r, "unchanged", cur ? target : null, null); continue; }
      write.push(cols.map((c) => (c === "active" ? 0 : c === "import_id" ? o.importId : cur[c]) as Param));
      P.ok(r, "voided", target, cur);
      continue;
    }
    const next: Record<string, unknown> = {
      code, name: keep(r.f.name, cur?.name ?? code),
      country: keep(r.f.country, cur?.country ?? null), currency: keep(r.f.currency, cur?.currency ?? null),
      terms: keep(r.f.terms, cur?.terms ?? null), usual_mode: cur?.usual_mode ?? "sea",
      active: r.f.active === null || r.f.active === undefined ? Number(cur?.active ?? 1) : r.f.active ? 1 : 0,
      import_id: o.importId,
    };
    if (cur && !differs(cur, next, cmp)) { P.ok(r, "unchanged", target, null); continue; }
    write.push(cols.map((c) => next[c] as Param));
    P.ok(r, "published", target, cur ?? null);
  }
  await upsertMany(t, dialect, "suppliers", cols, ["code"], write);
}

/* ------------------------------------------------------------- customers */

async function publishCustomers(P: Pub, rows: Resolved[]) {
  const { t, dialect, o } = P;
  const cols = ["code", "name", "type", "region", "credit_limit", "credit_used", "overdue_value", "terms",
    "status", "erp_id", "source", "created_at", "import_id"];
  const cmp = cols.filter((c) => c !== "created_at" && c !== "import_id" && c !== "source");
  const code = (r: Resolved) => nsCode(r.company, String(r.f.customerCode), o.connector);
  const existing = new Map((await inChunks<Record<string, unknown>>(t,
    (m) => `SELECT ${cols.join(", ")} FROM customers WHERE code IN (${m})`, rows.map(code))).map((c) => [String(c.code), c]));
  const write: Param[][] = [];
  for (const r of rows) {
    const c = code(r);
    const cur = existing.get(c);
    const target = `customers|code=${c}`;
    if (r.isVoid) {
      if (!cur || cur.status === "inactive") { P.ok(r, "unchanged", cur ? target : null, null); continue; }
      write.push(cols.map((k) => (k === "status" ? "inactive" : k === "import_id" ? o.importId : cur[k]) as Param));
      P.ok(r, "voided", target, cur);
      continue;
    }
    const next: Record<string, unknown> = {
      code: c, name: keep(r.f.name, cur?.name ?? c),
      /* NOT NULL in the schema, and a guess would put the account in the
         wrong segment on every customer page. Unclassified says so. */
      type: keep(r.f.type, cur?.type ?? "unclassified"),
      region: keep(r.f.region, cur?.region ?? null),
      credit_limit: keep(r.f.creditLimit, cur?.credit_limit ?? null),
      credit_used: keep(r.f.creditUsed, cur?.credit_used ?? null),
      overdue_value: keep(r.f.overdue, cur?.overdue_value ?? null),
      terms: keep(r.f.terms, cur?.terms ?? null),
      status: r.f.active === false ? "inactive" : r.f.active === true ? "active" : cur?.status ?? "active",
      erp_id: String(r.f.customerCode),
      source: cur?.source ?? o.source,
      created_at: cur?.created_at ?? o.now,
      import_id: o.importId,
    };
    if (cur && !differs(cur, next, cmp)) { P.ok(r, "unchanged", target, null); continue; }
    write.push(cols.map((k) => next[k] as Param));
    P.ok(r, "published", target, cur ?? null);
  }
  await upsertMany(t, dialect, "customers", cols, ["code"], write, cols.filter((k) => k !== "code" && k !== "created_at"));
}

/* ------------------------------------------------------------- employees */

async function publishEmployees(P: Pub, rows: Resolved[], L: Lookups) {
  const { t, dialect, o } = P;
  /* Only what Wisdom knows. Leave balances, pay band, visa dates and the
     manager line are kept in this app by HR and are never in this list, so
     an upsert from Wisdom cannot touch them. */
  const cols = ["code", "name", "company_code", "location_code", "role", "is_salesman", "started_on", "ended_on",
    "status", "phone", "source", "import_id"];
  const cmp = cols.filter((c) => c !== "import_id" && c !== "source");
  const code = (r: Resolved) => nsCode(r.company, String(r.f.employeeCode), o.connector);
  const existing = new Map((await inChunks<Record<string, unknown>>(t,
    (m) => `SELECT ${cols.join(", ")} FROM employees WHERE code IN (${m})`, rows.map(code))).map((e) => [String(e.code), e]));
  const write: Param[][] = [];
  for (const r of rows) {
    const c = code(r);
    const cur = existing.get(c);
    const target = `employees|code=${c}`;
    if (cur && cur.company_code !== r.company) {
      P.quarantine(r.rowNo, r.payload, `employee ${c} is on file under ${String(cur.company_code)}, not ${r.company}`, { company: r.company });
      continue;
    }
    if (r.isVoid) {
      if (!cur || cur.status === "left") { P.ok(r, "unchanged", cur ? target : null, null); continue; }
      write.push(cols.map((k) => (k === "status" ? "left" : k === "ended_on" ? (cur.ended_on ?? o.today)
        : k === "import_id" ? o.importId : cur[k]) as Param));
      P.ok(r, "voided", target, cur);
      continue;
    }
    const ended = keep(r.f.endedOn, cur?.ended_on ?? null);
    const next: Record<string, unknown> = {
      code: c, name: keep(r.f.name, cur?.name ?? c), company_code: r.company,
      location_code: r.location ?? cur?.location_code ?? null,
      role: keep(r.f.role, cur?.role ?? (r.f.isSalesman ? "salesman" : "staff")),
      is_salesman: r.f.isSalesman === null || r.f.isSalesman === undefined ? Number(cur?.is_salesman ?? 0) : r.f.isSalesman ? 1 : 0,
      started_on: keep(r.f.startedOn, cur?.started_on ?? null),
      ended_on: ended,
      /* on_leave is HR's word, set in this app; Wisdom only says whether
         someone is still employed. */
      status: ended && String(ended) <= o.today ? "left" : cur?.status && cur.status !== "left" ? cur.status : "active",
      phone: keep(r.f.phone, cur?.phone ?? null),
      source: cur?.source ?? o.source,
      import_id: o.importId,
    };
    if (cur && !differs(cur, next, cmp)) { P.ok(r, "unchanged", target, null); continue; }
    write.push(cols.map((k) => next[k] as Param));
    P.ok(r, "published", target, cur ?? null);
    L.employees.set(c, { company: r.company, location: next.location_code as string | null });
  }
  await upsertMany(t, dialect, "employees", cols, ["code"], write, cols.filter((k) => k !== "code" && k !== "source"));
}

/* ------------------------------------------------------------ attendance */

async function publishAttendance(P: Pub, rows: Resolved[], L: Lookups) {
  const { t, dialect, o } = P;
  const cols = ["employee_code", "date", "status", "hours", "late_minutes", "note", "source", "import_id"];
  const cmp = ["status", "hours", "late_minutes"];
  const ok: Array<Resolved & { emp: string }> = [];
  for (const r of rows) {
    const emp = [nsCode(r.company, String(r.f.employeeCode), o.connector), String(r.f.employeeCode)]
      .find((c) => L.employees.get(c)?.company === r.company);
    if (!emp) {
      P.quarantine(r.rowNo, r.payload, `unknown employee ${String(r.f.employeeCode)} at ${r.company} — send it in an employees batch first`,
        { company: r.company });
      continue;
    }
    ok.push({ ...r, emp, location: r.location ?? L.employees.get(emp)?.location ?? null });
  }
  const existing = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < ok.length; i += 400) {
    const slice = ok.slice(i, i + 400);
    const found = await t.query<Record<string, unknown>>(
      `SELECT ${cols.join(", ")} FROM attendance WHERE ${slice.map(() => "(employee_code = ? AND date = ?)").join(" OR ")}`,
      slice.flatMap((r) => [r.emp, String(r.f.date)]));
    for (const a of found) existing.set(`${a.employee_code}|${a.date}`, a);
  }
  const write: Param[][] = [];
  const gone: Array<[string, string]> = [];
  for (const r of ok) {
    const cur = existing.get(`${r.emp}|${r.f.date}`);
    const target = `attendance|employee_code=${r.emp}|date=${r.f.date}`;
    /* A day somebody recorded here — a check-in at the store, or HR's own
       mark — is the better record of that day. Wisdom's register never
       overwrites it; the row waits for a person instead. */
    if (cur && cur.source !== "wisdom" && cur.source !== "file") {
      P.quarantine(r.rowNo, r.payload, `${r.emp} on ${r.f.date} is already recorded in the app (check-in or HR); the app's record is kept`,
        { company: r.company, location: r.location });
      continue;
    }
    if (r.isVoid) {
      if (!cur) { P.ok(r, "unchanged", null, null); continue; }
      gone.push([r.emp, String(r.f.date)]);
      P.ok(r, "voided", target, cur);
      continue;
    }
    const next: Record<string, unknown> = {
      employee_code: r.emp, date: r.f.date, status: r.f.status,
      hours: r.f.hours ?? null, late_minutes: r.f.lateMinutes ?? null,
      note: cur?.note ?? null, source: o.source, import_id: o.importId,
    };
    if (cur && !differs(cur, next, cmp)) { P.ok(r, "unchanged", target, null); continue; }
    write.push(cols.map((k) => next[k] as Param));
    P.ok(r, "published", target, cur ?? null);
  }
  await upsertMany(t, dialect, "attendance", cols, ["employee_code", "date"], write);
  for (let i = 0; i < gone.length; i += 400) {
    const slice = gone.slice(i, i + 400);
    await t.run(`DELETE FROM attendance WHERE source IN ('wisdom','file') AND (${slice.map(() => "(employee_code = ? AND date = ?)").join(" OR ")})`,
      slice.flat());
  }
}

/* ----------------------------------------------------------------- stock */

/** The company's day for an instant, as stock as_of is kept. */
function dubaiDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: process.env.PF_TIMEZONE ?? "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(iso));
}

/** The part/location of every snapshot row that was sent but held, in this
 *  batch or an earlier one of the same snapshot. Held is not absent: the
 *  shelf keeps its last figure until the row is fixed. Rows whose company,
 *  store or item cannot be told apart name no line, so protect nothing. */
async function heldLines(t: Querier, o: PublishOptions, now: unknown[]): Promise<Map<string, Set<string>>> {
  const earlier = await t.query<{ payload: string | null }>(
    "SELECT payload FROM staged_rows WHERE connector = ? AND kind = 'stock' AND state = 'quarantined' AND received_at >= ?",
    [o.connector, o.now - 2 * 3_600_000]);
  const raws = [...now, ...earlier.map((r) => { try { return JSON.parse(r.payload ?? "null"); } catch { return null; } })]
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  const text = (v: unknown) => String(v ?? "").trim();
  const L = await lookups(t, o.connector,
    raws.map((r) => ({ kind: "stock", key: "", isVoid: false, f: { itemCode: text(r.itemCode) } })));
  const out = new Map<string, Set<string>>();
  for (const r of raws) {
    const company = L.companyOf(text(r.company));
    const loc = company && L.storeOf(company, text(r.storeCode));
    const part = L.partOf(text(r.itemCode));
    if (loc && part) (out.get(loc) ?? out.set(loc, new Set()).get(loc)!).add(part);
  }
  return out;
}

async function publishStock(P: Pub, rows: Resolved[], heldRaw: unknown[]): Promise<number> {
  const { t, dialect, o } = P;
  const cols = ["part_no", "location_code", "on_hand", "on_order", "allocated", "counted_on", "carries",
    "source", "as_of", "snapshot_at", "import_id"];
  const cmp = ["on_hand", "on_order", "allocated", "as_of", "snapshot_at"];
  const existing = new Map<string, Record<string, unknown>>();
  const byLoc = new Map<string, Resolved[]>();
  for (const r of rows) (byLoc.get(r.location!) ?? byLoc.set(r.location!, []).get(r.location!)!).push(r);
  for (const [loc, list] of byLoc) {
    for (const s of await inChunks<Record<string, unknown>>(t,
      (m) => `SELECT ${cols.join(", ")} FROM stock_lines WHERE location_code = ? AND part_no IN (${m})`,
      list.map((r) => r.partNo).filter((p): p is string => !!p), [loc])) {
      existing.set(`${s.part_no}|${loc}`, s);
    }
  }
  const write: Param[][] = [];
  const gone: Array<[string, string]> = [];
  const latest = new Map<string, string>();
  for (const r of rows) {
    if (!r.partNo) { P.ok(r, "unchanged", null, null); continue; }
    const cur = existing.get(`${r.partNo}|${r.location}`);
    const target = `stock_lines|part_no=${r.partNo}|location_code=${r.location}`;
    const at = String(r.f.snapshotAt ?? "");
    /* A snapshot that arrives after a newer one is history, not news. */
    if (!r.isVoid && cur?.snapshot_at && String(cur.snapshot_at) > at) { P.ok(r, "unchanged", target, null); continue; }
    if (r.isVoid) {
      if (!cur) { P.ok(r, "unchanged", null, null); continue; }
      gone.push([r.partNo, r.location!]);
      P.ok(r, "voided", target, cur);
      continue;
    }
    if (!latest.has(r.location!) || at > latest.get(r.location!)!) latest.set(r.location!, at);
    const day = dubaiDay(at);
    const next: Record<string, unknown> = {
      part_no: r.partNo, location_code: r.location, on_hand: r.f.onHand,
      on_order: keep(r.f.onOrder, cur?.on_order ?? null), allocated: keep(r.f.allocated, cur?.allocated ?? null),
      counted_on: day, carries: Number(cur?.carries ?? 1), source: o.source, as_of: day, snapshot_at: at,
      import_id: o.importId,
    };
    if (cur && !differs(cur, next, cmp)) { P.ok(r, "unchanged", target, null); continue; }
    write.push(cols.map((k) => next[k] as Param));
    P.ok(r, "published", target, cur ?? null);
  }
  await upsertMany(t, dialect, "stock_lines", cols, ["part_no", "location_code"], write,
    ["on_hand", "on_order", "allocated", "counted_on", "source", "as_of", "snapshot_at", "import_id"]);
  for (let i = 0; i < gone.length; i += 400) {
    const slice = gone.slice(i, i + 400);
    await t.run(`DELETE FROM stock_lines WHERE ${slice.map(() => "(part_no = ? AND location_code = ?)").join(" OR ")}`, slice.flat());
  }

  /* The last batch of a snapshot says what is NOT on the shelf as well as
     what is: Wisdom lists only items with a balance, so a line it stopped
     mentioning has gone to nought. Only lines Wisdom itself wrote, and only
     ones older than this snapshot, so a late batch can never zero a newer
     count or a figure that came from somewhere else. */
  let zeroed = 0;
  if (o.finalSnapshot) {
    const held = await heldLines(t, o, heldRaw);
    for (const [loc, at] of latest) {
      const keepParts = [...(held.get(loc) ?? [])];
      /* A snapshot bigger than one batch arrives as several, minutes apart,
         and a line from its first batch must not be zeroed by its last: only
         lines two hours older than this batch are "not in the snapshot".
         A whole snapshot is the shelf: a line from an older source (the
         ledger's estimate, a file) that it does not list goes to nought too,
         unless that line was counted after this snapshot was read. */
      const cutoff = shiftIso(at, -2 * 3_600_000);
      const day = dubaiDay(at);
      const r = await t.run(
        `UPDATE stock_lines SET on_hand = 0, as_of = ?, counted_on = ?, snapshot_at = ?, source = ?
          WHERE location_code = ? AND on_hand <> 0
            AND ((snapshot_at IS NOT NULL AND snapshot_at < ?) OR (snapshot_at IS NULL AND (as_of IS NULL OR as_of <= ?)))
            ${keepParts.length ? `AND part_no NOT IN (${marks(keepParts.length)})` : ""}`,
        [day, day, at, o.source, loc, cutoff, day, ...keepParts]);
      zeroed += r.changes;
    }
  }
  for (const loc of latest.keys()) P.locations.add(loc);
  void dialect;
  return zeroed;
}

/** An ISO timestamp moved by `ms`, written with the same offset it came with, so it still compares as text. */
export function shiftIso(at: string, ms: number): string {
  const m = /(Z|[+-]\d{2}:?\d{2})$/.exec(at);
  const t = Date.parse(at);
  if (!m || !Number.isFinite(t)) return at;
  const off = m[1] === "Z" ? 0 : (m[1][0] === "-" ? -1 : 1) * (Number(m[1].slice(1, 3)) * 60 + Number(m[1].slice(-2)));
  return new Date(t + ms + off * 60_000).toISOString().slice(0, at.includes(".") ? 23 : 19) + m[1];
}

/* What each batch kind writes into movements. */
export const TRADE_KINDS = ["sale", "return"];
export const SHELF_KINDS = ["receipt", "issue", "transfer", "adjust"];

/**
 * One source of truth per shop. From the first day Wisdom has sent a shop's
 * sales (or its stock movements), Wisdom alone holds them: the same lines
 * loaded earlier from the ledger or a table are taken out, and later files
 * for those days are refused. Without this, the first Wisdom backfill over
 * months already loaded from files counted every sale twice.
 * Returns the first Wisdom day per location for this batch kind.
 */
export async function wisdomFrom(t: Querier, kinds: string[], locations: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const r of await inChunks<{ location_code: string; d: string | null }>(t,
    (m) => `SELECT location_code, MIN(date) AS d FROM movements
             WHERE source = 'wisdom' AND kind IN (${marks(kinds.length)}) AND location_code IN (${m}) GROUP BY location_code`,
    locations, kinds)) {
    if (r.d) out.set(r.location_code, String(r.d).slice(0, 10));
  }
  return out;
}

/* ------------------------------------------------------- sales/movements */

async function publishMovements(P: Pub, rows: Resolved[]) {
  const { t, dialect, o } = P;
  const cols = ["date", "month", "part_no", "location_code", "kind", "qty", "value", "cost_value",
    "customer_code", "salesman_code", "ref", "source", "return_kind", "ext_ref", "import_id"];
  const cmp = ["date", "part_no", "location_code", "kind", "qty", "value", "cost_value", "customer_code", "salesman_code", "ref"];
  const extOf = (r: Resolved) => `${o.kind}:${r.company}:${String(r.f.docType).toUpperCase()}:${r.f.docNo}:${r.f.lineNo}`;
  const existing = new Map((await inChunks<Record<string, unknown>>(t,
    (m) => `SELECT ${cols.join(", ")} FROM movements WHERE source = ? AND ext_ref IN (${m})`,
    rows.map(extOf), [o.source])).map((mv) => [String(mv.ext_ref), mv]));

  const kindset = o.kind === "sales" ? TRADE_KINDS : SHELF_KINDS;
  const what = o.kind === "sales" ? "sales" : "stock movements";
  const touched = [...new Set(rows.map((r) => r.location).filter((l): l is string => !!l))];
  /* A file or the ledger, for days Wisdom already holds: refused, row by row. */
  const held = o.source === "wisdom" ? new Map<string, string>() : await wisdomFrom(t, kindset, touched);

  const write: Param[][] = [];
  const gone: string[] = [];
  for (const r of rows) {
    const ext = extOf(r);
    const cur = existing.get(ext);
    const target = `movements|source=${o.source}|ext_ref=${ext}`;
    const since = r.location ? held.get(r.location) : undefined;
    if (since && !r.isVoid && String(r.f.date) >= since) {
      P.quarantine(r.rowNo, r.payload, `Wisdom holds ${r.location}'s ${what} from ${since} onwards, so this line is not loaded from a file`,
        { company: r.company, location: r.location ?? undefined });
      continue;
    }
    if (cur) { P.months.add(String(cur.month)); P.locations.add(String(cur.location_code)); }
    if (r.isVoid) {
      if (!cur) { P.ok(r, "unchanged", null, null); continue; }
      gone.push(ext);
      P.ok(r, "voided", target, cur, String(cur.month));
      continue;
    }
    const date = String(r.f.date);
    let next: Record<string, unknown>;
    if (o.kind === "sales") {
      const qty = Number(r.f.qty);
      const sale = qty > 0;
      next = {
        date, month: monthOf(date), part_no: r.partNo, location_code: r.location,
        kind: sale ? "sale" : "return",
        /* Stored by its effect on the shelf, as every movement is: a sale
           takes stock off (negative), a credit note puts it back. */
        qty: -qty,
        value: r.f.netValue === null ? null : round2(Number(r.f.netValue)),
        cost_value: r.f.cost === null ? null : round2(Number(r.f.cost)),
        customer_code: r.f.customerCode ? nsCode(r.company, String(r.f.customerCode), o.connector) : null,
        salesman_code: r.f.salesmanCode ? nsCode(r.company, String(r.f.salesmanCode), o.connector) : null,
        ref: String(r.f.docNo), source: o.source, return_kind: sale ? null : "credit_note",
        ext_ref: ext, import_id: o.importId,
      };
    } else {
      next = {
        date, month: monthOf(date), part_no: r.partNo, location_code: r.location,
        kind: String(r.f.type), qty: Number(r.f.qty), value: null,
        cost_value: r.f.cost === null ? null : round2(Number(r.f.cost)),
        customer_code: null, salesman_code: null,
        ref: `${String(r.f.docType).toUpperCase()}${r.f.docNo}`, source: o.source, return_kind: null,
        ext_ref: ext, import_id: o.importId,
      };
    }
    P.months.add(String(next.month)); P.locations.add(String(next.location_code));
    if (cur && !differs(cur, next, cmp)) { P.ok(r, "unchanged", target, null, String(next.month)); continue; }
    write.push(cols.map((k) => next[k] as Param));
    P.ok(r, "published", target, cur ?? null, String(next.month));
  }
  await upsertMany(t, dialect, "movements", cols, ["source", "ext_ref"], write);
  for (let i = 0; i < gone.length; i += 500) {
    const slice = gone.slice(i, i + 500);
    await t.run(`DELETE FROM movements WHERE source = ? AND ext_ref IN (${marks(slice.length)})`, [o.source, ...slice]);
  }

  /* Wisdom has spoken for these shops: what a file or the ledger held for
     the same days goes, and those months are summed again. */
  if (o.source === "wisdom" && write.length > 0) {
    for (const [loc, since] of await wisdomFrom(t, kindset, touched)) {
      const cond = `location_code = ? AND date >= ? AND kind IN (${marks(kindset.length)}) AND (source IS NULL OR source <> 'wisdom')`;
      const params = [loc, since, ...kindset];
      const months = await t.query<{ month: string }>(`SELECT DISTINCT month FROM movements WHERE ${cond}`, params);
      if (months.length === 0) continue;
      await t.run(`DELETE FROM movements WHERE ${cond}`, params);
      for (const m of months) P.months.add(String(m.month));
      P.locations.add(loc);
    }
  }
}

/* ============================================================ fact_month */

/**
 * The monthly facts every sales page reads, worked out again from the
 * movements for these months at these stores — and only those, so a batch
 * of today's sales costs a month's arithmetic, not two years'.
 *
 * The same sums the seeder uses (seed/generate.ts), so a figure reads the
 * same whether it was simulated, loaded from a file or pushed by Wisdom:
 * sales and issues count as demand (hits, units); value and cost are net of
 * returns, so a month's value is the same sales figure the day-range pages
 * show (server/measures.ts); receipts and returned units are kept apart.
 */
export async function rebuildFactMonth(
  t: Querier,
  o: { months: string[]; companies?: string[]; locations?: string[] },
): Promise<number> {
  const months = [...new Set(o.months.filter((m) => /^\d{4}-\d{2}$/.test(m)))];
  if (months.length === 0) return 0;
  let locs = o.locations ? [...new Set(o.locations)] : [];
  if (o.companies?.length) {
    locs = [...new Set([...locs, ...(await inChunks<{ code: string }>(t,
      (m) => `SELECT code FROM locations WHERE company_code IN (${m})`, o.companies)).map((r) => r.code)])];
  }
  if (locs.length === 0) return 0;
  let written = 0;
  for (let i = 0; i < locs.length; i += 200) {
    const L = locs.slice(i, i + 200);
    const where = `month IN (${marks(months.length)}) AND location_code IN (${marks(L.length)})`;
    const params = [...months, ...L];
    await t.run(`DELETE FROM fact_month WHERE ${where}`, params);
    const r = await t.run(`
      INSERT INTO fact_month (month, part_no, location_code, hits, units, value, cost_value, receipts, returns_units)
      SELECT month, part_no, location_code,
             SUM(CASE WHEN kind IN ('sale','issue') THEN 1 ELSE 0 END),
             SUM(CASE WHEN kind IN ('sale','issue') THEN -qty ELSE 0 END),
             SUM(CASE WHEN kind IN ('sale','issue','return') THEN COALESCE(value, 0) ELSE 0 END),
             SUM(CASE WHEN kind IN ('sale','issue','return') THEN COALESCE(cost_value, 0) ELSE 0 END),
             SUM(CASE WHEN kind = 'receipt' THEN qty ELSE 0 END),
             SUM(CASE WHEN kind = 'return' THEN qty ELSE 0 END)
        FROM movements WHERE ${where}
       GROUP BY month, part_no, location_code`, params);
    written += r.changes;
  }
  return written;
}

/** The feed calendar: a month at a store has been received, with as many
 *  rows as that source now holds for it — counted, never added to, so a
 *  re-sent batch leaves the number where it was. */
async function refreshFeeds(t: Querier, dialect: Store["dialect"], source: string, locs: string[], months: string[], today: string) {
  const counts = await t.query<{ location_code: string; month: string; n: number }>(
    `SELECT location_code, month, COUNT(*) AS n FROM movements
      WHERE source = ? AND month IN (${marks(months.length)}) AND location_code IN (${marks(locs.length)})
      GROUP BY location_code, month`, [source, ...months, ...locs]);
  await upsertMany(t, dialect, "feeds", ["source", "location_code", "month", "state", "received_on", "rows_in"],
    ["source", "location_code", "month"],
    counts.map((c) => [source, c.location_code, c.month, "received", today, Number(c.n)]));
}

/* ======================================================= runs & staging */

/** Stage every row of a run with what happened to it. Chunked, one statement
 *  per few hundred rows. */
export async function stageOutcomes(
  t: Querier, dialect: Store["dialect"],
  o: { connector: string; kind: Kind; runId: number; importId: number | null; now: number; outcomes: RowOutcome[] },
): Promise<void> {
  const cols = ["connector", "kind", "run_id", "external_id", "period", "payload", "published", "row_no", "state",
    "reason", "company_code", "location_code", "received_at", "import_id", "prior", "target"];
  const rows: Param[][] = o.outcomes.map((x) => [
    /* held rows are keyed too, so a retry can see whether a later batch has since published the same record */
    o.connector, o.kind, o.runId, x.key ?? keyOf(o.kind, x.payload), x.period, safeJson(x.payload),
    x.state === "published" || x.state === "voided" ? 1 : 0, x.rowNo, x.state, x.reason,
    x.company, x.location, o.now, o.importId, x.prior, x.target,
  ]);
  const chunk = Math.floor((dialect === "postgres" ? 60_000 : 30_000) / cols.length);
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    await t.run(`INSERT INTO staged_rows (${cols.join(", ")}) VALUES ${slice.map(() => `(${cols.map(() => "?").join(",")})`).join(",")}`,
      slice.flat());
  }
}

const keyOf = (kind: Kind, raw: unknown): string | null => {
  const c = checkRow(kind, raw);
  return c.ok ? c.row.key : null;
};

/** A row is kept as it arrived, up to a sane size: a 4 MB batch of one row
 *  is not a row anybody needs to read back in full. */
function safeJson(v: unknown): string {
  try {
    const s = JSON.stringify(v);
    return s.length > 4000 ? `${s.slice(0, 4000)}…` : s;
  } catch { return "null"; }
}

/** Record when each store last had rows of a kind accepted. A re-send that
 *  changed nothing still proves the reader is alive and up to date. */
export async function noteStoreSync(
  t: Querier, dialect: Store["dialect"], connector: string, kind: Kind, now: number, outcomes: RowOutcome[], rows: unknown[],
): Promise<void> {
  const per = new Map<string, { n: number; last: string | null }>();
  for (const x of outcomes) {
    if (x.state === "quarantined" || !x.location) continue;
    const s = per.get(x.location) ?? { n: 0, last: null };
    s.n++;
    const raw = rows[x.rowNo - 1] as Record<string, unknown> | undefined;
    const d = typeof raw?.date === "string" ? raw.date.slice(0, 10)
      : typeof raw?.snapshotAt === "string" ? raw.snapshotAt.slice(0, 10) : null;
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && (!s.last || d > s.last)) s.last = d;
    per.set(x.location, s);
  }
  if (per.size === 0) return;
  const cols = ["connector", "kind", "location_code", "last_at", "last_rows", "last_date"];
  const rows2: Param[][] = [...per].map(([loc, s]) => [connector, kind, loc, now, s.n, s.last]);
  const one = `(${cols.map(() => "?").join(",")})`;
  await t.run(
    `INSERT INTO ingest_store_sync (${cols.join(", ")}) VALUES ${rows2.map(() => one).join(",")}
     ON CONFLICT (connector, kind, location_code) DO UPDATE SET
       last_at = excluded.last_at, last_rows = excluded.last_rows,
       last_date = CASE WHEN ingest_store_sync.last_date IS NULL OR excluded.last_date > ingest_store_sync.last_date
                        THEN excluded.last_date ELSE ingest_store_sync.last_date END`,
    rows2.flat());
  void dialect;
}

/* ================================================================= undo */

const parseTarget = (s: string) => {
  const [table, ...pairs] = s.split("|");
  return { table, keys: pairs.map((p) => { const i = p.indexOf("="); return [p.slice(0, i), p.slice(i + 1)] as [string, string]; }) };
};
const UNDO_TABLES = new Set(["parts", "suppliers", "customers", "employees", "attendance", "stock_lines", "movements"]);

/**
 * Take back what an import published. A row it added goes; a row it changed
 * goes back to what it held before. A row somebody or something has written
 * since — a later file, a Wisdom batch — no longer carries this import's id,
 * and is left alone and counted, because undoing a file must never undo the
 * ERP. Rows written before staging existed (the Al Amoudi ledger) are found
 * by import_id alone.
 */
export async function undoImport(t: Querier, importId: number): Promise<{ removed: number; restored: number; kept: number; months: string[]; locations: string[] }> {
  let removed = 0, restored = 0, kept = 0;
  const months = new Set<string>(), locations = new Set<string>();

  /* What the movements it wrote covered, before they go, for fact_month. */
  for (const r of await t.query<{ month: string; location_code: string }>(
    "SELECT DISTINCT month, location_code FROM movements WHERE import_id = ?", [importId])) {
    months.add(r.month); locations.add(r.location_code);
  }

  const staged = await t.query<{ id: number; target: string | null; prior: string | null; period: string | null; location_code: string | null }>(
    `SELECT id, target, prior, period, location_code FROM staged_rows
      WHERE import_id = ? AND state IN ('published','voided') AND target IS NOT NULL ORDER BY id DESC`, [importId]);
  for (const s of staged) {
    const { table, keys } = parseTarget(s.target!);
    if (!UNDO_TABLES.has(table) || keys.length === 0 || keys.some(([k]) => !/^[a-z_]+$/.test(k))) continue;
    if (s.period) months.add(s.period);
    if (s.location_code) locations.add(s.location_code);
    const where = keys.map(([k]) => `${k} = ?`).join(" AND ");
    const kv = keys.map(([, v]) => v);
    if (s.prior) {
      const prior = JSON.parse(s.prior) as Record<string, Param>;
      const cols = Object.keys(prior).filter((c) => /^[a-z_]+$/.test(c) && c !== "id" && c !== "import_id");
      const r = await t.run(
        `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")}, import_id = ? WHERE ${where} AND import_id = ?`,
        [...cols.map((c) => prior[c] ?? null), (prior.import_id as Param) ?? null, ...kv, importId]);
      if (r.changes) restored += r.changes; else kept++;
    } else {
      const r = await t.run(`DELETE FROM ${table} WHERE ${where} AND import_id = ?`, [...kv, importId]);
      if (r.changes) removed += r.changes; else kept++;
    }
  }
  /* Anything else still carrying the id: rows loaded before staging kept a
     record of them. */
  for (const table of ["movements", "stock_lines"]) {
    const r = await t.run(`DELETE FROM ${table} WHERE import_id = ?`, [importId]);
    removed += r.changes;
  }
  await t.run("UPDATE staged_rows SET state = 'undone' WHERE import_id = ?", [importId]);
  if (months.size && locations.size) await rebuildFactMonth(t, { months: [...months], locations: [...locations] });
  return { removed, restored, kept, months: [...months].sort(), locations: [...locations].sort() };
}

/* ======================================================== the connector */

let ensured = false;
/**
 * One connector row for Wisdom, keyed "wisdom". Earlier databases called it
 * "erp" (and the brief's first draft "wisdom-crm", though Wisdom has no CRM
 * module); both are folded into this one, with their run history.
 */
export async function ensureWisdomConnector(store: Querier): Promise<void> {
  if (ensured) return;
  const have = await store.one<{ key: string }>("SELECT key FROM connectors WHERE key = ?", [CONNECTOR]);
  if (!have) {
    const old = await store.one<{ key: string }>("SELECT key FROM connectors WHERE key IN ('erp','wisdom-crm') ORDER BY key LIMIT 1");
    if (old) {
      await store.run("UPDATE connectors SET key = ?, label = ? WHERE key = ?", [CONNECTOR, "Wisdom 9 ERP (Versatile)", old.key]);
    } else {
      await store.run(
        `INSERT INTO connectors (key, label, enabled, status, write_enabled, last_reason)
         VALUES (?, ?, 0, 'unconfigured', 0, ?) ON CONFLICT (key) DO NOTHING`,
        [CONNECTOR, "Wisdom 9 ERP (Versatile)",
          "Waiting for the on-premises reader. Make an ingest key on the Wisdom panel to connect it."]);
    }
  }
  await store.run("DELETE FROM connectors WHERE key IN ('erp','wisdom-crm')");
  await store.run("UPDATE connector_runs SET connector = ? WHERE connector IN ('erp','wisdom-crm')", [CONNECTOR]);
  await store.run("UPDATE connector_mappings SET connector = ? WHERE connector IN ('erp','wisdom-crm')", [CONNECTOR]);
  ensured = true;
}

export function bodyHash(kind: string, rows: unknown, extra: unknown = null): string {
  return createHash("sha256").update(JSON.stringify([kind, rows, extra])).digest("hex");
}

/* ============================================================ a batch */

export interface BatchInput {
  kind: Kind;
  batchId: string;
  sentAt: string | null;
  /** The reader's watermark after this batch, stored only once it publishes. */
  cursor: string | null;
  final: boolean;
  rows: unknown[];
  scope: Scope;
  /** who is pushing, for the run record */
  by: string;
}

export interface BatchResult {
  batchId: string;
  kind: Kind;
  runId: number | null;
  replayed: boolean;
  outcome: "published" | "partial" | "quarantined" | "unchanged" | "empty";
  rows: { in: number; published: number; unchanged: number; voided: number; quarantined: number; zeroed: number };
  /** the first hundred held rows, by their position in the batch */
  quarantine: Array<{ row: number; reason: string }>;
  months: string[];
  stores: string[];
  cursor: string | null;
  durationMs: number;
  message: string;
}

export class BatchConflict extends Error {}

const insertId = (dialect: Store["dialect"]) => (dialect === "postgres" ? " RETURNING id" : "");

/**
 * One batch from the reader, end to end. Idempotent on (connector, batchId):
 * the same id again returns the first answer and writes nothing; the same id
 * with different rows is refused, because a reader that reuses an id for new
 * data would otherwise have them silently ignored.
 */
export async function runBatch(store: Store, input: BatchInput, today: string): Promise<BatchResult> {
  await ensureWisdomConnector(store);
  const started = Date.now();
  const hash = bodyHash(input.kind, input.rows, input.final);

  /* ------------------------------------------------------ claim the id */
  const prev = await store.one<{ id: number; kind: string; body_hash: string; state: string; result: string | null; received_at: number }>(
    "SELECT id, kind, body_hash, state, result, received_at FROM ingest_batches WHERE connector = ? AND batch_id = ?",
    [CONNECTOR, input.batchId]);
  if (prev) {
    if (prev.body_hash !== hash || prev.kind !== input.kind) {
      throw new BatchConflict(`Batch ${input.batchId} was already sent with different rows. Give new rows a new batchId.`);
    }
    if (prev.state === "done" && prev.result) {
      return { ...(JSON.parse(prev.result) as BatchResult), replayed: true };
    }
    /* Still running somewhere else, unless it has been so long that the
       instance running it must have died. Ten minutes is far past the
       slowest batch the limits allow. */
    if (prev.state === "running" && Date.now() - Number(prev.received_at) < 10 * 60_000) {
      throw new BatchConflict(`Batch ${input.batchId} is still being processed. Send it again in a minute.`);
    }
    const took = await store.run(
      "UPDATE ingest_batches SET state = 'running', received_at = ? WHERE id = ? AND state = ?", [Date.now(), prev.id, prev.state]);
    if (!took.changes) throw new BatchConflict(`Batch ${input.batchId} is being processed by another request.`);
  } else {
    const claimed = await store.run(
      `INSERT INTO ingest_batches (connector, batch_id, kind, body_hash, received_at, sent_at, state)
       VALUES (?, ?, ?, ?, ?, ?, 'running') ON CONFLICT (connector, batch_id) DO NOTHING`,
      [CONNECTOR, input.batchId, input.kind, hash, Date.now(), input.sentAt]);
    if (!claimed.changes) throw new BatchConflict(`Batch ${input.batchId} arrived twice at once. Send it again in a minute.`);
  }

  /* --------------------------------------------- the run, before the tx */
  const runId = (await store.run(
    `INSERT INTO connector_runs (connector, kind, started_at, rows_in, outcome, batch_id, reason)
     VALUES (?, ?, ?, ?, 'running', ?, ?)${insertId(store.dialect)}`,
    [CONNECTOR, input.kind, started, input.rows.length, input.batchId, `Pushed by ${input.by}`])).lastId;

  try {
    const result = await store.tx(async (t) => {
      const now = Date.now();
      const pub = await publishRows(t, store.dialect, {
        connector: CONNECTOR, source: CONNECTOR, kind: input.kind, rows: input.rows, scope: input.scope,
        importId: null, finalSnapshot: input.final, today, now,
      });
      await stageOutcomes(t, store.dialect, { connector: CONNECTOR, kind: input.kind, runId: runId!, importId: null, now, outcomes: pub.outcomes });
      await noteStoreSync(t, store.dialect, CONNECTOR, input.kind, now, pub.outcomes, input.rows);

      const accepted = pub.rowsIn - pub.quarantined;
      const outcome: BatchResult["outcome"] =
        pub.rowsIn === 0 ? "empty"
        : pub.quarantined === pub.rowsIn ? "quarantined"
        : pub.published + pub.voided + pub.zeroed === 0 ? (pub.quarantined ? "partial" : "unchanged")
        : pub.quarantined ? "partial" : "published";

      /* The watermark moves only when something got through. A batch that
         was held entire has not been read in any useful sense, and moving
         the cursor past it would lose those rows for good. */
      if (accepted > 0 || pub.rowsIn === 0) {
        await t.run(
          `INSERT INTO connector_cursors (connector, kind, watermark, last_batch_id, last_success_at, last_rows, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (connector, kind) DO UPDATE SET
             watermark = COALESCE(excluded.watermark, connector_cursors.watermark),
             last_batch_id = excluded.last_batch_id, last_success_at = excluded.last_success_at,
             last_rows = excluded.last_rows, updated_at = excluded.updated_at`,
          [CONNECTOR, input.kind, input.cursor, input.batchId, now, accepted, now]);
      }

      const r: BatchResult = {
        batchId: input.batchId, kind: input.kind, runId, replayed: false, outcome,
        rows: { in: pub.rowsIn, published: pub.published, unchanged: pub.unchanged, voided: pub.voided,
          quarantined: pub.quarantined, zeroed: pub.zeroed },
        quarantine: pub.outcomes.filter((x) => x.state === "quarantined").slice(0, 100)
          .map((x) => ({ row: x.rowNo, reason: x.reason ?? "" })),
        months: pub.months, stores: pub.locations,
        cursor: accepted > 0 || pub.rowsIn === 0 ? input.cursor : null,
        durationMs: Date.now() - started,
        message: summary(pub),
      };
      await t.run(
        `UPDATE connector_runs SET finished_at = ?, rows_rejected = ?, rows_published = ?, rows_unchanged = ?,
                rows_quarantined = ?, duration_ms = ?, outcome = ?, reason = ? WHERE id = ?`,
        [Date.now(), pub.quarantined, pub.published + pub.voided, pub.unchanged, pub.quarantined, r.durationMs,
          outcome, pub.quarantined ? `${pub.quarantined} held: ${r.quarantine[0]?.reason ?? ""}`.slice(0, 300) : null, runId]);
      await t.run("UPDATE ingest_batches SET state = 'done', run_id = ?, result = ? WHERE connector = ? AND batch_id = ?",
        [runId, JSON.stringify(r), CONNECTOR, input.batchId]);
      await t.run("UPDATE connectors SET status = 'connected', enabled = 1, last_run_at = ?, last_reason = ? WHERE key = ?",
        [now, outcome === "quarantined" ? r.message : null, CONNECTOR]);
      return r;
    });
    await purgeStaged(store).catch(() => {});
    return result;
  } catch (e) {
    /* Nothing was written: the transaction rolled back. The batch is marked
       failed so the reader can send the same id again, and the run says why
       for the person reading the Wisdom panel. */
    const why = e instanceof Error ? e.message : String(e);
    await store.run("UPDATE connector_runs SET finished_at = ?, outcome = 'failed', reason = ?, duration_ms = ? WHERE id = ?",
      [Date.now(), why.slice(0, 300), Date.now() - started, runId]).catch(() => {});
    await store.run("UPDATE ingest_batches SET state = 'failed' WHERE connector = ? AND batch_id = ?", [CONNECTOR, input.batchId]).catch(() => {});
    await store.run("UPDATE connectors SET last_reason = ? WHERE key = ?", [`Last batch failed: ${why}`.slice(0, 300), CONNECTOR]).catch(() => {});
    throw e;
  }
}

function summary(p: PublishResult): string {
  const bits = [
    `${p.rowsIn.toLocaleString("en-GB")} rows in`,
    p.published ? `${p.published.toLocaleString("en-GB")} published` : null,
    p.unchanged ? `${p.unchanged.toLocaleString("en-GB")} unchanged` : null,
    p.voided ? `${p.voided.toLocaleString("en-GB")} voided` : null,
    p.zeroed ? `${p.zeroed.toLocaleString("en-GB")} stock lines set to nought` : null,
    p.quarantined ? `${p.quarantined.toLocaleString("en-GB")} held in quarantine` : null,
  ].filter(Boolean);
  return `${bits.join(", ")}.`;
}

/** Published rows are kept a fortnight for tracing, then dropped; held rows
 *  stay until a person deals with them, and a file's rows stay as long as
 *  the file can be undone. */
export async function purgeStaged(store: Querier, keepDays = 14): Promise<number> {
  return (await store.run(
    /* A published row that is newer than a held one for the same record is
       the proof that the held one is out of date (retryQuarantine), and one
       from the same batch that the held one is its second copy, so either
       stays as long as the held row does. */
    `DELETE FROM staged_rows WHERE connector = ? AND state IN ('published','unchanged','voided','resolved','dismissed') AND received_at < ?
        AND NOT EXISTS (SELECT 1 FROM staged_rows h WHERE h.state = 'quarantined' AND h.connector = staged_rows.connector
          AND h.kind = staged_rows.kind AND h.external_id = staged_rows.external_id
          AND (h.id < staged_rows.id OR h.received_at = staged_rows.received_at))`,
    [CONNECTOR, Date.now() - keepDays * 86_400_000])).changes;
}

/* ==================================================== quarantine retry */

/**
 * Put held rows through again — after a store's ERP code has been set, an
 * item matched by hand, or the items batch has arrived. Each kind (and each
 * file) is one new run. A row that now gets through takes the state it
 * really reached, with what it replaced, so undoing its file still finds
 * it; one that is still held keeps its place with today's reason. One whose
 * record a later batch has since published is closed as superseded, not
 * applied: retrying must never put an old version over a newer one.
 */
export async function retryQuarantine(
  store: Store,
  o: { connector?: string | null; kind?: Kind | null; ids?: number[] | null; scope: Scope; by: string; today: string },
): Promise<{ retried: number; published: number; stillHeld: number; superseded: number; runs: number[] }> {
  await ensureWisdomConnector(store);
  const where = ["state = 'quarantined'"];
  const params: Param[] = [];
  if (o.connector) { where.push("connector = ?"); params.push(o.connector); }
  if (o.kind) { where.push("kind = ?"); params.push(o.kind); }
  if (o.ids?.length) { where.push(`id IN (${marks(o.ids.length)})`); params.push(...o.ids); }
  if (o.scope.companies !== null) {
    /* A held row whose company was never recognised has none, and stays
       with the whole-group people who can map it. */
    if (o.scope.companies.length === 0) return { retried: 0, published: 0, stillHeld: 0, superseded: 0, runs: [] };
    where.push(`company_code IN (${marks(o.scope.companies.length)})`); params.push(...o.scope.companies);
  }
  const held = await store.query<{ id: number; connector: string; kind: string; payload: string | null; import_id: number | null; received_at: number }>(
    `SELECT id, connector, kind, payload, import_id, received_at FROM staged_rows WHERE ${where.join(" AND ")} ORDER BY id LIMIT ${MAX_ROWS}`, params);

  let published = 0, stillHeld = 0, superseded = 0;
  const runs: number[] = [];
  const groups = new Map<string, typeof held>();
  for (const h of held) {
    if (!isKind(h.kind)) continue;
    const k = `${h.connector}|${h.kind}|${h.import_id ?? ""}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(h);
  }

  for (const group of groups.values()) {
    /* Newest batch first: of two held versions of one record, publishRows takes
       the first. Within a batch the order it was sent in, as when it arrived.
       received_at is what says which batch: a retry rewrites run_id. */
    const list = [...group].sort((a, b) => Number(b.received_at) - Number(a.received_at) || a.id - b.id);
    const { connector, import_id: importId } = list[0];
    const kind = list[0].kind as Kind;
    const started = Date.now();
    const rows = list.map((h) => { try { return JSON.parse(h.payload ?? "null"); } catch { return null; } });
    const runId = (await store.run(
      `INSERT INTO connector_runs (connector, kind, started_at, rows_in, outcome, batch_id, reason, import_id)
       VALUES (?, ?, ?, ?, 'running', ?, ?, ?)${insertId(store.dialect)}`,
      [connector, kind, started, rows.length, `retry-${started}`, `Quarantine retried by ${o.by}`, importId])).lastId!;
    runs.push(runId);
    try {
      await store.tx(async (t) => {
        const now = Date.now();
        const checked = rows.map((raw) => checkRow(kind, raw));
        const later = await inChunks<{ id: number; external_id: string; payload: string | null; received_at: number }>(t,
          (m) => `SELECT id, external_id, payload, received_at FROM staged_rows
                   WHERE connector = ? AND kind = ? AND state IN ('published','unchanged','voided') AND reason IS NULL
                     AND external_id IN (${m})`,
          checked.flatMap((c) => (c.ok ? [c.row.key] : [])), [connector, kind]);
        const sameBatch = (p: { received_at: number }, i: number) => Number(p.received_at) === Number(list[i].received_at);
        const isOld = checked.map((c, i) => c.ok && later.some((p) => {
          if (p.external_id !== c.row.key || Number(p.id) <= Number(list[i].id) || sameBatch(p, i)) return false;
          if (kind !== "stock") return true;
          /* a snapshot that only ARRIVED later may have been read earlier */
          const q = checkRow(kind, JSON.parse(p.payload ?? "null"));
          return !q.ok || String(q.row.f.snapshotAt ?? "") >= String(c.row.f.snapshotAt ?? "");
        }));
        /* One batch sent the same record twice and the first one went in. Which
           is right is for a person to say, so retrying leaves the other held. */
        const isTwin = checked.map((c, i) => c.ok && !isOld[i]
          && later.some((p) => p.external_id === c.row.key && sameBatch(p, i)));
        const live = list.flatMap((_, i) => (isOld[i] || isTwin[i] ? [] : [i]));
        const pub = await publishRows(t, store.dialect, {
          connector, source: connector, kind, rows: live.map((i) => rows[i]), scope: o.scope, importId, today: o.today, now,
        });
        /* what just went through, and which of the held rows it was */
        const taken = new Map(pub.outcomes.flatMap((x) => (x.state === "quarantined" || !x.key ? [] : [[x.key, live[x.rowNo - 1]] as const])));
        const old = list.flatMap((_, i) => (isOld[i] ? [i] : []));
        let held = isTwin.filter(Boolean).length;
        for (const x of pub.outcomes) {
          const i = live[x.rowNo - 1];
          const c = checked[i];
          if (x.state === "quarantined") {
            /* the older twin of a row that just went through */
            const winner = c.ok ? taken.get(c.row.key) : undefined;
            if (winner !== undefined && !sameBatch(list[winner], i)) { old.push(i); continue; }
            held++;
            await t.run("UPDATE staged_rows SET reason = ?, run_id = ?, external_id = ? WHERE id = ?",
              [x.reason, runId, c.ok ? c.row.key : null, list[i].id]);
          } else {
            await t.run(
              `UPDATE staged_rows SET state = ?, reason = NULL, run_id = ?, target = ?, prior = ?, period = ?,
                      company_code = ?, location_code = ?, published = ?, external_id = ? WHERE id = ?`,
              [x.state, runId, x.target, x.prior, x.period, x.company, x.location,
                x.state === "published" || x.state === "voided" ? 1 : 0, x.key, list[i].id]);
          }
        }
        for (const i of old) {
          await t.run("UPDATE staged_rows SET state = 'resolved', reason = ?, run_id = ? WHERE id = ?",
            ["Not applied: a newer version of this record arrived after it, so this older one was set aside.", runId, list[i].id]);
        }
        if (pub.unknownItems.size && connector !== CONNECTOR && importId !== null) {
          await queueUnmatched(t, connector, importId, pub.unknownItems, now, "Held in quarantine");
        }
        await noteStoreSync(t, store.dialect, connector, kind, now, pub.outcomes, rows);
        await t.run(
          `UPDATE connector_runs SET finished_at = ?, rows_rejected = ?, rows_published = ?, rows_unchanged = ?,
                  rows_quarantined = ?, duration_ms = ?, outcome = ? WHERE id = ?`,
          [Date.now(), held, pub.published + pub.voided, pub.unchanged, held, Date.now() - started,
            held === 0 ? (pub.published + pub.voided ? "published" : "unchanged")
              : held === list.length ? "quarantined" : "partial", runId]);
        published += pub.rowsIn - pub.quarantined;
        stillHeld += held;
        superseded += old.length;
      });
    } catch (e) {
      await store.run("UPDATE connector_runs SET finished_at = ?, outcome = 'failed', reason = ? WHERE id = ?",
        [Date.now(), (e instanceof Error ? e.message : String(e)).slice(0, 300), runId]).catch(() => {});
      throw e;
    }
  }
  return { retried: held.length, published, stillHeld, superseded, runs };
}

/** Codes a file could not place, on the Unmatched list against that file,
 *  so undoing the file takes them off again. One row per code per import. */
export async function queueUnmatched(
  t: Querier, source: string, importId: number, codes: Map<string, number>, now: number, description: string,
  suggestions: Map<string, { part: string; confidence: number; why: string }> = new Map(),
): Promise<void> {
  for (const [code, units] of codes) {
    const s = suggestions.get(code);
    await t.run(
      `INSERT INTO unmatched_items (source, external_code, description, units, suggested_part, confidence, first_seen, import_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (import_id, external_code) DO UPDATE SET
            description = excluded.description, units = excluded.units,
            suggested_part = excluded.suggested_part, confidence = excluded.confidence`,
      [source, code, s ? `${description} — ${s.why}` : description, units || null, s?.part ?? null, s?.confidence ?? null, now, importId]);
  }
}

/* ======================================================= the file door */

/** What a table upload may be, and the kind it publishes as. The rest of the
 *  old list (fitment, price lists, shelf rules, cores, returns, lost sales)
 *  has no publisher, and an import that reports rows taken while writing
 *  none is worse than one that says it cannot. */
export const FILE_KINDS: Record<string, { kind: Kind; label: string }> = {
  sales: { kind: "sales", label: "Sales and credit note lines" },
  stock: { kind: "stock", label: "Stock on hand" },
  movements: { kind: "movements", label: "Stock movements (receipts, issues, transfers)" },
  parts: { kind: "items", label: "The part master" },
  customers: { kind: "customers", label: "Customers" },
  suppliers: { kind: "suppliers", label: "Suppliers" },
};

/* Header spellings people actually use, squashed to letters and digits. */
const ALIASES: Record<string, string[]> = {
  company: ["company", "companycode", "co"],
  storeCode: ["location", "locationcode", "branch", "branchcode", "store", "storecode", "warehouse", "shop"],
  itemCode: ["partno", "partnumber", "part", "itemcode", "item", "code", "sku"],
  name: ["name", "description", "desc", "itemname", "partname", "customername", "suppliername"],
  date: ["date", "docdate", "invoicedate", "documentdate", "trandate"],
  qty: ["qty", "quantity", "units"],
  netValue: ["netvalue", "value", "amount", "sales", "salesvalue", "net", "total"],
  cost: ["cost", "costvalue", "unitcost"],
  customerCode: ["customer", "customercode", "account", "accountcode", "customerid"],
  salesmanCode: ["salesman", "salesmancode", "salesperson", "rep"],
  docNo: ["docno", "documentno", "invoice", "invoiceno", "ref", "reference", "document"],
  lineNo: ["lineno", "line", "linenumber"],
  docType: ["doctype", "documenttype"],
  type: ["type", "movementtype", "kind"],
  onHand: ["onhand", "stock", "balance", "qty", "quantity"],
  onOrder: ["onorder"],
  allocated: ["allocated", "reserved"],
  snapshotAt: ["asof", "snapshot", "snapshotat", "date", "countedon"],
  group: ["group", "partgroup", "productgroup", "category"],
  brand: ["brand", "make"],
  barcode: ["barcode", "ean"],
  unit: ["unit", "uom"],
  supplierCode: ["supplier", "suppliercode", "vendor"],
  listPrice: ["listprice", "price", "retailprice"],
  tradePrice: ["tradeprice", "wholesaleprice"],
  supersededBy: ["supersededby", "replacedby"],
  region: ["region", "area"],
  creditLimit: ["creditlimit"],
  creditUsed: ["creditused", "outstanding"],
  terms: ["terms", "paymentterms"],
  country: ["country"],
  currency: ["currency"],
};
const squash = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

function pick(raw: Record<string, string>, field: string, used: Set<string>): string | undefined {
  const keys = Object.keys(raw);
  for (const alias of ALIASES[field] ?? [squash(field)]) {
    const k = keys.find((x) => squash(x) === alias && !used.has(x));
    if (k !== undefined) {
      const v = String(raw[k] ?? "").trim();
      if (v !== "") { used.add(k); return v; }
    }
  }
  return undefined;
}

function fileDate(s: string, format: string): string | null {
  const t = s.trim().slice(0, 10);
  let y: string, m: string, d: string;
  if (format === "YYYY-MM-DD") { const x = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/); if (!x) return null; [, y, m, d] = x; }
  else {
    const x = s.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    if (!x) return null;
    [d, m] = format === "MM/DD/YYYY" ? [x[2], x[1]] : [x[1], x[2]];
    y = x[3];
  }
  const iso = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  return realDate(iso) ? iso : null;
}

/* "1,234.50" in a UAE file is a thousands comma. Only that exact shape is
   read that way; anything else with a comma stays a non-number and the row
   is rejected with the value in the reason. */
const fileNumber = (v: string | undefined) => v === undefined ? undefined
  : /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(v) ? v.replace(/,/g, "") : v;

/**
 * One row of an uploaded table, in the shape the contract checks. The
 * company comes from the store when there is one; otherwise from a company
 * column, or the one company the uploader works for.
 */
export function fileRow(
  kind: Kind, raw: Record<string, string>,
  o: { dateFormat: string; fileKey: string; rowNo: number; companyOfStore: (code: string) => string | null; defaultCompany: string | null; nowIso: string },
): Record<string, unknown> | { error: string; storeCode?: string } {
  const used = new Set<string>();
  const get = (f: string) => pick(raw, f, used);
  const out: Record<string, unknown> = {};
  const store = (kind === "stock" || kind === "sales" || kind === "movements") ? get("storeCode") : undefined;
  if (store !== undefined) out.storeCode = store;
  const named = get("company");
  /* A store we cannot place is the store's problem, not the company's: say
     so in the words the Wisdom door uses, so one fix serves both. */
  if (store && !named && !o.companyOfStore(store)) {
    return { error: `unknown store code ${store} — set its ERP code in Settings → Locations`, storeCode: store };
  }
  const company = named ?? (store ? o.companyOfStore(store) : null) ?? o.defaultCompany;
  if (!company) return { error: "say which company it is for: add a company column" };
  out.company = company;
  const dated = (v: string | undefined, field: string) => {
    if (v === undefined) return undefined;
    if (o.dateFormat === "none") return { error: `${field} has a date but the file was said to have none` };
    const iso = fileDate(v, o.dateFormat);
    return iso ?? { error: `${field} "${v}" is not a ${o.dateFormat} date` };
  };

  switch (kind) {
    case "items":
      out.itemCode = get("itemCode"); out.name = get("name") ?? out.itemCode;
      for (const f of ["group", "brand", "barcode", "unit", "supplierCode", "supersededBy"]) out[f] = get(f);
      for (const f of ["listPrice", "tradePrice", "cost"]) out[f] = fileNumber(get(f));
      break;
    case "customers":
      out.customerCode = get("customerCode") ?? get("itemCode"); out.name = get("name");
      for (const f of ["region", "terms"]) out[f] = get(f);
      for (const f of ["creditLimit", "creditUsed"]) out[f] = fileNumber(get(f));
      break;
    case "suppliers":
      out.supplierCode = get("supplierCode") ?? get("itemCode"); out.name = get("name");
      for (const f of ["country", "currency", "terms"]) out[f] = get(f);
      break;
    case "stock": {
      out.itemCode = get("itemCode");
      out.onHand = fileNumber(get("onHand"));
      out.onOrder = fileNumber(get("onOrder")); out.allocated = fileNumber(get("allocated"));
      const d = dated(get("snapshotAt"), "the date");
      if (d && typeof d === "object") return d;
      /* A count with no date on it is as of the moment it was uploaded. */
      out.snapshotAt = d ? `${d}T23:59:00+04:00` : o.nowIso;
      break;
    }
    case "sales":
    case "movements": {
      const d = dated(get("date"), "the date");
      if (d && typeof d === "object") return d;
      out.date = d;
      out.itemCode = get("itemCode");
      const qty = fileNumber(get("qty"));
      out.qty = qty;
      /* The contract's cost is the LINE's cost. A "Unit cost" column is each
         unit's: times the quantity, or margin reads far too high. */
      const perUnit = Object.keys(raw).some((k) => /^(unit|each|item)cost$|^costper(unit|item)$|^costeach$/.test(k.toLowerCase().replace(/[^a-z]/g, "")))
        && !Object.keys(raw).some((k) => /^(cost|costvalue|linecost|totalcost)$/.test(k.toLowerCase().replace(/[^a-z]/g, "")));
      const costRaw = fileNumber(get("cost"));
      out.cost = perUnit && costRaw !== undefined && costRaw !== "" && Number.isFinite(Number(costRaw)) && Number.isFinite(Number(qty))
        ? String(Math.round(Number(costRaw) * Number(qty) * 100) / 100) : costRaw;
      out.docNo = get("docNo");
      out.lineNo = get("lineNo");
      if (kind === "sales") {
        out.netValue = fileNumber(get("netValue"));
        out.customerCode = get("customerCode"); out.salesmanCode = get("salesmanCode");
        const n = Number(qty);
        /* "Cash sale" starts with a c and is not a credit note: read the word, not its first letter. */
        const dt = (get("docType") ?? "").toLowerCase();
        out.docType = /credit|return|\bcn\b|\bcrn\b|^cr\b/.test(dt) ? "credit"
          : /invoice|sale|^inv|^cs\b|^i\b/.test(dt) ? "invoice"
          : Number.isFinite(n) && n < 0 ? "credit" : "invoice";
      } else {
        out.type = get("type")?.toLowerCase();
        out.docType = get("docType") ?? "FILE";
      }
      /* A file with no document numbers is still idempotent: each line is
         named by the file and its row, so the same file can never land twice
         even past the fingerprint check. */
      if (!out.docNo) { out.docNo = o.fileKey; out.lineNo = String(o.rowNo); }
      else if (!out.lineNo) out.lineNo = String(o.rowNo);
      break;
    }
    default:
      return { error: "this kind cannot be loaded from a table" };
  }
  return out;
}
