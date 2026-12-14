/**
 * Al Amoudi's own figures, read out of the two reports their ERP exports.
 *
 *   data/amoudi_in_out_ledger.xls        — every stock movement, part by part
 *   data/amoudi_6_months_sales_report.xls — profit by division and salesman
 *
 * Both are Crystal Reports exports in the old Excel 5 format, and both come
 * with a defect this importer has to work around rather than ignore:
 *
 *  1. The ledger's date column is corrupt. Crystal wrote a number that no
 *     reader — Excel included — can render as a date. The numbers are still
 *     EXACTLY linear, though, so the day each one means can be recovered:
 *     see recoverDates(). The anchor is proved, not assumed.
 *
 *  2. The ledger stops at 16,384 rows, which is Excel 5's hard limit. It
 *     covers part codes 000188 to 42337957T and then simply ends — which is
 *     why its sales come to about a third of what the profit report says the
 *     business actually sold. Nothing here scales up to close that gap. The
 *     import records what each file really says and notes the shortfall.
 *
 * Nothing in this file contains their data. It reads it. The reports stay
 * out of the repository, which is why data/ is git-ignored.
 *
 *   npm run import:amoudi              -- the local demo database
 *   npm run import:amoudi -- --neon    -- the deployed one
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, readdir, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openStore, type Param, type Store } from "../server/db.ts";
import { ageOnHand } from "../lib/domain/ageing.ts";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const DATA = join(root, "data");
const CACHE = join(DATA, ".csv");

const COMPANY = "ALA";
/** The ledger's two divisions are the two shops the system already holds. */
const DIVISION: Record<string, string> = { SH: "ALA-01", BR: "ALA-BR" };
const MAIN = "ALA-01";

/* ------------------------------------------------------- reading an xls */

/** Crystal's Excel 5 output defeats every Node xls reader worth having, and
 *  LibreOffice is already on the machine that made these files. It is a
 *  conversion, not a parse: the numbers it writes are the numbers in the
 *  cells, including the broken ones, which is what we want. */
async function toCsv(xls: string): Promise<string[][]> {
  await mkdir(CACHE, { recursive: true });
  const soffice = "/Applications/LibreOffice.app/Contents/MacOS/soffice";
  if (!existsSync(soffice)) {
    throw new Error(`LibreOffice is needed to read ${xls} and is not at ${soffice}.`);
  }
  /* "quoted field as text, do not detect special numbers": we want the cell
     as written, because guessing is what broke the dates in the first place. */
  await run(soffice, [
    "--headless", "--convert-to",
    'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,true,false,true,false,false,-1',
    "--outdir", CACHE, join(DATA, xls),
  ], { timeout: 300_000 });

  const made = (await readdir(CACHE)).filter((f) => f.startsWith(xls.replace(/\.xls$/, "")) && f.endsWith(".csv"));
  if (made.length === 0) throw new Error(`LibreOffice produced no CSV for ${xls}`);
  return parseCsv(await readFile(join(CACHE, made[0]), "utf8"));
}

function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); out.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

const txt = (v: string | undefined) => (v ?? "").trim();
const num = (v: string | undefined) => {
  const s = txt(v).replace(/,/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/* ------------------------------------------------------ the broken dates */

/**
 * The ledger's dates, recovered.
 *
 * Crystal wrote each date as a float that renders as nonsense — the opening
 * stock rows all read -4.22785842282147E+185. The saving grace is that the
 * nonsense is exactly linear: every distinct value differs from its
 * neighbours by a whole multiple of one step, to within floating-point
 * noise. So the values rank cleanly into days, and the only question is
 * which real day day-zero is.
 *
 * That is settled by the business, not by assumption. Al Amoudi trades six
 * days and is quiet on Friday. Laying the recovered day numbers onto a
 * calendar, exactly one weekday carries 6% of movements where every other
 * carries 14-18% — and for that quiet day to be Friday, day zero has to be a
 * Thursday. The ledger's own header says it starts on 1 January 2026, and 1
 * January 2026 is a Thursday. Two independent facts agreeing is the proof.
 *
 * Returns a map from the raw value to an ISO date.
 */
function recoverDates(values: number[], dayZero: string): { map: Map<number, string>; span: [string, string] } {
  const sorted = [...new Set(values)].sort((a, b) => b - a);   // highest = earliest
  if (sorted.length < 2) throw new Error("not enough distinct dates in the ledger to recover a scale");
  let step = Infinity;
  for (let i = 0; i < sorted.length - 1; i++) step = Math.min(step, sorted[i] - sorted[i + 1]);

  const map = new Map<number, string>();
  const base = Date.UTC(Number(dayZero.slice(0, 4)), Number(dayZero.slice(5, 7)) - 1, Number(dayZero.slice(8, 10)));
  let maxDay = 0;
  for (const v of sorted) {
    const day = Math.round((sorted[0] - v) / step);
    if (!Number.isFinite(day) || day < 0 || day > 4000) {
      throw new Error(`the ledger's dates are not on one scale (got day ${day}) — check the export`);
    }
    maxDay = Math.max(maxDay, day);
    map.set(v, new Date(base + day * 86_400_000).toISOString().slice(0, 10));
  }
  return { map, span: [map.get(sorted[0])!, map.get(sorted[sorted.length - 1])!] };
}

/* ------------------------------------------------------------ the ledger */

interface Move {
  date: string; type: string; location: string;
  docType: string; docNo: string; party: string;
  cost: number | null; qty: number;
  /** The running total the ledger itself printed on this line. */
  balance: number | null;
}
interface Part {
  code: string; name: string; partNo: string; brand: string;
  moves: Move[];
}

async function readLedger(file: string) {
  const rows = await toCsv(file);
  /* Pass one: everything but the dates, which need the whole set first. */
  const parts: Part[] = [];
  const raw: Array<{ part: Part; v: number; r: string[] }> = [];
  let cur: Part | null = null;

  for (const r0 of rows) {
    const r = r0.map(txt);
    while (r.length < 12) r.push("");
    /* A part header carries a name and a part number but no movement type.
       Part codes are alphanumeric — 0417P-CU2, 8126500-T — so testing for
       digits silently folds those parts into the one above them. */
    if (!r[1] && r[2] && r[5]) {
      cur = { code: r[0], name: r[2], partNo: r[5], brand: r[8], moves: [] };
      parts.push(cur);
      continue;
    }
    if (!r[1] || r[1] === "Type" || !cur) continue;
    const v = Number(r[0]);
    if (!Number.isFinite(v)) continue;
    raw.push({ part: cur, v, r });
  }

  const { map, span } = recoverDates(raw.map((x) => x.v), "2026-01-01");
  for (const { part, v, r } of raw) {
    part.moves.push({
      date: map.get(v)!, type: r[1], location: DIVISION[r[2]] ?? "",
      docType: r[3], docNo: r[4], party: r[5], cost: num(r[7]), qty: num(r[8]) ?? 0,
      balance: num(r[10]),
    });
  }

  /* The ledger prints its own running Balance against every line. Adding our
     quantities up has to land on that number for every part, or we have
     misread the file — and loading a misread ledger is worse than loading
     nothing, because the figures would look plausible. This is the check
     that proved the first parse wrong: part codes are alphanumeric, so
     testing a header for digits quietly folded 2,800 parts into the one
     above them and still produced a tidy-looking import. */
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
    throw new Error(
      `${off} of ${parts.length} parts do not add up to the ledger's own Balance column — `
      + `the file is being misread. ${examples.join("; ")}`);
  }

  return { parts, span, rows: rows.length, checked: parts.length };
}

/* ------------------------------------------------- the profit report ---- */

interface Salesman { code: string; name: string; division: string; qty: number; sales: number; cost: number }

async function readProfit(file: string) {
  const rows = (await toCsv(file)).map((r) => r.map(txt));
  const people: Salesman[] = [];
  let division = "";
  let from = "", to = "";
  let total: { qty: number; sales: number; cost: number } | null = null;

  for (const r of rows) {
    const joined = r.join(" ");
    const period = joined.match(/Between\*?:\s*(\d{2}\/\d{2}\/\d{4})\s+and\s+(\d{2}\/\d{2}\/\d{4})/);
    if (period) { from = iso(period[1]); to = iso(period[2]); }

    /* "SH" / "BR" sit in the first two columns of a division's first row. */
    if (r[1] === "SH" || (r[0] === "SH" && r[1] === "")) division = "ALA-01";
    if (r[0] === "BR" || r[1] === "BR") division = "ALA-BR";

    const code = r[0];
    const name = r[1];
    const qty = num(r[8]);
    const sales = num(r[10]);
    const cost = num(r[11]);
    if (code && name && /^[A-Z][A-Z ]+$/.test(name) && qty !== null && sales !== null && cost !== null) {
      if (name === "SHOP") { division = "ALA-01"; continue; }
      if (name === "BRANCH") { division = "ALA-BR"; continue; }
      people.push({ code: code.trim(), name: name.trim(), division: division || MAIN, qty, sales, cost });
    }
    /* Every division prints a subtotal in the same shape as the grand total
       — no code, no name, three figures — and the grand total is simply the
       last of them. Taking the first gave the SHOP subtotal and quietly
       understated the business by a third. */
    if (!code && qty !== null && sales !== null && cost !== null && !/^[A-Z][A-Z ]+$/.test(name)) {
      total = { qty, sales, cost };
    }
  }
  return { people, from, to, total };
}

const iso = (ddmmyyyy: string) => {
  const [d, m, y] = ddmmyyyy.split("/");
  return `${y}-${m}-${d}`;
};

/* ------------------------------------------------------------ groups --- */

/** The catalogue has part groups with their own lead times and service
 *  levels; a real part has to land in one or the reorder plan cannot size
 *  it. The ERP does not say which, so this reads the description — the same
 *  judgement a storeman makes, written down. Anything unrecognised goes to
 *  General, which is visible on screen rather than hidden in a default. */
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

function groupOf(name: string): string {
  const up = name.toUpperCase();
  for (const [group, re] of GROUP_WORDS) if (re.test(up)) return group;
  return "General";
}

/* ------------------------------------------------------------- loading - */

const KIND: Record<string, string> = {
  OPEN: "", PURC: "receipt", SALE: "sale", SRET: "return", PRET: "return", ADJT: "adjust",
};
const kindOf = (type: string) => KIND[type.split("/")[0]] ?? "adjust";

async function insertMany(store: Store, table: string, cols: string[], rows: Param[][]) {
  if (rows.length === 0) return;
  const chunk = store.dialect === "postgres" ? 400 : 800;
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const one = `(${cols.map(() => "?").join(",")})`;
    await store.run(
      `INSERT INTO ${table} (${cols.join(",")}) VALUES ${slice.map(() => one).join(",")}`,
      slice.flat(),
    );
  }
}

async function main() {
  const toNeon = process.argv.includes("--neon");
  const url = toNeon ? (process.env.DATABASE_URL ?? process.env.POSTGRES_URL) : undefined;
  if (toNeon && !url) throw new Error("--neon needs DATABASE_URL (it lives in .env.neon)");

  const store = await openStore(url ? { url } : undefined);
  await migrate(store, await readFile(join(root, "server", "schema.sql"), "utf8"));
  console.log(`Loading into ${store.dialect}${toNeon ? " (deployed)" : " (local)"}\n`);

  const ledger = await readLedger("amoudi_in_out_ledger.xls");
  const profit = await readProfit("amoudi_6_months_sales_report.xls");

  const moves = ledger.parts.flatMap((p) => p.moves);
  console.log(`Ledger   ${ledger.parts.length} part lines, ${moves.length} movements, ${ledger.span[0]} to ${ledger.span[1]}`);
  console.log(`Profit   ${profit.people.length} salesmen, ${profit.from} to ${profit.to}, `
    + `${profit.total ? `${profit.total.qty.toLocaleString("en-GB")} units / AED ${Math.round(profit.total.sales).toLocaleString("en-GB")}` : "no total row"}`);

  /* The markup each division actually achieved, from the profit report. The
     ledger records what a part COST and never what it sold for, so this is
     the one figure that turns a ledger line into money — and it is measured,
     not chosen. */
  const markup = new Map<string, number>();
  for (const loc of ["ALA-01", "ALA-BR"]) {
    const mine = profit.people.filter((p) => p.division === loc);
    const sales = mine.reduce((a, b) => a + b.sales, 0);
    const cost = mine.reduce((a, b) => a + b.cost, 0);
    markup.set(loc, cost > 0 ? sales / cost : 1.2);
    console.log(`         ${loc} sold at ${(100 * (sales / cost - 1)).toFixed(2)}% on cost`);
  }

  /* --------------------------------------------------------- clear out - */
  const locs = ["ALA-01", "ALA-BR"];
  const marks = locs.map(() => "?").join(",");
  for (const [table, col] of [["movements", "location_code"], ["stock_lines", "location_code"],
    ["fact_month", "location_code"], ["stock_age", "location_code"]] as const) {
    await store.run(`DELETE FROM ${table} WHERE ${col} IN (${marks})`, locs);
  }
  await store.run("DELETE FROM employees WHERE company_code = ?", [COMPANY]);
  console.log("\nCleared the seeded figures for Al Amoudi's two shops.");

  /* ------------------------------------------------------------ parts -- */
  const have = new Set((await store.query<{ part_no: string }>("SELECT part_no FROM parts")).map((r) => r.part_no));
  const byPart = new Map<string, Part[]>();
  for (const p of ledger.parts) {
    if (!p.partNo) continue;
    const list = byPart.get(p.partNo) ?? [];
    list.push(p); byPart.set(p.partNo, list);
  }

  const newParts: Param[][] = [];
  for (const [partNo, group] of byPart) {
    if (have.has(partNo)) continue;
    const first = group[0];
    /* the latest cost the ledger shows for it, which is what it is worth now */
    const cost = group.flatMap((g) => g.moves).filter((m) => (m.cost ?? 0) > 0).at(-1)?.cost ?? null;
    const loc = group.flatMap((g) => g.moves).find((m) => m.location)?.location ?? MAIN;
    const up = markup.get(loc) ?? 1.22;
    newParts.push([
      partNo, first.name || partNo, groupOf(first.name), first.brand || null,
      cost, cost === null ? null : round2(cost * up), cost === null ? null : round2(cost * up * 1.08),
      /* movement_class is an A/B/C a person types after looking at demand.
         The ERP does not supply one, so it stays empty and the nightly job
         fills suggested_class instead. Writing "erp" in here put the word
         "erp" in the Class column of every real part. */
      null, Date.now(),
    ]);
    have.add(partNo);
  }
  await insertMany(store, "parts",
    ["part_no", "name", "part_group", "brand", "cost", "trade_price", "list_price", "movement_class", "created_at"],
    newParts);
  console.log(`Parts    ${newParts.length} added, ${byPart.size - newParts.length} already in the catalogue`);

  /* the groups those parts were filed under must exist, or the plan cannot size them */
  const groupsHave = new Set((await store.query<{ name: string }>("SELECT name FROM part_groups")).map((r) => r.name));
  if (!groupsHave.has("General")) {
    await store.run(
      "INSERT INTO part_groups (name, production_days, transit_days, service_level, ageing_days, service_frequency) VALUES (?, ?, ?, ?, ?, ?)",
      ["General", 40, 20, 0.95, 365, 0.3]);
  }

  /* ------------------------------------------------------- suppliers --- */
  const supHave = new Set((await store.query<{ name: string }>("SELECT name FROM suppliers")).map((r) => r.name));
  const codes = new Set((await store.query<{ code: string }>("SELECT code FROM suppliers")).map((r) => r.code));
  const bought = new Map<string, number>();
  for (const m of moves) {
    if (kindOf(m.type) !== "receipt" || !m.party || m.party === "OPENING STOCK") continue;
    bought.set(m.party, (bought.get(m.party) ?? 0) + Math.abs(m.qty) * (m.cost ?? 0));
  }
  const supRows: Param[][] = [];
  for (const [name0, value] of [...bought].sort((a, b) => b[1] - a[1])) {
    /* "CASH ON HAND" is how the counter was paid, not somebody they buy
       from. Filing it as a supplier would put a payment method on the
       reorder sheet, so it is named for what it is. */
    const name = /CASH ON HAND/i.test(name0) ? "Cash purchase — no named supplier" : name0;
    if (supHave.has(name)) continue;
    let code = name.replace(/[^A-Za-z]/g, "").slice(0, 6).toUpperCase() || "SUP";
    let n = 1;
    while (codes.has(code)) code = `${code.slice(0, 5)}${n++}`;
    codes.add(code);
    supRows.push([code, name, "AE", "road", 1]);
    void value;
    supHave.add(name);
  }
  await insertMany(store, "suppliers", ["code", "name", "country", "usual_mode", "active"], supRows);

  /* A supplier nothing is bought FROM is a row in a table. Point each part at
     whoever last supplied it, or the reorder sheet has nobody to order from
     and the supply screens come up empty. */
  const supCode = new Map<string, string>(
    (await store.query<{ code: string; name: string }>("SELECT code, name FROM suppliers"))
      .map((r) => [r.name, r.code]));
  const lastSupplier = new Map<string, string>();
  for (const part of ledger.parts) {
    if (!part.partNo) continue;
    for (const m of part.moves) {
      if (kindOf(m.type) !== "receipt" || !m.party) continue;
      const code = supCode.get(/CASH ON HAND/i.test(m.party) ? "Cash purchase — no named supplier" : m.party);
      if (code) lastSupplier.set(part.partNo, code);
    }
  }
  for (const [partNo, code] of lastSupplier) {
    await store.run("UPDATE parts SET supplier_code = ? WHERE part_no = ?", [code, partNo]);
  }
  console.log(`Suppliers ${supRows.length} added, ${lastSupplier.size} parts pointed at who last supplied them`);

  /* ------------------------------------------------------- customers --- */
  /* Who they sell TO. Most of it is the counter, and the rest are named
     accounts — including the group's own companies, which buy from each
     other across the yard. */
  const custHave = new Map<string, string>(
    (await store.query<{ code: string; name: string }>("SELECT code, name FROM customers"))
      .map((r) => [r.name, r.code]));
  const custCodes = new Set(custHave.values());
  const sold = new Map<string, number>();
  for (const m of moves) {
    const k = kindOf(m.type);
    if ((k !== "sale" && k !== "return") || !m.party || m.party === "OPENING STOCK") continue;
    sold.set(m.party, (sold.get(m.party) ?? 0) + Math.abs(m.qty) * (m.cost ?? 0));
  }
  const custRows: Param[][] = [];
  const custOf = new Map<string, string>();
  for (const [name, value] of [...sold].sort((a, b) => b[1] - a[1])) {
    const existing = custHave.get(name);
    if (existing) { custOf.set(name, existing); continue; }
    const counter = /CASH ON HAND/i.test(name);
    /* On the selling side "CASH ON HAND" is how it was paid for, the same
       way it is on the buying side. Left as written it reads, on the top
       customers list, as a workshop called CASH ON HAND. */
    const shown = counter ? "Counter — cash sale, no account" : name;
    let code = counter ? "ALA-COUNTER" : (name.replace(/[^A-Za-z]/g, "").slice(0, 7).toUpperCase() || "CUS");
    let n = 1;
    while (custCodes.has(code)) code = `${code.slice(0, 6)}${n++}`;
    custCodes.add(code);
    custOf.set(name, code);
    custRows.push([code, shown, counter ? "counter_cash" : "workshop", "Sharjah", "active", Date.now(), "erp", round2(value)]);
  }
  await insertMany(store, "customers",
    ["code", "name", "type", "region", "status", "created_at", "source", "credit_used"], custRows);
  console.log(`Customers ${custRows.length} added from who they actually sell to`);

  /* ------------------------------------------------------- movements --- */
  const moveRows: Param[][] = [];
  const stock = new Map<string, { on: number; lastIn: string | null; lastOut: string | null; cost: number | null }>();
  const lots = new Map<string, Array<{ date: string; qty: number }>>();

  for (const p of ledger.parts) {
    if (!p.partNo) continue;
    for (const m of p.moves) {
      /* Opening stock is a balance, not a movement: it says what was on the
         shelf before the window, so it seeds the shelf and is not counted as
         trade. The ledger does not split it by division, so it sits with the
         first division that part actually traded in, and the main shop when
         it never traded at all. */
      const loc = m.location || p.moves.find((x) => x.location)?.location || MAIN;
      const key = `${p.partNo}|${loc}`;
      const s = stock.get(key) ?? { on: 0, lastIn: null, lastOut: null, cost: null };
      s.on += m.qty;
      /* The ageing walk needs the dates, opening stock included. An OPEN row
         is a balance, not an arrival: it says the stock was already there on
         that day, not that it came in on it, so it goes in at zero quantity.
         It still dates the shelf — it just cannot claim a receipt. */
      (lots.get(key) ?? lots.set(key, []).get(key)!).push({ date: m.date, qty: m.type === "OPEN" ? 0 : m.qty });
      if (m.cost) s.cost = m.cost;
      if (m.qty > 0) s.lastIn = m.date; else if (m.qty < 0) s.lastOut = m.date;
      stock.set(key, s);

      if (m.type === "OPEN") continue;
      const kind = kindOf(m.type);
      const up = markup.get(loc) ?? 1.22;
      const costValue = m.cost === null ? null : round2(Math.abs(m.qty) * m.cost);
      moveRows.push([
        m.date, m.date.slice(0, 7), p.partNo, loc, kind, m.qty,
        /* Money only where money changed hands. A receipt has a cost and no
           sale value; an adjustment has neither. */
        kind === "sale" || kind === "return" ? (costValue === null ? null : round2(costValue * up)) : null,
        costValue,
        kindOf(m.type) === "sale" || kindOf(m.type) === "return" ? (custOf.get(m.party) ?? null) : null,
        null,                                  // which salesman: the ledger does not say, so neither do we
        `${m.docType}${m.docNo}`.trim() || null,
        "erp",
      ]);
    }
  }
  await insertMany(store, "movements",
    ["date", "month", "part_no", "location_code", "kind", "qty", "value", "cost_value",
     "customer_code", "salesman_code", "ref", "source"],
    moveRows);
  console.log(`Movements ${moveRows.length} loaded`);

  /* ----------------------------------------------------------- stock --- */
  const asOf = ledger.span[1];
  const stockRows: Param[][] = [];
  for (const [key, s] of stock) {
    const [partNo, loc] = key.split("|");
    stockRows.push([partNo, loc, s.on, 0, 0, asOf, s.lastOut, s.lastIn, 1, "erp", asOf]);
  }
  await insertMany(store, "stock_lines",
    ["part_no", "location_code", "on_hand", "on_order", "allocated", "counted_on",
     "last_demand_on", "last_receipt_on", "carries", "source", "as_of"],
    stockRows);
  const onHand = [...stock.values()].reduce((a, b) => a + b.on, 0);
  console.log(`Stock    ${stockRows.length} lines, ${Math.round(onHand).toLocaleString("en-GB")} units on the shelf at ${asOf}`);

  /* ----------------------------------------------------------- ageing -- */
  /* `stock_age` is what the ageing page draws its chart from, and nothing
     used to rebuild it. The seeded buckets described a catalogue this import
     had just replaced, so the page showed 51,237 units aged against 8,919 on
     the shelf — five times the stock, split confidently by age, with a buyer
     deciding what to write down off the back of it.

     It is rebuilt here from the same two things the balance is built from:
     the receipts carry dates, and stock turns over first in, first out, so
     what is left on the shelf is the newest arrivals. Opening stock has no
     arrival behind it, so those units are aged at the earliest day we can
     prove they were there and marked an estimate. See lib/domain/ageing.ts. */
  const knownFrom = ledger.span[0];
  const ageRows: Param[][] = [];
  let fifoUnits = 0, estimateUnits = 0, agedUnits = 0;
  for (const [key, s] of stock) {
    const [partNo, loc] = key.split("|");
    const aged = ageOnHand({ onHand: s.on, movements: lots.get(key) ?? [], asOf, knownFrom });
    for (const b of aged.buckets) ageRows.push([partNo, loc, b.bucket, b.units, aged.basis]);
    agedUnits += aged.fromReceipts + aged.beforeReceipts;
    fifoUnits += aged.fromReceipts;
    estimateUnits += aged.beforeReceipts;
  }
  await insertMany(store, "stock_age", ["part_no", "location_code", "bucket", "units", "basis"], ageRows);
  console.log(`Ageing   ${ageRows.length} bucket rows, ${Math.round(agedUnits).toLocaleString("en-GB")} units aged `
    + `(${Math.round(fifoUnits).toLocaleString("en-GB")} dated from receipts, `
    + `${Math.round(estimateUnits).toLocaleString("en-GB")} opening stock aged at a floor of ${knownFrom})`);

  /* ------------------------------------------------------- salesmen ---- */
  /* The report lists a person once per division they sold in, and one of
     them — code 22 — works both the shop and the branch. An employee here
     belongs to one shop, so they are recorded once, at whichever shop they
     sell more through, carrying both divisions' figures. Splitting them in
     two would put the same person on the payroll twice. */
  const months = Math.max(1, monthsBetween(profit.from, profit.to));
  const byCode = new Map<string, { name: string; division: string; sales: number; qty: number; best: number }>();
  for (const p of profit.people) {
    const seen = byCode.get(p.code);
    if (!seen) { byCode.set(p.code, { name: p.name, division: p.division, sales: p.sales, qty: p.qty, best: p.sales }); continue; }
    seen.sales += p.sales; seen.qty += p.qty;
    if (p.sales > seen.best) { seen.best = p.sales; seen.division = p.division; }
  }
  const empRows: Param[][] = [...byCode].map(([code, p]) => [
    `ALA-${code}`, p.name, COMPANY, p.division, "salesman", 1,
    profit.from, null, "active",
    round2(p.sales / months),            // their real monthly rate over the measured window
    null, 30, 0, null, null, null,
  ]);
  await insertMany(store, "employees",
    ["code", "name", "company_code", "location_code", "role", "is_salesman", "started_on",
     "ended_on", "status", "monthly_target", "pay_band", "leave_days_year", "leave_days_taken",
     "visa_expires_on", "phone", "manager_code"],
    empRows);
  console.log(`Salesmen ${empRows.length} loaded with their real ${months}-month figures`
    + (profit.people.length > empRows.length ? ` (${profit.people.length - empRows.length} sell in both divisions)` : ""));

  /* ------------------------------------------------------ fact_month --- */
  const facts = new Map<string, { hits: number; units: number; value: number; cost: number; receipts: number; returns: number }>();
  for (const r of moveRows) {
    const [date, month, partNo, loc, kind, qty, value, costValue] = r as [string, string, string, string, string, number, number | null, number | null];
    void date;
    const key = `${month}|${partNo}|${loc}`;
    const f = facts.get(key) ?? { hits: 0, units: 0, value: 0, cost: 0, receipts: 0, returns: 0 };
    if (kind === "sale") { f.hits++; f.units += Math.abs(qty); f.value += value ?? 0; f.cost += costValue ?? 0; }
    if (kind === "receipt") f.receipts += Math.abs(qty);
    if (kind === "return") f.returns += Math.abs(qty);
    facts.set(key, f);
  }
  const factRows: Param[][] = [...facts].map(([key, f]) => {
    const [month, partNo, loc] = key.split("|");
    return [month, partNo, loc, f.hits, f.units, round2(f.value), round2(f.cost), f.receipts, f.returns];
  });
  await insertMany(store, "fact_month",
    ["month", "part_no", "location_code", "hits", "units", "value", "cost_value", "receipts", "returns_units"],
    factRows);
  console.log(`Months   ${factRows.length} part-month rows built`);

  /* ------------------------------------------------- the stale plan ----- */
  /* The reorder plan is a background job: pages read lines it wrote earlier.
     This import replaces every part and every balance those lines were built
     from, so what is left is a plan for a catalogue that is no longer there —
     and it reads as a real figure on the dashboard. Deleting it makes the
     pages say there is no plan yet, which is true, and offer the button that
     runs one. (Nothing re-runs it on its own: the hourly re-plan needs a
     process that stays up, and the deployment is serverless.) */
  for (const loc of Object.values(DIVISION)) {
    await store.run("DELETE FROM plan_lines WHERE location_code = ?", [loc]);
  }
  console.log("Plan     cleared — press \"Run the plan now\" on the reorder sheet, or POST reorder/replan");

  /* ------------------------------------------------- the feed calendar --- */
  /* The Data Centre draws its calendar from `feeds`, not from the movements,
     so the seeded rows went on saying Al Amoudi's ERP arrived in November and
     December — months with not one movement in them. The calendar has to say
     the same thing the rest of the screen says: it came in to October, and
     then it stopped. */
  const feedMonths = [...new Set(moveRows.map((r) => String(r[1])))].sort();
  const lastDayOf = (m: string) =>
    new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
  for (const loc of Object.values(DIVISION)) {
    await store.run("DELETE FROM feeds WHERE location_code = ? AND source = ?", [loc, "erp"]);
  }
  const feedRows: Param[][] = [];
  for (const loc of Object.values(DIVISION)) {
    for (const m of feedMonths) {
      const n = moveRows.filter((r) => r[1] === m && r[3] === loc).length;
      if (n > 0) feedRows.push(["erp", loc, m, "received", lastDayOf(m), n]);
    }
  }
  await insertMany(store, "feeds",
    ["source", "location_code", "month", "state", "received_on", "rows_in"], feedRows);
  console.log(`Feeds    ${feedRows.length} ERP feedMonths marked received, ${feedMonths[0]} to ${feedMonths.at(-1)}`);

  /* ---------------------------------------------------- the honest note */
  const ledgerSales = moveRows.filter((r) => r[4] === "sale").reduce((a, r) => a + Math.abs(Number(r[5])), 0);
  const reportSales = profit.total?.qty ?? 0;
  const shortfall = reportSales > 0 ? 1 - ledgerSales / reportSales : 0;
  const truncated = ledger.rows >= 16_000;

  const note = [
    `Ledger ${ledger.span[0]} to ${ledger.span[1]}: ${moveRows.length} movements over ${byPart.size} parts.`,
    `Profit report ${profit.from} to ${profit.to}: ${reportSales.toLocaleString("en-GB")} units, `
      + `AED ${Math.round(profit.total?.sales ?? 0).toLocaleString("en-GB")}, `
      + `${(100 * ((profit.total?.sales ?? 0) / (profit.total?.cost ?? 1) - 1)).toFixed(2)}% on cost.`,
    truncated
      ? `The ledger export stopped at ${ledger.rows} rows, which is Excel 5's limit, so it ends at part code `
        + `${ledger.parts.at(-1)?.code.trim()} and holds only ${Math.round(100 * (1 - shortfall))}% of the units the profit `
        + `report counts. Re-export it as .xlsx or in date slices to load the rest.`
      : "",
    "Dates were recovered from the ledger's own ordering; Crystal wrote them as unreadable numbers.",
    "Sale values are the ledger's cost times the margin the profit report measured for that division.",
    "The ledger does not name the salesman on a line, so no movement claims one.",
  ].filter(Boolean).join(" ");

  /* This import replaces the shop's figures wholesale, so the run before it
     no longer describes anything. Leaving the old rows "done" stacks the
     same caveat three deep on the Uploads page and makes it look like three
     separate problems. */
  await store.run("UPDATE imports SET state = 'superseded' WHERE kind = ? AND state = 'done'", ["erp_ledger"]);
  await store.run(
    `INSERT INTO imports (kind, filename, at, by_name, rows_in, rows_accepted, rows_rejected, state, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?)`,
    ["erp_ledger", "amoudi_in_out_ledger.xls + amoudi_6_months_sales_report.xls", Date.now(),
     "Import script", ledger.rows, moveRows.length, 0, note]);

  console.log(`\n${note.replace(/\. /g, ".\n")}`);
  await store.close();
}

const round2 = (n: number) => Math.round(n * 100) / 100;
function monthsBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00Z`), b = new Date(`${to}T00:00:00Z`);
  return Math.max(1, Math.round((b.getTime() - a.getTime()) / (30.44 * 86_400_000)));
}

await main();
