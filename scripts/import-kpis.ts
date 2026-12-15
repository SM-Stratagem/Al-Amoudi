/**
 * The staff reward scheme, read out of the spreadsheet it is kept in.
 *
 *   data/KPI Sales .xlsx   "Monthly KPI Tracker" + "Reward Eligibility Summary"
 *
 * The same thing the Data Centre's "Upload a file" does with that workbook.
 * The reading and measuring is in server/kpitracker.ts. The file names a
 * real employee and carries their bonus, so it stays git-ignored.
 *
 *   node --experimental-strip-types scripts/import-kpis.ts            -- dry run
 *   node --experimental-strip-types scripts/import-kpis.ts --apply    -- write it
 *   node --experimental-strip-types scripts/import-kpis.ts --apply --neon
 */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openStore } from "../server/db.ts";
import { readWorkbook } from "../server/sheets.ts";
import { measure, previewKpi, snapshotFit, writeKpi } from "../server/kpitracker.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "KPI Sales .xlsx";
const apply = process.argv.includes("--apply");
const toNeon = process.argv.includes("--neon");
const url = toNeon ? (process.env.DATABASE_URL ?? process.env.POSTGRES_URL) : undefined;
if (toNeon && !url) throw new Error("--neon needs DATABASE_URL (it lives in .env.neon)");

const path = existsSync(join(root, "data", FILE)) ? join(root, "data", FILE) : join(root, "seed", "amoudi", "kpi_sales.xlsx");
const store = await openStore(url ? { url } : undefined);
await migrate(store, await readFile(join(root, "server", "schema.sql"), "utf8"));
console.log(`${apply ? "Writing to" : "Reading against"} ${store.dialect}${toNeon ? " (deployed)" : " (local)"}\n`);

const m = await measure(store, readWorkbook(await readFile(path)), FILE);
for (const [k, v] of previewKpi(m)) console.log(`  ${k.padEnd(30)} ${v}`);
for (const w of m.who.values()) console.log(`\nWho      ${w.why}`);
console.log(`\nWhat measuring the sheet found — ${m.defects.length} things:\n`);
for (const d of m.defects) console.log(`  [${d.kind}${d.month ? ` ${d.month}` : ""}] ${d.headline}\n      ${d.detail.replace(/\s+/g, " ")}\n`);
console.log("Into kpi_snapshots: nothing. Those KPIs are measured from the ERP; the sheet keeps its own tables.");
for (const name of m.names) for (const f of snapshotFit(m.who.get(name)!, m.breakAt)) console.log(`  ${f.column}: ${f.verdict}`);

if (!apply) {
  console.log(`\nDry run — nothing was written. Re-run with --apply.\n\n  ${m.note}`);
} else {
  const id = await writeKpi(store, m, { filename: FILE, by: "Import script" });
  console.log(`\nWritten as import ${id}.\n\n${m.note.replace(/\. /g, ".\n")}`);
}
await store.close();
