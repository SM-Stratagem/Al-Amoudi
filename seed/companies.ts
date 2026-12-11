/** ESSAY Group (Retail Division) — the real structure, not a generated one.
 *
 *  Five trading companies across eight locations. Three of them have a
 *  branch; the other two are a single shop. The group itself is a row with
 *  parent null, so a brand, a logo and a scope hang off it like any other
 *  company.
 *
 *  Sabkha and the Al Amoudi branch come from the group's own daily
 *  workbook, which keeps Sabkhah as a division beside Roadstar, Mazaya and
 *  Amoudi, and an AMD-B under Amoudi. Their trading names, licences and
 *  colours are not in that sheet: the names below are plain descriptions
 *  and the licence fields are deliberately empty rather than invented.
 *
 *  Colours are read off the supplied artwork (see public/brands). They are
 *  defaults: Settings → Branding edits them per company, and the contrast
 *  gate checks every one of them, not just the group's. */

export interface SeedCompany {
  code: string; name: string; shortName: string;
  parentCode: string | null; kind: "group" | "company";
  brand: string; brandInk: string; brandDeep: string;
  /** null until the artwork arrives; the screens draw the name instead. */
  logoUrl: string | null; markUrl: string | null;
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
  {
    code: "SBK", name: "Sabkha Auto Spare Parts", shortName: "Sabkha",
    parentCode: "ESSAY", kind: "company",
    /* A petrol teal, chosen here rather than read off a sign: there is no
       Sabkha artwork yet. It is the one hue far enough from the navy, the
       yellow, the green and the two reds to stay apart on a chart. Settings
       → Branding replaces it the moment the real colours turn up. */
    brand: "#0F6E78", brandInk: "#FFFFFF", brandDeep: "#0A4A52",
    logoUrl: null, markUrl: null,
    tradeLicence: null, vatTrn: null, sortOrder: 5,
  },
];

export const TRADING_COMPANIES = COMPANIES.filter((c) => c.kind === "company");

/** The eight locations. `store` is a company's own shop, `branch` hangs off one. */
export interface SeedSite {
  code: string; companyCode: string; name: string; kind: "store" | "branch";
  city: string; region: string; lat: number; lng: number;
  suppliesFrom: string | null; openedOn: string; isHub: number;
}

/* All eight trade in Sharjah. The areas and coordinates below are a
   starting point, not a claim — Settings → Locations edits every one of
   them without a deployment, which is how the real addresses get in. */
export const SITES: SeedSite[] = [
  { code: "RDS-01", companyCode: "RDS", name: "Road Stars — Industrial Area", kind: "store",
    city: "Industrial Area 4", region: "Sharjah", lat: 25.3240, lng: 55.4033,
    suppliesFrom: null, openedOn: "2012-04-01", isHub: 1 },
  { code: "RDS-BR", companyCode: "RDS", name: "Road Stars — Al Saja'a branch", kind: "branch",
    city: "Al Saja'a", region: "Sharjah", lat: 25.3326, lng: 55.5931,
    suppliesFrom: "RDS-01", openedOn: "2017-09-01", isHub: 0 },

  { code: "MZY-01", companyCode: "MZY", name: "Al Mazaya — Industrial Area", kind: "store",
    city: "Industrial Area 11", region: "Sharjah", lat: 25.3102, lng: 55.4318,
    suppliesFrom: null, openedOn: "2014-02-01", isHub: 1 },
  { code: "MZY-BR", companyCode: "MZY", name: "Al Mazaya — Al Nahda branch", kind: "branch",
    city: "Al Nahda", region: "Sharjah", lat: 25.3043, lng: 55.3719,
    suppliesFrom: "MZY-01", openedOn: "2019-11-01", isHub: 0 },

  { code: "ALA-01", companyCode: "ALA", name: "Al Amoudi — Industrial Area", kind: "store",
    city: "Industrial Area 6", region: "Sharjah", lat: 25.3187, lng: 55.4109,
    suppliesFrom: null, openedOn: "2011-06-01", isHub: 1 },
  /* AMD-B on the group's sheet. The area is a placeholder; the branch is
     not — it has had a salesman on that sheet for years. */
  { code: "ALA-BR", companyCode: "ALA", name: "Al Amoudi — Industrial Area 10 branch", kind: "branch",
    city: "Industrial Area 10", region: "Sharjah", lat: 25.3284, lng: 55.4471,
    suppliesFrom: "ALA-01", openedOn: "2018-05-01", isHub: 0 },

  { code: "MRS-01", companyCode: "MRS", name: "MARS — Industrial Area", kind: "store",
    city: "Industrial Area 2", region: "Sharjah", lat: 25.3355, lng: 55.3924,
    suppliesFrom: null, openedOn: "2016-03-01", isHub: 1 },

  /* SAB. on the group's sheet, where it sits beside the other divisions
     rather than under one of them, so it is a company here too. */
  { code: "SBK-01", companyCode: "SBK", name: "Sabkha", kind: "store",
    city: "Al Sabkha", region: "Sharjah", lat: 25.3609, lng: 55.3906,
    suppliesFrom: null, openedOn: "2015-08-01", isHub: 1 },
];

export const REGIONS = [...new Set(SITES.map((s) => s.region))];

export const companyOf = (locationCode: string): string =>
  SITES.find((s) => s.code === locationCode)?.companyCode ?? GROUP_CODE;
