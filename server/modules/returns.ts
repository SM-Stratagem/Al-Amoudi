/** §6 Returns and cores — two kinds, never merged (§5.7).
 *  Warranty was removed on the group's instruction. */
import type { Ctx, ModuleDef } from "../types.ts";
import * as V from "../validate.ts";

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
          asOf: await u.asOf(req, "movements"), source: "erp",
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
                GROUP BY co.part_no, p.name ORDER BY 4 DESC, co.part_no LIMIT ? OFFSET ?`, [...cs.params, limit, offset])
          : await store.query<Record<string, unknown>>(
              `SELECT co.customer_code AS key, c.name, COUNT(DISTINCT co.part_no) AS parts,
                      SUM(co.due_qty - co.returned_qty) AS due, MIN(co.sold_on) AS oldest,
                      SUM((co.due_qty - co.returned_qty) * COALESCE(co.core_charge,0)) AS value,
                      SUM(co.due_qty) AS sold, SUM(co.returned_qty) AS returned
                 FROM cores co JOIN customers c ON c.code = co.customer_code
                WHERE co.due_qty > co.returned_qty${cs.clause("co.customer_code")}
                GROUP BY co.customer_code, c.name ORDER BY 4 DESC, co.customer_code LIMIT ? OFFSET ?`, [...cs.params, limit, offset]);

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
          asOf: await u.asOf(req, "movements"), source: "erp",
        };
      },


      "PUT returns/cores": async (req) => {
        u.need(req, "crm.edit");
        const b = V.obj(req.body ?? {}, "The return");
        const partNo = V.optStr(b.partNo, "Part", { max: 80 }), code = V.optStr(b.customerCode, "Customer", { max: 80 });
        const qty = V.optNum(b.qty, "How many cores", { min: 1, max: 100_000, int: true });
        if (!partNo || !code || !qty) bad("Choose a part, a customer and how many cores came back.");
        if (!(await u.customerVisible(req, code))) bad("You do not have access to that customer.", 403);
        /* One transaction, and the read of what is still due is inside it,
           so two people booking the same cores at once cannot book them
           twice. A double tap is caught before this by the idempotency key
           (see `idem` below). */
        const recorded = await store.tx(async (t) => {
          let left = qty;
          const rows = await t.query<{ id: number; due_qty: number; returned_qty: number }>(
            "SELECT id, due_qty, returned_qty FROM cores WHERE part_no = ? AND customer_code = ? AND due_qty > returned_qty ORDER BY sold_on",
            [partNo, code],
          );
          for (const r of rows) {
            if (left <= 0) break;
            const take = Math.min(left, Number(r.due_qty) - Number(r.returned_qty));
            const done = await t.run(
              "UPDATE cores SET returned_qty = returned_qty + ?, returned_on = ? WHERE id = ? AND returned_qty + ? <= due_qty",
              [take, ctx.todayIso(), r.id, take]);
            if (done.changes > 0) left -= take;
          }
          return qty - left;
        });
        if (recorded === 0) bad("No cores are due back from this customer for that part.", 409);
        return {
          ok: true, recorded,
          message: recorded < qty
            ? `${recorded} cores recorded as returned. Only ${recorded} were still due, so the other ${qty - recorded} were not booked.`
            : `${recorded} cores recorded as returned.`,
        };
      },
    },

    idem: ["PUT returns/cores"],
  };
};
