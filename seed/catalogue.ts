/** §12 — the parts catalogue, part groups, brands and supersession chains. */
import { Rng } from "./rng.ts";

export interface GroupDef {
  name: string;
  productionDays: number;
  transitDays: number;
  serviceLevel: number;
  ageingDays: number;
  /** How often a vehicle needs this group, per year. Drives demand from parc. */
  serviceFrequency: number;
  /** Month index 0-11 -> seasonal factor. */
  season: number[];
  unit: string;
  priceBand: [number, number];
  weightBand: [number, number];
  reman: boolean;
}

const flat = () => Array.from({ length: 12 }, () => 1);
const peak = (months: number[], strength = 0.45) =>
  Array.from({ length: 12 }, (_, i) => (months.includes(i) ? 1 + strength : 1 - strength / 2));

/** §5.3 — the 18 groups, each with its own times, service level and ageing. */
export const GROUPS: GroupDef[] = [
  { name: "Filters", productionDays: 30, transitDays: 20, serviceLevel: 0.97, ageingDays: 240, serviceFrequency: 1.6, season: peak([2, 3, 8, 9], 0.25), unit: "EA", priceBand: [18, 140], weightBand: [0.2, 1.4], reman: false },
  { name: "Brakes", productionDays: 45, transitDays: 20, serviceLevel: 0.97, ageingDays: 365, serviceFrequency: 0.55, season: peak([1, 2, 9, 10], 0.22), unit: "SET", priceBand: [90, 850], weightBand: [1.5, 12], reman: false },
  { name: "Suspension & Steering", productionDays: 50, transitDays: 20, serviceLevel: 0.95, ageingDays: 365, serviceFrequency: 0.22, season: flat(), unit: "EA", priceBand: [110, 1400], weightBand: [1.2, 14], reman: false },
  { name: "Engine & Timing", productionDays: 55, transitDays: 20, serviceLevel: 0.95, ageingDays: 365, serviceFrequency: 0.18, season: flat(), unit: "SET", priceBand: [150, 2600], weightBand: [0.6, 9], reman: true },
  { name: "Transmission & Clutch", productionDays: 60, transitDays: 20, serviceLevel: 0.93, ageingDays: 540, serviceFrequency: 0.09, season: flat(), unit: "SET", priceBand: [320, 4200], weightBand: [4, 22], reman: true },
  { name: "Cooling & Heating", productionDays: 45, transitDays: 20, serviceLevel: 0.96, ageingDays: 300, serviceFrequency: 0.3, season: peak([4, 5, 6, 7], 0.6), unit: "EA", priceBand: [90, 1500], weightBand: [0.8, 11], reman: false },
  { name: "Electrical & Sensors", productionDays: 40, transitDays: 20, serviceLevel: 0.95, ageingDays: 300, serviceFrequency: 0.26, season: flat(), unit: "EA", priceBand: [55, 1700], weightBand: [0.1, 3] , reman: true },
  { name: "Batteries", productionDays: 25, transitDays: 25, serviceLevel: 0.98, ageingDays: 120, serviceFrequency: 0.34, season: peak([5, 6, 7], 0.75), unit: "EA", priceBand: [180, 900], weightBand: [12, 26], reman: false },
  { name: "Ignition & Glow", productionDays: 35, transitDays: 20, serviceLevel: 0.96, ageingDays: 300, serviceFrequency: 0.42, season: peak([10, 11, 0], 0.3), unit: "SET", priceBand: [40, 520], weightBand: [0.1, 1.2], reman: false },
  { name: "Fuel System", productionDays: 55, transitDays: 20, serviceLevel: 0.94, ageingDays: 365, serviceFrequency: 0.13, season: flat(), unit: "EA", priceBand: [160, 3200], weightBand: [0.4, 7], reman: true },
  { name: "Exhaust & Emissions", productionDays: 50, transitDays: 25, serviceLevel: 0.92, ageingDays: 420, serviceFrequency: 0.1, season: flat(), unit: "EA", priceBand: [220, 3800], weightBand: [3, 18], reman: false },
  { name: "Body & Trim", productionDays: 40, transitDays: 25, serviceLevel: 0.9, ageingDays: 540, serviceFrequency: 0.12, season: flat(), unit: "EA", priceBand: [70, 2400], weightBand: [0.5, 24], reman: false },
  { name: "Glass & Mirrors", productionDays: 35, transitDays: 30, serviceLevel: 0.9, ageingDays: 540, serviceFrequency: 0.09, season: flat(), unit: "EA", priceBand: [120, 1900], weightBand: [1.5, 18], reman: false },
  { name: "Lighting", productionDays: 35, transitDays: 20, serviceLevel: 0.94, ageingDays: 365, serviceFrequency: 0.21, season: peak([10, 11, 0, 1], 0.4), unit: "EA", priceBand: [45, 2200], weightBand: [0.2, 6], reman: false },
  { name: "Wipers & Washers", productionDays: 25, transitDays: 20, serviceLevel: 0.97, ageingDays: 180, serviceFrequency: 0.7, season: peak([10, 11, 0, 1], 0.55), unit: "SET", priceBand: [28, 190], weightBand: [0.1, 0.9], reman: false },
  { name: "Lubricants & Fluids", productionDays: 20, transitDays: 25, serviceLevel: 0.98, ageingDays: 150, serviceFrequency: 1.9, season: peak([2, 3, 8, 9], 0.2), unit: "L", priceBand: [14, 160], weightBand: [0.9, 20], reman: false },
  { name: "Tyres & Wheels", productionDays: 30, transitDays: 30, serviceLevel: 0.93, ageingDays: 300, serviceFrequency: 0.28, season: peak([4, 5, 6], 0.3), unit: "EA", priceBand: [220, 1600], weightBand: [8, 26], reman: false },
  { name: "Consumables & Workshop", productionDays: 20, transitDays: 20, serviceLevel: 0.96, ageingDays: 180, serviceFrequency: 2.4, season: flat(), unit: "EA", priceBand: [6, 220], weightBand: [0.05, 4], reman: false },
];

export const BRANDS = [
  { name: "Mahle", kind: "OES" }, { name: "Bosch", kind: "OES" }, { name: "Denso", kind: "OES" },
  { name: "Valeo", kind: "OES" }, { name: "Sachs", kind: "OES" }, { name: "Febi", kind: "aftermarket" },
  { name: "Blue Print", kind: "aftermarket" }, { name: "Nipparts", kind: "aftermarket" },
  { name: "Brembo", kind: "OES" }, { name: "NGK", kind: "OES" }, { name: "Gates", kind: "OES" },
  { name: "Mann", kind: "OES" }, { name: "Genuine", kind: "OEM" }, { name: "Ryco", kind: "aftermarket" },
] as const;

/** Sub-groups keep the catalogue readable and give the filters something real. */
const SUB_GROUPS: Record<string, string[]> = {
  "Filters": ["Oil filter", "Air filter", "Cabin filter", "Fuel filter"],
  "Brakes": ["Brake pads", "Brake discs", "Brake shoes", "Calipers", "Brake hoses"],
  "Suspension & Steering": ["Shock absorber", "Control arm", "Ball joint", "Tie rod", "Bush kit"],
  "Engine & Timing": ["Timing belt kit", "Water pump", "Gasket set", "Piston ring", "Engine mount"],
  "Transmission & Clutch": ["Clutch kit", "Flywheel", "CV joint", "Drive shaft", "Gearbox mount"],
  "Cooling & Heating": ["Radiator", "Thermostat", "Compressor", "Condenser", "Blower motor"],
  "Electrical & Sensors": ["Oxygen sensor", "ABS sensor", "Alternator", "Starter motor", "Crank sensor"],
  "Batteries": ["12V battery", "AGM battery", "Heavy duty battery"],
  "Ignition & Glow": ["Spark plug", "Glow plug", "Ignition coil", "Plug lead set"],
  "Fuel System": ["Fuel pump", "Injector", "Fuel rail", "High pressure pump"],
  "Exhaust & Emissions": ["Catalytic converter", "Muffler", "EGR valve", "DPF", "Exhaust manifold"],
  "Body & Trim": ["Bumper", "Grille", "Door handle", "Fender liner", "Bonnet hinge"],
  "Glass & Mirrors": ["Windscreen", "Door mirror", "Side glass", "Mirror glass"],
  "Lighting": ["Headlamp", "Tail lamp", "Fog lamp", "Bulb set", "Indicator"],
  "Wipers & Washers": ["Wiper blade", "Wiper arm", "Washer pump", "Washer nozzle"],
  "Lubricants & Fluids": ["Engine oil", "Gear oil", "Coolant", "Brake fluid", "ATF"],
  "Tyres & Wheels": ["Tyre", "Alloy wheel", "Wheel bearing", "Wheel nut set"],
  "Consumables & Workshop": ["Cable tie pack", "Grease", "Cleaner", "Sealant", "Shop towel"],
};

export interface SeedPart {
  partNo: string;
  name: string;
  group: string;
  subGroup: string;
  brand: string;
  oemRefs: string;
  barcode: string | null;
  unit: string;
  packInner: number;
  packOuter: number;
  weightKg: number | null;
  volumeM3: number | null;
  hazmat: number;
  supplierCode: string | null;
  listPrice: number;
  tradePrice: number;
  cost: number | null;
  coreCharge: number | null;
  isReman: number;
  status: string;
  supersededBy: string | null;
  movementClass: string | null;
  launchedOn: string | null;
  obsoletedOn: string | null;
  productionDays: number | null;
  /** Not stored: used by the demand simulation. */
  demandWeight: number;
}

const PREFIX: Record<string, string> = {
  "Filters": "FL", "Brakes": "BR", "Suspension & Steering": "SU", "Engine & Timing": "EN",
  "Transmission & Clutch": "TR", "Cooling & Heating": "CO", "Electrical & Sensors": "EL",
  "Batteries": "BT", "Ignition & Glow": "IG", "Fuel System": "FU", "Exhaust & Emissions": "EX",
  "Body & Trim": "BO", "Glass & Mirrors": "GL", "Lighting": "LT", "Wipers & Washers": "WW",
  "Lubricants & Fluids": "LU", "Tyres & Wheels": "TY", "Consumables & Workshop": "CN",
};

export function buildCatalogue(rng: Rng, count: number, supplierCodes: string[], firstMonth: string) {
  const parts: SeedPart[] = [];
  const perGroup = Math.max(4, Math.floor(count / GROUPS.length));

  for (const g of GROUPS) {
    const subs = SUB_GROUPS[g.name];
    const n = g.name === "Consumables & Workshop" ? Math.floor(perGroup * 0.6) : perGroup;
    for (let i = 0; i < n; i++) {
      const brand = rng.pick(BRANDS);
      const sub = rng.pick(subs);
      const seq = String(parts.length + 1001).padStart(5, "0");
      const partNo = `${PREFIX[g.name]}-${seq}`;
      const list = Math.round(rng.float(g.priceBand[0], g.priceBand[1]) * 100) / 100;
      const trade = Math.round(list * rng.float(0.80, 0.92) * 100) / 100;
      /* The group's own workbook puts purchases at 80 to 90 per cent of
         sales and carries a purchase cap of 0.8, which is a trade running
         on fifteen to twenty-five points, not sixty. Costing parts at half
         of trade made every margin on every screen roughly three times
         what this business actually earns.
         §12: no cost on ~15% of parts, so cost gating has a genuine unknown */
      const cost = rng.chance(0.15) ? null : Math.round(trade * rng.float(0.78, 0.90) * 100) / 100;
      const reman = g.reman && rng.chance(0.34);
      /* a power-law demand weight: ~8% of parts carry ~50% of the lines */
      const demandWeight = rng.chance(0.08) ? rng.float(8, 40) : rng.chance(0.32) ? rng.float(1, 4) : rng.float(0.05, 0.9);

      parts.push({
        partNo,
        name: `${sub} ${brand.name} ${rng.int(100, 999)}`,
        group: g.name,
        subGroup: sub,
        brand: brand.name,
        oemRefs: Array.from({ length: rng.int(0, 3) }, () => `${rng.int(10, 99)}${String.fromCharCode(65 + rng.int(0, 25))}${rng.int(10000, 99999)}`).join(","),
        barcode: null,                              // filled below, with deliberate gaps
        unit: g.unit,
        packInner: rng.pick([1, 1, 1, 2, 4, 6, 12]),
        packOuter: rng.pick([1, 6, 12, 24]),
        weightKg: rng.chance(0.06) ? null : Math.round(rng.float(g.weightBand[0], g.weightBand[1]) * 100) / 100,
        volumeM3: Math.round(rng.float(0.0008, 0.09) * 10000) / 10000,
        hazmat: g.name === "Lubricants & Fluids" || g.name === "Batteries" ? 1 : 0,
        supplierCode: rng.chance(0.06) ? null : rng.pick(supplierCodes),
        listPrice: list,
        tradePrice: trade,
        cost,
        coreCharge: reman ? Math.round(trade * rng.float(0.2, 0.45)) : null,
        isReman: reman ? 1 : 0,
        status: "current",
        supersededBy: null,
        movementClass: null,
        launchedOn: null,
        obsoletedOn: null,
        productionDays: rng.chance(0.25) ? g.productionDays + rng.int(-8, 18) : null,
        demandWeight,
      });
    }
  }

  /* ---- barcodes, with the deliberate gaps the quality checks need ---- */
  const seenBarcodes = new Set<string>();
  for (const p of parts) {
    if (rng.chance(0.05)) continue;                       // missing barcode
    if (rng.chance(0.012) && seenBarcodes.size > 0) {     // duplicate barcode
      p.barcode = [...seenBarcodes][rng.int(0, seenBarcodes.size - 1)];
      continue;
    }
    if (rng.chance(0.008)) { p.barcode = `62${rng.int(10000, 99999)}`; continue; }  // invalid length
    const bc = `62${String(rng.int(1000000000, 9999999999)).slice(0, 11)}`;
    p.barcode = bc;
    seenBarcodes.add(bc);
  }

  /* ---- a core charge missing on some reman parts, for the check ---- */
  for (const p of parts) {
    if (p.isReman && rng.chance(0.08)) p.coreCharge = null;
  }

  return parts;
}

/**
 * §12 — supersession chains of depth 1-4, plus a few that LOOP so the data
 * quality check has something real to catch.
 */
export function buildSupersession(rng: Rng, parts: SeedPart[], chainCount: number, months: string[]) {
  const byGroup = new Map<string, SeedPart[]>();
  for (const p of parts) {
    const list = byGroup.get(p.group) ?? [];
    list.push(p);
    byGroup.set(p.group, list);
  }

  const used = new Set<string>();
  let made = 0;

  for (const [, list] of byGroup) {
    const pool = rng.shuffle(list.filter((p) => !used.has(p.partNo)));
    let i = 0;
    while (i < pool.length && made < chainCount) {
      const depth = rng.weighted([[2, 55], [3, 28], [4, 12], [5, 5]]);
      const chain = pool.slice(i, i + depth);
      i += depth;
      if (chain.length < 2) break;
      for (const c of chain) used.add(c.partNo);

      /* mid-history supersession, so chains carry demand on both sides */
      for (let k = 0; k < chain.length - 1; k++) {
        chain[k].supersededBy = chain[k + 1].partNo;
        chain[k].status = "superseded";
        const when = months[Math.floor(months.length * rng.float(0.25, 0.8))];
        chain[k].obsoletedOn = `${when}-15`;
      }
      const head = chain[chain.length - 1];
      head.status = rng.weighted([["current", 78], ["obsolete", 12], ["nla", 7], ["upcoming", 3]]);
      if (head.status === "upcoming") {
        head.launchedOn = `${months[months.length - 1]}-20`;
      }
      made++;
      if (made >= chainCount) break;
    }
    if (made >= chainCount) break;
  }

  /* ---- three deliberate loops ---- */
  const loopers = rng.shuffle(parts.filter((p) => !used.has(p.partNo))).slice(0, 9);
  const loops: string[][] = [];
  for (let k = 0; k + 2 < loopers.length; k += 3) {
    const [a, b, c] = [loopers[k], loopers[k + 1], loopers[k + 2]];
    a.supersededBy = b.partNo; a.status = "superseded";
    b.supersededBy = c.partNo; b.status = "superseded";
    c.supersededBy = a.partNo; c.status = "superseded";
    loops.push([a.partNo, b.partNo, c.partNo]);
  }

  /* ---- a handful of obsolete and NLA parts outside any chain ---- */
  for (const p of parts) {
    if (p.status !== "current" || used.has(p.partNo)) continue;
    if (rng.chance(0.03)) { p.status = "obsolete"; p.obsoletedOn = `${rng.pick(months)}-10`; }
    else if (rng.chance(0.012)) { p.status = "nla"; p.obsoletedOn = `${rng.pick(months)}-10`; }
    else if (rng.chance(0.015)) { p.status = "upcoming"; p.launchedOn = `${months[months.length - 1]}-25`; }
  }

  return { chains: made, loops };
}
