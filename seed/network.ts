/** §12 — the network: the group's seven stores, its internal holds, and
 *  the vehicle parc that drives demand. */
import { Rng } from "./rng.ts";
import type { SeedPart } from "./catalogue.ts";
import { GROUPS } from "./catalogue.ts";
import { SITES, REGIONS as SITE_REGIONS, GROUP_CODE } from "./companies.ts";

export interface SeedLocation {
  code: string; companyCode: string; name: string; kind: string; internalKind: string | null;
  region: string | null; statedRegion: string | null; city: string | null;
  lat: number | null; lng: number | null; currency: string; timezone: string;
  isHub: number; trackedBalance: number; reportDay: number; openedOn: string;
  suppliesFrom: string | null; active: number;
  sourceStock: string | null; sourceSales: string | null; sourceReturns: string | null;
  stoppedReportingOn: string | null;
}

export const REGIONS = SITE_REGIONS;

/* The seven are real and fixed (server/structure.ts). The only generated part of
   the network is the internal holds, which every branch has and nobody
   names differently. */
export function buildNetwork(rng: Rng, _profile: { depots: number; branches: number; vans: number }) {
  const locations: SeedLocation[] = [];
  const base = {
    currency: "AED", timezone: "Asia/Dubai", active: 1,
    sourceStock: "erp", sourceSales: "erp", sourceReturns: "erp",
    stoppedReportingOn: null as string | null,
  };

  for (const site of SITES) {
    locations.push({
      ...base,
      code: site.code, companyCode: site.companyCode, name: site.name,
      kind: site.kind, internalKind: null,
      region: site.region, statedRegion: null, city: site.city,
      lat: site.lat, lng: site.lng,
      isHub: site.isHub,
      trackedBalance: 1,
      reportDay: rng.int(1, 7),
      openedOn: site.openedOn,
      suppliesFrom: site.suppliesFrom,
    });
  }

  /* §12 keeps a few honest imperfections, because real data has them and the
     product's whole point is showing them rather than hiding them. */

  /* one branch whose stock comes from a spreadsheet, not the ERP */
  const mzyBr = locations.find((l) => l.code === "MZY-BR");
  if (mzyBr) mzyBr.sourceStock = "file";

  /* The whole group trades in Sharjah, so there is no region to mislabel.
     The quirk that replaces it is a real one for a group this size: one
     branch whose balance the ERP does not track, so its stock reads
     "not known" rather than a confident wrong number. */
  const rdsBr = locations.find((l) => l.code === "RDS-BR");
  if (rdsBr) rdsBr.trackedBalance = 0;

  /* internal holds, one set per company, so stock in quarantine is still
     somebody's stock */
  const internal: Array<[string, string, string]> = [
    ["DMG", "Damage hold", "damage"],
    ["CORE", "Core store", "core"],
    ["PACK", "Packing", "packing"],
  ];
  for (const site of SITES.filter((x) => x.kind === "store")) {
    for (const [suffix, label, kind] of internal) {
      locations.push({
        ...base,
        code: `${site.companyCode}-${suffix}`,
        companyCode: site.companyCode,
        name: `${label} — ${site.name.split(" — ")[0]}`,
        kind: "internal", internalKind: kind,
        region: site.region, statedRegion: null, city: site.city,
        lat: site.lat, lng: site.lng,
        isHub: 0, trackedBalance: 1, reportDay: 1,
        openedOn: site.openedOn, suppliesFrom: site.code,
      });
    }
  }

  void GROUP_CODE;
  return locations;
}

/* ------------------------------------------------------------- vehicles */

export interface SeedVehicle {
  make: string; model: string; variant: string | null;
  yearFrom: number; yearTo: number; engineCode: string; bodyType: string;
  fuel: string; parcCount: number;
}

const MAKES: Array<[string, string[], number]> = [
  ["Toyota", ["Hilux", "Land Cruiser", "Corolla", "Camry", "Yaris", "Innova"], 26],
  ["Nissan", ["Patrol", "Sunny", "Altima", "Navara", "X-Trail"], 14],
  ["Hyundai", ["Accent", "Elantra", "Sonata", "Tucson", "H-1"], 12],
  ["Isuzu", ["D-Max", "N-Series", "MU-X"], 7],
  ["Mitsubishi", ["L200", "Pajero", "Lancer", "Canter"], 6],
  ["Ford", ["Ranger", "F-150", "Explorer", "Transit"], 6],
  ["Chevrolet", ["Silverado", "Tahoe", "Captiva"], 5],
  ["Kia", ["Rio", "Cerato", "Sportage"], 5],
  ["Mercedes-Benz", ["Actros", "Sprinter", "C-Class"], 4],
  ["MAN", ["TGS", "TGX"], 3],
  ["Volvo", ["FH", "FM"], 3],
  ["Honda", ["Civic", "Accord", "CR-V"], 4],
];

const ENGINES = ["1KD-FTV", "2TR-FE", "1GR-FE", "QD32", "YD25", "D4BH", "4JJ1", "4D56", "P4AT", "OM471", "D2066", "D13K", "R18A", "G4FC", "G4KD"];

export function buildVehicles(rng: Rng, count: number): SeedVehicle[] {
  const out: SeedVehicle[] = [];
  const totalShare = MAKES.reduce((a, [, , s]) => a + s, 0);
  for (const [make, models, share] of MAKES) {
    const want = Math.max(1, Math.round((share / totalShare) * count));
    for (let i = 0; i < want && out.length < count; i++) {
      const model = models[i % models.length];
      const yearFrom = rng.int(2005, 2020);
      const span = rng.int(3, 9);
      out.push({
        make, model,
        variant: rng.chance(0.55) ? rng.pick(["2.4", "2.8 D", "3.0 TD", "4.0 V6", "1.6", "2.0", "5.7 V8"]) : null,
        yearFrom, yearTo: Math.min(2026, yearFrom + span),
        engineCode: rng.pick(ENGINES),
        bodyType: rng.pick(["Pickup", "SUV", "Saloon", "Hatchback", "Van", "Truck"]),
        fuel: rng.weighted([["Petrol", 58], ["Diesel", 40], ["Hybrid", 2]]),
        /* the local parc: what actually drives demand */
        parcCount: Math.round(rng.float(400, 9000) * (share / 10)),
      });
    }
  }
  return out;
}

/**
 * §12 — fitment is a power law: a few parts fit hundreds of vehicles, most
 * fit one to three. Demand then follows the parc through this table.
 */
export function buildFitment(rng: Rng, parts: SeedPart[], vehicles: SeedVehicle[], target: number) {
  const rows: Array<{ partNo: string; vehicleIndex: number }> = [];
  const perPart = new Map<string, number[]>();
  const maxFits = Math.min(vehicles.length, 220);

  /* ~300 parts deliberately left with NO fitment rows, for the check */
  const noFitment = new Set(rng.shuffle(parts.map((p) => p.partNo)).slice(0, Math.max(6, Math.round(parts.length * 0.085))));

  for (const p of parts) {
    if (noFitment.has(p.partNo)) { perPart.set(p.partNo, []); continue; }
    /* a few parts fit hundreds of vehicles; most fit one to three */
    const n = rng.chance(0.09)
      ? rng.int(Math.round(maxFits * 0.3), maxFits)
      : rng.powerLaw(Math.round(maxFits * 0.4), 1.7);
    const picked = new Set<number>();
    /* keep a part's vehicles mostly within one or two makes, as in life */
    const anchor = rng.int(0, vehicles.length - 1);
    for (let i = 0; i < n; i++) {
      const idx = rng.chance(0.7)
        ? Math.max(0, Math.min(vehicles.length - 1, anchor + rng.int(-12, 12)))
        : rng.int(0, vehicles.length - 1);
      picked.add(idx);
    }
    perPart.set(p.partNo, [...picked]);
    for (const v of picked) rows.push({ partNo: p.partNo, vehicleIndex: v });
    if (rows.length > target * 1.4) break;
  }
  return { rows, perPart, noFitment };
}

/** A part's base demand rate from the parc of the vehicles it fits. */
export function demandRateFromParc(
  part: SeedPart,
  vehicleIdxs: number[],
  vehicles: SeedVehicle[],
): number {
  const group = GROUPS.find((g) => g.name === part.group);
  const freq = group?.serviceFrequency ?? 0.2;
  const parc = vehicleIdxs.reduce((a, i) => a + (vehicles[i]?.parcCount ?? 0), 0);
  /* our share of the local aftermarket, roughly */
  const share = 0.00042;
  return (parc * freq * share * part.demandWeight) / 12;
}
