/** §6 Suppliers — modes, lead-time rules and their source, the page. */
import type { Ctx, ModuleDef } from "../types.ts";
import { EMAIL_RE } from "../mailer.ts";
import { LEAD_SOURCE_LABELS } from "../../lib/domain/replenish.ts";

/** "a, b or c" — a sentence a storeman reads, not a comma-separated list. */
function orList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** The plan's lead-time sources are written to sit mid-sentence. On a label
 *  of its own, "its part group's days" wants its capital back. */
function sentence(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Where a lead time's figure actually came from, in words. */
function sourceLabel(source: string): string {
  return source === "observed" ? "From deliveries we have measured"
    : source === "configured" ? "Set by hand"
      : source === "part" ? "From the part" : "From the part group";
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "supply",
    routes: {
      "GET suppliers/list": async (req, _res, q) => {
        u.needAny(req, ["shipments.view", "shipments.edit", "settings.manage"]);
        const { limit, offset } = u.page(q);
        const search = u.str(q.q)?.toLowerCase();
        const match = search ? " AND (LOWER(s.name) LIKE ? OR LOWER(s.code) LIKE ?)" : "";
        const matchParams = search ? [`%${search}%`, `%${search}%`] : [];
        const rows = await store.query<Record<string, unknown>>(
          `SELECT s.code, s.name, s.country, s.usual_mode, s.terms, s.min_order_value, s.currency,
                  s.contact_name, s.contact_email, s.active,
                  (SELECT COUNT(*) FROM parts p WHERE p.supplier_code = s.code) AS parts,
                  (SELECT COUNT(*) FROM shipments sh WHERE sh.supplier_code = s.code AND sh.stage <> 'received') AS open_orders
             FROM suppliers s WHERE s.active = 1${match} ORDER BY s.name, s.code LIMIT ? OFFSET ?`, [...matchParams, limit, offset],
        );
        const leads = await store.query<{ supplier_code: string; mode: string; production_days: number | null; transit_days: number | null; source: string; freight_per_kg: number | null }>(
          "SELECT supplier_code, mode, production_days, transit_days, source, freight_per_kg FROM supplier_lead_times",
        );
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM suppliers s WHERE s.active = 1${match}`, matchParams);

        return {
          rows: rows.map((r) => ({
            code: r.code, name: r.name, country: r.country, usualMode: r.usual_mode,
            terms: r.terms,
            minOrderValue: r.min_order_value === null ? null : Number(r.min_order_value),
            currency: r.currency, contactName: r.contact_name, contactEmail: r.contact_email,
            parts: Number(r.parts ?? 0),
            openOrders: Number(r.open_orders ?? 0),
            leadTimes: leads.filter((l) => l.supplier_code === r.code).map((l) => ({
              mode: l.mode,
              productionDays: l.production_days,
              transitDays: l.transit_days,
              totalDays: l.production_days === null || l.transit_days === null ? null : Number(l.production_days) + Number(l.transit_days),
              source: l.source,
              sourceLabel: sourceLabel(l.source),
              freightPerKg: l.freight_per_kg === null ? null : Number(l.freight_per_kg),
            })),
            link: u.link("supplier", String(r.code), String(r.name)),
          })),
          total: Number(total?.n ?? 0),
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      /**
       * One supplier, in full — who they are, how long they take, whether
       * they keep to it, what we buy from them and what of theirs is short.
       *
       * Every figure below the account itself is counted over the locations
       * THIS reader may see, so a buyer held to one company reads their own
       * company's dealings with the supplier and nobody else's.
       */
      "GET suppliers/one": async (req, _res, q) => {
        u.needAny(req, ["shipments.view", "settings.manage"]);
        const code = u.str(q.code);
        if (!code) bad("Choose a supplier first.");
        const s = await store.one<Record<string, unknown>>("SELECT * FROM suppliers WHERE code = ?", [code]);
        if (!s) bad("We could not find that supplier.", 404);
        const scope = await u.locationScope(req);
        const seesPlan = u.can(req, "replenishment.view");

        const leads = await store.query<Record<string, unknown>>(
          "SELECT mode, production_days, transit_days, freight_per_kg, source FROM supplier_lead_times WHERE supplier_code = ?", [code]);
        const partRows = await store.query<Record<string, unknown>>(
          `SELECT part_no, name, part_group, status, production_days FROM parts WHERE supplier_code = ? ORDER BY part_no LIMIT 200`, [code]);
        const partCount = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM parts WHERE supplier_code = ?", [code]);

        /* Shipments are scoped by where they are bound. An order on its way
           to a sister company's yard is that company's business. */
        const shipRows = await store.query<Record<string, unknown>>(
          `SELECT s.ref, s.mode, s.stage, s.destination, l.name AS destination_name,
                  s.ordered_on, s.ship_on, s.eta, s.received_on,
                  SUM(sl.qty) AS qty, SUM(sl.received_qty) AS received_qty
             FROM shipments s
             LEFT JOIN locations l ON l.code = s.destination
             LEFT JOIN shipment_lines sl ON sl.shipment_ref = s.ref
            WHERE s.supplier_code = ?${scope.clause("s.destination")}
            GROUP BY s.ref, s.mode, s.stage, s.destination, l.name, s.ordered_on, s.ship_on, s.eta, s.received_on
            ORDER BY s.ordered_on DESC`,
          [code, ...scope.params],
        );

        const deliveries = shipRows
          .filter((r) => r.received_on !== null && r.ordered_on !== null)
          .map((r) => {
            const tookDays = u.daysBetween(String(r.ordered_on), String(r.received_on));
            const lateDays = r.eta === null ? null : u.daysBetween(String(r.eta), String(r.received_on));
            return {
              ref: r.ref, mode: r.mode, destination: r.destination, destinationName: r.destination_name,
              orderedOn: r.ordered_on, eta: r.eta, receivedOn: r.received_on,
              qty: r.qty === null ? null : Number(r.qty),
              tookDays, lateDays,
            };
          });

        const observed = new Map<string, number[]>();
        for (const d of deliveries) {
          const list = observed.get(String(d.mode)) ?? [];
          list.push(d.tookDays);
          observed.set(String(d.mode), list);
        }
        const everyDay = deliveries.map((d) => d.tookDays);
        const dated = deliveries.filter((d) => d.lateDays !== null);
        const late = dated.filter((d) => (d.lateDays ?? 0) > 0);

        /* Lead times by mode: every mode the supplier carries a rule for,
           plus any mode we have actually received on without one. */
        const leadModes = new Set(leads.map((l) => String(l.mode)));
        for (const m of observed.keys()) leadModes.add(m);
        const leadTimes = [...leadModes].sort().map((mode) => {
          const l = leads.find((x) => String(x.mode) === mode);
          const obs = observed.get(mode) ?? [];
          const production = l?.production_days ?? null;
          const transit = l?.transit_days ?? null;
          return {
            mode,
            productionDays: production === null ? null : Number(production),
            transitDays: transit === null ? null : Number(transit),
            totalDays: production === null || transit === null ? null : Number(production) + Number(transit),
            source: l ? String(l.source) : "observed",
            sourceLabel: l ? sourceLabel(String(l.source)) : sourceLabel("observed"),
            freightPerKg: l?.freight_per_kg === null || l?.freight_per_kg === undefined ? null : Number(l.freight_per_kg),
            observedDays: obs.length ? obs.reduce((a, b) => a + b, 0) / obs.length : null,
            observedCount: obs.length,
            observedLow: obs.length ? Math.min(...obs) : null,
            observedHigh: obs.length ? Math.max(...obs) : null,
            observedNote: obs.length === 0
              ? "Nothing has been received on this mode, so there is no measured time to set the promise against."
              : null,
          };
        });

        /* What the reorder plan actually ordered against. The supplier's own
           rule is only one of the places a lead time can come from, and when
           they carry none the plan falls back to the part, its group or the
           company standard — which is the most useful thing a buyer can know
           about a supplier with an empty record. */
        const planLead = seesPlan
          ? await store.query<{ source: string | null; lines: number; avg_days: number | null }>(
              `SELECT pl.lead_source AS source, COUNT(*) AS lines, AVG(pl.lead_days) AS avg_days
                 FROM plan_lines pl WHERE pl.supplier_code = ?${scope.clause("pl.location_code")}
                GROUP BY pl.lead_source ORDER BY 2 DESC`, [code, ...scope.params])
          : [];

        /* Receipts carry no supplier of their own, so they are attributed by
           part. Said plainly on the page rather than passed off as a record. */
        const buyRows = await store.query<{ month: string; lines: number; units: number | null; cost_value: number | null }>(
          `SELECT m.month AS month, COUNT(*) AS lines, SUM(m.qty) AS units, SUM(m.cost_value) AS cost_value
             FROM movements m JOIN parts p ON p.part_no = m.part_no
            WHERE p.supplier_code = ? AND m.kind = 'receipt'${scope.clause("m.location_code")}
            GROUP BY m.month ORDER BY m.month`, [code, ...scope.params],
        );
        /* The window the feed actually covers for THIS supplier's parts, in
           THIS reader's scope. A month inside it with no receipt is a month we
           bought nothing from them; a month outside it is a silence, and the
           two are opposite stories told by the same digit. The group's own
           window would be the wrong one: Road Stars reporting in December
           says nothing about whether Al Amoudi bought in December. */
        const feedWindow = await store.one<{ first_day: string | null; last_day: string | null }>(
          `SELECT MIN(m.date) AS first_day, MAX(m.date) AS last_day
             FROM movements m JOIN parts p ON p.part_no = m.part_no
            WHERE p.supplier_code = ?${scope.clause("m.location_code")}`, [code, ...scope.params]);
        const firstMonth = feedWindow?.first_day ? u.monthOf(String(feedWindow.first_day)) : null;
        const lastMonth = feedWindow?.last_day ? u.monthOf(String(feedWindow.last_day)) : null;
        const byMonth = new Map(buyRows.map((r) => [String(r.month), r]));
        const purchases = u.monthsBack(24).map((month) => {
          const hit = byMonth.get(month);
          const reported = firstMonth !== null && lastMonth !== null && month >= firstMonth && month <= lastMonth;
          if (hit) {
            return {
              month, reported: true, lines: Number(hit.lines),
              units: hit.units === null ? null : Number(hit.units),
              costValue: hit.cost_value === null ? null : Number(hit.cost_value),
            };
          }
          return reported
            ? { month, reported: true, lines: 0, units: 0, costValue: 0 }
            : { month, reported: false, lines: null, units: null, costValue: null };
        });

        /* What the reorder plan wants from them, worst first. */
        const riskRows = seesPlan
          ? await store.query<Record<string, unknown>>(
              `SELECT pl.part_no, pl.location_code, l.name AS location_name, p.name AS part_name,
                      pl.urgency, pl.on_hand, pl.on_order, pl.suggested_qty, pl.cover_days,
                      pl.lead_days, pl.lead_source, pl.runs_out_on, pl.reason
                 FROM plan_lines pl
                 JOIN parts p ON p.part_no = pl.part_no
                 JOIN locations l ON l.code = pl.location_code
                WHERE pl.supplier_code = ? AND pl.suggested_qty > 0${scope.clause("pl.location_code")}
                ORDER BY CASE pl.urgency WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
                         pl.cover_days
                LIMIT 100`, [code, ...scope.params])
          : [];
        const riskTotals = seesPlan
          ? await store.query<{ urgency: string; n: number; units: number | null }>(
              `SELECT pl.urgency AS urgency, COUNT(*) AS n, SUM(pl.suggested_qty) AS units
                 FROM plan_lines pl
                WHERE pl.supplier_code = ? AND pl.suggested_qty > 0${scope.clause("pl.location_code")}
                GROUP BY pl.urgency`, [code, ...scope.params])
          : [];

        /* What the record does not carry, named one by one. Most of Al
           Amoudi's suppliers came in off a purchase line and nothing else. */
        const missing: string[] = [];
        if (s.terms === null) missing.push("payment terms");
        if (s.min_order_value === null) missing.push("a minimum order value");
        if (s.contact_name === null && s.contact_email === null) missing.push("a contact");
        if (leads.length === 0) missing.push("a lead time");
        const fromLedgerOnly = s.terms === null && s.min_order_value === null
          && s.contact_name === null && s.contact_email === null && leads.length === 0;

        return {
          supplier: {
            code: s.code, name: s.name, country: s.country, usualMode: s.usual_mode,
            terms: s.terms,
            minOrderValue: s.min_order_value === null ? null : Number(s.min_order_value),
            currency: s.currency, contactName: s.contact_name, contactEmail: s.contact_email,
            active: Number(s.active ?? 1) === 1,
          },
          record: {
            missing,
            note: missing.length === 0 ? null
              : `Nobody has given this supplier ${orList(missing)}.${fromLedgerOnly
                ? " Their whole record came in off a purchase line in the ledger, which names who was bought from and nothing else about them."
                : ""}`,
            fromLedgerOnly,
            countryNote: fromLedgerOnly
              ? "Their country reads AE because a supplier named on a purchase line is taken to be a local one. The ledger does not state it."
              : null,
          },
          leadTimes,
          leadNote: leadTimes.length === 0
            ? "No lead time of any kind is set against this supplier, and nothing has been received from them, so there is nothing to measure. The reorder plan orders against the part, its group or the company standard instead — the table below says which, line by line."
            : null,
          planLead: {
            rows: planLead.map((r) => ({
              source: r.source,
              sourceLabel: sentence((r.source && LEAD_SOURCE_LABELS[r.source as keyof typeof LEAD_SOURCE_LABELS])
                ?? "Not recorded"),
              lines: Number(r.lines),
              avgDays: r.avg_days === null ? null : Math.round(Number(r.avg_days)),
            })),
            note: !seesPlan ? "The reorder plan is not yours to see."
              : planLead.length === 0
                ? "No line of the reorder plan names this supplier, so nothing has been ordered against a lead time of theirs."
                : null,
          },
          deliveries: {
            rows: deliveries,
            received: deliveries.length,
            measuredDays: everyDay.length
              ? Math.round(everyDay.reduce((a, b) => a + b, 0) / everyDay.length) : null,
            lowDays: everyDay.length ? Math.min(...everyDay) : null,
            highDays: everyDay.length ? Math.max(...everyDay) : null,
            late: dated.length === 0 ? null : late.length,
            worstLateDays: late.length ? Math.max(...late.map((d) => d.lateDays ?? 0)) : null,
            datedCount: dated.length,
            note: deliveries.length === 0
              ? "Not one delivery from this supplier has been booked in at a location you may see, so how long they actually take is unknown. It is not a fast supplier and not a slow one — nobody has told us."
              : dated.length === 0
                ? "None of these deliveries carried a date it was due, so there is nothing to call them late against."
                : null,
          },
          openOrders: shipRows
            .filter((r) => r.stage !== "received")
            .map((r) => ({
              ref: r.ref, mode: r.mode, stage: r.stage,
              destination: r.destination, destinationName: r.destination_name,
              orderedOn: r.ordered_on, eta: r.eta,
              qty: r.qty === null ? null : Number(r.qty),
              outstanding: r.qty === null ? null : Number(r.qty) - Number(r.received_qty ?? 0),
              link: u.link("shipment", String(r.ref), String(r.ref)),
            })),
          purchases: {
            months: purchases,
            attribution: "A receipt does not name who it came from, so it is filed to whichever supplier last delivered that part. A part they used to supply carries its older receipts here too.",
            note: buyRows.length === 0
              ? "Nothing has been booked in against their parts at a location you may see."
              : null,
          },
          parts: partRows.map((p) => ({
            partNo: p.part_no, name: p.name, group: p.part_group, status: p.status,
            productionDays: p.production_days,
            link: u.link("part", String(p.part_no), String(p.part_no)),
          })),
          partsTotal: Number(partCount?.n ?? 0),
          risk: {
            rows: riskRows.map((r) => ({
              partNo: r.part_no, partName: r.part_name,
              locationCode: r.location_code, locationName: r.location_name,
              urgency: r.urgency,
              onHand: r.on_hand === null ? null : Number(r.on_hand),
              onOrder: Number(r.on_order ?? 0),
              suggestedQty: Number(r.suggested_qty ?? 0),
              coverDays: r.cover_days === null ? null : Number(r.cover_days),
              leadDays: r.lead_days === null ? null : Number(r.lead_days),
              leadSource: r.lead_source,
              runsOutOn: r.runs_out_on,
              reason: r.reason,
              link: u.link("part", String(r.part_no), String(r.part_no)),
            })),
            lines: riskTotals.reduce((a, r) => a + Number(r.n), 0),
            critical: riskTotals.filter((r) => r.urgency === "critical").reduce((a, r) => a + Number(r.n), 0),
            units: riskTotals.reduce((a, r) => a + Number(r.units ?? 0), 0),
            note: !seesPlan ? "The reorder plan is not yours to see."
              : riskTotals.length === 0
                ? "The plan asks for nothing from this supplier at the locations you may see."
                : null,
          },
          scopedTo: scope.codes === null ? null : scope.codes.length,
          /* A figure is as fresh as the feed it came from. This page is read
             off the movements of this supplier's parts, so it carries their
             last day — 31 October for an Al Amoudi supplier, whatever the
             clock says. */
          asOf: feedWindow?.last_day
            ? String(feedWindow.last_day).slice(0, 10)
            : (await u.asOf(req, "movements")) ?? ctx.todayIso(),
          source: "erp",
        };
      },

      "PUT suppliers/lead-times": async (req) => {
        u.needAny(req, ["settings.manage", "shipments.edit"]);
        const b = (req.body ?? {}) as { supplierCode?: string; mode?: string; productionDays?: number | null; transitDays?: number | null; freightPerKg?: number | null };
        const code = u.str(b.supplierCode), mode = u.str(b.mode);
        if (!code || !mode) bad("Choose a supplier and a mode first.");
        await store.run(
          `INSERT INTO supplier_lead_times (supplier_code, mode, production_days, transit_days, freight_per_kg, source)
           VALUES (?, ?, ?, ?, ?, 'configured')`,
          [code, mode, b.productionDays ?? null, b.transitDays ?? null, b.freightPerKg ?? null],
        );
        await store.run(
          "DELETE FROM supplier_lead_times WHERE supplier_code = ? AND mode = ? AND id NOT IN (SELECT MAX(id) FROM supplier_lead_times WHERE supplier_code = ? AND mode = ?)",
          [code, mode, code, mode],
        );
        ctx.markDirty();
        return { ok: true, message: "Saved. The reorder plan will pick this up within a minute." };
      },

      "PUT suppliers/one": async (req) => {
        u.needAny(req, ["settings.manage", "shipments.edit"]);
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = u.str(b.code);
        if (!code) bad("Choose a supplier first.");
        const allowed: Array<[string, string]> = [
          ["name", "name"], ["country", "country"], ["usualMode", "usual_mode"],
          ["terms", "terms"], ["minOrderValue", "min_order_value"],
          ["contactName", "contact_name"], ["contactEmail", "contact_email"],
        ];
        /* orders are emailed here (POST shipments/email), so it has to be one address */
        if (b.contactEmail && !EMAIL_RE.test(String(b.contactEmail))) bad("That does not look like an email address.");
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        for (const [key, col] of allowed) {
          if (!(key in b)) continue;
          sets.push(`${col} = ?`);
          const v = b[key];
          params.push(v === "" || v === undefined ? null : (v as string | number));
        }
        if (sets.length === 0) bad("Nothing to change.");
        params.push(code);
        await store.run(`UPDATE suppliers SET ${sets.join(", ")} WHERE code = ?`, params);
        return { ok: true, message: "Saved." };
      },
    },
  };
};
