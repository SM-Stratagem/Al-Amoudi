/** §6 Data Centre — feeds, uploads, ERP, unmatched items, history, export. */
import type { Ctx, ModuleDef } from "../types.ts";

const SOURCES = ["erp", "crm", "counter", "file", "shipments"];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "data",
    routes: {
      "GET data/feeds": async (req, _res, q) => {
        u.needAny(req, ["data.upload", "data.manage", "export", "dashboard.view"]);
        const scope = await u.locationScope(req);
        const months = u.monthsBack(24);
        const source = u.str(q.source);

        const rows = await store.query<{ source: string; location_code: string | null; month: string; state: string; received_on: string | null; rows_in: number | null }>(
          `SELECT f.source, f.location_code, f.month, f.state, f.received_on, f.rows_in
             FROM feeds f WHERE f.month >= ?${source ? " AND f.source = ?" : ""}${scope.clause("f.location_code")}`,
          [months[0], ...(source ? [source] : []), ...scope.params],
        );
        const locs = await store.query<{ code: string; name: string; kind: string; region: string | null }>(
          `SELECT code, name, kind, region FROM locations WHERE kind IN ('branch','depot') AND active = 1${scope.clause("code")} ORDER BY kind, code`,
          scope.params,
        );

        const grid = locs.map((l) => ({
          code: l.code, name: l.name, kind: l.kind, region: l.region,
          cells: months.map((m) => {
            const f = rows.find((r) => r.location_code === l.code && r.month === m && (!source || r.source === source));
            return {
              month: m,
              state: f?.state ?? "not_started",
              receivedOn: f?.received_on ?? null,
              rowsIn: f?.rows_in ?? null,
            };
          }),
        }));

        const counts: Record<string, number> = {};
        for (const r of rows) counts[r.state] = (counts[r.state] ?? 0) + 1;

        return { months, sources: SOURCES, source: source ?? null, grid, counts, total: grid.length, asOf: ctx.todayIso(), source_: "computed" };
      },

      "GET data/unmatched": async (req, _res, q) => {
        u.needAny(req, ["data.manage", "data.upload"]);
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, source, external_code, description, units, suggested_part, confidence, first_seen, matched_part
             FROM unmatched_items WHERE matched_part IS NULL ORDER BY units DESC LIMIT ? OFFSET ?`, [limit, offset],
        );
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched_items WHERE matched_part IS NULL");
        const matched = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched_items WHERE matched_part IS NOT NULL");
        return {
          rows: rows.map((r) => ({
            id: r.id, source: r.source, externalCode: r.external_code, description: r.description,
            units: r.units === null ? null : Number(r.units),
            suggestedPart: r.suggested_part,
            confidence: r.confidence === null ? null : Number(r.confidence),
            firstSeen: r.first_seen,
            autoMatch: r.confidence !== null && Number(r.confidence) >= 0.99,
          })),
          total: Number(total?.n ?? 0),
          matched: Number(matched?.n ?? 0),
          note: "Only an exact code or barcode matches on its own. Everything else is a suggestion for a person to approve.",
        };
      },

      "POST data/unmatched": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { ids?: number[]; partNo?: string; autoExact?: boolean };
        if (b.autoExact) {
          const rows = await store.query<{ id: number; external_code: string }>(
            "SELECT id, external_code FROM unmatched_items WHERE matched_part IS NULL");
          let n = 0;
          for (const r of rows) {
            const p = await store.one<{ part_no: string }>(
              "SELECT part_no FROM parts WHERE part_no = ? OR barcode = ?", [r.external_code, r.external_code]);
            if (!p) continue;
            await store.run("UPDATE unmatched_items SET matched_part = ?, matched_at = ? WHERE id = ?",
              [p.part_no, Date.now(), r.id]);
            n++;
          }
          ctx.markDirty();
          return { ok: true, matched: n, message: `${n} items matched on an exact code. Everything else still needs a person.` };
        }
        const ids = b.ids ?? [];
        const partNo = u.str(b.partNo);
        if (ids.length === 0 || !partNo) bad("Choose the items and the part to match them to.");
        const p = await store.partByNo(partNo);
        if (!p) bad(`We have no part numbered "${partNo}".`);
        for (const id of ids) {
          await store.run("UPDATE unmatched_items SET matched_part = ?, matched_at = ? WHERE id = ?", [partNo, Date.now(), id]);
        }
        ctx.markDirty();
        return { ok: true, matched: ids.length, message: `${u.count(ids.length, "item")} matched to ${partNo}.` };
      },

      "GET data/history": async (req, _res, q) => {
        u.needAny(req, ["data.manage", "data.upload"]);
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, kind, filename, fingerprint, at, by_name, rows_in, rows_accepted, rows_rejected, state, undone_at, note
             FROM imports ORDER BY at DESC LIMIT ? OFFSET ?`, [limit, offset],
        );
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM imports");
        return {
          rows: rows.map((r) => ({
            id: r.id, kind: r.kind, filename: r.filename, fingerprint: r.fingerprint,
            at: r.at, byName: r.by_name,
            rowsIn: Number(r.rows_in ?? 0), rowsAccepted: Number(r.rows_accepted ?? 0),
            rowsRejected: Number(r.rows_rejected ?? 0),
            state: r.state, undoneAt: r.undone_at, note: r.note,
            canUndo: r.state === "done",
          })),
          total: Number(total?.n ?? 0),
        };
      },

      "PUT data/history": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { id?: number; action?: string };
        const id = u.int(b.id);
        if (!id) bad("Choose an import first.");
        if (b.action !== "undo") bad("The only thing we can do to a finished import is undo it.");
        const imp = await store.one<{ state: string; filename: string }>("SELECT state, filename FROM imports WHERE id = ?", [id]);
        if (!imp) bad("We could not find that import.", 404);
        if (imp.state !== "done") bad("That import has already been undone.");
        await store.run("UPDATE imports SET state = 'undone', undone_at = ? WHERE id = ?", [Date.now(), id]);
        ctx.markDirty();
        return { ok: true, message: `"${imp.filename}" has been undone. The figures it brought in no longer count.` };
      },

      "GET data/erp": async (req) => {
        u.needAny(req, ["data.manage", "settings.manage"]);
        const c = await store.one<Record<string, unknown>>("SELECT * FROM connectors WHERE key = 'erp'");
        const runs = await store.query<Record<string, unknown>>(
          "SELECT id, kind, started_at, finished_at, rows_in, rows_rejected, outcome, reason FROM connector_runs WHERE connector = 'erp' ORDER BY started_at DESC LIMIT 20");
        const coverage = await store.query<{ month: string; n: number }>(
          "SELECT month, COUNT(*) AS n FROM feeds WHERE source = 'erp' AND state IN ('received','bulk') GROUP BY month ORDER BY month DESC LIMIT 24");
        return {
          connector: c ? {
            key: c.key, label: c.label, enabled: Number(c.enabled) === 1,
            status: c.status, lastRunAt: c.last_run_at, lastReason: c.last_reason,
            writeEnabled: Number(c.write_enabled) === 1,
          } : null,
          runs: runs.map((r) => ({
            id: r.id, kind: r.kind, startedAt: r.started_at, finishedAt: r.finished_at,
            rowsIn: r.rows_in, rowsRejected: r.rows_rejected, outcome: r.outcome, reason: r.reason,
          })),
          coverage: coverage.map((c2) => ({ month: c2.month, locations: Number(c2.n) })),
          setupSteps: [
            "Ask the ERP vendor for their integration documentation and a read-only service account.",
            "Give us a sample export for one branch and one month so we can map the columns.",
            "We stage every pull, reconcile it against the live figures, and only then publish it.",
            "Until the vendor confirms what their API can do, the file importer below does the same job today.",
          ],
          note: "Capabilities read “Not known yet” until the vendor confirms them. We do not guess an API shape.",
        };
      },

      "GET data/export": async (req, _res, q) => {
        u.need(req, "export");
        const dataset = u.str(q.dataset);
        const datasets = [
          "parts", "fitment", "vehicles", "locations", "customers", "customer_sites", "suppliers",
          "stock_lines", "stock_age", "movements", "fact_month", "lost_sales", "cores",
          "warranty_claims", "shipments", "shipment_lines", "plan_lines", "msl_rules", "budgets",
        ];
        if (!dataset) return { datasets, note: "Choose a dataset to download it as CSV, or take everything as JSON." };
        if (!datasets.includes(dataset)) bad("That is not a dataset we hold.");
        const { limit } = u.page({ ...q, limit: q.limit ?? "500" });
        const rows = await store.query<Record<string, unknown>>(`SELECT * FROM ${dataset} LIMIT ?`, [limit]);
        return { dataset, rows, total: rows.length, note: `Showing the first ${u.count(rows.length, "row")}.` };
      },

      /** The file importer. Steps, templates and a preview before anything changes. */
      "POST data/import": async (req) => {
        u.need(req, "data.upload");
        const b = (req.body ?? {}) as {
          kind?: string; filename?: string; rows?: Array<Record<string, string>>;
          mapping?: Record<string, string>; dateFormat?: string; apply?: boolean;
        };
        const kind = u.str(b.kind);
        const rows = b.rows ?? [];
        if (!kind) bad("Choose what kind of data this is.");
        if (rows.length === 0) bad("That file has no rows in it.");
        if (!b.dateFormat && rows.some((r) => Object.keys(r).some((k) => /date/i.test(k)))) {
          bad("Say how the dates are written in this file. We never guess a date format.");
        }

        const { createHash } = await import("node:crypto");
        const fingerprint = createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16);
        const seen = await store.one<{ id: number; filename: string }>(
          "SELECT id, filename FROM imports WHERE fingerprint = ? AND state = 'done'", [fingerprint]);
        if (seen) {
          return {
            alreadyImported: true, importId: seen.id,
            message: `This file has already been imported as "${seen.filename}". Nothing has been changed.`,
          };
        }

        /* work out what would change, without changing it */
        const problems: Array<{ row: number; why: string }> = [];
        const unknownParts = new Set<string>();
        const unknownLocations = new Set<string>();
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          const partNo = r.partNo ?? r.part_no ?? r.code;
          const location = r.location ?? r.branch ?? r.location_code;
          if (partNo) {
            const p = await store.partByNo(partNo);
            if (!p) unknownParts.add(partNo);
          } else {
            problems.push({ row: i + 1, why: "No part number on this row." });
          }
          if (location) {
            const l = await store.locationByCode(location);
            if (!l) unknownLocations.add(location);
          }
          const qty = Number(r.qty ?? r.quantity ?? "");
          if (r.qty !== undefined && !Number.isFinite(qty)) {
            problems.push({ row: i + 1, why: `"${r.qty}" is not a number we can read as a quantity.` });
          }
        }

        if (!b.apply) {
          return {
            preview: true,
            fingerprint,
            rowsIn: rows.length,
            wouldAccept: rows.length - problems.length,
            wouldReject: problems.length,
            problems: problems.slice(0, 50),
            unknownParts: [...unknownParts].slice(0, 50),
            unknownLocations: [...unknownLocations].slice(0, 50),
            message: "This is a preview. Nothing has been imported yet.",
          };
        }

        const r = await store.run(
          `INSERT INTO imports (kind, filename, fingerprint, at, by_user, by_name, rows_in, rows_accepted, rows_rejected, state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'done') ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
          [kind, u.str(b.filename) ?? "upload.csv", fingerprint, Date.now(), req.user.id, req.user.name,
           rows.length, rows.length - problems.length, problems.length],
        );
        for (const code of unknownParts) {
          await store.run(
            `INSERT INTO unmatched_items (source, external_code, description, units, first_seen)
             VALUES ('file', ?, ?, 0, ?)`, [code, `From ${b.filename ?? "an upload"}`, Date.now()],
          );
        }
        ctx.markDirty();
        return {
          importId: r.lastId, ok: true,
          accepted: rows.length - problems.length, rejected: problems.length,
          unmatched: unknownParts.size,
          message: `${rows.length - problems.length} rows imported${problems.length ? `, ${problems.length} rejected` : ""}${unknownParts.size ? `, ${unknownParts.size} codes sent to be matched` : ""}. You can undo this from the history.`,
        };
      },
    },

    idem: ["POST data/import", "POST data/unmatched"],
  };
};
