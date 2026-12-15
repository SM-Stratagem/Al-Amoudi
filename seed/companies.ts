/** ESSAY Group (Retail Division): the real structure, not a generated one.
 *
 *  Four trading companies and seven stores. Road Stars, Al Mazaya and
 *  Al Amoudi each have a main store and a branch; MARS is a single shop.
 *
 *  The lists live in server/structure.ts, which every database is built
 *  from. The generator reads them from there so the test fixture and a real
 *  database cannot disagree about the stores. */
import {
  COMPANIES, GROUP_CODE, SITES, TRADING_COMPANIES,
  type StructureCompany, type StructureSite,
} from "../server/structure.ts";

export { COMPANIES, GROUP_CODE, SITES, TRADING_COMPANIES };
export type SeedCompany = StructureCompany;
export type SeedSite = StructureSite;

export const REGIONS = [...new Set(SITES.map((s) => s.region))];

export const companyOf = (locationCode: string): string =>
  SITES.find((s) => s.code === locationCode)?.companyCode ?? GROUP_CODE;
