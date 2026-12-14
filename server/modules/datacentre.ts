/** §6 Data Centre — feeds, uploads, ERP, unmatched items, history, export. */
import type { Ctx, ModuleDef } from "../types.ts";
import { bareCode, indexByBareCode, matchPartCode } from "../../lib/domain/partcode.ts";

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
          `SELECT code, name, kind, region FROM locations WHERE kind IN ('branch','store') AND active = 1${scope.clause("code")} ORDER BY kind, code`,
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
             FROM unmatched_items WHERE matched_part IS NULL
            ORDER BY CASE WHEN units IS NULL THEN 1 ELSE 0 END, units DESC, id
            LIMIT ? OFFSET ?`, [limit, offset],
        );
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched_items WHERE matched_part IS NULL");
        const matched = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM unmatched_items WHERE matched_part IS NOT NULL");
        /* The units sitting out of the figures, across the whole list — not
           just the page being read. Some feeds send a code without a
           quantity, so count those separately rather than add them in as
           noughts and make the number look smaller than it is. */
        const units = await store.one<{ total: number | null; unknown: number | null }>(
          `SELECT SUM(units) AS total, SUM(CASE WHEN units IS NULL THEN 1 ELSE 0 END) AS unknown
             FROM unmatched_items WHERE matched_part IS NULL`);
        const stillToMatch = Number(total?.n ?? 0);
        return {
          rows: rows.map((r) => ({
            id: r.id, source: r.source, externalCode: r.external_code, description: r.description,
            units: r.units === null ? null : Number(r.units),
            suggestedPart: r.suggested_part,
            confidence: r.confidence === null ? null : Number(r.confidence),
            firstSeen: r.first_seen,
            autoMatch: r.confidence !== null && Number(r.confidence) >= 0.99,
          })),
          total: stillToMatch,
          matched: Number(matched?.n ?? 0),
          unitsTotal: stillToMatch === 0 ? 0
            : units?.total === null || units?.total === undefined ? null : Number(units.total),
          unitsUnknown: Number(units?.unknown ?? 0),
          unitsReason: stillToMatch > 0 && (units?.total === null || units?.total === undefined)
            ? "Not one of these codes arrived with a quantity on it, so there is nothing to add up."
            : null,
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

        /* The queue this import filled has to come off with it. It used to
           stay: the person was told the figures no longer counted, uploaded
           the right file, and the same codes queued again — so "units not
           counted" roughly doubled while reading like one honest total.
           A row somebody has already matched to a part by hand is their
           work, not this import's, so it stays and the message says so. */
        const queued = await store.one<{ n: number; units: number | null; no_qty: number }>(
          `SELECT COUNT(*) AS n, SUM(units) AS units,
                  SUM(CASE WHEN units IS NULL THEN 1 ELSE 0 END) AS no_qty
             FROM unmatched_items
            WHERE import_id = ? AND matched_part IS NULL`, [id]);
        const kept = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM unmatched_items
            WHERE import_id = ? AND matched_part IS NOT NULL`, [id]);
        const removed = Number(queued?.n ?? 0);
        const keptByHand = Number(kept?.n ?? 0);
        const units = queued?.units === null || queued?.units === undefined ? null : Number(queued.units);
        /* Some files send a code with no quantity on it. The sum is only
           what the rest of them carried, so the message says how many are
           missing from it rather than let them pass as noughts — the same
           care GET data/unmatched takes over the figure on the tab. */
        const noQty = Number(queued?.no_qty ?? 0);

        await store.run(
          "DELETE FROM unmatched_items WHERE import_id = ? AND matched_part IS NULL", [id]);
        await store.run("UPDATE imports SET state = 'undone', undone_at = ? WHERE id = ?", [Date.now(), id]);
        ctx.markDirty();
        return {
          ok: true,
          unmatchedRemoved: removed,
          unmatchedUnitsRemoved: units,
          unmatchedKept: keptByHand,
          message: `"${imp.filename}" is marked undone. `
            /* Not "it had nothing waiting to be matched": an import made
               before the queue recorded which import filled it has no rows
               against its name, and may well have queued plenty. Say what we
               can see rather than what we would like to be true. */
            + (removed === 0
              ? "Nothing on the unmatched list is recorded against it, so the list is unchanged."
              : `${u.count(removed, "code")} it put on the unmatched list `
                + `${removed === 1 ? "has" : "have"} been taken off`
                + (units === null ? "" : `, with the ${u.count(units, "unit")} behind ${removed === 1 ? "it" : "them"}`)
                + ", so uploading the file again will not count them twice."
                + (units !== null && noQty > 0
                  ? ` ${noQty} of those codes never said how many, so they are not in that figure.`
                  : ""))
            + (keptByHand === 0 ? ""
              : ` ${u.count(keptByHand, "code")} from it ${keptByHand === 1 ? "was" : "were"} already matched to a part by hand; that work has been kept.`),
        };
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
          "shipments", "shipment_lines", "plan_lines", "msl_rules", "budgets",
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
        const unknownRows = new Map<string, number[]>();
        /* How many units the file puts behind each code we cannot place.
           null until a row carries a quantity we can read: a file that
           never says how many is a file we cannot answer that from, and
           the queue has to say so rather than show a nought. */
        const unknownUnits = new Map<string, number | null>();
        const unknownLocations = new Set<string>();
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          const partNo = r.partNo ?? r.part_no ?? r.code;
          const location = r.location ?? r.branch ?? r.location_code;
          if (partNo) {
            const p = await store.partByNo(partNo);
            if (!p) {
              unknownParts.add(partNo);
              const at = unknownRows.get(partNo);
              if (at) at.push(i + 1); else unknownRows.set(partNo, [i + 1]);
              if (!unknownUnits.has(partNo)) unknownUnits.set(partNo, null);
            }
          } else {
            problems.push({ row: i + 1, why: "No part number on this row." });
          }
          if (location) {
            const l = await store.locationByCode(location);
            if (!l) unknownLocations.add(location);
          }
          const qtyWritten = r.qty ?? r.quantity ?? "";
          const qty = Number(qtyWritten);
          if (r.qty !== undefined && !Number.isFinite(qty)) {
            problems.push({ row: i + 1, why: `"${r.qty}" is not a number we can read as a quantity.` });
          }
          /* A blank is not a nought: only a quantity actually written on the
             row counts towards what this code has riding on it. */
          if (partNo && qtyWritten !== "" && Number.isFinite(qty) && unknownUnits.has(partNo)) {
            unknownUnits.set(partNo, (unknownUnits.get(partNo) ?? 0) + qty);
          }
        }

        /* A code we do not hold may be nothing but a new spelling of one we
           do. 41-110, 41-110., 41-110* and 41-110... stood as four parts on
           four shelves until they were folded into one; 55 codes read empty
           while another spelling held the stock. Put the row on the code we
           already have rather than let the import open a second shelf for it
           — and name both codes, so the person uploading decides it rather
           than finds out later. */
        const spellings: Array<{ given: string; existing: string; rows: number[]; confidence: number; why: string }> = [];
        if (unknownParts.size > 0) {
          /* ponytail: the whole catalogue into a Map once per import. A few
             thousand codes; read it in pages if the catalogue outgrows that. */
          const catalogue = await store.query<{ part_no: string; status: string | null; superseded_by: string | null }>(
            "SELECT part_no, status, superseded_by FROM parts");
          const index = indexByBareCode(catalogue.map((p) => ({
            partNo: p.part_no, status: p.status, supersededBy: p.superseded_by,
          })));
          for (const given of [...unknownParts]) {
            const hit = matchPartCode(given, index);
            if (!hit) continue;
            unknownParts.delete(given);
            spellings.push({
              given, existing: hit.partNo, rows: unknownRows.get(given) ?? [],
              /* Deliberately under the 0.99 that marks an item as safe to
                 match on its own: punctuation is strong evidence, not an
                 exact code, so a person still says yes to it. */
              confidence: 0.95,
              /* Say only what is true of THIS match. Where the catalogue's
                 own spelling has been superseded, the code we end up at is a
                 different part number, and "both read the same" would be a
                 plain lie to the person approving it. */
              why: bareCode(hit.partNo) === hit.bare
                ? `"${given}" is "${hit.partNo}" written differently — both read ${hit.bare} once the punctuation comes off.`
                : `"${given}" reads ${hit.bare} once the punctuation comes off, which is a code we hold. `
                  + `That code has been superseded and "${hit.partNo}" replaces it, so the row belongs there.`,
            });
          }
          spellings.sort((a, b) => a.given.localeCompare(b.given));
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
            spellings: spellings.slice(0, 50),
            /* The lists above stop at 50 to keep the reply small. The totals
               are what the file actually holds, so the page can count
               honestly instead of counting the shortened list. */
            unknownPartsTotal: unknownParts.size,
            spellingsTotal: spellings.length,
            spellingsNote: spellings.length === 0 ? null
              : `${u.count(spellings.length, "code")} in this file ${spellings.length === 1 ? "is" : "are"} a part we already hold, written with different punctuation. `
                + "Each one goes on the Unmatched items list pointing at the code we hold, for you to approve. "
                + "Nothing is rewritten until you do.",
            message: "This is a preview. Nothing has been imported yet.",
          };
        }

        const r = await store.run(
          `INSERT INTO imports (kind, filename, fingerprint, at, by_user, by_name, rows_in, rows_accepted, rows_rejected, state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'done') ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
          [kind, u.str(b.filename) ?? "upload.csv", fingerprint, Date.now(), req.user.id, req.user.name,
           rows.length, rows.length - problems.length, problems.length],
        );
        /* The import that queued the row, so undoing it can take the row
           off again. One row per code per import: the same code twice in
           one file says the same thing twice, and a second row on the list
           would count its units twice. */
        const importId = r.lastId;
        const queue = (code: string, description: string, suggestedPart: string | null, confidence: number | null) =>
          store.run(
            `INSERT INTO unmatched_items (source, external_code, description, units, suggested_part, confidence, first_seen, import_id)
                  VALUES ('file', ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (import_id, external_code) DO UPDATE SET
                  description = excluded.description,
                  units = excluded.units,
                  suggested_part = excluded.suggested_part,
                  confidence = excluded.confidence`,
            [code, description, unknownUnits.get(code) ?? null, suggestedPart, confidence, Date.now(), importId],
          );

        for (const code of unknownParts) {
          await queue(code, `From ${b.filename ?? "an upload"}`, null, null);
        }
        for (const m of spellings) {
          await queue(m.given, `From ${b.filename ?? "an upload"} — ${m.why}`, m.existing, m.confidence);
        }
        ctx.markDirty();
        const named = spellings.slice(0, 3).map((m) => `"${m.given}" to "${m.existing}"`).join(", ");
        return {
          importId: r.lastId, ok: true,
          accepted: rows.length - problems.length, rejected: problems.length,
          unmatched: unknownParts.size,
          spellings,
          spellingsNote: spellings.length === 0 ? null
            : `${named}${spellings.length > 3 ? ` and ${u.count(spellings.length - 3, "other")}` : ""}. `
              + "They are on the Unmatched items list for you to approve. We have not changed anybody's code.",
          message: `${rows.length - problems.length} rows imported${problems.length ? `, ${problems.length} rejected` : ""}`
            + `${spellings.length ? `, ${u.count(spellings.length, "code")} matched to a part we already hold under another spelling` : ""}`
            + `${unknownParts.size ? `, ${u.count(unknownParts.size, "code")} sent to be matched` : ""}`
            + ". You can undo this from the history.",
        };
      },
    },

    idem: ["POST data/import", "POST data/unmatched"],
  };
};
