#!/usr/bin/env node
/**
 * The Wisdom reader: runs on a machine inside the company's network, reads
 * the ERP (or a folder of its exports) and sends batches to ESSAY Control
 * Center's POST /api/data/ingest/batch. It only ever READS the ERP.
 *
 *   node wisdom-reader.mjs --config reader.json             send what is new
 *   node wisdom-reader.mjs --config reader.json --dry-run   build and check, send nothing
 *   node wisdom-reader.mjs --config reader.json --only sales,stock
 *   node wisdom-reader.mjs --config reader.json --backfill 2026-01   sales and movements from that month
 *
 * Everything about Wisdom itself lives in the config (reader.example.json):
 * one query (or one file) per kind and a map from Wisdom's columns to the
 * contract's fields (docs/WISDOM-CONNECT.md). No code changes when the
 * vendor's table names arrive.
 *
 * Needs Node 20 or later. The SQL Server source needs `npm install mssql`
 * beside this file; the CSV source needs nothing.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The order a first load must go in: what later kinds refer to comes first. */
export const ORDER = ["stores", "suppliers", "items", "customers", "employees", "sales", "movements", "stock", "attendance"];
export const MAX_ROWS = 5000;
export const MAX_BYTES = 3_500_000;

/** What the contract requires of each kind, so a dry run finds a bad map before the server does. */
export const REQUIRED = {
  stores: ["company", "storeCode"],
  suppliers: ["company", "supplierCode", "name"],
  items: ["company", "itemCode", "name"],
  customers: ["company", "customerCode", "name"],
  employees: ["company", "employeeCode", "name"],
  sales: ["company", "docType", "docNo", "lineNo", "date", "storeCode", "itemCode", "qty"],
  movements: ["company", "docType", "docNo", "lineNo", "date", "storeCode", "itemCode", "type", "qty"],
  stock: ["company", "storeCode", "itemCode", "onHand", "snapshotAt"],
  attendance: ["company", "employeeCode", "date", "status"],
};
const NUMBERS = new Set(["qty", "netValue", "cost", "onHand", "onOrder", "allocated", "listPrice", "tradePrice",
  "creditLimit", "creditUsed", "overdue", "hours", "lateMinutes"]);
const BOOLS = new Set(["active", "void", "isSalesman"]);

/* ------------------------------------------------------------------ csv */

/** RFC 4180: quoted fields, doubled quotes, commas and line breaks inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

/* ------------------------------------------------------------------ map */

const empty = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/** "14/12/2026", a Date, or "2026-12-14 00:00:00" → "2026-12-14". */
export function toDate(v, format = "ymd") {
  if (empty(v)) return null;
  if (v instanceof Date) {
    /* SQL Server dates arrive as UTC midnight of the day they name. */
    return v.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(s);
  if (m) {
    const [d, mo] = format === "mdy" ? [m[2], m[1]] : [m[1], m[2]];
    return `${m[3]}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return s;   // left as written: the server refuses it with the value in the reason
}

/** A timestamp with its timezone; one without is taken as Dubai time. */
export function toTimestamp(v) {
  if (empty(v)) return null;
  if (v instanceof Date) return v.toISOString();
  const s = String(v).trim().replace(" ", "T");
  return /([zZ]|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s.length === 10 ? `${s}T00:00:00` : s}+04:00`;
}

function toNumber(v) {
  if (empty(v)) return null;
  if (typeof v === "number") return v;
  const s = String(v).trim().replace(/,(?=\d{3}(\D|$))/g, "");
  return Number.isFinite(Number(s)) ? Number(s) : s;
}

function toBool(v) {
  if (empty(v)) return null;
  if (typeof v === "boolean") return v;
  return /^(1|y|yes|true|t|active)$/i.test(String(v).trim());
}

/**
 * One source row → one contract row. A map entry is a source column name,
 * or { "const": value }, or { "column": "X", "values": { "INV": "invoice" } }
 * to translate Wisdom's codes, or { "column": "X", "negate": true }.
 */
export function mapRow(kind, src, map, opts = {}) {
  const out = {};
  for (const [field, rule] of Object.entries(map)) {
    let v;
    if (typeof rule === "string") v = src[rule];
    else if (rule && "const" in rule) v = rule.const;
    else if (rule && rule.column) {
      v = src[rule.column];
      if (rule.values) {
        const k = empty(v) ? "" : String(v).trim();
        v = k in rule.values ? rule.values[k] : (rule.default !== undefined ? rule.default : v);
      }
      if (rule.negate && !empty(v)) { const n = toNumber(v); v = typeof n === "number" ? -n : v; }
      if (rule.abs && !empty(v)) { const n = toNumber(v); v = typeof n === "number" ? Math.abs(n) : v; }
    }
    if (field === "date" || field === "startedOn" || field === "endedOn") v = toDate(v, opts.dateFormat);
    else if (field === "snapshotAt") v = toTimestamp(v);
    else if (NUMBERS.has(field)) v = toNumber(v);
    else if (BOOLS.has(field)) v = toBool(v);
    else v = empty(v) ? null : String(v).trim();
    if (v !== null && v !== undefined) out[field] = v;
  }
  /* Unknown is null, never 0: a cost Wisdom does not hold must not read as free. */
  for (const f of opts.zeroIsUnknown ?? []) if (out[f] === 0) delete out[f];
  if (kind === "stock" && !out.snapshotAt && opts.snapshotAt) out.snapshotAt = opts.snapshotAt;
  if (out.void !== true) delete out.void;
  return out;
}

/** What is wrong with a mapped row, in words, or null. */
export function checkRow(kind, row) {
  if (row.void === true) return null;
  const missing = REQUIRED[kind].filter((f) => empty(row[f]));
  if (missing.length) return `missing ${missing.join(", ")}`;
  if (row.date && !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) return `date "${row.date}" is not YYYY-MM-DD: set dateFormat in the config`;
  for (const f of Object.keys(row)) if (NUMBERS.has(f) && typeof row[f] !== "number") return `${f} "${row[f]}" is not a number`;
  if (kind === "sales") {
    if (!["invoice", "credit"].includes(row.docType)) return `docType "${row.docType}" must be invoice or credit: map Wisdom's codes with "values"`;
    if (row.docType === "credit" && row.qty > 0) return "a credit note line must have a negative qty";
  }
  if (kind === "movements" && !["receipt", "issue", "transfer", "adjust"].includes(row.type)) return `type "${row.type}" must be receipt, issue, transfer or adjust`;
  return null;
}

/* -------------------------------------------------------------- batches */

/**
 * Rows → batches of at most 5,000 rows and ~3.5 MB. The id is the kind and
 * a fingerprint of the rows, so the same rows always carry the same id and a
 * retry after a timeout is replayed, never doubled.
 */
export function buildBatches(kind, rows, o = {}) {
  const out = [];
  let cur = [], bytes = 0;
  const close = () => {
    if (cur.length === 0) return;
    const hash = createHash("sha256").update(JSON.stringify(cur)).digest("hex").slice(0, 24);
    out.push({ kind, batchId: `${kind}:${o.label ?? "r"}:${hash}`, sentAt: o.sentAt ?? new Date().toISOString(), rows: cur });
    cur = []; bytes = 0;
  };
  for (const r of rows) {
    const size = JSON.stringify(r).length + 1;
    if (cur.length >= MAX_ROWS || bytes + size > MAX_BYTES) close();
    cur.push(r); bytes += size;
  }
  close();
  if (o.cursor !== undefined && out.length) out[out.length - 1].cursor = String(o.cursor);
  /* A stock snapshot is whole only when its last batch says so. */
  if (kind === "stock" && o.final && out.length) out[out.length - 1].final = true;
  return out;
}

/** Control totals per company, store and month: what the server reconciles its own sums against. */
export function controlTotals(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.void === true || !r.date) continue;
    const k = `${r.company}|${r.storeCode}|${r.date.slice(0, 7)}`;
    const t = by.get(k) ?? { company: r.company, storeCode: r.storeCode, month: r.date.slice(0, 7), lines: 0, qty: 0, netValue: 0 };
    t.lines++; t.qty += r.qty ?? 0; t.netValue += r.netValue ?? 0;
    by.set(k, t);
  }
  return [...by.values()].map((t) => ({ ...t, qty: Math.round(t.qty * 1000) / 1000, netValue: Math.round(t.netValue * 100) / 100 }));
}

/* -------------------------------------------------------------- sources */

async function openSource(cfg, base) {
  const s = cfg.source ?? {};
  if (s.type === "csv") {
    const dir = resolve(base, s.dir ?? ".");
    return {
      label: `the folder ${dir}`,
      async read(kind, k) {
        const file = join(dir, k.file ?? `${kind}.csv`);
        if (!existsSync(file)) return null;
        return parseCsv(readFileSync(file, "utf8"));
      },
      async close() {},
    };
  }
  if (s.type === "mssql") {
    let sql;
    try { sql = (await import("mssql")).default; }
    catch { throw new Error('The SQL Server source needs the "mssql" package: run "npm install mssql" in this folder.'); }
    const pool = await sql.connect({
      server: s.server, port: s.port ?? 1433, database: s.database,
      user: s.user, password: process.env[s.passwordEnv ?? "WISDOM_DB_PASSWORD"] ?? s.password,
      options: { encrypt: s.encrypt ?? false, trustServerCertificate: s.trustServerCertificate ?? true, readOnlyIntent: true },
      requestTimeout: s.requestTimeoutMs ?? 300_000,
    });
    return {
      label: `SQL Server ${s.server}/${s.database}`,
      async read(kind, k, vars) {
        if (!k.query) return null;
        /* Read only: a query that is not one SELECT is refused before it is sent. */
        if (!/^\s*(with\b[\s\S]+?\)\s*)?select\b/i.test(k.query) || /;\s*\S/.test(k.query)) {
          throw new Error(`The ${kind} query must be a single SELECT.`);
        }
        const req = pool.request();
        for (const [name, value] of Object.entries(vars)) req.input(name, value);
        return (await req.query(k.query)).recordset;
      },
      async close() { await pool.close(); },
    };
  }
  throw new Error('config.source.type must be "csv" or "mssql".');
}

/* ----------------------------------------------------------------- send */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One batch to the server. Retries a busy or failing server; a refusal is final. */
export async function sendBatch(cfg, batch, fetchImpl = fetch, log = () => {}) {
  const url = `${String(cfg.server).replace(/\/+$/, "")}/api/data/ingest/batch`;
  const key = process.env[cfg.keyEnv ?? "WISDOM_READER_KEY"] ?? cfg.key;
  if (!key) throw new Error(`No ingest key: set ${cfg.keyEnv ?? "WISDOM_READER_KEY"} in the environment.`);
  const waits = cfg.retryWaitsMs ?? [2000, 10_000, 30_000, 60_000, 120_000];
  for (let attempt = 0; ; attempt++) {
    let status = 0, body = null, error = null;
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(batch), signal: AbortSignal.timeout(cfg.timeoutMs ?? 120_000),
      });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch (e) { error = e instanceof Error ? e.message : String(e); }
    if (status === 200) return body;
    /* 409 while the same batch is still running, 429, 5xx and a dropped line: try again. */
    const again = error !== null || status === 429 || status >= 500 || (status === 409 && /still|running|minute/i.test(body?.error ?? ""));
    if (!again || attempt >= waits.length) {
      throw new Error(`The server refused ${batch.batchId} (${status || "no answer"}): ${body?.error ?? error ?? "no reason given"}`);
    }
    log(`  ${batch.batchId}: ${error ?? `${status} ${body?.error ?? ""}`}; trying again in ${waits[attempt] / 1000}s`);
    await sleep(waits[attempt]);
  }
}

/* ------------------------------------------------------------------ run */

/**
 * Read, map, check, batch and (unless dry) send every kind in order.
 * Returns a report; throws only when nothing can be read at all.
 */
export async function run(cfg, o = {}) {
  const base = o.base ?? process.cwd();
  const log = o.log ?? console.log;
  const statePath = resolve(base, cfg.stateFile ?? "reader-state.json");
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { cursors: {} };
  const source = o.source ?? await openSource(cfg, base);
  const only = o.only?.length ? new Set(o.only) : null;
  const snapshotAt = new Date().toISOString();
  const report = { dryRun: Boolean(o.dryRun), kinds: [] };
  log(`Reading ${source.label}${o.dryRun ? " (dry run: nothing is sent)" : ` → ${cfg.server}`}`);

  try {
    for (const kind of ORDER) {
      const k = cfg.kinds?.[kind];
      if (!k || k.enabled === false || (only && !only.has(kind))) continue;
      const vars = { cursor: state.cursors[kind] ?? k.firstCursor ?? null, from: o.backfillFrom ? `${o.backfillFrom}-01` : (k.from ?? null) };
      const raw = await source.read(kind, k, vars);
      if (raw === null) { log(`- ${kind}: nothing configured to read`); continue; }

      const rows = [], bad = [];
      let cursor = vars.cursor;
      for (const [i, src] of raw.entries()) {
        const row = mapRow(kind, src, k.map ?? {}, { dateFormat: k.dateFormat ?? cfg.dateFormat, zeroIsUnknown: k.zeroIsUnknown, snapshotAt });
        const why = checkRow(kind, row);
        if (why) { if (bad.length < 20) bad.push({ row: i + 1, why }); else bad.length++; continue; }
        rows.push(row);
        if (k.cursorColumn && !empty(src[k.cursorColumn])) {
          const c = src[k.cursorColumn] instanceof Date ? src[k.cursorColumn].toISOString() : String(src[k.cursorColumn]);
          if (cursor === null || cursor === undefined || c > String(cursor)) cursor = c;
        }
      }
      const batches = buildBatches(kind, rows, { label: cfg.label, cursor: cursor ?? undefined, final: kind === "stock" && k.final !== false, sentAt: snapshotAt });
      const entry = { kind, read: raw.length, ready: rows.length, refusedHere: raw.length - rows.length, problems: bad.slice(0, 20), batches: batches.length,
        published: 0, unchanged: 0, quarantined: 0, voided: 0, replayed: 0, controlTotals: kind === "sales" ? controlTotals(rows) : undefined };
      report.kinds.push(entry);
      log(`- ${kind}: ${raw.length} read, ${rows.length} ready in ${batches.length} batch${batches.length === 1 ? "" : "es"}${entry.refusedHere ? `, ${entry.refusedHere} not sendable` : ""}`);
      for (const p of entry.problems) log(`    row ${p.row}: ${p.why}`);

      if (o.dryRun) {
        if (o.outDir) {
          mkdirSync(resolve(base, o.outDir), { recursive: true });
          batches.forEach((b, n) => writeFileSync(join(resolve(base, o.outDir), `${kind}-${String(n + 1).padStart(3, "0")}.json`), JSON.stringify(b, null, 1)));
        }
        continue;
      }
      /* One batch at a time, in order: the server takes them in the order they were built. */
      for (const b of batches) {
        const res = await sendBatch(cfg, b, o.fetchImpl, log);
        /* A batch the server has already taken answers with its first result: nothing was written this time. */
        if (res?.replayed) { entry.replayed += 1; entry.unchanged += res?.rows?.in ?? b.rows.length; continue; }
        entry.published += res?.rows?.published ?? 0; entry.unchanged += res?.rows?.unchanged ?? 0;
        entry.quarantined += res?.rows?.quarantined ?? 0; entry.voided += res?.rows?.voided ?? 0;
        for (const q of (res?.quarantine ?? []).slice(0, 5)) log(`    held: row ${q.row}: ${q.reason}`);
      }
      if (kind === "sales" && entry.controlTotals?.length && cfg.sendControlTotals !== false) {
        await sendControl(cfg, entry.controlTotals, o.fetchImpl).catch((e) => log(`    control totals not sent: ${e.message}`));
      }
      /* The watermark moves only once every batch of the kind is in. */
      if (cursor !== null && cursor !== undefined) {
        state.cursors[kind] = cursor;
        writeFileSync(statePath, JSON.stringify(state, null, 1));
      }
      log(`    ${entry.published} published, ${entry.unchanged} unchanged, ${entry.quarantined} held${entry.voided ? `, ${entry.voided} voided` : ""}`);
    }
  } finally { if (!o.source) await source.close(); }
  return report;
}

/** The reader's own sums, for the server's reconciliation (POST ingest/control). */
async function sendControl(cfg, totals, fetchImpl = fetch) {
  const key = process.env[cfg.keyEnv ?? "WISDOM_READER_KEY"] ?? cfg.key;
  const res = await fetchImpl(`${String(cfg.server).replace(/\/+$/, "")}/api/data/ingest/control`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "sales", totals }), signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${res.status}`);
}

/* ------------------------------------------------------------------ cli */

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const configPath = resolve(arg("config") ?? "reader.json");
  if (!existsSync(configPath)) { console.error(`No config at ${configPath}. Copy reader.example.json to reader.json and fill it in.`); process.exit(2); }
  const cfg = JSON.parse(readFileSync(configPath, "utf8"));
  const dryRun = process.argv.includes("--dry-run");
  run(cfg, {
    base: dirname(configPath), dryRun, outDir: dryRun ? (arg("out") ?? "dry-run") : undefined,
    only: arg("only")?.split(",").map((s) => s.trim()).filter(Boolean), backfillFrom: arg("backfill"),
  }).then((r) => {
    const bad = r.kinds.reduce((a, k) => a + k.refusedHere, 0), held = r.kinds.reduce((a, k) => a + k.quarantined, 0);
    console.log(dryRun ? `Dry run done${bad ? `: ${bad} rows would not be sent` : ": every row is sendable"}.` : `Done${held ? `: ${held} rows are held in quarantine (Data Centre → Unmatched items)` : ""}.`);
    process.exit(bad && dryRun ? 1 : 0);
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
