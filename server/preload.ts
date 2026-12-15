/**
 * Al Amoudi's own files, loaded by the app itself.
 *
 * The three exports in seed/amoudi/ are kept in the repository at the
 * owner's request, so a fresh database shows Al Amoudi's real figures
 * without anybody uploading anything:
 *
 *   amoudi_6_months_sales_report.xls   sales by shop and salesman
 *   amoudi_in_out_ledger.xls           every stock movement, part by part
 *   kpi_sales.xlsx                     the staff reward scheme's tracker
 *
 * It runs once per database: at each deploy's build (scripts/preload.ts)
 * and, as a fallback, when the server first starts. A file whose kind is
 * already loaded is left alone, so a newer report uploaded in the Data
 * Centre is never overwritten, and once the bundle has been loaded an
 * "undo" in the Data Centre stays undone. Uploading stays open as before.
 */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./db.ts";
import { ROLE_PERMISSIONS, ROLE_REVOKED, ROLES } from "../lib/sx/constants.ts";
import { readWorkbook } from "./sheets.ts";
import { detect, loadLedger, loadSalesReport, readLedger, readSalesReport } from "./amoudi.ts";
import { measure, writeKpi } from "./kpitracker.ts";

export const BUNDLE_DIR = join(process.cwd(), "seed", "amoudi");
export const BUNDLE = {
  sales: "amoudi_6_months_sales_report.xls",
  ledger: "amoudi_in_out_ledger.xls",
  kpi: "kpi_sales.xlsx",
} as const;

/** Internal; not one of the settings the Settings page lists. */
const FLAG = "_preload.amoudi";
const BY = "Loaded with the app";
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

/**
 * Give the built-in roles any permission a release added, so a deploy
 * brings "My workplace" and the employee role without a manual step.
 * Additive: it never takes a permission away (`exact` makes a role match
 * the code, removals included). Roles an administrator made are untouched.
 */
export async function syncRoles(store: Store, o: { exact?: boolean; log?: Log } = {}): Promise<number> {
  const log = o.log ?? (() => {});
  let changed = 0;
  for (const r of ROLES) {
    const want: string[] = [...(ROLE_PERMISSIONS[r.key] ?? [])];
    const have = await store.one<{ permissions: string }>("SELECT permissions FROM roles WHERE key = ?", [r.key]);
    if (!have) {
      await store.run("INSERT INTO roles (key, label, built_in, permissions) VALUES (?, ?, 1, ?)", [r.key, r.label, want.join(",")]);
      log(`  + ${r.key.padEnd(12)} added with ${want.length} permissions`);
      changed++;
      continue;
    }
    const before = new Set((have.permissions ?? "").split(",").filter(Boolean));
    const gained = want.filter((p) => !before.has(p));
    const lost = o.exact ? [...before].filter((p) => !want.includes(p)) : [];
    if (gained.length === 0 && lost.length === 0) {
      log(`  = ${r.key.padEnd(12)} up to date`);
      continue;
    }
    const next = o.exact ? want : [...before, ...gained];
    await store.run("UPDATE roles SET permissions = ? WHERE key = ?", [next.join(","), r.key]);
    log(`  ~ ${r.key.padEnd(12)}${gained.length ? ` +${gained.join(" +")}` : ""}${lost.length ? ` -${lost.join(" -")}` : ""}`);
    changed++;
  }
  /* Removals a release named (ROLE_REVOKED), once per database: the mark in
     settings is what lets an administrator give one back and keep it. */
  for (const [role, perms] of Object.entries(ROLE_REVOKED)) {
    for (const p of perms) {
      const mark = `roles.revoked.${role}.${p}`;
      if (await store.one("SELECT key FROM settings WHERE key = ?", [mark])) continue;
      const have = await store.one<{ permissions: string }>("SELECT permissions FROM roles WHERE key = ?", [role]);
      const list = (have?.permissions ?? "").split(",").filter(Boolean);
      if (list.includes(p)) {
        await store.run("UPDATE roles SET permissions = ? WHERE key = ?", [list.filter((x) => x !== p).join(","), role]);
        log(`  ~ ${role.padEnd(12)} -${p}`);
        changed++;
      }
      await store.run("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING",
        [mark, "done", Date.now()]);
    }
  }
  return changed;
}
