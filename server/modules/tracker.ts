/** §6 The order tracker. Every day-derived stage is labelled "Estimated from
 *  days since the order, not confirmed", and a disagreement with the stage a
 *  person set is explained in plain words. */
import type { Ctx, ModuleDef } from "../types.ts";

const FLOW = [
  { key: "ordered", label: "Order processing" },
  { key: "production", label: "In production" },
  { key: "transit", label: "In transit" },
  { key: "customs", label: "At customs" },
  { key: "arriving", label: "Arriving" },
] as const;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;

  async function tracked(today: string) {
    const cfg = await store.settings();
    const production = Number(cfg["shipping.productionDays"] ?? 45);
    const seaTransit = Number(cfg["shipping.seaTransitDays"] ?? 20);
    const airTransit = Number(cfg["shipping.airTransitDays"] ?? 5);
    const customsDays = Number(cfg["shipping.customsDays"] ?? 0);
    const arrivingDays = Number(cfg["shipping.arrivingDays"] ?? 0);
    const grace = Number(cfg["shipping.disagreeGraceDays"] ?? 3);

    const rows = await store.query<Record<string, unknown>>(
      `SELECT s.ref, s.supplier_code, sup.name AS supplier_name, s.mode, s.stage, s.destination,
              s.ordered_on, s.eta, s.received_on, s.stage_set_at,
              (SELECT MAX(COALESCE(sl.production_days, 0)) FROM shipment_lines sl WHERE sl.shipment_ref = s.ref) AS slowest_part,
              (SELECT COUNT(*) FROM shipment_lines sl WHERE sl.shipment_ref = s.ref) AS line_count
         FROM shipments s LEFT JOIN suppliers sup ON sup.code = s.supplier_code
        WHERE s.stage <> 'received' ORDER BY COALESCE(s.ordered_on, '9999-12-31')`,
    );

    return rows.map((r) => {
      const orderedOn = r.ordered_on === null ? null : String(r.ordered_on);
      const mode = String(r.mode);
      const transit = mode === "air" ? airTransit : seaTransit;
      const prodDays = Number(r.slowest_part ?? 0) > 0 ? Number(r.slowest_part) : production;
      const total = prodDays + transit + customsDays + arrivingDays;

      if (!orderedOn) {
        return {
          ref: r.ref, supplierCode: r.supplier_code, supplierName: r.supplier_name,
          mode, destination: r.destination, setStage: r.stage, eta: r.eta,
          derivedStage: null, dayX: null, totalDays: null, pctThrough: null,
          expectedArrival: null, daysLate: null, disagreement: null,
          cannotTell: "This order has no order date on record, so we cannot work out where it should be. Add the order date on the shipment.",
          estimated: false, steps: [],
        };
      }
      if (!transit) {
        return {
          ref: r.ref, supplierCode: r.supplier_code, supplierName: r.supplier_name,
          mode, destination: r.destination, setStage: r.stage, eta: r.eta,
          derivedStage: null, dayX: null, totalDays: null, pctThrough: null,
          expectedArrival: null, daysLate: null, disagreement: null,
          cannotTell: `No transit time is set for ${mode}, so we cannot work out where this order should be. Set one under Settings, Shipping and lead times.`,
          estimated: false, steps: [],
        };
      }

      const dayX = u.daysBetween(orderedOn, today);
      const bounds = [
        { key: "ordered", from: 0, to: 1 },
        { key: "production", from: 1, to: prodDays },
        { key: "transit", from: prodDays, to: prodDays + transit },
        { key: "customs", from: prodDays + transit, to: prodDays + transit + customsDays },
        { key: "arriving", from: prodDays + transit + customsDays, to: total },
      ];
      const derived = bounds.find((b) => dayX >= b.from && dayX < Math.max(b.to, b.from + 1))?.key
        ?? (dayX >= total ? "arriving" : "ordered");

      const expectedArrival = u.addDays(orderedOn, total);
      const daysLate = today > expectedArrival ? u.daysBetween(expectedArrival, today) : null;

      const setStage = String(r.stage);
      const order = FLOW.map((f) => f.key) as string[];
      const setIdx = order.indexOf(setStage);
      const derIdx = order.indexOf(derived);
      let disagreement: { kind: string; message: string } | null = null;
      if (setIdx >= 0 && derIdx >= 0 && Math.abs(setIdx - derIdx) >= 1 && (daysLate ?? 0) > grace) {
        disagreement = derIdx > setIdx
          ? { kind: "stage-not-updated",
              message: `The days since the order say this should be ${FLOW[derIdx].label.toLowerCase()}, but it is still marked ${FLOW[setIdx].label.toLowerCase()}. Somebody may not have moved it on.` }
          : { kind: "marked-ahead",
              message: `It is marked ${FLOW[setIdx].label.toLowerCase()}, which is ahead of where the days say it should be. Either it is running early, or the date is wrong.` };
      } else if (daysLate !== null && daysLate > grace && setStage !== "arriving") {
        disagreement = { kind: "not-received",
          message: `It is ${daysLate} days past the date we work out, and has not been marked received.` };
      }

      return {
        ref: r.ref, supplierCode: r.supplier_code, supplierName: r.supplier_name,
        mode, destination: r.destination,
        setStage, eta: r.eta,
        derivedStage: derived,
        derivedLabel: FLOW.find((f) => f.key === derived)?.label ?? derived,
        dayX, totalDays: total,
        pctThrough: Math.min(100, Math.round((dayX / total) * 100)),
        expectedArrival, daysLate,
        disagreement,
        cannotTell: null,
        estimated: true,
        estimatedNote: "Estimated from days since the order, not confirmed.",
        lineCount: Number(r.line_count ?? 0),
        steps: bounds.map((b) => ({
          key: b.key,
          label: FLOW.find((f) => f.key === b.key)?.label ?? b.key,
          fromDay: b.from, toDay: b.to,
          fromDate: u.addDays(orderedOn, b.from),
          toDate: u.addDays(orderedOn, b.to),
          done: dayX >= b.to,
          current: b.key === derived,
        })),
        link: u.link("shipment", String(r.ref), String(r.ref)),
      };
    });
  }

  return {
    action: "tracker",
    routes: {
      "GET tracker/orders": async (req, _res, q) => {
        u.need(req, "shipments.view");
        const today = ctx.todayIso();
        const scope = await u.locationScope(req);
        let rows = await tracked(today);
        if (scope.codes !== null) rows = rows.filter((r) => scope.codes!.includes(String(r.destination)));
        const supplier = u.str(q.supplier);
        if (supplier) rows = rows.filter((r) => r.supplierCode === supplier);
        const destination = u.str(q.destination);
        if (destination) rows = rows.filter((r) => r.destination === destination);
        const stage = u.str(q.stage);
        if (stage) rows = rows.filter((r) => r.derivedStage === stage || r.setStage === stage);
        if (q.problems === "1") rows = rows.filter((r) => r.disagreement !== null || (r.daysLate ?? 0) > 0);

        const tiles = {
          production: rows.filter((r) => r.derivedStage === "production").length,
          transit: rows.filter((r) => r.derivedStage === "transit").length,
          arrivingSoon: rows.filter((r) => r.expectedArrival && r.expectedArrival >= today && r.expectedArrival <= u.addDays(today, 7)).length,
          late: rows.filter((r) => (r.daysLate ?? 0) > 0).length,
          cannotTell: rows.filter((r) => r.cannotTell !== null).length,
        };

        return {
          rows, total: rows.length, tiles, flow: FLOW,
          note: "Where a stage is worked out from the days since the order, it is labelled. A stage somebody set by hand always wins on screen; we only tell you when the two disagree.",
          asOf: await u.asOf(req, "shipments"), source: "shipments",
        };
      },

      "GET tracker/lead-times": async (req) => {
        u.need(req, "shipments.view");
        const rows = await store.query<Record<string, unknown>>(
          `SELECT s.supplier_code, sup.name, s.mode,
                  COUNT(*) AS deliveries,
                  SUM(CASE WHEN s.received_on IS NOT NULL AND s.ordered_on IS NOT NULL THEN 1 ELSE 0 END) AS measured
             FROM shipments s LEFT JOIN suppliers sup ON sup.code = s.supplier_code
            WHERE s.stage = 'received' GROUP BY s.supplier_code, sup.name, s.mode`,
        );
        const actuals = await store.query<{ supplier_code: string; mode: string; ordered_on: string; received_on: string }>(
          "SELECT supplier_code, mode, ordered_on, received_on FROM shipments WHERE received_on IS NOT NULL AND ordered_on IS NOT NULL",
        );
        const promised = await store.query<{ supplier_code: string; mode: string; production_days: number | null; transit_days: number | null }>(
          "SELECT supplier_code, mode, production_days, transit_days FROM supplier_lead_times",
        );

        return {
          rows: rows.map((r) => {
            const mine = actuals.filter((a) => a.supplier_code === r.supplier_code && a.mode === r.mode);
            const days = mine.map((a) => u.daysBetween(a.ordered_on, a.received_on));
            const p = promised.find((x) => x.supplier_code === r.supplier_code && x.mode === r.mode);
            const promisedDays = p ? Number(p.production_days ?? 0) + Number(p.transit_days ?? 0) : null;
            const actual = days.length ? days.reduce((a, b) => a + b, 0) / days.length : null;
            return {
              supplierCode: r.supplier_code, supplierName: r.name, mode: r.mode,
              deliveries: days.length,
              promisedDays: promisedDays || null,
              actualDays: actual,
              difference: actual !== null && promisedDays ? actual - promisedDays : null,
              reason: days.length === 0 ? "No completed delivery on this mode yet, so there is nothing to measure." : null,
            };
          }),
          total: rows.length,
          asOf: await u.asOf(req, "shipments"), source: "shipments",
        };
      },
    },

    api: { tracked },
  };
};
