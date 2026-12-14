/** §6 Shipments — board, list, drawer, receive by line, undo receipt. */
import type { Ctx, ModuleDef } from "../types.ts";

export const STAGES = ["draft", "approved", "ordered", "production", "transit", "customs", "arriving", "received"] as const;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "shipments",
    routes: {
      "GET shipments/list": async (req, _res, q) => {
        u.need(req, "shipments.view");
        const { limit, offset } = u.page(q);
        const today = ctx.todayIso();
        /* Somebody who may see one company must not read another's inbound
           stock: the supplier, the freight it cost and what is on the way. */
        const scope = await u.locationScope(req);
        const where: string[] = [];
        const params: Array<string | number> = [];
        for (const [key, col] of [["mode", "s.mode"], ["supplier", "s.supplier_code"],
          ["stage", "s.stage"], ["destination", "s.destination"]] as const) {
          const v = u.str(q[key]);
          if (v) { where.push(`${col} = ?`); params.push(v); }
        }
        if (q.late === "1") { where.push("s.eta IS NOT NULL AND s.eta < ? AND s.stage <> 'received'"); params.push(today); }
        const clause = `WHERE 1 = 1${where.map((w) => ` AND ${w}`).join("")}${scope.clause("s.destination")}`;
        const clauseParams = [...params, ...scope.params];

        const rows = await store.query<Record<string, unknown>>(
          `SELECT s.id, s.ref, s.supplier_code, sup.name AS supplier_name, s.mode, s.stage,
                  s.destination, s.ordered_on, s.ship_on, s.eta, s.received_on,
                  s.container, s.carrier, s.tracking, s.freight_cost, s.notes,
                  (SELECT COUNT(*) FROM shipment_lines sl WHERE sl.shipment_ref = s.ref) AS line_count,
                  (SELECT SUM(sl.qty) FROM shipment_lines sl WHERE sl.shipment_ref = s.ref) AS units,
                  (SELECT SUM(sl.received_qty) FROM shipment_lines sl WHERE sl.shipment_ref = s.ref) AS received_units
             FROM shipments s LEFT JOIN suppliers sup ON sup.code = s.supplier_code
             ${clause} ORDER BY COALESCE(s.eta, '9999-12-31'), s.ref LIMIT ? OFFSET ?`,
          [...clauseParams, limit, offset],
        );
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM shipments s ${clause}`, clauseParams);
        const counts = await store.query<{ stage: string; n: number }>(
          `SELECT stage, COUNT(*) AS n FROM shipments s
            WHERE 1 = 1${scope.clause("s.destination")} GROUP BY stage`, scope.params);

        return {
          rows: rows.map((r) => ({
            id: r.id, ref: r.ref,
            supplierCode: r.supplier_code, supplierName: r.supplier_name,
            mode: r.mode, stage: r.stage, destination: r.destination,
            orderedOn: r.ordered_on, shipOn: r.ship_on, eta: r.eta, receivedOn: r.received_on,
            container: r.container, carrier: r.carrier, tracking: r.tracking,
            freightCost: r.freight_cost === null ? null : Number(r.freight_cost),
            notes: r.notes,
            lineCount: Number(r.line_count ?? 0),
            units: r.units === null ? null : Number(r.units),
            receivedUnits: Number(r.received_units ?? 0),
            daysLate: r.eta && String(r.stage) !== "received" && String(r.eta) < today
              ? u.daysBetween(String(r.eta), today) : null,
            link: u.link("shipment", String(r.ref), String(r.ref)),
          })),
          total: Number(total?.n ?? 0),
          counts: Object.fromEntries(counts.map((c) => [c.stage, Number(c.n)])),
          stages: STAGES,
          asOf: await u.asOf(req, "shipments"), source: "shipments",
        };
      },

      "GET shipments/one": async (req, _res, q) => {
        u.need(req, "shipments.view");
        const ref = u.str(q.ref);
        if (!ref) bad("Choose a shipment first.");
        const s = await store.one<Record<string, unknown>>(
          `SELECT s.*, sup.name AS supplier_name FROM shipments s
             LEFT JOIN suppliers sup ON sup.code = s.supplier_code WHERE s.ref = ?`, [ref],
        );
        if (!s) bad("We could not find that shipment.", 404);
        /* The list is scoped, so the drawer has to be too: a ref typed into
           the address bar is the obvious way round a filtered list. */
        if (!(await u.depotVisible(req, String(s.destination ?? "")))) {
          bad("We could not find that shipment.", 404);
        }
        const lines = await store.query<Record<string, unknown>>(
          `SELECT sl.part_no, p.name, p.part_group, sl.qty, sl.received_qty, sl.unit_cost, sl.production_days,
                  p.weight_kg, p.volume_m3
             FROM shipment_lines sl JOIN parts p ON p.part_no = sl.part_no
            WHERE sl.shipment_ref = ? ORDER BY sl.part_no`, [ref],
        );
        return {
          shipment: {
            ref: s.ref, supplierCode: s.supplier_code, supplierName: s.supplier_name,
            mode: s.mode, stage: s.stage, destination: s.destination,
            orderedOn: s.ordered_on, shipOn: s.ship_on, eta: s.eta, receivedOn: s.received_on,
            container: s.container, carrier: s.carrier, tracking: s.tracking,
            freightCost: s.freight_cost === null ? null : Number(s.freight_cost),
            notes: s.notes, stageSetAt: s.stage_set_at,
          },
          lines: lines.map((l) => ({
            partNo: l.part_no, name: l.name, group: l.part_group,
            qty: Number(l.qty), receivedQty: Number(l.received_qty),
            outstanding: Number(l.qty) - Number(l.received_qty),
            unitCost: l.unit_cost === null ? null : Number(l.unit_cost),
            productionDays: l.production_days,
            weightKg: l.weight_kg === null ? null : Number(l.weight_kg),
            link: u.link("part", String(l.part_no), String(l.part_no)),
          })),
          totals: {
            units: lines.reduce((a, l) => a + Number(l.qty), 0),
            received: lines.reduce((a, l) => a + Number(l.received_qty), 0),
            weightKg: lines.every((l) => l.weight_kg !== null)
              ? lines.reduce((a, l) => a + Number(l.weight_kg) * Number(l.qty), 0) : null,
            cost: lines.every((l) => l.unit_cost !== null)
              ? lines.reduce((a, l) => a + Number(l.unit_cost) * Number(l.qty), 0) : null,
          },
          asOf: await u.asOf(req, "shipments"), source: "shipments",
        };
      },

      "POST shipments": async (req) => {
        u.need(req, "shipments.edit");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const supplier = u.str(b.supplierCode);
        const mode = u.str(b.mode) ?? "sea";
        const lines = (b.lines as Array<{ partNo: string; qty: number; unitCost?: number }> | undefined) ?? [];
        if (lines.length === 0) bad("Add at least one part and quantity.");

        const last = await store.one<{ ref: string }>("SELECT ref FROM shipments ORDER BY id DESC LIMIT 1");
        const n = last ? Number(String(last.ref).replace(/\D/g, "")) + 1 : 5001;
        const ref = `PO-${n}`;

        await store.tx(async (t) => {
          await t.run(
            `INSERT INTO shipments (ref, supplier_code, mode, stage, destination, ordered_on, eta, created_at)
             VALUES (?, ?, ?, 'ordered', ?, ?, ?, ?)`,
            [ref, supplier, mode, u.str(b.destination) ?? "CDC",
             u.str(b.orderedOn) ?? ctx.todayIso(), u.str(b.eta), Date.now()],
          );
          for (const l of lines) {
            await t.run("INSERT INTO shipment_lines (shipment_ref, part_no, qty, received_qty, unit_cost) VALUES (?, ?, ?, 0, ?)",
              [ref, l.partNo, Number(l.qty), l.unitCost ?? null]);
          }
        });
        ctx.markDirty();
        return { ref, ok: true, message: `Shipment ${ref} created.` };
      },

      "PUT shipments": async (req) => {
        u.need(req, "shipments.edit");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const ref = u.str(b.ref);
        if (!ref) bad("Choose a shipment first.");
        const existing = await store.one("SELECT ref FROM shipments WHERE ref = ?", [ref]);
        if (!existing) bad("We could not find that shipment.", 404);

        const action = u.str(b.action);
        if (action === "receive") {
          const lines = (b.lines as Array<{ partNo: string; qty: number }> | undefined) ?? [];
          if (lines.length === 0) bad("Say which lines arrived and how many.");
          await store.tx(async (t) => {
            for (const l of lines) {
              await t.run(
                "UPDATE shipment_lines SET received_qty = received_qty + ? WHERE shipment_ref = ? AND part_no = ?",
                [Number(l.qty), ref, l.partNo],
              );
            }
            const rest = await t.one<{ n: number }>(
              "SELECT SUM(qty - received_qty) AS n FROM shipment_lines WHERE shipment_ref = ?", [ref],
            );
            if (Number(rest?.n ?? 0) <= 0) {
              await t.run("UPDATE shipments SET stage = 'received', received_on = ? WHERE ref = ?", [ctx.todayIso(), ref]);
            }
          });
          ctx.markDirty();
          return { ok: true, message: "Receipt recorded." };
        }

        if (action === "undo-receipt") {
          await store.tx(async (t) => {
            await t.run("UPDATE shipment_lines SET received_qty = 0 WHERE shipment_ref = ?", [ref]);
            await t.run("UPDATE shipments SET stage = 'transit', received_on = NULL WHERE ref = ?", [ref]);
          });
          ctx.markDirty();
          return { ok: true, message: "Receipt undone. The shipment is back in transit." };
        }

        const allowed: Array<[string, string]> = [
          ["stage", "stage"], ["mode", "mode"], ["orderedOn", "ordered_on"], ["shipOn", "ship_on"],
          ["eta", "eta"], ["container", "container"], ["carrier", "carrier"],
          ["tracking", "tracking"], ["freightCost", "freight_cost"], ["destination", "destination"],
          ["notes", "notes"],
        ];
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        for (const [key, col] of allowed) {
          if (!(key in b)) continue;
          sets.push(`${col} = ?`);
          const v = b[key];
          params.push(v === "" || v === undefined ? null : (v as string | number));
        }
        if (sets.length === 0) bad("Nothing to change.");
        if ("stage" in b) {
          sets.push("stage_set_by = ?", "stage_set_at = ?");
          params.push(req.user.id, Date.now());
        }
        params.push(ref);
        await store.run(`UPDATE shipments SET ${sets.join(", ")} WHERE ref = ?`, params);
        return { ok: true, message: "Shipment updated." };
      },
    },

    idem: ["POST shipments"],
  };
};
