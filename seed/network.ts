/** §12 — the network: CDC, depots, branches, vans, internal locations, and
 *  the vehicle parc that drives demand. */
import { Rng } from "./rng.ts";
import type { SeedPart } from "./catalogue.ts";
import { GROUPS } from "./catalogue.ts";

export interface SeedLocation {
  code: string; name: string; kind: string; internalKind: string | null;
  region: string | null; statedRegion: string | null; city: string | null;
  lat: number | null; lng: number | null; currency: string; timezone: string;
  isHub: number; trackedBalance: number; reportDay: number; openedOn: string;
  suppliesFrom: string | null; active: number;
  sourceStock: string | null; sourceSales: string | null; sourceReturns: string | null;
  stoppedReportingOn: string | null;
}

/* Al Amoudi Auto Spare Parts LLC trades in the UAE, so the demo network is
   the UAE: emirates for regions, real cities, real coordinates. The map page
   plots these, and a branch in Riyadh pricing in AED would be nonsense. */
export const REGIONS = ["Dubai", "Abu Dhabi", "Sharjah", "Northern Emirates", "Al Ain"] as const;

const CITIES: Record<string, Array<[string, number, number]>> = {
  "Dubai": [["Dubai", 25.20, 55.27], ["Al Quoz", 25.14, 55.23], ["Jebel Ali", 25.01, 55.11], ["Deira", 25.27, 55.31]],
  "Abu Dhabi": [["Abu Dhabi", 24.45, 54.38], ["Mussafah", 24.35, 54.50], ["Al Shahama", 24.59, 54.72], ["Ruwais", 24.11, 52.73]],
  "Sharjah": [["Sharjah", 25.35, 55.39], ["Industrial Area", 25.32, 55.43], ["Al Saja'a", 25.33, 55.59], ["Al Dhaid", 25.29, 55.88]],
  "Northern Emirates": [["Ajman", 25.40, 55.48], ["Ras Al Khaimah", 25.79, 55.94], ["Umm Al Quwain", 25.56, 55.55], ["Fujairah", 25.12, 56.33]],
  "Al Ain": [["Al Ain", 24.21, 55.75], ["Al Hayer", 24.03, 55.70], ["Al Yahar", 24.21, 55.60], ["Sweihan", 24.46, 55.34]],
};

export function buildNetwork(rng: Rng, profile: { depots: number; branches: number; vans: number }) {
  const locations: SeedLocation[] = [];
  const base = {
    currency: "AED", timezone: "Asia/Dubai", active: 1,
    sourceStock: "erp", sourceSales: "erp", sourceReturns: "erp",
    stoppedReportingOn: null as string | null,
  };

  locations.push({
    ...base, code: "CDC", name: "Central Distribution Centre", kind: "cdc", internalKind: null,
    region: "Dubai", statedRegion: null, city: "Jebel Ali", lat: 25.01, lng: 55.11,
    isHub: 1, trackedBalance: 1, reportDay: 1, openedOn: "2014-03-01", suppliesFrom: null,
  });

  const depotRegions = ["Dubai", "Abu Dhabi", "Sharjah", "Northern Emirates", "Al Ain"].slice(0, profile.depots);
  depotRegions.forEach((region, i) => {
    const [city, lat, lng] = CITIES[region][0];
    locations.push({
      ...base,
      code: `DP${String(i + 1).padStart(2, "0")}`,
      name: `${region} Depot`,
      kind: "depot", internalKind: null, region, statedRegion: null, city, lat, lng,
      isHub: 0,
      /* §12: one depot whose balance is not tracked in the ERP */
      trackedBalance: i === profile.depots - 1 ? 0 : 1,
      reportDay: rng.int(1, 7),
      openedOn: `201${rng.int(5, 9)}-0${rng.int(1, 9)}-01`,
      suppliesFrom: "CDC",
    });
  });

  const depots = locations.filter((l) => l.kind === "depot");
  for (let i = 0; i < profile.branches; i++) {
    const depot = depots[i % depots.length];
    const region = depot.region as string;
    const [city, lat, lng] = CITIES[region][i % CITIES[region].length];
    /* §12: a few locations whose name says one region and whose record says another */
    const mislabelled = i === 3 || i === 9;
    const statedRegion = mislabelled ? REGIONS[(REGIONS.indexOf(region as never) + 2) % REGIONS.length] : null;
    locations.push({
      ...base,
      code: `BR${String(i + 1).padStart(2, "0")}`,
      /* "Dubai — Dubai Branch" reads like a stutter; in the emirates the
         region and the city are often the same word. */
      name: (statedRegion ?? region) === city
        ? `${city} Branch`
        : `${statedRegion ?? region} — ${city} Branch`,
      kind: "branch", internalKind: null,
      region, statedRegion, city,
      lat: lat + rng.float(-0.12, 0.12), lng: lng + rng.float(-0.12, 0.12),
      isHub: 0, trackedBalance: 1,
      reportDay: rng.int(1, 10),
      openedOn: `20${rng.int(16, 23)}-0${rng.int(1, 9)}-01`,
      suppliesFrom: depot.code,
      /* a couple of branches take their stock from a file, not the ERP */
      sourceStock: i === 2 ? "file" : "erp",
    });
  }

  /* §12: two branches that stopped reporting in month 18 — flagged, not hidden */
  const quiet = locations.filter((l) => l.kind === "branch").slice(-2);
  for (const q of quiet) q.stoppedReportingOn = "month18";

  for (let i = 0; i < profile.vans; i++) {
    const branch = locations.filter((l) => l.kind === "branch")[i % Math.max(1, profile.branches)];
    locations.push({
      ...base,
      code: `VN${String(i + 1).padStart(2, "0")}`,
      name: `Van ${i + 1} — ${branch?.city ?? "Dubai"}`,
      kind: "van", internalKind: null,
      region: branch?.region ?? "Dubai", statedRegion: null, city: branch?.city ?? "Dubai",
      lat: branch?.lat ?? null, lng: branch?.lng ?? null,
      isHub: 0, trackedBalance: 1, reportDay: 1, openedOn: "2022-01-01",
      suppliesFrom: branch?.code ?? "CDC",
    });
  }

  const internal: Array<[string, string, string]> = [
    ["IN-DMG", "Damage hold", "damage"],
    ["IN-CORE", "Core store", "core"],
    ["IN-WAR", "Warranty hold", "warranty"],
    ["IN-PACK", "Packing", "packing"],
  ];
  for (const [code, name, kind] of internal) {
    locations.push({
      ...base, code, name, kind: "internal", internalKind: kind,
      region: "Dubai", statedRegion: null, city: "Jebel Ali", lat: 25.01, lng: 55.11,
      isHub: 0, trackedBalance: 1, reportDay: 1, openedOn: "2014-03-01", suppliesFrom: "CDC",
    });
  }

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
