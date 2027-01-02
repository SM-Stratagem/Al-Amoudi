/** §6 Transfers and the stock locator. */
import type { Ctx, ModuleDef } from "../types.ts";
import * as V from "../validate.ts";

const STAGES = ["requested", "agreed", "picked", "sent", "received"] as const;

function distanceKm(a: { lat: number | null; lng: number | null }, b: { lat: number | null; lng: number | null }): number | null {
  if (a.lat === null || a.lng === null || b.lat === null || b.lng === null) return null;
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180, la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "transfer",
    routes: {
      "GET transfers/locate": async (req, _res, q) => {
        u.need(req, "stock.view");
        const partNo = u.str(q.partNo);
        if (!partNo) bad("Type a part number first.");
        const from = u.str(q.from);
        const scope = await u.locationScope(req);

        const part = await store.partByNo(partNo);
        if (!part) bad(`We have no part numbered "${partNo}".`, 404);

        const rows = await store.query<Record<string, unknown>>(
          `SELECT sl.location_code, l.name, l.kind, l.region, l.city, l.lat, l.lng,
                  sl.on_hand, sl.min_shelf, l.tracked_balance, sl.last_demand_on
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE sl.part_no = ? AND l.active = 1${scope.clause("sl.location_code")}`,
          [partNo, ...scope.params],
        );
        const origin = from ? rows.find((r) => r.location_code === from) : undefined;

        const out = rows.map((r) => {
          const onHand = Number(r.tracked_balance) === 1 ? (r.on_hand === null ? null : Number(r.on_hand)) : null;
          const min = r.min_shelf === null ? null : Number(r.min_shelf);
          const spare = onHand === null ? null : Math.max(0, onHand - (min ?? 0));
          return {
            locationCode: r.location_code, name: r.name, kind: r.kind, region: r.region, city: r.city,
            onHand, minShelf: min, spare,
            tracked: Number(r.tracked_balance) === 1,
            lastDemandOn: r.last_demand_on,
            distanceKm: origin
              ? distanceKm(
                  { lat: origin.lat === null ? null : Number(origin.lat), lng: origin.lng === null ? null : Number(origin.lng) },
                  { lat: r.lat === null ? null : Number(r.lat), lng: r.lng === null ? null : Number(r.lng) })
              : null,
            canRequest: Boolean(from) && r.location_code !== from && (spare ?? 0) > 0,
          };
        }).sort((a, b) => {
          if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
          return (b.spare ?? -1) - (a.spare ?? -1);
        });

        return {
          part: { partNo: part.part_no, name: part.name, group: part.part_group, unit: part.unit },
          rows: out,
          total: out.length,
          from,
          note: from ? null : "Choose your branch to rank these by distance and to request a transfer.",
          asOf: await u.asOf(req, "stock_lines"), source: "erp",
        };
      },

      "GET transfers/list": async (req, _res, q) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const stage = u.str(q.stage);
        const where = stage ? " AND t.stage = ?" : "";
        const params = stage ? [stage] : [];

        /* A transfer has two ends. Someone limited to a branch sees the
           transfers that TOUCH their branch, in or out — anything else is
           not theirs. The counterparty's code and name are part of the
           record they are entitled to, but no out-of-scope figure is. */
        const bothEnds = scope.codes === null
          ? ""
          : ` AND (t.to_code IN (${scope.codes.map(() => "?").join(",")})`
            + ` OR t.from_code IN (${scope.codes.map(() => "?").join(",")}))`;
        const scopeParams = scope.codes === null ? [] : [...scope.params, ...scope.params];

        const rows = await store.query<Record<string, unknown>>(
          `SELECT t.id, t.ref, t.from_code, t.to_code, t.stage, t.reason,
                  t.requested_at, t.agreed_at, t.picked_at, t.sent_at, t.received_at,
                  lf.name AS from_name, lt.name AS to_name
             FROM transfers t
             JOIN locations lf ON lf.code = t.from_code
             JOIN locations lt ON lt.code = t.to_code
            WHERE 1 = 1${where}${bothEnds}
            ORDER BY t.requested_at DESC, t.id DESC LIMIT ? OFFSET ?`,
          [...params, ...scopeParams, limit, offset],
        );
        const refs = rows.map((r) => String(r.ref));
        const lines = refs.length
          ? await store.query<{ transfer_ref: string; part_no: string; qty: number; received_qty: number; name: string }>(
              `SELECT tl.transfer_ref, tl.part_no, tl.qty, tl.received_qty, p.name
                 FROM transfer_lines tl JOIN parts p ON p.part_no = tl.part_no
                WHERE tl.transfer_ref IN (${refs.map(() => "?").join(",")})`, refs)
          : [];

        const counts = await store.query<{ stage: string; n: number }>(
          "SELECT stage, COUNT(*) AS n FROM transfers GROUP BY stage");

        return {
          rows: rows.map((r) => ({
            id: r.id, ref: r.ref, stage: r.stage, reason: r.reason,
            fromCode: r.from_code, fromName: r.from_name,
            toCode: r.to_code, toName: r.to_name,
            requestedAt: r.requested_at, agreedAt: r.agreed_at, pickedAt: r.picked_at,
            sentAt: r.sent_at, receivedAt: r.received_at,
            lines: lines.filter((l) => l.transfer_ref === r.ref).map((l) => ({
              partNo: l.part_no, name: l.name, qty: Number(l.qty), receivedQty: Number(l.received_qty),
            })),
            link: u.link("transfer", String(r.ref), String(r.ref)),
          })),
          total: rows.length,
          counts: Object.fromEntries(counts.map((c) => [c.stage, Number(c.n)])),
          stages: STAGES,
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      /** Branches with excess of a part that another branch is losing sales on. */
      "GET transfers/suggested": async (req, _res, q) => {
        u.need(req, "stock.view");
        const scope = await u.locationScope(req);
        const { limit, offset } = u.page(q);
        const months = u.monthsBack(3);

        const lost = await store.query<{ part_no: string; location_code: string; n: number; units: number }>(
          `SELECT ls.part_no, ls.location_code, COUNT(*) AS n, SUM(ls.qty) AS units
             FROM lost_sales ls
            WHERE ls.part_no IS NOT NULL AND ls.reason = 'no_stock' AND ls.month >= ?${scope.clause("ls.location_code")}
            GROUP BY ls.part_no, ls.location_code ORDER BY 3 DESC LIMIT 300`,
          [months[0], ...scope.params],
        );
        if (lost.length === 0) {
          return { rows: [], total: 0, empty: "Nobody has logged a request they could not fill in the last three months, so there is nothing to suggest moving.", asOf: await u.asOf(req, "lost_sales"), source: "counter" };
        }

        const partNos = [...new Set(lost.map((l) => l.part_no))];
        const demand = await u.demandSpan(3);
        const stock = await store.query<Record<string, unknown>>(
          `SELECT sl.part_no, sl.location_code, l.name, l.region, l.lat, l.lng, sl.on_hand, sl.min_shelf,
                  (SELECT SUM(f.units) FROM fact_month f
                    WHERE f.part_no = sl.part_no AND f.location_code = sl.location_code AND f.month >= ?) AS recent
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.active = 1 AND l.kind = 'branch' AND sl.part_no IN (${partNos.map(() => "?").join(",")})
              AND COALESCE(sl.on_hand,0) > 0`,
          [demand.months[0], ...partNos],
        );
        const locs = await store.query<{ code: string; name: string; lat: number | null; lng: number | null }>(
          "SELECT code, name, lat, lng FROM locations");
        const locBy = new Map(locs.map((l) => [l.code, l]));

        const out: Array<Record<string, unknown>> = [];
        for (const l of lost) {
          const donors = stock.filter((s) =>
            s.part_no === l.part_no && s.location_code !== l.location_code &&
            Number(s.on_hand ?? 0) - Number(s.min_shelf ?? 0) > 0);
          if (donors.length === 0) continue;
          donors.sort((a, b) => {
            const sa = Number(a.on_hand ?? 0) - Number(a.min_shelf ?? 0);
            const sb = Number(b.on_hand ?? 0) - Number(b.min_shelf ?? 0);
            return sb - sa;
          });
          const donor = donors[0];
          const spare = Number(donor.on_hand ?? 0) - Number(donor.min_shelf ?? 0);
          const donorDemand = Number(donor.recent ?? 0) / demand.divisor;
          const here = locBy.get(l.location_code);
          out.push({
            partNo: l.part_no,
            toCode: l.location_code, toName: here?.name ?? l.location_code,
            toLostLines: Number(l.n), toLostUnits: Number(l.units),
            fromCode: donor.location_code, fromName: donor.name,
            fromOnHand: Number(donor.on_hand ?? 0),
            fromMonthlyDemand: donorDemand,
            fromSpare: spare,
            suggestedQty: Math.max(1, Math.min(spare, Number(l.units))),
            distanceKm: here ? distanceKm(
              { lat: donor.lat === null ? null : Number(donor.lat), lng: donor.lng === null ? null : Number(donor.lng) },
              { lat: here.lat === null ? null : Number(here.lat), lng: here.lng === null ? null : Number(here.lng) }) : null,
            why: `${donor.name} holds ${Number(donor.on_hand ?? 0)} and sells about ${donorDemand.toFixed(1)} a month; ${here?.name ?? l.location_code} turned away ${Number(l.n)} ${Number(l.n) === 1 ? "request" : "requests"} for it.`,
            link: u.link("part", String(l.part_no), String(l.part_no)),
          });
        }
        out.sort((a, b) => Number(b.toLostUnits) - Number(a.toLostUnits));
        return { rows: out.slice(offset, offset + limit), total: out.length, asOf: await u.asOf(req, "lost_sales", "stock_lines", "fact_month"), source: "computed" };
      },

      "POST transfers": async (req) => {
        u.need(req, "shipments.edit");
        const b = V.obj(req.body ?? {}, "The transfer");
        const from = V.optStr(b.fromCode, "Where it comes from", { max: 40 });
        const to = V.optStr(b.toCode, "Where it goes", { max: 40 });
        if (!from || !to) bad("Choose where the stock comes from and where it goes.");
        if (from === to) bad("A transfer needs two different locations.");
        const reason = V.optStr(b.reason, "The reason", { max: 1_000 });
        const raw = V.list<Record<string, unknown>>(b.lines, "Lines", { max: 500 });
        const lines = raw.map((l, i) => {
          const line = V.obj(l, `Line ${i + 1}`);
          return {
            partNo: V.optStr(line.partNo, `Line ${i + 1}'s part`, { max: 80 }),
            qty: V.optNum(line.qty, `Line ${i + 1}'s quantity`, { min: 0, max: 1_000_000 }),
          };
        }).filter((l): l is { partNo: string; qty: number } => !!l.partNo && l.qty !== null && l.qty > 0);
        if (lines.length === 0) bad("Add at least one part and quantity.");
        if (!(await u.depotVisible(req, to))) bad("You do not have access to the receiving location.", 403);
        /* The sending end may be another shop (that is what a transfer
           request is for), but it must be a real one inside the companies
           this person works for, not any code typed into the body. */
        const source = await store.one<{ company_code: string | null }>(
          "SELECT company_code FROM locations WHERE code = ?", [from]);
        if (!source) bad("We do not know the location the stock comes from.");
        const companies = await u.companyScope(req);
        if (companies && !companies.includes(String(source.company_code))) {
          bad("You can only ask for stock from a location in your own companies.", 403);
        }
        const parts = new Set((await store.query<{ part_no: string }>(
          `SELECT part_no FROM parts WHERE part_no IN (${lines.map(() => "?").join(",")})`,
          lines.map((l) => l.partNo))).map((r) => String(r.part_no)));
        const unknownPart = lines.find((l) => !parts.has(l.partNo));
        if (unknownPart) bad(`We do not hold a part numbered ${unknownPart.partNo}.`);

        /* The next number is read and used inside one transaction, and a
           clash with another request that took the same number at the same
           moment is retried with the next one rather than shown as a 500. */
        for (let attempt = 0; ; attempt++) {
          try {
            const ref = await store.tx(async (t) => {
              const last = await t.one<{ ref: string }>("SELECT ref FROM transfers ORDER BY id DESC LIMIT 1");
              const n = (last ? Number(String(last.ref).replace(/\D/g, "")) || 0 : 0) + 1 + attempt;
              const ref = `TR-${n}`;
              await t.run(
                `INSERT INTO transfers (ref, from_code, to_code, stage, reason, requested_at, requested_by)
                 VALUES (?, ?, ?, 'requested', ?, ?, ?)`,
                [ref, from, to, reason, Date.now(), req.user.id],
              );
              for (const l of lines) {
                await t.run("INSERT INTO transfer_lines (transfer_ref, part_no, qty, received_qty) VALUES (?, ?, ?, 0)",
                  [ref, l.partNo, l.qty]);
              }
              return ref;
            });
            return { ref, ok: true, message: `Transfer ${ref} requested from ${from}.` };
          } catch (e) {
            if (V.isUniqueViolation(e) && attempt < 4) continue;
            throw e;
          }
        }
      },

      "PUT transfers": async (req) => {
        u.need(req, "shipments.edit");
        const b = V.obj(req.body ?? {}, "The change");
        const ref = V.optStr(b.ref, "Transfer", { max: 40 });
        if (!ref) bad("Choose a transfer first.");
        const t = await store.one<{ stage: string; to_code: string }>("SELECT stage, to_code FROM transfers WHERE ref = ?", [ref]);
        if (!t) bad("We could not find that transfer.", 404);
        if (!(await u.depotVisible(req, t.to_code))) bad("You do not have access to that transfer.", 403);

        const stage = b.stage === undefined || b.stage === null || b.stage === "" ? null : V.oneOf(b.stage, "The stage", STAGES);
        const lines = V.list<Record<string, unknown>>(b.lines, "Lines", { max: 500 }).map((l, i) => {
          const line = V.obj(l, `Line ${i + 1}`);
          return {
            partNo: V.str(line.partNo, `Line ${i + 1}'s part`, { max: 80 }),
            receivedQty: V.num(line.receivedQty, `Line ${i + 1}'s received quantity`, { min: 0, max: 1_000_000 }),
          };
        });
        if (!stage && lines.length === 0) bad("Nothing to change.");

        await store.tx(async (tx) => {
          if (stage) {
            const field = { requested: "requested_at", agreed: "agreed_at", picked: "picked_at", sent: "sent_at", received: "received_at" }[stage];
            await tx.run(`UPDATE transfers SET stage = ?, ${field} = ? WHERE ref = ?`, [stage, Date.now(), ref]);
          }
          /* Received can never be more than was sent. */
          const sent = new Map((await tx.query<{ part_no: string; qty: number }>(
            "SELECT part_no, qty FROM transfer_lines WHERE transfer_ref = ?", [ref])).map((r) => [String(r.part_no), Number(r.qty)]));
          for (const l of lines) {
            const max = sent.get(l.partNo);
            if (max === undefined) bad(`${l.partNo} is not on this transfer.`);
            if (l.receivedQty > max) bad(`${l.partNo}: ${l.receivedQty} received, but only ${max} were sent.`);
            await tx.run("UPDATE transfer_lines SET received_qty = ? WHERE transfer_ref = ? AND part_no = ?",
              [l.receivedQty, ref, l.partNo]);
          }
        });
        return { ok: true, message: "Transfer updated." };
      },
    },

    idem: ["POST transfers"],
  };
};
