/** ESSAY Group (Retail Division) — the real structure, not a generated one.
 *
 *  Four trading companies across six locations. Two of them have a branch;
 *  the other two are a single shop. The group itself is a row with parent
 *  null, so a brand, a logo and a scope hang off it like any other company.
 *
 *  Colours are read off the supplied artwork (see public/brands). They are
 *  defaults: Settings → Branding edits them per company, and the contrast
 *  gate checks every one of them, not just the group's. */

export interface SeedCompany {
  code: string; name: string; shortName: string;
  parentCode: string | null; kind: "group" | "company";
  brand: string; brandInk: string; brandDeep: string;
  logoUrl: string; markUrl: string;
  tradeLicence: string | null; vatTrn: string | null;
  sortOrder: number;
}

export const GROUP_CODE = "ESSAY";

export const COMPANIES: SeedCompany[] = [
  {
    code: "ESSAY", name: "ESSAY Group (Retail Division)", shortName: "ESSAY Group",
    parentCode: null, kind: "group",
    /* the coral red of the ESSAY wordmark */
    brand: "#DA3B36", brandInk: "#FFFFFF", brandDeep: "#A8241F",
    logoUrl: "/brands/essay.png", markUrl: "/brands/essay-mark.png",
    tradeLicence: null, vatTrn: null, sortOrder: 0,
  },
  {
    code: "RDS", name: "Road Stars Auto Spare Parts Trading L.L.C.", shortName: "Road Stars",
    parentCode: "ESSAY", kind: "company",
    /* the navy of the star, which keeps it apart from the three reds */
    brand: "#2E2481", brandInk: "#FFFFFF", brandDeep: "#231B63",
    logoUrl: "/brands/roadstars.png", markUrl: "/brands/roadstars-mark.png",
    tradeLicence: "DED-RDS-104882", vatTrn: "100412887600003", sortOrder: 1,
  },
  {
    code: "MZY", name: "Al Mazaya Auto Spare Parts LLC", shortName: "Al Mazaya",
    parentCode: "ESSAY", kind: "company",
    /* black on the house yellow, exactly as the sign reads */
    brand: "#FDDE09", brandInk: "#17170A", brandDeep: "#6B5B02",
    logoUrl: "/brands/mazaya.png", markUrl: "/brands/mazaya-mark.png",
    tradeLicence: "DED-MZY-221904", vatTrn: "100553219400003", sortOrder: 2,
  },
  {
    code: "ALA", name: "Al Amoudi Auto Spare Parts LLC", shortName: "Al Amoudi",
    parentCode: "ESSAY", kind: "company",
    brand: "#076633", brandInk: "#FFED00", brandDeep: "#005C2C",
    logoUrl: "/brands/alamoudi.png", markUrl: "/brands/alamoudi-mark.png",
    tradeLicence: "DED-ALA-098117", vatTrn: "100228861100003", sortOrder: 3,
  },
  {
    code: "MRS", name: "MARS Auto Parts Trading LLC", shortName: "MARS",
    parentCode: "ESSAY", kind: "company",
    brand: "#D8261C", brandInk: "#FFFFFF", brandDeep: "#9E1912", 
    logoUrl: "/brands/mars.png", markUrl: "/brands/mars-mark.png",
    tradeLicence: "DED-MRS-331276", vatTrn: "100771336200003", sortOrder: 4,
  },
];

export const TRADING_COMPANIES = COMPANIES.filter((c) => c.kind === "company");

/** The six locations. `store` is a company's own shop, `branch` hangs off one. */
export interface SeedSite {
  code: string; companyCode: string; name: string; kind: "store" | "branch";
  city: string; region: string; lat: number; lng: number;
  suppliesFrom: string | null; openedOn: string; isHub: number;
}

export const SITES: SeedSite[] = [
  { code: "RDS-01", companyCode: "RDS", name: "Road Stars — Deira", kind: "store",
    city: "Deira", region: "Dubai", lat: 25.27, lng: 55.31,
    suppliesFrom: null, openedOn: "2012-04-01", isHub: 1 },
  { code: "RDS-BR", companyCode: "RDS", name: "Road Stars — Sharjah branch", kind: "branch",
    city: "Industrial Area", region: "Sharjah", lat: 25.32, lng: 55.43,
    suppliesFrom: "RDS-01", openedOn: "2017-09-01", isHub: 0 },

  { code: "MZY-01", companyCode: "MZY", name: "Al Mazaya — Al Quoz", kind: "store",
    city: "Al Quoz", region: "Dubai", lat: 25.14, lng: 55.23,
    suppliesFrom: null, openedOn: "2014-02-01", isHub: 1 },
  { code: "MZY-BR", companyCode: "MZY", name: "Al Mazaya — Ajman branch", kind: "branch",
    city: "Ajman", region: "Northern Emirates", lat: 25.40, lng: 55.48,
    suppliesFrom: "MZY-01", openedOn: "2019-11-01", isHub: 0 },

  { code: "ALA-01", companyCode: "ALA", name: "Al Amoudi — Jebel Ali", kind: "store",
    city: "Jebel Ali", region: "Dubai", lat: 25.01, lng: 55.11,
    suppliesFrom: null, openedOn: "2011-06-01", isHub: 1 },

  { code: "MRS-01", companyCode: "MRS", name: "MARS — Mussafah", kind: "store",
    city: "Mussafah", region: "Abu Dhabi", lat: 24.35, lng: 54.50,
    suppliesFrom: null, openedOn: "2016-03-01", isHub: 1 },
];

export const REGIONS = [...new Set(SITES.map((s) => s.region))];

export const companyOf = (locationCode: string): string =>
  SITES.find((s) => s.code === locationCode)?.companyCode ?? GROUP_CODE;
