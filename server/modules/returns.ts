/** §6 Returns, warranty and cores — three kinds, never merged (§5.7). */
import type { Ctx, ModuleDef } from "../types.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "returns",
    routes: {
      "GET returns/overview": async (req, _res, q) => {
        u.need(req, "sales.view");
        const months = u.monthsBack(12);
        const scope = await u.locationScope(req);
        const cfg = await store.settings();
        const warnPct = Number(cfg["priority.returnsWarnPct"] ?? 25);

        const byMonth = await store.query<{ month: string; returned: number; sold: number }>(
          `SELECT m.month AS month,
                  SUM(CASE WHEN m.kind = 'return' AND COALESCE(m.return_kind,'wrong_part') = 'wrong_part' THEN m.qty ELSE 0 END) AS returned,
                  SUM(CASE WHEN m.kind IN ('sale','issue') THEN -m.qty ELSE 0 END) AS sold
             FROM movements m WHERE m.month >= ?${scope.clause("m.location_code")}
            GROUP BY m.month ORDER BY m.month`, [months[0], ...scope.params],
        );

        const byCustomer = await store.query<{ customer_code: string | null; name: string | null; returned: number; sold: number }>(
          `SELECT m.customer_code, c.name,
                  SUM(CASE WHEN m.kind = 'return' THEN m.qty ELSE 0 END) AS returned,
                  SUM(CASE WHEN m.kind IN ('sale','issue') THEN -m.qty ELSE 0 END) AS sold
             FROM movements m LEFT JOIN customers c ON c.code = m.customer_code
            WHERE m.month >= ? AND m.customer_code IS NOT NULL${scope.clause("m.location_code")}
            GROUP BY m.customer_code, c.name HAVING SUM(CASE WHEN m.kind = 'return' THEN m.qty ELSE 0 END) > 0
            ORDER BY 3 DESC LIMIT 40`, [months[months.length - 6], ...scope.params],
        );

        const byPart = await store.query<{ part_no: string; name: string; returned: number; sold: number }>(
          `SELECT m.part_no, p.name,
                  SUM(CASE WHEN m.kind = 'return' THEN m.qty ELSE 0 END) AS returned,
                  SUM(CASE WHEN m.kind IN ('sale','issue') THEN -m.qty ELSE 0 END) AS sold
             FROM movements m JOIN parts p ON p.part_no = m.part_no
            WHERE m.month >= ?${scope.clause("m.location_code")}
            GROUP BY m.part_no, p.name HAVING SUM(CASE WHEN m.kind = 'return' THEN m.qty ELSE 0 END) > 0
            ORDER BY 3 DESC LIMIT 60`, [months[months.length - 6], ...scope.params],
        );

        const soldTotal = byMonth.reduce((a, m) => a + Number(m.sold), 0);
        const returnedTotal = byMonth.reduce((a, m) => a + Number(m.returned), 0);

        return {
          rate: soldTotal > 0 ? (returnedTotal / soldTotal) * 100 : null,
          rateReason: soldTotal > 0 ? null : "No sales on record for the window, so a returns rate cannot be worked out.",
          byMonth: byMonth.map((m) => ({
            month: m.month, returned: Number(m.returned), sold: Number(m.sold),
            ratePct: Number(m.sold) > 0 ? (Number(m.returned) / Number(m.sold)) * 100 : null,
          })),
          byCustomer: byCustomer.map((c) => ({
            code: c.customer_code, name: c.name,
            returned: Number(c.returned), sold: Number(c.sold),
            ratePct: Number(c.sold) > 0 ? (Number(c.returned) / Number(c.sold)) * 100 : null,
            link: c.customer_code ? u.link("customer", c.customer_code, c.name ?? c.customer_code) : null,
          })),
          byPart: byPart.map((p) => {
            const rate = Number(p.sold) > 0 ? (Number(p.returned) / Number(p.sold)) * 100 : null;
            return {
              partNo: p.part_no, name: p.name,
              returned: Number(p.returned), sold: Number(p.sold), ratePct: rate,
              abnormal: rate !== null && rate > warnPct,
              abnormalWhy: rate !== null && rate > warnPct
                ? `More than ${warnPct}% of what we sell comes back. That often means the fitment data is wrong, so check which vehicles this part is listed against.`
                : null,
              link: u.link("part", p.part_no, p.part_no),
            };
          }),
          warnPct,
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      "GET returns/warranty": async (req, _res, q) => {
        u.need(req, "sales.view");
        const { limit, offset } = u.page(q);
        const status = u.str(q.status);
        const today = ctx.todayIso();
        const rows = await store.query<Record<string, unknown>>(
          `SELECT w.ref, w.part_no, p.name, w.supplier_code, s.name AS supplier_name,
                  w.customer_code, w.location_code, w.raised_on, w.closed_on, w.status, w.qty,
                  w.credit_expected, w.credit_received
             FROM warranty_claims w
             JOIN parts p ON p.part_no = w.part_no
             LEFT JOIN suppliers s ON s.code = w.supplier_code
            ${status ? "WHERE w.status = ?" : ""}
            ORDER BY w.raised_on DESC LIMIT ? OFFSET ?`,
          status ? [status, limit, offset] : [limit, offset],
        );
        const counts = await store.query<{ status: string; n: number; expected: number; received: number }>(
          `SELECT status, COUNT(*) AS n, SUM(COALESCE(credit_expected,0)) AS expected,
                  SUM(COALESCE(credit_received,0)) AS received FROM warranty_claims GROUP BY status`,
        );
        const bySupplier = await store.query<{ supplier_code: string | null; name: string | null; open: number; days: number }>(
          `SELECT w.supplier_code, s.name, COUNT(*) AS open, 0 AS days
             FROM warranty_claims w LEFT JOIN suppliers s ON s.code = w.supplier_code
            WHERE w.status IN ('open','submitted') GROUP BY w.supplier_code, s.name ORDER BY 3 DESC LIMIT 20`,
        );

        return {
          rows: rows.map((r) => ({
            ref: r.ref, partNo: r.part_no, partName: r.name,
            supplierCode: r.supplier_code, supplierName: r.supplier_name,
            customerCode: r.customer_code, locationCode: r.location_code,
            raisedOn: r.raised_on, closedOn: r.closed_on, status: r.status,
            qty: Number(r.qty ?? 0),
            daysOpen: r.closed_on ? u.daysBetween(String(r.raised_on), String(r.closed_on)) : u.daysBetween(String(r.raised_on), today),
            creditExpected: r.credit_expected === null ? null : Number(r.credit_expected),
            creditReceived: r.credit_received === null ? null : Number(r.credit_received),
            link: u.link("part", String(r.part_no), String(r.part_no)),
          })),
          total: rows.length,
          counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
          creditExpected: counts.reduce((a, c) => a + Number(c.expected), 0),
          creditReceived: counts.reduce((a, c) => a + Number(c.received), 0),
          bySupplier: bySupplier.map((s) => ({ code: s.supplier_code, name: s.name, open: Number(s.open) })),
          asOf: today, source: "erp",
        };
      },

      "GET returns/cores": async (req, _res, q) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        const { limit, offset } = u.page(q);
        const today = ctx.todayIso();
        const by = u.str(q.by) ?? "customer";

        const rows = by === "part"
          ? await store.query<Record<string, unknown>>(
              `SELECT co.part_no AS key, p.name, COUNT(DISTINCT co.customer_code) AS customers,
                      SUM(co.due_qty - co.returned_qty) AS due, MIN(co.sold_on) AS oldest,
                      SUM((co.due_qty - co.returned_qty) * COALESCE(co.core_charge,0)) AS value,
                      SUM(co.due_qty) AS sold, SUM(co.returned_qty) AS returned
                 FROM cores co JOIN parts p ON p.part_no = co.part_no
                WHERE co.due_qty > co.returned_qty${cs.clause("co.customer_code")}
                GROUP BY co.part_no, p.name ORDER BY 4 DESC LIMIT ? OFFSET ?`, [...cs.params, limit, offset])
          : await store.query<Record<string, unknown>>(
              `SELECT co.customer_code AS key, c.name, COUNT(DISTINCT co.part_no) AS parts,
                      SUM(co.due_qty - co.returned_qty) AS due, MIN(co.sold_on) AS oldest,
                      SUM((co.due_qty - co.returned_qty) * COALESCE(co.core_charge,0)) AS value,
                      SUM(co.due_qty) AS sold, SUM(co.returned_qty) AS returned
                 FROM cores co JOIN customers c ON c.code = co.customer_code
                WHERE co.due_qty > co.returned_qty${cs.clause("co.customer_code")}
                GROUP BY co.customer_code, c.name ORDER BY 4 DESC LIMIT ? OFFSET ?`, [...cs.params, limit, offset]);

        const totals = await store.one<{ due: number; value: number; sold: number; returned: number }>(
          `SELECT SUM(due_qty - returned_qty) AS due,
                  SUM((due_qty - returned_qty) * COALESCE(core_charge,0)) AS value,
                  SUM(due_qty) AS sold, SUM(returned_qty) AS returned
             FROM cores WHERE 1 = 1${cs.clause("customer_code")}`, cs.params,
        );

        return {
          by,
          rows: rows.map((r) => ({
            key: r.key, name: r.name,
            due: Number(r.due), value: Number(r.value ?? 0),
            oldest: r.oldest,
            daysOutstanding: u.daysBetween(String(r.oldest), today),
            returnRatePct: Number(r.sold) > 0 ? (Number(r.returned) / Number(r.sold)) * 100 : null,
            link: by === "part" ? u.link("part", String(r.key), String(r.key)) : u.link("customer", String(r.key), String(r.name)),
          })),
          total: rows.length,
          totals: {
            due: Number(totals?.due ?? 0),
            value: Number(totals?.value ?? 0),
            returnRatePct: Number(totals?.sold ?? 0) > 0 ? (Number(totals?.returned ?? 0) / Number(totals?.sold ?? 0)) * 100 : null,
          },
          asOf: today, source: "erp",
        };
      },

      "PUT returns/warranty": async (req) => {
        u.need(req, "crm.edit");
        const b = (req.body ?? {}) as { ref?: string; status?: string; creditReceived?: number };
        const ref = u.str(b.ref);
        if (!ref) bad("Choose a claim first.");
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        if (b.status) {
          sets.push("status = ?");
          params.push(b.status);
          if (["approved", "rejected", "credited"].includes(b.status)) {
            sets.push("closed_on = ?");
            params.push(ctx.todayIso());
          }
        }
        if (b.creditReceived !== undefined) { sets.push("credit_received = ?"); params.push(Number(b.creditReceived)); }
        if (sets.length === 0) bad("Nothing to change.");
        params.push(ref);
        await store.run(`UPDATE warranty_claims SET ${sets.join(", ")} WHERE ref = ?`, params);
        return { ok: true, message: "Claim updated." };
      },

      "PUT returns/cores": async (req) => {
        u.need(req, "crm.edit");
        const b = (req.body ?? {}) as { partNo?: string; customerCode?: string; qty?: number };
        const partNo = u.str(b.partNo), code = u.str(b.customerCode);
        const qty = u.int(b.qty);
        if (!partNo || !code || !qty) bad("Choose a part, a customer and how many cores came back.");
        if (!(await u.customerVisible(req, code))) bad("You do not have access to that customer.", 403);
        let left = qty;
        const rows = await store.query<{ id: number; due_qty: number; returned_qty: number }>(
          "SELECT id, due_qty, returned_qty FROM cores WHERE part_no = ? AND customer_code = ? AND due_qty > returned_qty ORDER BY sold_on",
          [partNo, code],
        );
        for (const r of rows) {
          if (left <= 0) break;
          const take = Math.min(left, Number(r.due_qty) - Number(r.returned_qty));
          await store.run("UPDATE cores SET returned_qty = returned_qty + ?, returned_on = ? WHERE id = ?",
            [take, ctx.todayIso(), r.id]);
          left -= take;
        }
        return { ok: true, recorded: qty - left, message: `${qty - left} cores recorded as returned.` };
      },
    },
  };
};
