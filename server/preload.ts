/**
 * Al Amoudi's own files, loaded on purpose and never by themselves.
 *
 * The three exports, when someone has put them in data/ (never committed:
 * real sales, staff and suppliers live in the database, not the repository):
 *
 *   amoudi_6_months_sales_report.xls   sales by shop and salesman
 *   amoudi_in_out_ledger.xls           every stock movement, part by part
 *   kpi_sales.xlsx                     the staff reward scheme's tracker
 *
 * They used to load at every build and on the server's first start, which
 * meant a cleared database filled itself again on the next deploy. Now
 * nothing loads them automatically: a person uploads them from the Data
 * Centre, and the test fixture (seed/generate.ts) loads them, when they are
 * there, so the readers are exercised on real exports. A file whose kind is already loaded is left
 * alone unless `force` is given.
 */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./db.ts";
import { readWorkbook } from "./sheets.ts";
import { detect, loadLedger, loadSalesReport, readLedger, readSalesReport } from "./amoudi.ts";
import { measure, writeKpi } from "./kpitracker.ts";

export const BUNDLE_DIR = join(process.cwd(), "data");
export const BUNDLE = {
  sales: "amoudi_6_months_sales_report.xls",
  ledger: "amoudi_in_out_ledger.xls",
  kpi: "kpi_sales.xlsx",
} as const;

/** Internal; not one of the settings the Settings page lists. */
const FLAG = "_preload.amoudi";
const BY = "Loaded from data/";
const RETRY_AFTER = 15 * 60_000;

type Log = (line: string) => void;
export type PreloadOutcome = "loaded" | "already" | "busy" | "no-files" | "failed";

/** `force` loads all three whatever is there: the seed uses it, having just generated demo rows for Al Amoudi. */
export async function preloadAmoudi(store: Store, o: { dir?: string; log?: Log; force?: boolean } = {}): Promise<PreloadOutcome> {
  const dir = o.dir ?? BUNDLE_DIR;
  const log = o.log ?? (() => {});
  if (!existsSync(join(dir, BUNDLE.sales))) return "no-files";

  const now = Date.now();
  const flag = await store.one<{ value: string | null }>("SELECT value FROM settings WHERE key = ?", [FLAG]);
  if (flag?.value === "done" && !o.force) return "already";
  const since = Number((flag?.value ?? "").split(":")[1] ?? 0);
  if (flag && flag.value !== "done" && now - since < RETRY_AFTER) return "busy";

  /* Claim it, so two servers starting together do not both load. */
  const claim = flag
    ? await store.run("UPDATE settings SET value = ?, updated_at = ? WHERE key = ? AND value = ?", [`loading:${now}`, now, FLAG, flag.value ?? ""])
    : await store.run("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING", [FLAG, `loading:${now}`, now]);
  if (claim.changes !== 1) return "busy";

  try {
    const has = async (kind: string) => !o.force && Boolean(await store.one(
      "SELECT id FROM imports WHERE kind = ? AND undone_at IS NULL LIMIT 1", [kind]));
    const book = async (file: string) => readWorkbook(await readFile(join(dir, file)));
    let loaded = 0;

    /* The sales report first: it carries the markups that price the ledger's sales. */
    if (await has("amoudi_sales")) log(`  = ${BUNDLE.sales}: a sales report is already loaded`);
    else {
      const found = detect(await book(BUNDLE.sales));
      if (found.kind !== "amoudi_sales") throw new Error(`${BUNDLE.sales} reads as ${found.label}`);
      await loadSalesReport(store, readSalesReport(found.sheet), { filename: BUNDLE.sales, by: BY });
      log(`  + ${BUNDLE.sales}`);
      loaded++;
    }
    if (await has("erp_ledger")) log(`  = ${BUNDLE.ledger}: a ledger is already loaded`);
    else {
      const found = detect(await book(BUNDLE.ledger));
      if (found.kind !== "amoudi_ledger") throw new Error(`${BUNDLE.ledger} reads as ${found.label}`);
      await loadLedger(store, readLedger(found.sheet), { filename: BUNDLE.ledger, by: BY });
      log(`  + ${BUNDLE.ledger}`);
      loaded++;
    }
    if (!existsSync(join(dir, BUNDLE.kpi))) log(`  ! ${BUNDLE.kpi} is not there`);
    else if (await has("kpi_tracker")) log(`  = ${BUNDLE.kpi}: a KPI tracker is already loaded`);
    else {
      await writeKpi(store, await measure(store, await book(BUNDLE.kpi), BUNDLE.kpi), { filename: BUNDLE.kpi, by: BY });
      log(`  + ${BUNDLE.kpi}`);
      loaded++;
    }
    await store.run("UPDATE settings SET value = 'done', updated_at = ? WHERE key = ?", [Date.now(), FLAG]);
    return loaded > 0 ? "loaded" : "already";
  } catch (e) {
    /* Left as failed: tried again after RETRY_AFTER, never in a loop. */
    await store.run("UPDATE settings SET value = ?, updated_at = ? WHERE key = ?",
      [`failed:${Date.now()}:${(e as Error).message.slice(0, 200)}`, Date.now(), FLAG]).catch(() => {});
    log(`  ! ${(e as Error).message}`);
    return "failed";
  }
}
