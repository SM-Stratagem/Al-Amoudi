/**
 * Al Amoudi's own figures, from the reports their ERP exports:
 *
 *   data/amoudi_6_months_sales_report.xls — sales by division and salesman
 *   data/amoudi_in_out_ledger.xls         — every stock movement, part by part
 *
 * The same thing the Data Centre's "Upload a file" does, from the command
 * line. All the reading and loading is in server/amoudi.ts; this only finds
 * the files. Loading REPLACES everything held for Al Amoudi's shops,
 * demonstration figures included.
 *
 *   npm run import:amoudi              -- the local demo database
 *   npm run import:amoudi -- --neon    -- the deployed one
 *
 * The copies the app loads by itself are in seed/amoudi/ (server/preload.ts);
 * a newer export put in data/ is used instead.
 */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openStore } from "../server/db.ts";
import { readWorkbook } from "../server/sheets.ts";
import { detect, loadLedger, loadSalesReport, previewLedger, previewSales, readLedger, readSalesReport } from "../server/amoudi.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SALES = "amoudi_6_months_sales_report.xls";
const LEDGER = "amoudi_in_out_ledger.xls";

const toNeon = process.argv.includes("--neon");
const url = toNeon ? (process.env.DATABASE_URL ?? process.env.POSTGRES_URL) : undefined;
if (toNeon && !url) throw new Error("--neon needs DATABASE_URL (it lives in .env.neon)");

const store = await openStore(url ? { url } : undefined);
await migrate(store, await readFile(join(root, "server", "schema.sql"), "utf8"));
console.log(`Loading into ${store.dialect}${toNeon ? " (deployed)" : " (local)"}\n`);

const print = (rows: Array<[string, string]>) => rows.forEach(([k, v]) => console.log(`  ${k.padEnd(28)} ${v}`));
const sheetOf = async (file: string, want: string) => {
  /* A newer export dropped in data/ wins over the copy kept in seed/amoudi/. */
  const path = existsSync(join(root, "data", file)) ? join(root, "data", file) : join(root, "seed", "amoudi", file);
  if (!existsSync(path)) throw new Error(`${file} is in neither data/ nor seed/amoudi/.`);
  const found = detect(readWorkbook(await readFile(path)));
  if (found.kind !== want) throw new Error(`${file} reads as ${found.label}, not what was expected.`);
  return found.sheet;
};

/* The sales report first: it carries the markups that price the ledger's sales. */
const report = readSalesReport(await sheetOf(SALES, "amoudi_sales"));
console.log(SALES); print(previewSales(report));
const s = await loadSalesReport(store, report, { filename: SALES, by: "Import script" });
print(s.summary);

const t0 = Date.now();
const ledger = readLedger(await sheetOf(LEDGER, "amoudi_ledger"));
console.log(`\n${LEDGER} (read in ${Date.now() - t0} ms)`); print(previewLedger(ledger));
const l = await loadLedger(store, ledger, { filename: LEDGER, by: "Import script" });
print(l.summary);
console.log(`\n${l.note.replace(/\. /g, ".\n")}`);
await store.close();
