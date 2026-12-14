/** §6 SKU lists — many parts at once.
 *
 *  Every other part screen answers for one part. The counter does not work
 *  that way: a fleet customer sends a column of forty numbers, a supplier
 *  reprices a range, a van comes back with a dozen lines to check. This
 *  module takes a set of part numbers — pasted, picked or saved as a named
 *  list — and answers for all of them at once, across every shop.
 *
 *  A list holds part numbers and NOTHING else. Every figure against it is
 *  read live, because a saved figure is a figure that goes stale without
 *  telling anybody.
 *
 *  Pasting is the thing people actually do, so `skus/resolve` is written to
 *  be forgiving: it takes a comma, a tab, a newline or a spreadsheet column,
 *  matches on part number, barcode, OEM reference or a superseded number,
 *  and it tells you plainly what it could not find rather than dropping it. */
import type { Ctx, ModuleDef, Req } from "../types.ts";

const MAX_PARTS = 400;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

  /** Split whatever was pasted into candidate codes. */
  const tokenise = (text: string): string[] => {
    const out: string[] = [];
    for (const raw of text.split(/[\s,;|]+/)) {
      const t = raw.trim().replace(/^["']|["']$/g, "");
      if (t) out.push(t);
    }
    return [...new Set(out)].slice(0, MAX_PARTS * 2);
  };

  /** Match codes to real parts, however they were written. */
  async function resolve(codes: string[]) {
    if (codes.length === 0) return { matched: [] as Array<{ given: string; partNo: string; name: string; how: string }>, unmatched: [] as string[] };
    const lower = codes.map((c) => c.toLowerCase());
    const marks = lower.map(() => "?").join(",");

    const direct = await store.query<{ part_no: string; name: string; barcode: string | null; superseded_by: string | null; status: string }>(
      `SELECT part_no, name, barcode, superseded_by, status FROM parts
        WHERE LOWER(part_no) IN (${marks}) OR LOWER(COALESCE(barcode,'')) IN (${marks})`,
      [...lower, ...lower]);

    const byPart = new Map(direct.map((p) => [p.part_no.toLowerCase(), p]));
    const byBarcode = new Map(direct.filter((p) => p.barcode).map((p) => [String(p.barcode).toLowerCase(), p]));

    const matched: Array<{ given: string; partNo: string; name: string; how: string }> = [];
    const left: string[] = [];
    for (const given of codes) {
      const k = given.toLowerCase();
      const hit = byPart.get(k) ?? byBarcode.get(k);
      if (hit) {
        matched.push({ given, partNo: hit.part_no, name: hit.name, how: byPart.has(k) ? "part number" : "barcode" });
      } else left.push(given);
    }

    /* Only now, and only for what is left, go looking in the OEM references.
       It is a LIKE scan, so it is the last thing tried rather than the first. */
    if (left.length > 0) {
      const oem = await store.query<{ part_no: string; name: string; oem_refs: string | null }>(
        "SELECT part_no, name, oem_refs FROM parts WHERE oem_refs IS NOT NULL AND oem_refs <> ''");
      for (const given of [...left]) {
        const k = given.toLowerCase();
        const hit = oem.find((p) => String(p.oem_refs).toLowerCase().split(",").some((r) => r.trim() === k));
        if (hit) {
          matched.push({ given, partNo: hit.part_no, name: hit.name, how: "OEM reference" });
          left.splice(left.indexOf(given), 1);
        }
      }
    }
    return { matched, unmatched: left };
  }

  /** The part numbers behind a request: a saved list, or whatever was passed. */
  async function partsFor(req: Req, q: Record<string, string>): Promise<{ parts: string[]; list: { code: string; name: string } | null }> {
    const listCode = u.str(q.list);
    if (listCode) {
      const list = await store.one<{ code: string; name: string; owner_user: number | null; shared: number }>(
        "SELECT code, name, owner_user, shared FROM sku_lists WHERE code = ?", [listCode]);
      if (!list) bad("We could not find that list.", 404);
      if (Number(list.shared) !== 1 && list.owner_user !== null && Number(list.owner_user) !== req.user.id) {
        bad("That list belongs to somebody else and has not been shared.", 403);
      }
      const items = await store.query<{ part_no: string }>(
        "SELECT part_no FROM sku_list_items WHERE list_code = ? ORDER BY added_at", [listCode]);
      return { parts: items.map((i) => i.part_no), list: { code: list.code, name: list.name } };
    }
    const given = u.str(q.parts);
    if (!given) return { parts: [], list: null };
    return { parts: tokenise(given).slice(0, MAX_PARTS), list: null };
  }

  return {
    action: "skus",
    routes: {
      /** Paste anything; get back what we recognised and what we did not. */
      "POST skus/resolve": async (req) => {
        u.need(req, "stock.view");
        const b = (req.body ?? {}) as { text?: string };
        const text = u.str(b.text);
        if (!text) bad("Paste some part numbers first.");
        const codes = tokenise(text);
        if (codes.length === 0) bad("We could not find a part number in that.");
        const r = await resolve(codes.slice(0, MAX_PARTS));
        return {
          ...r,
          given: codes.length,
          truncated: codes.length > MAX_PARTS ? `Only the first ${MAX_PARTS} were read.` : null,
        };
      },

      /** Every figure that matters, for every part in the set, in one read. */
      "GET skus/track": async (req, _res, q) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const canCost = u.can(req, "cost.view");
        const { parts, list } = await partsFor(req, q);
        if (parts.length === 0) {
          return { parts: [], list, locations: [], rows: [], totals: null, available: false,
                   reason: "No part numbers were given. Paste a column of them, or open a saved list." };
        }
        const marks = parts.map(() => "?").join(",");
        const months = u.monthsBack(4);
        const since = months[0];
        const today = ctx.todayIso();

        const master = await store.query<{
          part_no: string; name: string; part_group: string; brand: string | null;
          supplier_code: string | null; supplier_name: string | null;
          list_price: number | null; trade_price: number | null; cost: number | null;
          status: string; superseded_by: string | null; movement_class: string | null;
        }>(`SELECT p.part_no, p.name, p.part_group, p.brand, p.supplier_code, s.name AS supplier_name,
                   p.list_price, p.trade_price, p.cost, p.status, p.superseded_by, p.movement_class
              FROM parts p LEFT JOIN suppliers s ON s.code = p.supplier_code
             WHERE p.part_no IN (${marks})`, parts);

        const stock = await store.query<{ part_no: string; location_code: string; on_hand: number | null; min_shelf: number | null; carries: number }>(
          `SELECT sl.part_no, sl.location_code, sl.on_hand, sl.min_shelf, sl.carries
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE sl.part_no IN (${marks}) AND l.active = 1 AND l.kind IN ('store','branch')
                  ${scope.clause("sl.location_code")}`, [...parts, ...scope.params]);

        const sales = await store.query<{ part_no: string; units: number | null; value: number | null; lines: number | null }>(
          `SELECT f.part_no, SUM(f.units) AS units, SUM(f.value) AS value, SUM(f.hits) AS lines
             FROM fact_month f
            WHERE f.part_no IN (${marks}) AND f.month >= ?${scope.clause("f.location_code")}
            GROUP BY f.part_no`, [...parts, since, ...scope.params]);

        const lost = await store.query<{ part_no: string; requests: number; units: number | null }>(
          `SELECT ls.part_no, COUNT(*) AS requests, SUM(ls.qty) AS units
             FROM lost_sales ls
            WHERE ls.part_no IN (${marks}) AND ls.month >= ?${scope.clause("ls.location_code")}
            GROUP BY ls.part_no`, [...parts, since, ...scope.params]);

        const onOrder = await store.query<{ part_no: string; qty: number | null }>(
          `SELECT sl.part_no, SUM(sl.qty - sl.received_qty) AS qty
             FROM shipment_lines sl JOIN shipments s ON s.ref = sl.shipment_ref
            WHERE sl.part_no IN (${marks}) AND s.stage <> 'received'
            GROUP BY sl.part_no`, parts);

        const suggested = await store.query<{ part_no: string; qty: number | null; urgency: string | null }>(
          `SELECT pl.part_no, SUM(pl.suggested_qty) AS qty, MIN(pl.urgency) AS urgency
             FROM plan_lines pl
            WHERE pl.part_no IN (${marks}) AND pl.suggested_qty > 0${scope.clause("pl.location_code")}
            GROUP BY pl.part_no`, [...parts, ...scope.params]);

        const lastMove = await store.query<{ part_no: string; d: string | null }>(
          `SELECT part_no, MAX(date) AS d FROM movements
            WHERE part_no IN (${marks}) AND kind IN ('sale','issue')${scope.clause("location_code")}
            GROUP BY part_no`, [...parts, ...scope.params]);

        const locs = await store.query<{ code: string; name: string; kind: string; company_code: string }>(
          `SELECT code, name, kind, company_code FROM locations
            WHERE active = 1 AND kind IN ('store','branch')${scope.clause("code")}
            ORDER BY kind DESC, code`, scope.params);

        const monthsOfCover = 3;
        const rows = parts.map((partNo) => {
          const m = master.find((x) => x.part_no === partNo);
          const mine = stock.filter((s) => s.part_no === partNo);
          const sa = sales.find((s) => s.part_no === partNo);
          const lo = lost.find((s) => s.part_no === partNo);
          const oo = onOrder.find((s) => s.part_no === partNo);
          const su = suggested.find((s) => s.part_no === partNo);
          const lm = lastMove.find((s) => s.part_no === partNo);

          const onHand = mine.reduce((a, s) => a + Number(s.on_hand ?? 0), 0);
          const units = Number(sa?.units ?? 0);
          const perMonth = units / monthsOfCover;
          const cost = m?.cost === null || m?.cost === undefined ? null : Number(m.cost);

          return {
            partNo,
            known: !!m,
            name: m?.name ?? null,
            group: m?.part_group ?? null,
            brand: m?.brand ?? null,
            supplier: m?.supplier_name ?? m?.supplier_code ?? null,
            status: m?.status ?? null,
            supersededBy: m?.superseded_by ?? null,
            movementClass: m?.movement_class ?? null,
            listPrice: n(m?.list_price),
            tradePrice: n(m?.trade_price),
            cost: canCost ? cost : null,
            onHand: mine.length === 0 ? null : onHand,
            byLocation: locs.map((l) => {
              const row = mine.find((s) => s.location_code === l.code);
              return {
                code: l.code, name: l.name, kind: l.kind,
                onHand: row ? Number(row.on_hand ?? 0) : null,
                minShelf: row?.min_shelf === null || row?.min_shelf === undefined ? null : Number(row.min_shelf),
                carries: row ? Number(row.carries) === 1 : false,
                belowMin: row && row.min_shelf !== null && row.on_hand !== null
                  ? Number(row.on_hand) < Number(row.min_shelf) : false,
              };
            }),
            shopsHolding: mine.filter((s) => Number(s.on_hand ?? 0) > 0).length,
            shopsCarrying: mine.filter((s) => Number(s.carries) === 1).length,
            soldUnits: sa ? units : null,
            soldValue: n(sa?.value),
            soldLines: n(sa?.lines),
            /* weeks of cover at the last three months' rate */
            coverWeeks: perMonth > 0 ? Math.round((onHand / perMonth) * 4.33 * 10) / 10 : null,
            coverReason: perMonth > 0 ? null : "Nothing sold in the last three months, so cover cannot be worked out.",
            stockValue: canCost && cost !== null ? Math.round(onHand * cost) : null,
            lostRequests: lo ? Number(lo.requests) : 0,
            lostUnits: n(lo?.units),
            onOrder: n(oo?.qty),
            suggestedQty: n(su?.qty),
            urgency: su?.urgency ?? null,
            lastSoldOn: lm?.d ?? null,
            daysSinceSold: lm?.d ? u.daysBetween(lm.d, today) : null,
            link: u.link("part", partNo, m?.name ?? partNo),
          };
        });

        const known = rows.filter((r) => r.known);
        return u.redact(req, {
          list,
          parts,
          locations: locs.map((l) => ({ code: l.code, name: l.name, kind: l.kind, companyCode: l.company_code })),
          rows,
          unknown: rows.filter((r) => !r.known).map((r) => r.partNo),
          totals: {
            parts: rows.length,
            known: known.length,
            onHand: known.reduce((a, r) => a + (r.onHand ?? 0), 0),
            stockValue: canCost ? known.reduce((a, r) => a + (r.stockValue ?? 0), 0) : null,
            soldUnits: known.reduce((a, r) => a + (r.soldUnits ?? 0), 0),
            soldValue: known.reduce((a, r) => a + (r.soldValue ?? 0), 0),
            lostRequests: known.reduce((a, r) => a + r.lostRequests, 0),
            outEverywhere: known.filter((r) => r.onHand !== null && r.onHand <= 0).length,
            suggested: known.filter((r) => (r.suggestedQty ?? 0) > 0).length,
          },
          available: true,
          window: `the last ${monthsOfCover} months`,
          asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp",
        });
      },

      /** The lists this person may open. */
      "GET skus/lists": async (req) => {
        u.need(req, "stock.view");
        const rows = await store.query<{
          code: string; name: string; note: string | null; company_code: string | null;
          owner_user: number | null; shared: number; created_at: number; updated_at: number | null;
        }>(`SELECT code, name, note, company_code, owner_user, shared, created_at, updated_at
              FROM sku_lists WHERE shared = 1 OR owner_user = ? OR owner_user IS NULL
             ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 100`, [req.user.id]);
        const counts = await store.query<{ list_code: string; n: number }>(
          "SELECT list_code, COUNT(*) AS n FROM sku_list_items GROUP BY list_code");
        return {
          rows: rows.map((r) => ({
            code: r.code, name: r.name, note: r.note, companyCode: r.company_code,
            mine: Number(r.owner_user) === req.user.id,
            shared: Number(r.shared) === 1,
            parts: Number(counts.find((c) => c.list_code === r.code)?.n ?? 0),
            createdAt: Number(r.created_at),
            updatedAt: r.updated_at === null ? null : Number(r.updated_at),
          })),
        };
      },

      /** Save a set of part numbers under a name. */
      "POST skus/list": async (req) => {
        u.need(req, "stock.view");
        const b = (req.body ?? {}) as { name?: string; note?: string; parts?: string[]; shared?: boolean; companyCode?: string };
        const name = u.str(b.name);
        if (!name) bad("Give the list a name.");
        const given = Array.isArray(b.parts) ? b.parts.map(String) : [];
        if (given.length === 0) bad("A list needs at least one part number.");
        if (given.length > MAX_PARTS) bad(`A list holds at most ${MAX_PARTS} parts.`);

        const r = await resolve(given);
        if (r.matched.length === 0) bad("None of those part numbers is one we know.");

        const code = `SKU-${Date.now().toString(36).toUpperCase()}`;
        const at = Date.now();
        await store.run(
          `INSERT INTO sku_lists (code, name, note, company_code, owner_user, shared, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [code, name, u.str(b.note), u.str(b.companyCode), req.user.id, b.shared ? 1 : 0, at, at]);
        for (const m of r.matched) {
          await store.run(
            `INSERT INTO sku_list_items (list_code, part_no, added_at) VALUES (?, ?, ?)
             ON CONFLICT (list_code, part_no) DO NOTHING`, [code, m.partNo, at]);
        }
        return {
          ok: true, code, name,
          added: r.matched.length,
          unmatched: r.unmatched,
          message: r.unmatched.length === 0
            ? `Saved "${name}" with ${u.count(r.matched.length, "part")}.`
            : `Saved "${name}" with ${u.count(r.matched.length, "part")}. ${u.count(r.unmatched.length, "code")} we did not recognise and left out.`,
        };
      },

      /** Add parts to a list that exists, several at a time. */
      "POST skus/list/add": async (req) => {
        u.need(req, "stock.view");
        const b = (req.body ?? {}) as { code?: string; parts?: string[] };
        const code = u.str(b.code);
        if (!code) bad("Choose a list first.");
        const list = await store.one<{ code: string; name: string; owner_user: number | null; shared: number }>(
          "SELECT code, name, owner_user, shared FROM sku_lists WHERE code = ?", [code]);
        if (!list) bad("We could not find that list.", 404);
        if (Number(list.shared) !== 1 && list.owner_user !== null && Number(list.owner_user) !== req.user.id) {
          bad("That list belongs to somebody else and has not been shared.", 403);
        }
        const given = Array.isArray(b.parts) ? b.parts.map(String) : [];
        if (given.length === 0) bad("Give at least one part number.");
        const r = await resolve(given.slice(0, MAX_PARTS));
        const at = Date.now();
        for (const m of r.matched) {
          await store.run(
            `INSERT INTO sku_list_items (list_code, part_no, added_at) VALUES (?, ?, ?)
             ON CONFLICT (list_code, part_no) DO NOTHING`, [code, m.partNo, at]);
        }
        await store.run("UPDATE sku_lists SET updated_at = ? WHERE code = ?", [at, code]);
        return { ok: true, added: r.matched.length, unmatched: r.unmatched,
                 message: `Added ${u.count(r.matched.length, "part")} to "${list.name}".` };
      },

      "POST skus/list/remove": async (req) => {
        u.need(req, "stock.view");
        const b = (req.body ?? {}) as { code?: string; parts?: string[] };
        const code = u.str(b.code);
        if (!code) bad("Choose a list first.");
        const list = await store.one<{ code: string; name: string; owner_user: number | null; shared: number }>(
          "SELECT code, name, owner_user, shared FROM sku_lists WHERE code = ?", [code]);
        if (!list) bad("We could not find that list.", 404);
        if (Number(list.shared) !== 1 && list.owner_user !== null && Number(list.owner_user) !== req.user.id) {
          bad("That list belongs to somebody else and has not been shared.", 403);
        }
        const given = Array.isArray(b.parts) ? b.parts.map(String) : [];
        if (given.length === 0) bad("Choose at least one part to take off.");
        for (const p of given) {
          await store.run("DELETE FROM sku_list_items WHERE list_code = ? AND part_no = ?", [code, p]);
        }
        await store.run("UPDATE sku_lists SET updated_at = ? WHERE code = ?", [Date.now(), code]);
        return { ok: true, removed: given.length, message: `Took ${u.count(given.length, "part")} off "${list.name}".` };
      },

      "POST skus/list/delete": async (req) => {
        u.need(req, "stock.view");
        const b = (req.body ?? {}) as { code?: string };
        const code = u.str(b.code);
        if (!code) bad("Choose a list first.");
        const list = await store.one<{ code: string; name: string; owner_user: number | null }>(
          "SELECT code, name, owner_user FROM sku_lists WHERE code = ?", [code]);
        if (!list) bad("We could not find that list.", 404);
        if (list.owner_user !== null && Number(list.owner_user) !== req.user.id && !u.can(req, "settings.manage")) {
          bad("Only the person who made a list, or an administrator, may delete it.", 403);
        }
        await store.run("DELETE FROM sku_list_items WHERE list_code = ?", [code]);
        await store.run("DELETE FROM sku_lists WHERE code = ?", [code]);
        return { ok: true, message: `Deleted "${list.name}".` };
      },

      /** Record what the counter turned away, several lines at a time.
       *  One at a time is why the log has gaps: nobody types six forms. */
      "POST skus/lost-sales": async (req) => {
        u.need(req, "lostsale.capture");
        const b = (req.body ?? {}) as {
          branch?: string; date?: string;
          lines?: Array<{ partNo?: string; freeText?: string; qty?: number; reason?: string; customerCode?: string }>;
        };
        const branch = u.str(b.branch);
        if (!branch) bad("Choose the shop first.");
        if (!(await u.depotVisible(req, branch))) bad("That shop is not yours to record against.", 403);
        const lines = Array.isArray(b.lines) ? b.lines : [];
        if (lines.length === 0) bad("Add at least one line.");
        if (lines.length > 50) bad("Fifty lines at a time is the most this records in one go.");

        const date = u.str(b.date) ?? ctx.todayIso();
        if (date > ctx.todayIso()) bad("A sale cannot be lost on a day that has not happened.");
        const REASONS = ["no_stock", "price", "lead_time", "not_ranged", "wrong_part", "other"];

        const saved: Array<{ partNo: string | null; freeText: string | null; qty: number }> = [];
        const refused: Array<{ line: number; why: string }> = [];

        for (let i = 0; i < lines.length; i++) {
          const l = lines[i] ?? {};
          const partNo = u.str(l.partNo);
          const freeText = u.str(l.freeText);
          const qty = u.int(l.qty, 1) ?? 1;
          const reason = u.str(l.reason) ?? "no_stock";
          if (!partNo && !freeText) { refused.push({ line: i + 1, why: "No part number and nothing written down." }); continue; }
          if (qty <= 0) { refused.push({ line: i + 1, why: "A quantity has to be more than nothing." }); continue; }
          if (!REASONS.includes(reason)) { refused.push({ line: i + 1, why: `"${reason}" is not a reason we hold.` }); continue; }
          if (partNo) {
            const known = await store.one<{ part_no: string }>("SELECT part_no FROM parts WHERE part_no = ?", [partNo]);
            if (!known) { refused.push({ line: i + 1, why: `We do not know part ${partNo}.` }); continue; }
          }
          await store.run(
            `INSERT INTO lost_sales (date, month, part_no, free_text, location_code, qty, reason,
                                     customer_code, captured_by, captured_name, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [date, date.slice(0, 7), partNo, freeText, branch, qty, reason,
             u.str(l.customerCode), req.user.id, req.user.name, Date.now()]);
          saved.push({ partNo, freeText, qty });
        }

        if (saved.length === 0) {
          bad(`Nothing was recorded. ${refused[0]?.why ?? "Every line was refused."}`);
        }
        ctx.markDirty();
        return {
          ok: true, saved: saved.length, refused,
          message: refused.length === 0
            ? `Recorded ${u.count(saved.length, "line")}.`
            : `Recorded ${u.count(saved.length, "line")}; ${u.count(refused.length, "line")} refused.`,
        };
      },
    },

    idem: ["POST skus/list", "POST skus/lost-sales"],
  };
};
