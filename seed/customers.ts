/** §12 — 260 customers across five types, with sites, contacts and credit. */
import { Rng } from "./rng.ts";

export interface SeedCustomer {
  code: string; name: string; type: string; tier: string; region: string;
  creditLimit: number | null; creditUsed: number | null; overdueValue: number | null;
  terms: string; status: string; consignment: number;
  rebatePct: number | null; settlementPct: number | null; commissionPct: number | null;
  /** Not stored: drives the demand simulation. */
  weight: number;
  homeBranch: string;
}

const WORKSHOP = ["Al Faris", "Nahda", "Rayan", "Jamal", "Safa", "Masar", "Qiblah", "Durrah", "Tala", "Nawras", "Shams", "Burj", "Wadi", "Hamra", "Zahra", "Noor", "Rawdah", "Yamama", "Faisaliyah", "Khuzama"];
const SUFFIX = ["Auto Workshop", "Motors", "Garage", "Auto Service", "Car Care", "Trading", "Auto Centre", "Spare Parts", "Fleet Services", "Technical Services"];

export function buildCustomers(
  rng: Rng,
  count: number,
  regions: string[],
  branchCodes: string[],
  ownerIds: number[],
) {
  const mix: Array<[string, number]> = [
    ["workshop", 150], ["garage", 60], ["fleet", 20], ["dealer", 20], ["retail_chain", 10],
  ];
  const total = mix.reduce((a, [, n]) => a + n, 0);

  const customers: SeedCustomer[] = [];
  let i = 0;
  for (const [type, share] of mix) {
    const n = Math.max(1, Math.round((share / total) * count));
    for (let k = 0; k < n && customers.length < count; k++) {
      i++;
      const region = rng.pick(regions);
      const tier = rng.weighted([["A", 18], ["B", 42], ["C", 40]]);
      const weight =
        type === "fleet" ? rng.float(6, 22)
        : type === "retail_chain" ? rng.float(8, 26)
        : type === "dealer" ? rng.float(3, 10)
        : tier === "A" ? rng.float(2.5, 7)
        : tier === "B" ? rng.float(0.8, 2.6)
        : rng.float(0.15, 0.9);

      const limit = rng.chance(0.14) ? null : Math.round(rng.float(20_000, 480_000) / 1000) * 1000;
      const used = limit === null ? null : Math.round(limit * rng.float(0.1, 1.18));

      customers.push({
        code: `C${String(1000 + i)}`,
        name: `${rng.pick(WORKSHOP)} ${rng.pick(SUFFIX)}`,
        type, tier, region,
        creditLimit: limit,
        creditUsed: used,
        overdueValue: used === null ? null : rng.chance(0.25) ? Math.round(used * rng.float(0.05, 0.4)) : 0,
        terms: rng.pick(["Net 30", "Net 45", "Net 60", "Cash"]),
        status: rng.weighted([["active", 78], ["at_risk", 12], ["dormant", 7], ["new", 3]]),
        consignment: type === "retail_chain" && rng.chance(0.4) ? 1 : 0,
        rebatePct: rng.chance(0.4) ? Math.round(rng.float(1, 6) * 10) / 10 : null,
        settlementPct: rng.chance(0.3) ? Math.round(rng.float(0.5, 3) * 10) / 10 : null,
        commissionPct: rng.chance(0.15) ? Math.round(rng.float(1, 4) * 10) / 10 : null,
        weight,
        homeBranch: rng.pick(branchCodes),
      });
    }
  }

  const sites = customers.flatMap((c) => {
    const n = c.type === "retail_chain" ? rng.int(3, 8) : c.type === "fleet" ? rng.int(1, 3) : rng.chance(0.25) ? 2 : 1;
    return Array.from({ length: n }, (_, k) => ({
      customerCode: c.code,
      code: `${c.code}-S${k + 1}`,
      name: k === 0 ? `${c.name} (main)` : `${c.name} — site ${k + 1}`,
      region: c.region,
      city: null as string | null,
    }));
  });

  const contacts = customers.flatMap((c) =>
    Array.from({ length: rng.int(1, 3) }, (_, k) => ({
      customerCode: c.code,
      name: `${rng.pick(["Ahmed", "Mohammed", "Khalid", "Fahad", "Sami", "Yousef", "Omar", "Nasser", "Tariq", "Bandar"])} ${rng.pick(["A.", "S.", "M.", "H.", "K."])}`,
      role: k === 0 ? "Owner" : rng.pick(["Workshop manager", "Buyer", "Accounts", "Storeman"]),
      email: `contact${k + 1}@${c.code.toLowerCase()}.demo`,
      phone: `+9665${rng.int(10000000, 99999999)}`,
      isPrimary: k === 0 ? 1 : 0,
    })),
  );

  void ownerIds;
  return { customers, sites, contacts };
}

export const SUPPLIER_NAMES = [
  "Gulf Parts Trading", "Orient Auto Supply", "Pacific Components", "Meridian Autoparts",
  "Delta Industrial", "Northstar Distribution", "Summit Auto Group", "Horizon Spares",
  "Crescent Trading", "Vertex Components", "Falcon Autoparts", "Oasis Industrial",
  "Pioneer Auto Supply", "Atlas Components", "Nova Distribution", "Keystone Spares",
  "Ridge Auto Supply", "Harbour Components", "Trident Autoparts", "Sable Trading",
  "Cobalt Industrial", "Lattice Components",
] as const;

export function buildSuppliers(rng: Rng, count: number) {
  return SUPPLIER_NAMES.slice(0, count).map((name, i) => ({
    code: `S${String(i + 1).padStart(3, "0")}`,
    name,
    country: rng.pick(["China", "Japan", "Germany", "Turkey", "India", "South Korea", "Thailand", "Italy"]),
    usualMode: rng.weighted([["sea", 80], ["air", 12], ["road", 8]]),
    terms: rng.pick(["FOB", "CIF", "EXW", "DDP"]),
    minOrderValue: rng.chance(0.65) ? Math.round(rng.float(5000, 60000) / 500) * 500 : null,
    currency: rng.pick(["USD", "EUR", "USD", "USD"]),
    contactName: `${rng.pick(["Li", "Chen", "Mehmet", "Klaus", "Ravi", "Jin", "Marco", "Ahmad"])} ${rng.pick(["Wei", "Yilmaz", "Weber", "Kumar", "Park", "Rossi"])}`,
    contactEmail: `sales@${name.toLowerCase().replace(/[^a-z]+/g, "")}.demo`,
  }));
}
