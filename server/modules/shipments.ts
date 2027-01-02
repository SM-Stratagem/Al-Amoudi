/** §6 Shipments — board, list, drawer, receive by line, undo receipt. */
import type { Ctx, ModuleDef } from "../types.ts";
import * as V from "../validate.ts";
import { EMAIL_RE, emailKindOn, esc, mailConfig, queueMail } from "../mailer.ts";

const MODES = ["sea", "air", "road"] as const;
export const STAGES = ["draft", "approved", "ordered", "production", "transit", "customs", "arriving", "received"] as const;

const orderSubject = (ref: string) => `Purchase order ${ref}`;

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
          `SELECT s.*, sup.name AS supplier_name, sup.contact_email FROM shipments s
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

        /* Where it is going, said honestly. Most of the orders on record are
           bound for CDC, which settings name as the hub and which is not a
           location on file: no company owns it, it has no name and it holds no
           stock. A bare "CDC" with nothing beside it reads as a bug, so the
           page is told WHY there is no name rather than left to guess. */
        const today = ctx.todayIso();
        const dest = u.str(s.destination);
        const loc = dest ? await store.locationByCode(dest) : undefined;
        const hub = (await store.settings())["shipping.hubLocation"] ?? "CDC";
        const destinationNote = dest === null
          ? "Nobody has said where this order is going."
          : loc
            ? null
            : dest === hub
              ? `Settings name ${hub} as the main store that supplies the others, and there is no store by that code: no company owns it, it carries no name and it holds no stock we can read.`
              : `No location on file carries the code ${dest}, so we cannot say whose shelf this is bound for.`;

        /* Who last moved the stage by hand. The ERP sends no stage history, so
           this one change is the whole of it; everything before it was never
           written down. */
        const setBy = s.stage_set_by === null || s.stage_set_by === undefined
          ? undefined
          : await store.one<{ name: string }>("SELECT name FROM users WHERE id = ?", [Number(s.stage_set_by)]);

        /* Whether this order can be emailed to its supplier now, and when it last was. */
        const mail = await mailConfig(ctx);
        const emailed = await store.one<{ at: number | null }>(
          "SELECT MAX(created_at) AS at FROM email_outbox WHERE kind = 'order' AND subject = ? AND failed_at IS NULL", [orderSubject(ref)]);

        return {
          email: {
            on: mail.enabled && mail.missing.length === 0 && await emailKindOn(ctx, "order"),
            to: s.contact_email, lastAt: emailed?.at == null ? null : Number(emailed.at),
          },
          shipment: {
            ref: s.ref, supplierCode: s.supplier_code, supplierName: s.supplier_name,
            mode: s.mode, stage: s.stage, destination: s.destination,
            destinationName: loc ? loc.name : null,
            destinationIsHub: dest !== null && dest === hub,
            destinationNote,
            orderedOn: s.ordered_on, shipOn: s.ship_on, eta: s.eta, receivedOn: s.received_on,
            container: s.container, carrier: s.carrier, tracking: s.tracking,
            freightCost: s.freight_cost === null ? null : Number(s.freight_cost),
            notes: s.notes,
            stageSetAt: s.stage_set_at, stageSetByName: setBy?.name ?? null,
            /* Measured the same way the list and the board measure it, so one
               order is never two different numbers of days late. */
            daysLate: s.eta && String(s.stage) !== "received" && String(s.eta) < today
              ? u.daysBetween(String(s.eta), today) : null,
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
          /* An order with no lines on it has no totals, it does not have
             totals of nought. `every` on an empty list says true and `reduce`
             from 0 says 0, which is how PO-5999 came to report a weight of
             0 kg and a value of AED 0.00 for stock nobody has described. */
          totals: {
            units: lines.length === 0 ? null : lines.reduce((a, l) => a + Number(l.qty), 0),
            received: lines.length === 0 ? null : lines.reduce((a, l) => a + Number(l.received_qty), 0),
            weightKg: lines.length > 0 && lines.every((l) => l.weight_kg !== null)
              ? lines.reduce((a, l) => a + Number(l.weight_kg) * Number(l.qty), 0) : null,
            cost: lines.length > 0 && lines.every((l) => l.unit_cost !== null)
              ? lines.reduce((a, l) => a + Number(l.unit_cost) * Number(l.qty), 0) : null,
          },
          asOf: await u.asOf(req, "shipments"), source: "shipments",
        };
      },

      /** The order, emailed to its supplier: parts and quantities, no prices.
       *  Only when somebody presses the button; an agent's key cannot, since
       *  this speaks to another company in ours' name. */
      "POST shipments/email": async (req) => {
        u.need(req, "shipments.edit");
        if (req.user.via) bad("An order cannot be emailed with an API key. Sign in to send it.", 403);
        const ref = V.str(V.obj(req.body ?? {}, "The order").ref, "Order", { max: 40 });
        const s = await store.one<{ destination: string | null; eta: string | null; supplier: string | null; contact_name: string | null; contact_email: string | null }>(
          `SELECT s.destination, s.eta, sup.name AS supplier, sup.contact_name, sup.contact_email
             FROM shipments s LEFT JOIN suppliers sup ON sup.code = s.supplier_code WHERE s.ref = ?`, [ref]);
        if (!s || !(await u.depotVisible(req, s.destination ?? ""))) bad("We could not find that shipment.", 404);
        if (!(await emailKindOn(ctx, "order"))) bad("Emailing orders is switched off.", 409);
        const cfg = await mailConfig(ctx);
        if (!cfg.enabled) bad("Email is switched off, so the order was not sent.", 409);
        if (cfg.missing.length) bad(`Email is not set up yet: ${cfg.missing.join(", ")}.`, 409);
        const to = (s!.contact_email ?? "").trim();
        if (!EMAIL_RE.test(to)) bad("This supplier has no email address. Add one on the supplier's page first.");
        const lines = await store.query<{ part_no: string; name: string | null; qty: number }>(
          "SELECT sl.part_no, p.name, sl.qty FROM shipment_lines sl LEFT JOIN parts p ON p.part_no = sl.part_no WHERE sl.shipment_ref = ? ORDER BY sl.part_no", [ref]);
        if (lines.length === 0) bad("This order has no lines, so there is nothing to send.");

        const v = await store.settings();
        const place = s!.destination ? (await store.locationByCode(s!.destination))?.name ?? s!.destination : null;
        const facts = [`Order ${ref}`, ...(place ? [`Deliver to: ${place}`] : []), ...(s!.eta ? [`Expected by: ${s!.eta}`] : [])].map(String);
        const sign = (v["email.poSignature"] ?? "").trim() || (v["branding.companyName"] ?? "").trim();
        const hello = `Dear ${s!.contact_name?.trim() || s!.supplier || "supplier"},`;
        const ask = "Please confirm this order and when it will be ready.";
        const qty = (n: number) => Number(n).toLocaleString("en-GB");
        const text = [hello, "", ...facts, "", ...lines.map((l) => `- ${l.part_no}${l.name ? `, ${l.name}` : ""}: ${qty(l.qty)}`), "", ask, "", sign].join("\n").trim();
        const html = `<p>${esc(hello)}</p><p>${facts.map(esc).join("<br>")}</p>`
          + `<table border="1" cellpadding="6" cellspacing="0"><tr><th align="left">Part</th><th align="left">Name</th><th align="right">Quantity</th></tr>`
          + lines.map((l) => `<tr><td>${esc(l.part_no)}</td><td>${esc(l.name ?? "")}</td><td align="right">${qty(l.qty)}</td></tr>`).join("")
          + `</table><p>${esc(ask)}</p><p>${esc(sign).replace(/\n/g, "<br>")}</p>`;
        const copy = (v["email.poCc"] ?? "").trim();
        await queueMail(store, { kind: "order", to, subject: orderSubject(ref), text, html });
        if (EMAIL_RE.test(copy) && copy.toLowerCase() !== to.toLowerCase()) {
          await queueMail(store, { kind: "order", to: copy, subject: `Copy: ${orderSubject(ref)}`, text: `Sent to ${to}.\n\n${text}`, html: `<p>Sent to ${esc(to)}.</p>${html}` });
        }
        return { ok: true, message: `Order ${ref} is on its way to ${to}.` };
      },

      "POST shipments": async (req) => {
        u.need(req, "shipments.edit");
        const b = V.obj(req.body ?? {}, "The shipment");
        const supplier = V.optStr(b.supplierCode, "Supplier", { max: 40 });
        if (!supplier) bad("Choose the supplier this order is with.");
        if (!(await store.one("SELECT code FROM suppliers WHERE code = ?", [supplier]))) bad("We do not know that supplier.");
        const mode = V.oneOf(b.mode, "How it ships", MODES, "sea");
        const destination = V.optStr(b.destination, "Destination", { max: 40 }) ?? "CDC";
        /* The order is filed under where it is going, and that is what the
           list is scoped by: a destination outside your reach would be an
           order you made and then could not see. */
        if (!(await u.depotVisible(req, destination))) bad("You do not have access to that destination.", 403);
        const orderedOn = V.optDate(b.orderedOn, "Order date") ?? ctx.todayIso();
        const eta = V.optDate(b.eta, "Expected arrival");
        const lines = V.list<Record<string, unknown>>(b.lines, "Lines", { min: 1, max: 1_000 }).map((l, i) => {
          const line = V.obj(l, `Line ${i + 1}`);
          return {
            partNo: V.str(line.partNo, `Line ${i + 1}'s part`, { max: 80 }),
            qty: V.num(line.qty, `Line ${i + 1}'s quantity`, { min: 1, max: 10_000_000 }),
            unitCost: V.optNum(line.unitCost, `Line ${i + 1}'s unit cost`, { min: 0, max: 1e9 }),
          };
        });

        for (let attempt = 0; ; attempt++) {
          try {
            const ref = await store.tx(async (t) => {
              const last = await t.one<{ ref: string }>("SELECT ref FROM shipments ORDER BY id DESC LIMIT 1");
              const n = (last ? Number(String(last.ref).replace(/\D/g, "")) || 5000 : 5000) + 1 + attempt;
              const ref = `PO-${n}`;
              await t.run(
                `INSERT INTO shipments (ref, supplier_code, mode, stage, destination, ordered_on, eta, created_at)
                 VALUES (?, ?, ?, 'ordered', ?, ?, ?, ?)`,
                [ref, supplier, mode, destination, orderedOn, eta, Date.now()],
              );
              for (const l of lines) {
                await t.run("INSERT INTO shipment_lines (shipment_ref, part_no, qty, received_qty, unit_cost) VALUES (?, ?, ?, 0, ?)",
                  [ref, l.partNo, l.qty, l.unitCost]);
              }
              return ref;
            });
            ctx.markDirty();
            return { ref, ok: true, message: `Shipment ${ref} created.` };
          } catch (e) {
            /* Two orders at the same moment took the same number: take the next. */
            if (V.isUniqueViolation(e) && attempt < 4) continue;
            throw e;
          }
        }
      },

      "PUT shipments": async (req) => {
        u.need(req, "shipments.edit");
        const b = V.obj(req.body ?? {}, "The change");
        const ref = V.optStr(b.ref, "Shipment", { max: 40 });
        if (!ref) bad("Choose a shipment first.");
        const existing = await store.one<{ ref: string; destination: string | null }>(
          "SELECT ref, destination FROM shipments WHERE ref = ?", [ref]);
        if (!existing) bad("We could not find that shipment.", 404);
        /* The read is scoped, so the write must be too. The shipment page can
           be linked and pasted, and its receive action posts a ref straight
           from the address bar. Same 404 as the read, for the same reason. */
        if (!(await u.depotVisible(req, existing.destination ?? ""))) {
          bad("We could not find that shipment.", 404);
        }

        const action = u.str(b.action);
        if (action === "receive") {
          const lines = V.list<{ partNo: string; qty: number }>(b.lines, "Lines", { max: 1_000 });
          if (lines.length === 0) bad("Say which lines arrived and how many.");
          await store.tx(async (t) => {
            /* What is still outstanding is read here, inside the transaction,
               and the booking is clamped to it. The page clamps too, but it
               clamps against the figures it loaded: two storemen booking the
               same thirty units off two open pages would otherwise put sixty
               on the shelf and close an order that is still half at the port.
               MIN() is SQLite's and LEAST() is Postgres's, so the clamp is
               done here rather than in the SQL. */
            const open = await t.query<{ part_no: string; rest: number }>(
              "SELECT part_no, qty - received_qty AS rest FROM shipment_lines WHERE shipment_ref = ?", [ref],
            );
            const outstandingBy = new Map(open.map((r) => [String(r.part_no), Number(r.rest)]));
            for (const l of lines) {
              const want = Math.floor(Number(l.qty));
              const room = outstandingBy.get(String(l.partNo)) ?? 0;
              const n = Math.min(Number.isFinite(want) ? want : 0, room);
              if (n <= 0) continue;
              await t.run(
                "UPDATE shipment_lines SET received_qty = received_qty + ? WHERE shipment_ref = ? AND part_no = ?",
                [n, ref, l.partNo],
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
        /* Each field is what it says it is. An object here used to reach the
           driver and come back as a 500; any word at all was a stage. */
        const check: Record<string, (x: unknown) => string | number | null> = {
          stage: (x) => V.oneOf(x, "The stage", STAGES),
          mode: (x) => V.oneOf(x, "How it ships", MODES),
          orderedOn: (x) => V.optDate(x, "Order date"),
          shipOn: (x) => V.optDate(x, "Ship date"),
          eta: (x) => V.optDate(x, "Expected arrival"),
          container: (x) => V.optStr(x, "Container", { max: 80 }),
          carrier: (x) => V.optStr(x, "Carrier", { max: 120 }),
          tracking: (x) => V.optStr(x, "Tracking", { max: 200 }),
          freightCost: (x) => V.optNum(x, "Freight cost", { min: 0, max: 1e9 }),
          destination: (x) => V.optStr(x, "Destination", { max: 40 }),
          notes: (x) => V.optStr(x, "Notes", { max: 4_000 }),
        };
        for (const [key, col] of allowed) {
          if (!(key in b)) continue;
          sets.push(`${col} = ?`);
          params.push(check[key](b[key]));
        }
        if (sets.length === 0) bad("Nothing to change.");
        if ("destination" in b) {
          const dest = check.destination(b.destination);
          if (!dest || !(await u.depotVisible(req, String(dest)))) bad("You do not have access to that destination.", 403);
        }
        if ("stage" in b) {
          sets.push("stage_set_by = ?", "stage_set_at = ?");
          params.push(req.user.id, Date.now());
        }
        params.push(ref);
        await store.run(`UPDATE shipments SET ${sets.join(", ")} WHERE ref = ?`, params);
        return { ok: true, message: "Shipment updated." };
      },
    },

    idem: ["POST shipments", "POST shipments/email"],
  };
};
