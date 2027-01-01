/**
 * §9 Safety stock, order quantity, lead time and mode advice.
 * Every function explains itself; "Why this quantity?" is generated from here.
 */
import { demandRange } from "./forecast.ts";
import {
  DAYS_PER_MONTH, type MovementClass, type Result, type ShipMode, type Step,
  clamp, stdev, unavailable, zFromServiceLevel,
} from "./types.ts";

export const SERVICE_BY_CLASS: Record<MovementClass, number> = {
  A: 0.98, B: 0.95, C: 0.90, D: 0.85, N: 0.80,
};

/* ----------------------------------------------------------- lead time   */

export type LeadSource = "part" | "part+mode" | "group" | "supplier" | "standard" | "observed";

export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  part: "this part's own total for that mode",
  "part+mode": "this part's production time plus the mode's transit",
  group: "its part group's days",
  supplier: "its supplier's days",
  standard: "the company standard",
  observed: "real delivery times we have measured",
};

export interface LeadInputs {
  mode: ShipMode;
  partTotalDays?: number | null;
  partProductionDays?: number | null;
  groupProductionDays?: number | null;
  groupTransitDays?: number | null;
  supplierProductionDays?: number | null;
  supplierTransitDays?: number | null;
  modeTransitDays?: number | null;
  standardProductionDays: number;
  standardTransitDays: number;
  approvalToOrderDays?: number;
  /** Measured deliveries; used only when enabled and there are enough. */
  observedDays?: number[] | null;
  useObserved?: boolean;
  observedMinimum?: number;
}

export interface LeadTime { days: number; source: LeadSource; sourceLabel: string; steps: Step[] }

/** First rule that applies wins; production and transit resolve separately. */
export function leadTime(i: LeadInputs): LeadTime {
  const steps: Step[] = [];
  const extra = i.approvalToOrderDays ?? 0;

  if (i.useObserved && i.observedDays && i.observedDays.length >= (i.observedMinimum ?? 5)) {
    const avg = i.observedDays.reduce((a, b) => a + b, 0) / i.observedDays.length;
    steps.push({ label: "Real deliveries measured", value: `${i.observedDays.length}` });
    steps.push({ label: "Average time taken", value: days(Math.round(avg)) });
    if (extra) steps.push({ label: "Approval to order", value: `+${days(extra)}` });
    return { days: Math.round(avg + extra), source: "observed", sourceLabel: LEAD_SOURCE_LABELS.observed, steps };
  }

  if (i.partTotalDays != null) {
    steps.push({ label: `This part's own total for ${i.mode}`, value: days(i.partTotalDays) });
    if (extra) steps.push({ label: "Approval to order", value: `+${days(extra)}` });
    return { days: i.partTotalDays + extra, source: "part", sourceLabel: LEAD_SOURCE_LABELS.part, steps };
  }

  const transit = i.modeTransitDays ?? i.groupTransitDays ?? i.supplierTransitDays ?? i.standardTransitDays;

  if (i.partProductionDays != null) {
    steps.push({ label: "This part's production time", value: days(i.partProductionDays) });
    steps.push({ label: `${i.mode} transit`, value: days(transit) });
    if (extra) steps.push({ label: "Approval to order", value: `+${days(extra)}` });
    return { days: i.partProductionDays + transit + extra, source: "part+mode", sourceLabel: LEAD_SOURCE_LABELS["part+mode"], steps };
  }
  if (i.groupProductionDays != null) {
    steps.push({ label: "Its part group's production time", value: days(i.groupProductionDays) });
    steps.push({ label: `${i.mode} transit`, value: days(transit) });
    if (extra) steps.push({ label: "Approval to order", value: `+${days(extra)}` });
    return { days: i.groupProductionDays + transit + extra, source: "group", sourceLabel: LEAD_SOURCE_LABELS.group, steps };
  }
  if (i.supplierProductionDays != null) {
    steps.push({ label: "Its supplier's production time", value: days(i.supplierProductionDays) });
    steps.push({ label: `${i.mode} transit`, value: days(transit) });
    if (extra) steps.push({ label: "Approval to order", value: `+${days(extra)}` });
    return { days: i.supplierProductionDays + transit + extra, source: "supplier", sourceLabel: LEAD_SOURCE_LABELS.supplier, steps };
  }

  steps.push({ label: "Standard production time", value: days(i.standardProductionDays), note: "Nothing more specific is set for this part, group or supplier." });
  steps.push({ label: `${i.mode} transit`, value: days(transit) });
  if (extra) steps.push({ label: "Approval to order", value: `+${days(extra)}` });
  return { days: i.standardProductionDays + transit + extra, source: "standard", sourceLabel: LEAD_SOURCE_LABELS.standard, steps };
}

/* --------------------------------------------- safety stock & order qty  */

export interface OrderInputs {
  dailyDemand: number | null;
  /** Month-to-month variation in demand; null when there is too little history. */
  demandStdev?: number | null;
  forecastErrorPct?: number | null;
  leadDays: number;
  leadDaysStdev?: number | null;
  reviewDays: number;
  movementClass: MovementClass;
  onHand: number | null;
  onOrder: number | null;
  commitments?: number | null;
  packSize?: number | null;
  minOrderQty?: number | null;
  /** For stop-start parts: the part's own months (nulls for months with no figure), so the buffer is read off what
   *  actually happened instead of assumed to be bell-shaped. */
  stopStartHistory?: Array<number | null> | null;
  /** The previous quantity from today's earlier run, so the screen is stable. */
  previousQty?: number | null;
  serviceOverride?: number | null;
}

/* Figures a person reads, so they are written the way a person would say them. */
const units = (n: number, decimals = 0) =>
  `${n.toFixed(decimals)} ${Math.abs(Number(n.toFixed(decimals))) === 1 ? "unit" : "units"}`;
const days = (n: number) => `${n} ${Math.abs(n) === 1 ? "day" : "days"}`;

export interface OrderPlan {
  available: true;
  targetUnits: number;
  safetyUnits: number;
  expectedDemand: number;
  suggestedQty: number;
  coverDays: number | null;
  serviceLevel: number;
  steps: Step[];
  summary: string;
  /** Why this line is needed, in plain words, for the sheet's reason column. */
  reason: string;
}

export function orderPlan(i: OrderInputs): Result<Omit<OrderPlan, "available">> {
  if (i.dailyDemand === null || !Number.isFinite(i.dailyDemand)) {
    return unavailable("We have no demand on record for this part at this location, so we cannot work out how much to order.");
  }
  if (i.onHand === null) {
    return unavailable("This location's balance is not tracked, so we cannot tell how much is already on the shelf.");
  }

  const steps: Step[] = [];
  const service = i.serviceOverride ?? SERVICE_BY_CLASS[i.movementClass];
  const z = zFromServiceLevel(service);
  const window = i.leadDays + i.reviewDays;

  /* A negative balance is a counting error, and it counts as empty everywhere
     else in this product. Treating it as "minus six on the shelf" would order
     six units that nobody needs. */
  const onHandRaw = i.onHand;
  const onHand = Math.max(0, onHandRaw);
  const wasNegative = onHandRaw < 0;

  const expected = i.dailyDemand * window;
  steps.push({ label: "Demand a day", value: units(i.dailyDemand, 2) });
  steps.push({
    label: "Days to cover",
    value: days(window),
    note: `${days(i.leadDays)} to get it here, plus ${days(i.reviewDays)} until we look again.`,
  });
  steps.push({ label: "Expected demand over that time", value: units(expected) });

  /* the target allows for demand noise, forecast error AND lead-time variation */
  const demandSd = i.demandStdev ?? (i.forecastErrorPct != null ? i.dailyDemand * i.forecastErrorPct : null);
  const parts: number[] = [];
  if (demandSd !== null && Number.isFinite(demandSd)) parts.push((demandSd ** 2) * window);
  if (i.leadDaysStdev != null) parts.push((i.dailyDemand ** 2) * (i.leadDaysStdev ** 2));
  const sigma = parts.length ? Math.sqrt(parts.reduce((a, b) => a + b, 0)) : null;

  /* Stop-start demand: most periods see nothing and a few see a large order.
     A bell curve around the average either holds far too little for the
     large order or, with a big enough multiplier, far too much. So the target
     is read off this part's own history: the demand that a period of this
     length stayed under in the service target's share of cases. */
  const own = i.stopStartHistory
    ? demandRange(i.stopStartHistory.map((u, n) => ({ month: String(n), units: u })), Math.max(1, Math.round(window / DAYS_PER_MONTH)))
    : null;

  let safety: number;
  if (own) {
    const k = Math.max(1, Math.round(window / DAYS_PER_MONTH));
    /* the range is for k whole months; a longer window is scaled up, a shorter one is not
       scaled down: a large order arrives whole, not in proportion to the days */
    const covered = own.at(service) * Math.max(1, window / (k * DAYS_PER_MONTH));
    /* never below what the delivery time alone can swing by */
    const leadOnly = i.leadDaysStdev != null ? z * i.dailyDemand * i.leadDaysStdev : 0;
    safety = Math.max(0, covered - expected, leadOnly);
    steps.push({ label: "Service target", value: `${(service * 100).toFixed(0)}%`, note: `Class ${i.movementClass} parts are kept at this level.` });
    steps.push({ label: "Buffer for swings", value: units(safety),
      note: `This part sells in fits and starts. In ${(service * 100).toFixed(0)}% of periods this long, its own history shows demand of ${covered.toFixed(0)} or fewer.` });
  } else if (sigma === null) {
    /* no measured variation: a plain share of the window, and say so */
    safety = expected * 0.25;
    steps.push({ label: "Buffer", value: units(safety), note: "We have too little history to measure how much demand swings, so we hold a quarter of the window as a buffer." });
  } else {
    safety = z * sigma;
    steps.push({ label: "Service target", value: `${(service * 100).toFixed(0)}%`, note: `Class ${i.movementClass} parts are kept at this level.` });
    steps.push({ label: "Buffer for swings", value: units(safety), note: "Covers how much demand and delivery times vary." });
  }

  const target = expected + safety;
  steps.push({ label: "Stock to aim for", value: units(target) });

  const available = onHand + (i.onOrder ?? 0) - (i.commitments ?? 0);
  steps.push({
    label: "Already have or coming",
    value: units(available),
    note: `${onHand} on hand, ${i.onOrder ?? 0} on order${i.commitments ? `, ${i.commitments} promised to customers` : ""}.`
      + (wasNegative ? ` The books say ${onHandRaw}, which is a counting error; a negative shelf counts as empty.` : ""),
  });

  let qty = Math.max(0, target - available);
  const raw = qty;

  let roundedUp = false;
  if (qty > 0 && i.packSize && i.packSize > 1) {
    const packed = Math.ceil(qty / i.packSize) * i.packSize;
    if (packed !== qty) { roundedUp = true; qty = packed; }
    steps.push({ label: "Rounded to a whole pack", value: units(qty), note: `Packs of ${i.packSize}.` });
  } else {
    qty = Math.ceil(qty);
  }

  let raisedToMin = false;
  if (qty > 0 && i.minOrderQty && qty < i.minOrderQty) {
    qty = i.minOrderQty;
    raisedToMin = true;
    steps.push({ label: "Raised to the supplier minimum", value: units(qty) });
  }

  /* a same-day re-plan keeps the earlier quantity unless it moved by more
     than a pack AND 10%, so a buyer's screen does not twitch under them */
  if (i.previousQty != null && i.previousQty > 0) {
    const pack = i.packSize ?? 1;
    const moved = Math.abs(qty - i.previousQty);
    if (moved <= pack || moved < i.previousQty * 0.1) {
      steps.push({ label: "Kept today's earlier figure", value: units(i.previousQty), note: "It barely moved, so the sheet is left as you saw it." });
      qty = i.previousQty;
    }
  }

  const coverDays = i.dailyDemand > 0 ? onHand / i.dailyDemand : null;

  const reason = (() => {
    if (qty === 0) return "Covered. There is enough on hand and on order for the next review.";
    const bits: string[] = [];
    if (coverDays !== null) bits.push(`stock lasts ${Math.round(coverDays)} days, a new order takes ${i.leadDays}`);
    if (raisedToMin) bits.push("raised to the supplier minimum");
    else if (roundedUp && i.packSize) bits.push(`rounded up to a whole pack of ${i.packSize}`);
    if (bits.length === 0) bits.push(`we aim to hold ${Math.round(target)} and have ${Math.round(available)}`);
    return bits.join(", ");
  })();

  steps.push({ label: "Order", value: units(qty) });

  return {
    available: true,
    targetUnits: target,
    safetyUnits: safety,
    expectedDemand: expected,
    suggestedQty: qty,
    coverDays,
    serviceLevel: service,
    steps,
    summary: `Aim for ${units(target)}; ${units(available)} ${Math.round(available) === 1 ? "is" : "are"} on hand or on order, so order ${qty}${raw !== qty ? ` (${Math.round(raw)} before rounding)` : ""}.`,
    reason,
  };
}

/* ------------------------------------------------------------ fill to target */

/** "Fill to target cover" = daily demand x (lead time + target) - on hand - incoming. */
export function fillToTargetCover(i: {
  dailyDemand: number | null;
  leadDays: number;
  targetCoverDays: number;
  onHand: number | null;
  onOrder: number | null;
  packSize?: number | null;
}): number | null {
  if (i.dailyDemand === null || i.onHand === null) return null;
  const want = i.dailyDemand * (i.leadDays + i.targetCoverDays);
  const have = Math.max(0, i.onHand) + (i.onOrder ?? 0);
  const need = Math.max(0, want - have);
  if (need === 0) return 0;
  const pack = i.packSize && i.packSize > 1 ? i.packSize : 1;
  return Math.ceil(need / pack) * pack;
}

/* --------------------------------------------------------- fit to budget */

export interface BudgetLine {
  key: string;
  suggestedQty: number;
  coverDays: number | null;
  leadDays: number;
  packSize?: number | null;
  unitCost?: number | null;
}

export interface BudgetFit {
  lines: Array<{ key: string; qty: number; takenUnits: number; takenValue: number | null }>;
  usedUnits: number;
  usedValue: number | null;
  fullNeedUnits: number;
  fullNeedValue: number | null;
  /** Lines whose cost is unknown, so a money budget cannot include them. */
  unknownCost: string[];
  summary: string;
}

/** Most urgent first (cover minus lead time), in whole packs, until it runs out. */
export function fitToBudget(lines: BudgetLine[], budget: number, unit: "units" | "money"): BudgetFit {
  const urgency = (l: BudgetLine) => (l.coverDays === null ? -Infinity : l.coverDays - l.leadDays);
  const sorted = [...lines].sort((a, b) => urgency(a) - urgency(b));

  const unknownCost = unit === "money" ? lines.filter((l) => l.unitCost == null).map((l) => l.key) : [];
  const fullNeedUnits = lines.reduce((a, l) => a + l.suggestedQty, 0);
  const fullNeedValue = lines.some((l) => l.unitCost == null)
    ? null
    : lines.reduce((a, l) => a + l.suggestedQty * (l.unitCost ?? 0), 0);

  let left = budget;
  const out: BudgetFit["lines"] = [];
  for (const l of sorted) {
    const pack = l.packSize && l.packSize > 1 ? l.packSize : 1;
    const cost = unit === "money" ? l.unitCost : 1;
    if (cost == null || cost <= 0) { out.push({ key: l.key, qty: 0, takenUnits: 0, takenValue: null }); continue; }
    const perPack = pack * cost;
    const packsWanted = Math.ceil(l.suggestedQty / pack);
    const packsAfforded = Math.min(packsWanted, Math.floor(left / perPack));
    const qty = packsAfforded * pack;
    left -= packsAfforded * perPack;
    out.push({
      key: l.key, qty,
      takenUnits: qty,
      takenValue: unit === "money" ? qty * (l.unitCost ?? 0) : null,
    });
  }
  const usedUnits = out.reduce((a, l) => a + l.takenUnits, 0);
  const usedValue = unit === "money" ? out.reduce((a, l) => a + (l.takenValue ?? 0), 0) : null;

  return {
    lines: out, usedUnits, usedValue, fullNeedUnits, fullNeedValue, unknownCost,
    summary: unit === "units"
      ? `${usedUnits.toLocaleString("en-GB")} of ${budget.toLocaleString("en-GB")} units used, against a full need of ${fullNeedUnits.toLocaleString("en-GB")}.`
      : `${(usedValue ?? 0).toLocaleString("en-GB")} of ${budget.toLocaleString("en-GB")} spent${
          unknownCost.length
            ? `; ${unknownCost.length} ${unknownCost.length === 1 ? "line has no cost" : "lines have no cost"} on record and could not be included`
            : ""}.`,
  };
}

/* ------------------------------------------------------------ mode advice */

export interface ModeOption { mode: ShipMode; leadDays: number; freightPerKg: number | null }

export interface ModeAdvice {
  mode: ShipMode;
  arrivesOn: string;
  inTime: boolean;
  reason: string;
  alternatives: Array<{ mode: ShipMode; arrivesOn: string; inTime: boolean; extraFreight: number | null }>;
}

/** The cheapest mode that arrives before stock runs out, else the fastest. */
export function modeAdvice(opts: {
  today: string;
  runsOutOn: string | null;
  options: ModeOption[];
  preference: ShipMode[];
  weightKg?: number | null;
  qty?: number | null;
}): Result<ModeAdvice> {
  if (opts.options.length === 0) return unavailable("No shipping modes are set up for this supplier, so we cannot advise one.");
  const addDays = (iso: string, d: number) => {
    const t = new Date(`${iso}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() + d);
    return t.toISOString().slice(0, 10);
  };
  const ordered = [...opts.options].sort(
    (a, b) => opts.preference.indexOf(a.mode) - opts.preference.indexOf(b.mode),
  );
  const scored = ordered.map((o) => ({
    ...o,
    arrivesOn: addDays(opts.today, o.leadDays),
    inTime: opts.runsOutOn === null ? true : addDays(opts.today, o.leadDays) <= opts.runsOutOn,
  }));

  const chosen = scored.find((s) => s.inTime) ?? [...scored].sort((a, b) => a.leadDays - b.leadDays)[0];
  const base = scored[0];
  const kg = (opts.weightKg ?? 0) * (opts.qty ?? 0);

  return {
    available: true,
    mode: chosen.mode,
    arrivesOn: chosen.arrivesOn,
    inTime: chosen.inTime,
    reason: opts.runsOutOn === null
      ? `No run-out date could be worked out, so the usual mode is advised.`
      : chosen.inTime
        ? `It arrives on ${chosen.arrivesOn}, before stock runs out on ${opts.runsOutOn}.`
        : opts.runsOutOn <= opts.today
          ? `This has already run out. Nothing can arrive in time, so take the fastest we have.`
          : `Nothing arrives before stock runs out on ${opts.runsOutOn}, so take the fastest we have.`,
    alternatives: scored
      .filter((s) => s.mode !== chosen.mode)
      .map((s) => ({
        mode: s.mode,
        arrivesOn: s.arrivesOn,
        inTime: s.inTime,
        extraFreight: s.freightPerKg != null && base.freightPerKg != null && kg > 0
          ? (s.freightPerKg - base.freightPerKg) * kg
          : null,
      })),
  };
}

/* --------------------------------------------------- CDC -> depot, road or VOR */

/** VOR when the region's branch fill rate for that part is below target, or
 *  the depot runs out before road would arrive. Otherwise road. */
export function depotSend(opts: {
  dailyDemand: number | null;
  depotStock: number | null;
  roadDays: number;
  airDays: number;
  targetCoverDays: number;
  branchFillRate: number | null;
  fillRateTarget: number;
  today: string;
}): Result<{ mode: "road" | "vor"; units: number | null; arrivesOn: string; reason: string }> {
  if (opts.dailyDemand === null) {
    return unavailable("There is no demand on record at this main store for this part, so we cannot say how much to send.");
  }
  if (opts.depotStock === null) {
    return unavailable("This main store's balance is not tracked in the ERP, so we cannot tell what it already holds.");
  }
  const addDays = (iso: string, d: number) => {
    const t = new Date(`${iso}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() + d);
    return t.toISOString().slice(0, 10);
  };
  const daysLeft = opts.dailyDemand > 0 ? opts.depotStock / opts.dailyDemand : Infinity;
  const belowTarget = opts.branchFillRate !== null && opts.branchFillRate * 100 < opts.fillRateTarget;
  const tooLate = daysLeft < opts.roadDays;
  const mode: "road" | "vor" = belowTarget || tooLate ? "vor" : "road";
  const days = mode === "vor" ? opts.airDays : opts.roadDays;

  const units = Math.max(0, Math.ceil(opts.dailyDemand * (opts.targetCoverDays + days) - opts.depotStock));

  const reason = mode === "vor"
    ? belowTarget
      ? `Branch fill rate for this part is ${((opts.branchFillRate ?? 0) * 100).toFixed(0)}%, below the ${opts.fillRateTarget}% target, so send it by air.`
      : `The main store runs out in ${Math.round(daysLeft)} days and road takes ${opts.roadDays}, so send it by air.`
    : `Road arrives on ${addDays(opts.today, opts.roadDays)}, in good time, and costs less.`;

  return { available: true, mode, units, arrivesOn: addDays(opts.today, days), reason };
}

export { stdev, clamp, DAYS_PER_MONTH };
