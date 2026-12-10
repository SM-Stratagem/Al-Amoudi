/**
 * §12 — demand must look like spare parts, not like electronics.
 *
 *  - intermittent by design: ~60% of parts see under one demand a month
 *  - a Poisson process per part, quantity per hit from a small geometric draw
 *  - fleet customers occasionally place one large multi-line order
 *  - seasonality per group (batteries and cooling in summer, wipers in winter)
 *  - demand follows the vehicle parc through fitment
 *  - a real inventory simulation, so stock genuinely reaches zero
 */
import { Rng, daysInMonth, dayIso, addDays, lastDayOf, companyToday } from "./rng.ts";
import { GROUPS, type SeedPart } from "./catalogue.ts";
import type { SeedLocation, SeedVehicle } from "./network.ts";
import { demandRateFromParc } from "./network.ts";
import type { SeedCustomer } from "./customers.ts";

export interface MovementRow {
  date: string; month: string; partNo: string; locationCode: string;
  kind: string; qty: number; value: number | null; costValue: number | null;
  customerCode: string | null; ref: string | null; source: string;
  returnKind: string | null;
  /* who sold it — set on sales and issues, null on receipts and transfers */
  salesmanCode: string | null;
}

export interface LostSaleRow {
  date: string; month: string; partNo: string | null; freeText: string | null;
  locationCode: string; qty: number; reason: string; customerCode: string | null;
  capturedName: string;
}

export interface StockRow {
  partNo: string; locationCode: string;
  onHand: number | null; onOrder: number; allocated: number;
  countedOn: string | null; lastDemandOn: string | null; lastReceiptOn: string | null;
  carries: number; source: string; asOf: string;
  ageBuckets: Record<string, number>;
  basis: "fifo" | "estimate";
}

export interface CoreRow {
  partNo: string; customerCode: string; locationCode: string;
  soldOn: string; dueQty: number; returnedQty: number; coreCharge: number | null;
  returnedOn: string | null;
}

export interface ClaimRow {
  ref: string; partNo: string; supplierCode: string | null; customerCode: string | null;
  locationCode: string; raisedOn: string; closedOn: string | null; status: string;
  qty: number; creditExpected: number | null; creditReceived: number | null;
}


export interface SimOutput {
  movements: MovementRow[];
  lostSales: LostSaleRow[];
  stock: StockRow[];
  cores: CoreRow[];
  claims: ClaimRow[];
}

const LOST_REASONS: Array<[string, number]> = [
  ["no_stock", 55], ["not_stocked", 25], ["no_fitment_match", 10], ["lead_time", 7], ["price", 3],
];

const COUNTER_NAMES = ["Demo Counter Staff", "Demo Counter Staff 2", "Demo Branch Manager"];

/** Which locations stock which parts: the hub holds everything, depots the
 *  busier half, branches the busiest fifth. That is what an MSL means. */
export function rangeFor(
  parts: SeedPart[],
  locations: SeedLocation[],
  rng: Rng,
): Map<string, string[]> {
  const ranked = [...parts].sort((a, b) => b.demandWeight - a.demandWeight);
  const out = new Map<string, string[]>();
  for (const loc of locations) {
    if (loc.kind === "internal" || loc.kind === "van") { out.set(loc.code, []); continue; }
    /* A store carries the broad range; its branch carries the fast half.
       There is no central warehouse in this group — each company's shop is
       its own hub. */
    const share = loc.kind === "store" ? 0.45 : 0.22;
    const n = Math.max(8, Math.round(ranked.length * share));
    /* mostly the busiest, with a little local variation so branches differ */
    const picked = ranked.slice(0, n).filter(() => rng.chance(0.9));
    const extras = rng.shuffle(ranked.slice(n)).slice(0, Math.round(n * 0.08));
    out.set(loc.code, [...picked.map((p) => p.partNo), ...extras.map((p) => p.partNo)]);
  }
  return out;
}

export function simulate(opts: {
  rng: Rng;
  parts: SeedPart[];
  partIndex: Map<string, SeedPart>;
  locations: SeedLocation[];
  vehicles: SeedVehicle[];
  fitmentByPart: Map<string, number[]>;
  customers: SeedCustomer[];
  months: string[];
  range: Map<string, string[]>;
  /* the counter staff of each location, for attributing a sale */
  salesmenByLocation: Map<string, string[]>;
  onBatch?: (out: SimOutput) => void | Promise<void>;
}): SimOutput {
  const { rng, partIndex, locations, vehicles, fitmentByPart, customers, months, range } = opts;

  const all: SimOutput = { movements: [], lostSales: [], stock: [], cores: [], claims: [] };
  /* A counter has a handful of salesmen; who serves a given customer is
     mostly chance, with one busier than the rest at each shop, because that
     is what the daily sheet actually looks like. */
  const pickSalesman = (locationCode: string): string | null => {
    const team = opts.salesmenByLocation.get(locationCode);
    if (!team || team.length === 0) return null;
    return rng.chance(0.3) ? team[0] : rng.pick(team);
  };
  const groupByName = new Map(GROUPS.map((g) => [g.name, g]));
  const today = months[months.length - 1];
  const todayIso = companyToday();   // the company's today, not UTC's
  const quietFrom = months[Math.min(months.length - 1, 17)];

  const customersByBranch = new Map<string, SeedCustomer[]>();
  for (const c of customers) {
    const list = customersByBranch.get(c.homeBranch) ?? [];
    list.push(c);
    customersByBranch.set(c.homeBranch, list);
  }

  const sizeOf = (loc: SeedLocation) =>
    loc.kind === "store" ? 1 : 0.42;

  let claimSeq = 1;

  for (const loc of locations) {
    const partNos = range.get(loc.code) ?? [];
    if (partNos.length === 0) continue;

    const batch: SimOutput = { movements: [], lostSales: [], stock: [], cores: [], claims: [] };
    const stoppedAt = loc.stoppedReportingOn === "month18" ? quietFrom : null;
    const locCustomers = customersByBranch.get(loc.code) ?? [];
    const sizeFactor = sizeOf(loc);

    for (const partNo of partNos) {
      const part = partIndex.get(partNo);
      if (!part) continue;
      const group = groupByName.get(part.group);
      const baseRate = demandRateFromParc(part, fitmentByPart.get(partNo) ?? [], vehicles) * sizeFactor;
      if (baseRate <= 0.0005) continue;

      /* ---- the inventory simulation ---- */
      const leadDays = (part.productionDays ?? group?.productionDays ?? 45) + (group?.transitDays ?? 20);
      const branchLead = loc.kind === "branch" ? Math.max(2, Math.round(leadDays / 12)) : leadDays;
      const monthlyTarget = Math.max(1, baseRate * (loc.kind === "branch" ? 1.8 : 3.2));
      let onHand = Math.round(monthlyTarget * rng.float(0.4, 2.4));
      let onOrder = 0;
      const arrivals: Array<{ on: string; qty: number }> = [];
      const ageLots: Array<{ on: string; qty: number }> = onHand > 0 ? [{ on: `${months[0]}-01`, qty: onHand }] : [];

      let lastDemandOn: string | null = null;
      let lastReceiptOn: string | null = null;
      let receipts = 0;
      let unfilledRuns = 0;

      for (let mi = 0; mi < months.length; mi++) {
        const month = months[mi];
        if (stoppedAt && month >= stoppedAt) break;     // this branch went quiet

        const launched = !part.launchedOn || part.launchedOn.slice(0, 7) <= month;
        const retired = part.status === "nla" && part.obsoletedOn && part.obsoletedOn.slice(0, 7) < month;
        const season = group?.season[Number(month.slice(5, 7)) - 1] ?? 1;
        const lambda = launched && !retired ? baseRate * season : 0;

        const dim = daysInMonth(month);
        const usable = lastDayOf(month);      // never a date in the future
        /* The month in progress has had fewer days to sell in. Giving it a
           whole month's demand made every "this month against last month"
           read in the product flatter itself — nine days looked like thirty.
           Scale the rate by the days actually elapsed and the comparison
           becomes the one a person would make by hand. */
        const hits = rng.poisson(lambda * (usable / dim));

        for (let h = 0; h < hits; h++) {
          const day = rng.int(1, usable);
          const date = dayIso(month, day);

          /* arrivals land before the day's demand */
          while (arrivals.length && arrivals[0].on <= date) {
            const a = arrivals.shift() as { on: string; qty: number };
            onHand += a.qty; onOrder -= a.qty; receipts++;
            lastReceiptOn = a.on;
            ageLots.push({ on: a.on, qty: a.qty });
            batch.movements.push({
              date: a.on, month: a.on.slice(0, 7), partNo, locationCode: loc.code,
              kind: "receipt", qty: a.qty,
              value: null, costValue: part.cost === null ? null : a.qty * part.cost,
              customerCode: null, ref: `GRN-${month.replace("-", "")}-${rng.int(1000, 9999)}`,
              /* The group's own dashboard puts purchases next to sales for
                 the SAME person: on their counter the man who sells a line
                 is the man who buys it back in. A receipt with no buyer on
                 it leaves half that table empty. */
              source: "erp", returnKind: null, salesmanCode: pickSalesman(loc.code),
            });
          }

          const customer = locCustomers.length && rng.chance(0.82) ? rng.pick(locCustomers) : null;
          /* fleet customers occasionally place one large multi-line order */
          const fleetOrder = customer?.type === "fleet" && rng.chance(0.12);
          const want = fleetOrder ? rng.int(12, 90) : rng.geometric(0.62, 12);

          if (onHand >= want) {
            onHand -= want;
            lastDemandOn = date;
            /* take the oldest lots first, so ageing is honest */
            let left = want;
            while (left > 0 && ageLots.length) {
              const lot = ageLots[0];
              const take = Math.min(left, lot.qty);
              lot.qty -= take; left -= take;
              if (lot.qty <= 0) ageLots.shift();
            }
            const price = customer
              ? part.tradePrice * (1 - (customer.rebatePct ?? 0) / 100)
              : part.listPrice;
            /* every sale belongs to somebody on that counter */
            const soldBy = pickSalesman(loc.code);
            batch.movements.push({
              date, month, partNo, locationCode: loc.code,
              kind: "sale",
              salesmanCode: soldBy,
              qty: -want,
              value: Math.round(price * want * 100) / 100,
              costValue: part.cost === null ? null : Math.round(part.cost * want * 100) / 100,
              customerCode: customer?.code ?? null,
              ref: `INV-${month.replace("-", "")}-${rng.int(10000, 99999)}`,
              source: loc.sourceSales ?? "erp",
              returnKind: null,
            });

            /* cores: a reman part sold against an old unit */
            if (part.isReman && part.coreCharge && customer) {
              const returnedOn = addDays(date, rng.int(3, 50));
              /* a core due back next week is still outstanding today */
              const back = rng.chance(0.7) && returnedOn <= todayIso;
              batch.cores.push({
                partNo, customerCode: customer.code, locationCode: loc.code,
                soldOn: date, dueQty: want,
                returnedQty: back ? want : rng.chance(0.4) ? Math.floor(want / 2) : 0,
                coreCharge: part.coreCharge,
                returnedOn: back ? returnedOn : null,
              });
            }

            /* returns: ~4% are the wrong part coming back.
               A return dated after today has not happened yet. Clamping it
               to today instead piled a month of credit notes onto the
               current date, which doubled this month's returns rate and
               made the month-to-date sales figure read as a collapse. */
            if (rng.chance(0.04)) {
              const rd = addDays(date, rng.int(2, 25));
              if (rd <= todayIso) batch.movements.push({
                date: rd, month: rd.slice(0, 7), partNo, locationCode: loc.code,
                kind: "return", qty: Math.max(1, Math.round(want * rng.float(0.3, 1))),
                value: -Math.round(price * want * 0.9 * 100) / 100,
                costValue: null, customerCode: customer?.code ?? null,
                ref: `CRN-${rd.slice(0, 7).replace("-", "")}-${rng.int(1000, 9999)}`,
                source: "erp", returnKind: "wrong_part", salesmanCode: soldBy,
              });
            }
          } else {
            /* the shelf was empty — this is what makes fill rate non-trivial */
            unfilledRuns++;
            if (loc.kind === "branch" && rng.chance(0.55)) {
              batch.lostSales.push({
                date, month, partNo,
                freeText: null,
                locationCode: loc.code,
                qty: want,
                reason: rng.weighted(LOST_REASONS),
                customerCode: customer?.code ?? null,
                capturedName: rng.pick(COUNTER_NAMES),
              });
            }
          }

          /* a simple order-up-to policy, so orders and arrivals are real */
          const reorderPoint = monthlyTarget * (branchLead / 30) * 1.1;
          if (onHand + onOrder < reorderPoint) {
            const qty = Math.max(
              part.packInner,
              Math.ceil((monthlyTarget * 3 - onHand - onOrder) / part.packInner) * part.packInner,
            );
            if (qty > 0) {
              onOrder += qty;
              arrivals.push({ on: addDays(date, branchLead + rng.int(-4, 12)), qty });
              arrivals.sort((a, b) => a.on.localeCompare(b.on));
            }
          }
        }

        /* an occasional stock count, and the odd negative balance */
        if (rng.chance(0.03)) {
          const adj = rng.int(-3, 3);
          if (adj !== 0) {
            onHand += adj;
            batch.movements.push({
              date: dayIso(month, Math.min(28, usable)), month, partNo, locationCode: loc.code,
              kind: "adjust", qty: adj, value: null, costValue: null,
              customerCode: null, ref: `ADJ-${month.replace("-", "")}`, source: "manual",
              returnKind: null, salesmanCode: null,
            });
          }
        }
      }

      /* ---- the closing position ---- */
      const carries = lastDemandOn !== null || onHand > 0;
      /* §12: some negative stock lines, deliberately */
      if (rng.chance(0.012)) onHand = -rng.int(1, 6);

      const buckets: Record<string, number> = {};
      const end = `${today}-28`;
      for (const lot of ageLots) {
        if (lot.qty <= 0) continue;
        const age = Math.max(0, Math.round((new Date(`${end}T00:00:00Z`).getTime() - new Date(`${lot.on}T00:00:00Z`).getTime()) / 86_400_000));
        const b = age <= 30 ? "0-30" : age <= 90 ? "31-90" : age <= 180 ? "91-180" : age <= 365 ? "181-365" : "365+";
        buckets[b] = (buckets[b] ?? 0) + lot.qty;
      }

      batch.stock.push({
        partNo, locationCode: loc.code,
        /* the untracked depot genuinely reads unknown, never zero */
        onHand: loc.trackedBalance ? onHand : null,
        onOrder, allocated: rng.chance(0.08) ? rng.int(1, 5) : 0,
        countedOn: rng.chance(0.4) ? addDays(`${today}-01`, -rng.int(5, 200)) : null,
        lastDemandOn, lastReceiptOn,
        carries: carries ? 1 : 0,
        source: loc.sourceStock ?? "erp",
        /* the company's day of the month, for the same reason as todayIso */
        asOf: stoppedAt ? `${stoppedAt}-28` : `${today}-${String(Math.min(28, Number(todayIso.slice(8, 10)))).padStart(2, "0")}`,
        ageBuckets: buckets,
        basis: receipts >= 3 ? "fifo" : "estimate",
      });

      void unfilledRuns;
    }

    /* a spread of a very large array overflows the stack, so append in place */
    for (const x of batch.movements) all.movements.push(x);
    for (const x of batch.lostSales) all.lostSales.push(x);
    for (const x of batch.stock) all.stock.push(x);
    for (const x of batch.cores) all.cores.push(x);
    for (const x of batch.claims) all.claims.push(x);
  }

  /* ---- recorded lost sales: top them up to ~12 per branch per month ---- */
  const branches = locations.filter((l) => l.kind === "branch" && !l.stoppedReportingOn);
  const notStocked = opts.parts.filter((p) => p.demandWeight < 0.5);
  for (const b of branches) {
    for (const month of months) {
      const have = all.lostSales.filter((l) => l.locationCode === b.code && l.month === month).length;
      const want = rng.int(8, 16);
      for (let i = have; i < want; i++) {
        const reason = rng.weighted(LOST_REASONS);
        const useFreeText = reason === "not_stocked" || reason === "no_fitment_match";
        const part = useFreeText && rng.chance(0.5) ? null : rng.pick(notStocked.length ? notStocked : opts.parts);
        const dim = lastDayOf(month);
        all.lostSales.push({
          date: dayIso(month, rng.int(1, dim)), month,
          partNo: part?.partNo ?? null,
          freeText: part ? null : `${rng.pick(["Timing kit", "Wheel hub", "Turbo", "Steering rack", "AC compressor", "Injector", "DPF", "Door mirror"])} for ${rng.pick(["Hilux 2016", "Patrol 2019", "D-Max 2018", "Land Cruiser 2014", "Sonata 2021", "Ranger 2020"])}`,
          locationCode: b.code,
          qty: rng.geometric(0.7, 8),
          reason,
          customerCode: rng.chance(0.6) ? rng.pick(customers).code : null,
          capturedName: rng.pick(COUNTER_NAMES),
        });
      }
    }
  }

  return all;
}
