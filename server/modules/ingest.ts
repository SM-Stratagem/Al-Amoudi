/**
 * The Wisdom door: the on-premises reader pushes batches here, and the Data
 * Centre's Wisdom panel reads how it is going. The pipeline itself is
 * server/ingest.ts; this file is the HTTP shape of it. The contract the
 * reader is built to is docs/WISDOM-CONNECT.md.
 */
import { randomBytes, createHash } from "node:crypto";
import type { Ctx, ModuleDef, Req } from "../types.ts";
import {
  BatchConflict, CONNECTOR, INGEST_CONTRACT, KINDS, MAX_BYTES, MAX_ROWS, ensureWisdomConnector, isKind,
  retryQuarantine, runBatch, type Kind, type Scope,
} from "../ingest.ts";

const KEY_PREFIX = "pf_live_";
/* A reader that has not delivered for a day and a bit has stopped. */
const STALE_HOURS_DEFAULT = 26;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** What this caller may write to or read, as the pipeline wants it. */
  async function scopeOf(req: Req): Promise<Scope> {
    const companies = await u.companyScope(req);
    const loc = await u.locationScope(req);
    return { companies, locations: loc.codes };
  }

  const staleHours = () => u.num("ingest.staleHours", STALE_HOURS_DEFAULT);

  return {
    /* The gateway audits every write under this prefix. A batch's rows are
       taken off the body before it does (see POST ingest/batch), so the log
       says which batch and how many rows, never five thousand of them. */
    action: "ingest",
    routes: {
      /* ------------------------------------------------- the reader's door */

      "POST ingest/batch": async (req) => {
        if (req.user.id === 0) {
          bad("Send the ingest key as a header: Authorization: Bearer pf_live_…", 401);
        }
        u.need(req, "ingest.push");
        const length = Number(req.headers["content-length"] ?? 0);
        if (length > MAX_BYTES) {
          bad(`A batch may be at most ${MAX_BYTES / 1024 / 1024} MB. Split it into smaller batches.`, 413);
        }
        const b = req.body as Record<string, unknown> | undefined;
        if (!b || typeof b !== "object" || Array.isArray(b)) {
          bad("Send the batch as JSON: { kind, batchId, sentAt, rows: [...] } with Content-Type: application/json.");
        }
        const kind = b.kind;
        if (!isKind(kind)) bad(`kind must be one of ${KINDS.join(", ")}.`);
        const batchId = typeof b.batchId === "string" ? b.batchId.trim() : "";
        if (!batchId || batchId.length > 120 || !/^[\w.:\-/]+$/.test(batchId)) {
          bad("batchId is required: up to 120 letters, digits and . : - _ / — the same id for the same rows, every time.");
        }
        const sentAt = typeof b.sentAt === "string" ? b.sentAt.trim() : null;
        if (sentAt !== null && (sentAt.length > 40 || Number.isNaN(Date.parse(sentAt)))) {
          bad("sentAt must be a date and time, e.g. 2026-12-15T06:00:00+04:00.");
        }
        if (!Array.isArray(b.rows)) bad("rows must be a list.");
        const rows = b.rows as unknown[];
        if (rows.length > MAX_ROWS) bad(`A batch may carry at most ${MAX_ROWS.toLocaleString("en-GB")} rows. This one has ${rows.length.toLocaleString("en-GB")}.`, 413);
        const cursor = b.cursor === undefined || b.cursor === null ? null : String(b.cursor).slice(0, 200);
        if (b.final !== undefined && typeof b.final !== "boolean") bad("final must be true or false.");
        if (b.final === true && kind !== "stock") bad("final only applies to a stock snapshot.");

        /* The gateway writes the body into the audit log after this returns.
           Five thousand rows do not belong there; the count does. */
        (req.body as Record<string, unknown>).rows = `${rows.length} rows`;

        try {
          return await runBatch(store, {
            kind, batchId, sentAt, cursor, final: b.final === true, rows,
            scope: await scopeOf(req), by: req.user.via ?? req.user.name,
          }, ctx.todayIso());
        } catch (e) {
          if (e instanceof BatchConflict) bad(e.message, 409);
          throw e;
        } finally {
          ctx.markDirty();
        }
      },

      /** Where the reader got to, per kind, so a restarted reader resumes
       *  from the last watermark that actually published. */
      /**
       * The ERP's own totals for a shop and month, to set beside ours. The
       * reader sends them after each sales run; a person with a Wisdom report
       * in hand can type one in (locationCode instead of company + storeCode).
       */
      "POST ingest/control": async (req) => {
        u.needAny(req, ["ingest.push", "data.manage"]);
        const b = (req.body ?? {}) as { kind?: unknown; totals?: unknown };
        if (b.kind !== "sales") bad("Control totals are kept for sales.");
        if (!Array.isArray(b.totals) || b.totals.length === 0 || b.totals.length > 2000) bad("Send totals: up to 2,000 rows of { company, storeCode, month, lines, qty, netValue }.");
        const scope = await u.locationScope(req);
        const locs = await store.query<{ code: string; company_code: string; erp_code: string | null }>(
          `SELECT code, company_code, erp_code FROM locations WHERE 1 = 1${scope.clause("code")}`, scope.params);
        const mapped = await store.query<{ their_field: string; our_field: string }>(
          "SELECT their_field, our_field FROM connector_mappings WHERE connector = ? AND kind = 'company'", [CONNECTOR]);
        const companyOf = (c: string) => mapped.find((m) => m.their_field === c)?.our_field ?? c;
        const now = Date.now();
        let kept = 0;
        const skipped: string[] = [];
        for (const raw of b.totals as Array<Record<string, unknown>>) {
          const month = String(raw?.month ?? "");
          const direct = u.str(raw?.locationCode as string | undefined);
          const company = companyOf(String(raw?.company ?? "")), storeCode = String(raw?.storeCode ?? "");
          const loc = direct ? locs.find((l) => l.code === direct)
            : locs.find((l) => l.company_code === company && l.erp_code === storeCode) ?? locs.find((l) => l.company_code === company && l.code === storeCode);
          const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
          if (!loc || !/^\d{4}-\d{2}$/.test(month)) { if (skipped.length < 10) skipped.push(`${direct ?? `${company} ${storeCode}`} ${month}`); continue; }
          await store.run(
            `INSERT INTO ingest_control (kind, location_code, month, lines, qty, net_value, received_at, by_name) VALUES ('sales', ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (kind, location_code, month) DO UPDATE SET lines = excluded.lines, qty = excluded.qty, net_value = excluded.net_value,
               received_at = excluded.received_at, by_name = excluded.by_name`,
            [loc.code, month, num(raw.lines), num(raw.qty), num(raw.netValue), now, req.user.name]);
          kept++;
        }
        return { ok: true, kept, skipped, message: `${kept} total${kept === 1 ? "" : "s"} kept${skipped.length ? `; ${skipped.length} could not be placed` : ""}.` };
      },

      /**
       * Can the figures be trusted? One row per shop: the last day of sales
       * we hold, when its stock was last counted, rows waiting in quarantine,
       * and our sales beside the ERP's own total for each month it sent one.
       */
      "GET ingest/reconcile": async (req) => {
        u.needAny(req, ["data.manage", "dashboard.view"]);
        const scope = await u.locationScope(req);
        const hours = await staleHours();
        const locs = await store.query<{ code: string; name: string; company_code: string }>(
          `SELECT code, name, company_code FROM locations WHERE active = 1 AND kind IN ('store','branch')${scope.clause("code")} ORDER BY company_code, kind DESC, code`, scope.params);
        const sales = await store.query<{ location_code: string; last: string | null; sources: string | null }>(
          `SELECT location_code, MAX(date) AS last, MIN(COALESCE(source, 'erp')) AS sources FROM movements
            WHERE kind IN ('sale','return')${scope.clause("location_code")} GROUP BY location_code`, scope.params);
        const stock = await store.query<{ location_code: string; last: string | null }>(
          `SELECT location_code, MAX(as_of) AS last FROM stock_lines WHERE 1 = 1${scope.clause("location_code")} GROUP BY location_code`, scope.params);
        const held = await store.query<{ location_code: string | null; n: number }>(
          `SELECT location_code, COUNT(*) AS n FROM staged_rows WHERE state = 'quarantined'${scope.clause("location_code")} GROUP BY location_code`, scope.params);
        const control = await store.query<{ location_code: string; month: string; lines: number | null; qty: number | null; net_value: number | null; received_at: number; by_name: string | null }>(
          `SELECT location_code, month, lines, qty, net_value, received_at, by_name FROM ingest_control
            WHERE kind = 'sales'${scope.clause("location_code")} ORDER BY month DESC`, scope.params);
        const ours = control.length ? await store.query<{ location_code: string; month: string; lines: number; qty: number; value: number }>(
          `SELECT location_code, month, COUNT(*) AS lines, SUM(-qty) AS qty, SUM(COALESCE(value, 0)) AS value FROM movements
            WHERE kind IN ('sale','return') AND month IN (${[...new Set(control.map((c) => c.month))].map(() => "?").join(",")})${scope.clause("location_code")}
            GROUP BY location_code, month`, [...new Set(control.map((c) => c.month)), ...scope.params]) : [];
        const today = ctx.todayIso();
        const shops = locs.map((l) => {
          const lastSale = sales.find((s) => s.location_code === l.code)?.last?.slice(0, 10) ?? null;
          const months = control.filter((c) => c.location_code === l.code).slice(0, 13).map((c) => {
            const o = ours.find((x) => x.location_code === l.code && x.month === c.month);
            const diff = c.net_value === null ? null : Math.round((Number(o?.value ?? 0) - Number(c.net_value)) * 100) / 100;
            return {
              month: c.month, theirs: c.net_value === null ? null : Number(c.net_value), ours: o ? Math.round(Number(o.value) * 100) / 100 : 0,
              difference: diff, theirLines: c.lines === null ? null : Number(c.lines), ourLines: Number(o?.lines ?? 0),
              matches: diff !== null && Math.abs(diff) < 1 && (c.lines === null || Number(c.lines) === Number(o?.lines ?? 0)),
              receivedAt: Number(c.received_at), by: c.by_name,
            };
          });
          const daysBehind = lastSale ? u.daysBetween(lastSale, today) : null;
          return {
            code: l.code, name: l.name, company: l.company_code,
            lastSaleDate: lastSale, daysBehind,
            quiet: daysBehind !== null && daysBehind * 24 > hours + 24,
            lastStockDate: stock.find((s) => s.location_code === l.code)?.last?.slice(0, 10) ?? null,
            held: Number(held.find((h) => h.location_code === l.code)?.n ?? 0),
            months, unmatched: months.filter((m) => !m.matches).length,
          };
        });
        return {
          shops, staleHours: hours, asOf: today,
          heldElsewhere: Number(held.find((h) => h.location_code === null)?.n ?? 0),
          note: control.length === 0 ? "No ERP totals have been sent yet. The Wisdom reader sends them after each sales run, or type one in from a Wisdom report." : null,
        };
      },

      "GET ingest/cursors": async (req) => {
        u.needAny(req, ["ingest.push", "data.manage"]);
        await ensureWisdomConnector(store);
        const rows = await store.query<Record<string, unknown>>(
          "SELECT kind, watermark, last_batch_id, last_success_at, last_rows FROM connector_cursors WHERE connector = ?", [CONNECTOR]);
        return {
          rows: KINDS.map((k) => {
            const r = rows.find((x) => x.kind === k);
            return { kind: k, cursor: r?.watermark ?? null, lastBatchId: r?.last_batch_id ?? null,
              lastSuccessAt: r?.last_success_at ?? null, lastRows: r?.last_rows ?? null };
          }),
        };
      },

      /** The field contract, for the reader to check itself against. */
      "GET ingest/contract": async (req) => {
        u.needAny(req, ["ingest.push", "data.manage"]);
        return {
          limits: { rows: MAX_ROWS, bytes: MAX_BYTES },
          kinds: KINDS.map((k) => ({ kind: k, ...INGEST_CONTRACT[k] })),
        };
      },

      /* ------------------------------------------------- the Wisdom panel */

      "GET ingest/status": async (req) => {
        u.need(req, "data.manage");
        await ensureWisdomConnector(store);
        const scope = await u.locationScope(req);
        const hours = await staleHours();
        const now = Date.now();
        const c = await store.one<Record<string, unknown>>(
          "SELECT key, label, status, last_run_at, last_reason FROM connectors WHERE key = ?", [CONNECTOR]);
        const cursors = await store.query<Record<string, unknown>>(
          "SELECT kind, watermark, last_batch_id, last_success_at, last_rows FROM connector_cursors WHERE connector = ?", [CONNECTOR]);
        const runs = await store.query<Record<string, unknown>>(
          `SELECT id, kind, batch_id, started_at, finished_at, rows_in, rows_published, rows_unchanged, rows_quarantined,
                  duration_ms, outcome, reason
             FROM connector_runs WHERE connector = ? ORDER BY started_at DESC, id DESC LIMIT 25`, [CONNECTOR]);
        const lastRun = new Map<string, Record<string, unknown>>();
        for (const r of runs) if (!lastRun.has(String(r.kind))) lastRun.set(String(r.kind), r);

        const stale = (at: unknown) => at === null || at === undefined ? null : now - Number(at) > hours * 3_600_000;
        const locs = await store.query<{ code: string; name: string; company_code: string; kind: string; erp_code: string | null }>(
          `SELECT code, name, company_code, kind, erp_code FROM locations
            WHERE kind IN ('store','branch')${scope.clause("code")} ORDER BY company_code, kind DESC, code`, scope.params);
        const sync = await store.query<{ kind: string; location_code: string; last_at: number; last_rows: number | null; last_date: string | null }>(
          `SELECT kind, location_code, last_at, last_rows, last_date FROM ingest_store_sync
            WHERE connector = ?${scope.clause("location_code")}`, [CONNECTOR, ...scope.params]);

        const companies = await u.companyScope(req);
        const qWhere = companies === null ? "" : companies.length
          ? ` AND company_code IN (${companies.map(() => "?").join(",")})` : " AND 1 = 0";
        const held = await store.query<{ kind: string; reason: string | null; n: number }>(
          `SELECT kind, reason, COUNT(*) AS n FROM staged_rows
            WHERE connector = ? AND state = 'quarantined'${qWhere} GROUP BY kind, reason`, [CONNECTOR, ...(companies ?? [])]);
        /* Reasons name a code; grouped by what is wrong, a hundred unknown
           items read as one thing to fix rather than a hundred lines. */
        const gist = (r: string | null) => (r ?? "").replace(/"[^"]*"|\b[A-Z0-9][\w./-]*\d[\w./-]*\b/g, "…").slice(0, 120);
        const byReason = new Map<string, { reason: string; kind: string; n: number; example: string }>();
        for (const h of held) {
          const k = `${h.kind}|${gist(h.reason)}`;
          const cur = byReason.get(k) ?? { reason: gist(h.reason), kind: h.kind, n: 0, example: h.reason ?? "" };
          cur.n += Number(h.n);
          byReason.set(k, cur);
        }

        const allCompanies = await store.query<{ code: string; name: string }>(
          "SELECT code, name FROM companies WHERE kind <> 'group' ORDER BY sort_order, code");
        const mapped = await store.query<{ our_field: string; their_field: string | null }>(
          "SELECT our_field, their_field FROM connector_mappings WHERE connector = ? AND kind = 'company'", [CONNECTOR]);
        const keys = u.can(req, "settings.manage") ? await store.query<Record<string, unknown>>(
          `SELECT id, name, prefix, created_at, created_by_name, last_used_at, uses, revoked_at, expires_at
             FROM api_keys WHERE scopes = 'ingest' ORDER BY created_at DESC LIMIT 20`) : [];

        const host = req.headers["host"] ?? "localhost:3000";
        const proto = req.headers["x-forwarded-proto"]?.split(",")[0]
          ?? (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ? "http" : "https");

        return {
          connector: c ? { key: c.key, label: c.label, status: c.status, lastRunAt: c.last_run_at, lastReason: c.last_reason } : null,
          endpoint: `${proto}://${host}/api/data/ingest/batch`,
          staleHours: hours,
          limits: { rows: MAX_ROWS, bytes: MAX_BYTES },
          kinds: KINDS.map((k) => {
            const cur = cursors.find((x) => x.kind === k);
            const run = lastRun.get(k);
            return {
              kind: k, label: INGEST_CONTRACT[k].label,
              lastSuccessAt: cur?.last_success_at ?? null, lastRows: cur?.last_rows ?? null,
              cursor: cur?.watermark ?? null, stale: stale(cur?.last_success_at),
              lastRun: run ? {
                at: run.started_at, outcome: run.outcome, rowsIn: run.rows_in, published: run.rows_published,
                unchanged: run.rows_unchanged, quarantined: run.rows_quarantined, durationMs: run.duration_ms, reason: run.reason,
              } : null,
              held: held.filter((h) => h.kind === k).reduce((a, h) => a + Number(h.n), 0),
            };
          }),
          stores: locs.map((l) => {
            const mine = sync.filter((s) => s.location_code === l.code);
            const last = mine.reduce<number | null>((a, s) => (a === null || Number(s.last_at) > a ? Number(s.last_at) : a), null);
            return {
              code: l.code, name: l.name, company: l.company_code, kind: l.kind, erpCode: l.erp_code,
              lastSyncAt: last, stale: stale(last),
              byKind: Object.fromEntries(mine.map((s) => [s.kind, { at: s.last_at, rows: s.last_rows, lastDate: s.last_date }])),
            };
          }),
          companies: allCompanies.filter((co) => companies === null || companies.includes(co.code)).map((co) => ({
            code: co.code, name: co.name, wisdomId: mapped.find((m) => m.our_field === co.code)?.their_field ?? null,
          })),
          quarantine: {
            total: held.reduce((a, h) => a + Number(h.n), 0),
            byReason: [...byReason.values()].sort((a, b) => b.n - a.n).slice(0, 20),
          },
          runs: runs.map((r) => ({
            id: r.id, kind: r.kind, batchId: r.batch_id, startedAt: r.started_at, finishedAt: r.finished_at,
            rowsIn: r.rows_in, published: r.rows_published, unchanged: r.rows_unchanged, quarantined: r.rows_quarantined,
            durationMs: r.duration_ms, outcome: r.outcome, reason: r.reason,
          })),
          keys: keys.map((k) => ({
            id: k.id, name: k.name, prefix: k.prefix, createdAt: k.created_at, createdBy: k.created_by_name,
            lastUsedAt: k.last_used_at, uses: Number(k.uses ?? 0),
            state: k.revoked_at ? "revoked" : k.expires_at && Number(k.expires_at) < now ? "expired" : "live",
          })),
          canManageKeys: u.can(req, "settings.manage"),
        };
      },

      "GET ingest/quarantine": async (req, _res, q) => {
        u.need(req, "data.manage");
        const { limit, offset } = u.page(q);
        const kind = u.str(q.kind);
        if (kind && !isKind(kind)) bad(`kind must be one of ${KINDS.join(", ")}.`);
        const companies = await u.companyScope(req);
        /* Wisdom's held rows and a file's, together unless asked: both wait
           on the same fixes — a store code, a matched item. */
        const connector = u.str(q.connector);
        if (connector && connector !== CONNECTOR && connector !== "file") bad("connector is wisdom or file.");
        const where = ["state = 'quarantined'"];
        const params: Array<string | number> = [];
        if (connector) { where.push("connector = ?"); params.push(connector); }
        if (kind) { where.push("kind = ?"); params.push(kind); }
        if (companies !== null) {
          where.push(companies.length ? `company_code IN (${companies.map(() => "?").join(",")})` : "1 = 0");
          params.push(...companies);
        }
        const search = u.str(q.q);
        if (search) { where.push("(reason LIKE ? OR payload LIKE ?)"); params.push(`%${search.slice(0, 60)}%`, `%${search.slice(0, 60)}%`); }
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, connector, kind, run_id, row_no, reason, company_code, location_code, received_at, payload, import_id
             FROM staged_rows WHERE ${where.join(" AND ")} ORDER BY received_at DESC, id DESC LIMIT ? OFFSET ?`,
          [...params, limit, offset]);
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM staged_rows WHERE ${where.join(" AND ")}`, params);
        return {
          rows: rows.map((r) => {
            let payload: unknown = null;
            try { payload = JSON.parse(String(r.payload ?? "null")); } catch { payload = String(r.payload ?? ""); }
            return {
              id: r.id, connector: r.connector, importId: r.import_id, kind: r.kind, runId: r.run_id, row: r.row_no, reason: r.reason,
              company: r.company_code, location: r.location_code, receivedAt: r.received_at, payload,
            };
          }),
          total: Number(total?.n ?? 0),
        };
      },

      /** Put held rows through again, once whatever held them is fixed. */
      "POST ingest/retry": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { kind?: string; ids?: unknown; connector?: string };
        const kind = u.str(b.kind);
        if (kind && !isKind(kind)) bad(`kind must be one of ${KINDS.join(", ")}.`);
        const connector = u.str(b.connector);
        if (connector && connector !== CONNECTOR && connector !== "file") bad("connector is wisdom or file.");
        const ids = Array.isArray(b.ids) ? b.ids.map((x) => u.int(x)).filter((x): x is number => x !== null && x > 0) : null;
        if (ids && ids.length > 500) bad("Retry at most 500 rows at a time, or retry a whole kind.");
        const out = await retryQuarantine(store, {
          connector, kind: (kind as Kind | null) ?? null, ids, scope: await scopeOf(req), by: req.user.name, today: ctx.todayIso(),
        });
        ctx.markDirty();
        return {
          ok: true, ...out,
          message: out.retried === 0 ? "Nothing was waiting in quarantine."
            : `${u.count(out.published, "row")} went through; ${u.count(out.stillHeld, "row")} ${out.stillHeld === 1 ? "is" : "are"} still held.`
              + (out.superseded ? ` ${u.count(out.superseded, "row")} ${out.superseded === 1 ? "was" : "were"} not applied, because a newer version of the same record had arrived since.` : ""),
        };
      },

      /** Drop held rows a person has decided are not wanted. Kept, marked
       *  dismissed, until the staging clean-up — never silently deleted. */
      "POST ingest/dismiss": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { ids?: unknown };
        const ids = Array.isArray(b.ids) ? b.ids.map((x) => u.int(x)).filter((x): x is number => x !== null && x > 0) : [];
        if (ids.length === 0) bad("Choose the rows to dismiss.");
        if (ids.length > 500) bad("Dismiss at most 500 rows at a time.");
        const companies = await u.companyScope(req);
        const scoped = companies === null ? "" : companies.length
          ? ` AND company_code IN (${companies.map(() => "?").join(",")})` : " AND 1 = 0";
        const r = await store.run(
          `UPDATE staged_rows SET state = 'dismissed', received_at = ?
            WHERE state = 'quarantined' AND id IN (${ids.map(() => "?").join(",")})${scoped}`,
          [Date.now(), ...ids, ...(companies ?? [])]);
        return { ok: true, dismissed: r.changes, message: `${u.count(r.changes, "row")} dismissed.` };
      },

      /** Wisdom's code for one of our stores. The mapping that matters most:
       *  a sale from a store nobody has mapped waits in quarantine. */
      "PUT ingest/store-code": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { code?: string; erpCode?: string | null };
        const code = u.str(b.code);
        if (!code) bad("Choose the store.");
        const erp = u.str(b.erpCode);
        if (erp && (erp.length > 40 || !/^[\w.\-/ ]+$/.test(erp))) bad("An ERP code is up to 40 letters, digits and . - _ /.");
        const loc = await store.one<{ code: string; company_code: string }>("SELECT code, company_code FROM locations WHERE code = ?", [code]);
        if (!loc) bad("We could not find that store.", 404);
        if (!(await u.depotVisible(req, loc.code))) bad("That store is outside your access.", 403);
        if (erp) {
          /* Two of a company's stores under one Wisdom code would send each
             sale to whichever the lookup met first. */
          const clash = await store.one<{ code: string }>(
            "SELECT code FROM locations WHERE company_code = ? AND UPPER(erp_code) = ? AND code <> ?",
            [loc.company_code, erp.toUpperCase(), loc.code]);
          if (clash) bad(`${clash.code} already has the ERP code ${erp}. Clear it there first.`, 409);
        }
        await store.run("UPDATE locations SET erp_code = ? WHERE code = ?", [erp, loc.code]);
        return { ok: true, code: loc.code, erpCode: erp,
          message: erp ? `${loc.code} now takes Wisdom's store ${erp}. Retry the quarantine to bring in anything that was waiting for it.`
            : `${loc.code} no longer has an ERP code.` };
      },

      /** Wisdom's id for one of our companies, where it is not our code. */
      "PUT ingest/company-code": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { code?: string; wisdomId?: string | null };
        const code = u.str(b.code);
        if (!code) bad("Choose the company.");
        const co = await store.one<{ code: string }>("SELECT code FROM companies WHERE code = ? AND kind <> 'group'", [code]);
        if (!co) bad("We could not find that company.", 404);
        const companies = await u.companyScope(req);
        if (companies !== null && !companies.includes(co.code)) bad("That company is outside your access.", 403);
        const theirs = u.str(b.wisdomId);
        if (theirs && (theirs.length > 40 || !/^[\w.\-/ ]+$/.test(theirs))) bad("A Wisdom company id is up to 40 letters, digits and . - _ /.");
        await ensureWisdomConnector(store);
        if (theirs) {
          const clash = await store.one<{ our_field: string }>(
            "SELECT our_field FROM connector_mappings WHERE connector = ? AND kind = 'company' AND UPPER(their_field) = ? AND our_field <> ?",
            [CONNECTOR, theirs.toUpperCase(), co.code]);
          if (clash) bad(`${clash.our_field} already uses the Wisdom id ${theirs}.`, 409);
        }
        await store.tx(async (t) => {
          await t.run("DELETE FROM connector_mappings WHERE connector = ? AND kind = 'company' AND our_field = ?", [CONNECTOR, co.code]);
          if (theirs) {
            await t.run("INSERT INTO connector_mappings (connector, kind, our_field, their_field, confirmed) VALUES (?, 'company', ?, ?, 1)",
              [CONNECTOR, co.code, theirs]);
          }
        });
        return { ok: true, message: theirs ? `${co.code} takes Wisdom's company ${theirs}.` : `${co.code} is matched on its own code only.` };
      },

      "PUT ingest/settings": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { staleHours?: unknown };
        const h = u.int(b.staleHours);
        if (h === null || h < 1 || h > 24 * 14) bad("Choose between 1 hour and 14 days (336 hours).");
        await store.setSetting("ingest.staleHours", h, { id: req.user.id, name: req.user.name });
        return { ok: true, staleHours: h, message: `A kind or a store with nothing from Wisdom for ${u.count(h, "hour")} is marked out of date.` };
      },

      /* ---------------------------------------------------- the reader's key */

      "POST ingest/key": async (req) => {
        u.need(req, "settings.manage");
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { name?: string; days?: unknown };
        const name = u.str(b.name);
        if (!name || name.length > 80) bad("Name the key after the machine that will use it, up to 80 characters.");
        const days = u.int(b.days) ?? 0;
        if (days < 0 || days > 3650) bad("A key lasts up to ten years, or until it is revoked.");
        const live = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM api_keys WHERE scopes = 'ingest' AND revoked_at IS NULL");
        if (Number(live?.n ?? 0) >= 5) bad("There are already five live ingest keys. Revoke one first.");
        const token = `${KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
        await store.run(
          `INSERT INTO api_keys (user_id, name, prefix, token_hash, scopes, created_at, created_by_name, expires_at, uses)
           VALUES (?, ?, ?, ?, 'ingest', ?, ?, ?, 0)`,
          [req.user.id, name, token.slice(0, KEY_PREFIX.length + 6), createHash("sha256").update(token).digest("hex"),
            Date.now(), req.user.name, days > 0 ? Date.now() + days * 86_400_000 : null]);
        return {
          ok: true, token,
          message: "Copy this key into the reader's configuration now. It is not stored and cannot be shown again.",
          carries: "It may send Wisdom batches and nothing else — not even read a page. It writes only to the companies you can see.",
        };
      },

      "POST ingest/key/revoke": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { id?: unknown };
        const id = u.int(b.id);
        if (!id) bad("Choose a key first.");
        const row = await store.one<{ name: string }>("SELECT name FROM api_keys WHERE id = ? AND scopes = 'ingest'", [id]);
        if (!row) bad("We could not find that key.", 404);
        await store.run("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", [Date.now(), id]);
        return { ok: true, message: `"${row.name}" will not work again. The reader stops sending until it has a new key.` };
      },

      /* --------------------------------------------------- the freshness chip */

      /** When Wisdom last delivered, in this reader's scope: for the
       *  freshness strip on every home page. */
      "GET ingest/freshness": async (req) => {
        u.needAny(req, ["dashboard.view", "data.manage"]);
        const scope = await u.locationScope(req);
        const hours = await staleHours();
        const rows = await store.query<{ kind: string; location_code: string; last_at: number; last_rows: number | null }>(
          `SELECT kind, location_code, last_at, last_rows FROM ingest_store_sync WHERE connector = ?${scope.clause("location_code")}`,
          [CONNECTOR, ...scope.params]);
        const everRan = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM connector_runs WHERE connector = ? AND outcome IN ('published','partial','unchanged')", [CONNECTOR]);
        if (rows.length === 0) {
          return { connected: Number(everRan?.n ?? 0) > 0, lastSyncAt: null, rows: null, stale: null, staleHours: hours, staleStores: [] };
        }
        const last = Math.max(...rows.map((r) => Number(r.last_at)));
        const latest = rows.filter((r) => Number(r.last_at) === last);
        const perStore = new Map<string, number>();
        for (const r of rows) perStore.set(r.location_code, Math.max(perStore.get(r.location_code) ?? 0, Number(r.last_at)));
        const cutoff = Date.now() - hours * 3_600_000;
        return {
          connected: true,
          lastSyncAt: last,
          rows: latest.reduce((a, r) => a + Number(r.last_rows ?? 0), 0),
          stale: last < cutoff,
          staleHours: hours,
          /* The stores that have gone quiet, which is the thing to act on. */
          staleStores: [...perStore].filter(([, at]) => at < cutoff).map(([code]) => code).sort(),
        };
      },
    },
  };
};
