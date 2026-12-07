/** §6 Suppliers — modes, lead-time rules and their source, the drawer. */
import type { Ctx, ModuleDef } from "../types.ts";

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
        const rows = await store.query<Record<string, unknown>>(
          `SELECT s.code, s.name, s.country, s.usual_mode, s.terms, s.min_order_value, s.currency,
                  s.contact_name, s.contact_email, s.active,
                  (SELECT COUNT(*) FROM parts p WHERE p.supplier_code = s.code) AS parts,
                  (SELECT COUNT(*) FROM shipments sh WHERE sh.supplier_code = s.code AND sh.stage <> 'received') AS open_orders,
                  (SELECT COUNT(*) FROM warranty_claims w WHERE w.supplier_code = s.code AND w.status IN ('open','submitted')) AS open_claims
             FROM suppliers s WHERE s.active = 1 ORDER BY s.name LIMIT ? OFFSET ?`, [limit, offset],
        );
        const leads = await store.query<{ supplier_code: string; mode: string; production_days: number | null; transit_days: number | null; source: string; freight_per_kg: number | null }>(
          "SELECT supplier_code, mode, production_days, transit_days, source, freight_per_kg FROM supplier_lead_times",
        );
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM suppliers WHERE active = 1");

        return {
          rows: rows.map((r) => ({
            code: r.code, name: r.name, country: r.country, usualMode: r.usual_mode,
            terms: r.terms,
            minOrderValue: r.min_order_value === null ? null : Number(r.min_order_value),
            currency: r.currency, contactName: r.contact_name, contactEmail: r.contact_email,
            parts: Number(r.parts ?? 0),
            openOrders: Number(r.open_orders ?? 0),
            openClaims: Number(r.open_claims ?? 0),
            leadTimes: leads.filter((l) => l.supplier_code === r.code).map((l) => ({
              mode: l.mode,
              productionDays: l.production_days,
              transitDays: l.transit_days,
              totalDays: l.production_days === null || l.transit_days === null ? null : Number(l.production_days) + Number(l.transit_days),
              source: l.source,
              sourceLabel: l.source === "observed" ? "From deliveries we have measured"
                : l.source === "configured" ? "Set by hand"
                : l.source === "part" ? "From the part" : "From the part group",
              freightPerKg: l.freight_per_kg === null ? null : Number(l.freight_per_kg),
            })),
            link: u.link("supplier", String(r.code), String(r.name)),
          })),
          total: Number(total?.n ?? 0),
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      "GET suppliers/one": async (req, _res, q) => {
        u.needAny(req, ["shipments.view", "settings.manage"]);
        const code = u.str(q.code);
        if (!code) bad("Choose a supplier first.");
        const s = await store.one<Record<string, unknown>>("SELECT * FROM suppliers WHERE code = ?", [code]);
        if (!s) bad("We could not find that supplier.", 404);

        const leads = await store.query<Record<string, unknown>>(
          "SELECT mode, production_days, transit_days, freight_per_kg, source FROM supplier_lead_times WHERE supplier_code = ?", [code]);
        const parts = await store.query<Record<string, unknown>>(
          `SELECT part_no, name, part_group, status, production_days FROM parts WHERE supplier_code = ? ORDER BY part_no LIMIT 200`, [code]);
        const deliveries = await store.query<{ mode: string; ordered_on: string; received_on: string }>(
          "SELECT mode, ordered_on, received_on FROM shipments WHERE supplier_code = ? AND received_on IS NOT NULL AND ordered_on IS NOT NULL", [code]);
        const claims = await store.query<Record<string, unknown>>(
          `SELECT status, COUNT(*) AS n, SUM(COALESCE(credit_expected,0)) AS expected, SUM(COALESCE(credit_received,0)) AS received
             FROM warranty_claims WHERE supplier_code = ? GROUP BY status`, [code]);

        const observed = new Map<string, number[]>();
        for (const d of deliveries) {
          const list = observed.get(d.mode) ?? [];
          list.push(u.daysBetween(d.ordered_on, d.received_on));
          observed.set(d.mode, list);
        }

        return {
          supplier: {
            code: s.code, name: s.name, country: s.country, usualMode: s.usual_mode,
            terms: s.terms,
            minOrderValue: s.min_order_value === null ? null : Number(s.min_order_value),
            currency: s.currency, contactName: s.contact_name, contactEmail: s.contact_email,
          },
          leadTimes: leads.map((l) => {
            const obs = observed.get(String(l.mode)) ?? [];
            return {
              mode: l.mode,
              productionDays: l.production_days,
              transitDays: l.transit_days,
              source: l.source,
              freightPerKg: l.freight_per_kg === null ? null : Number(l.freight_per_kg),
              observedDays: obs.length ? obs.reduce((a, b) => a + b, 0) / obs.length : null,
              observedCount: obs.length,
              observedNote: obs.length === 0 ? "No completed delivery on this mode yet." : null,
            };
          }),
          parts: parts.map((p) => ({
            partNo: p.part_no, name: p.name, group: p.part_group, status: p.status,
            productionDays: p.production_days,
            link: u.link("part", String(p.part_no), String(p.part_no)),
          })),
          warranty: claims.map((c) => ({
            status: c.status, claims: Number(c.n),
            creditExpected: Number(c.expected ?? 0),
            creditReceived: Number(c.received ?? 0),
          })),
          asOf: ctx.todayIso(), source: "erp",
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
