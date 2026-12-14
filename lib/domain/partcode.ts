/**
 * One part number, one code.
 *
 * Al Amoudi's catalogue held 41-110, 41-110., 41-110* and 41-110... as four
 * separate parts, each with its own shelf balance: one copy read negative
 * while another held the stock, and the reorder plan bought against a
 * fraction of the demand. 119 such codes were folded into 108 part numbers,
 * and 351 units came back from the wrong code onto the right one.
 *
 * Two codes are the same part when they match on letters and digits alone.
 * The punctuation in these numbers is somebody's keystroke, not meaning:
 * 20765678T and 20765678-T are both HOSE ASM HTR, 1947405*8 and 19474058
 * are both the thermostat. A difference in the letters or digits themselves
 * IS meaning — 20765678T and 20765678 are two different parts — so the rule
 * goes no further than punctuation.
 *
 * This is the one place that rule lives. scripts/merge-duplicate-parts.ts
 * applies it to the catalogue after the fact; server/modules/quality.ts
 * counts the breakages with a REPLACE chain, because neither SQL engine has
 * a portable regex. Both can be moved onto bareCode() here.
 */

/** Letters and digits only, upper case: what the storeman reads off the box. */
export function bareCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Marks in a code that are neither a letter nor a digit. */
export function strayMarks(code: string): number {
  return code.length - bareCode(code).length;
}

/**
 * Are these two codes the same part? A code with nothing in it but
 * punctuation is nobody's part number, so it matches nothing, itself
 * included.
 */
export function sameCode(a: string, b: string): boolean {
  const bare = bareCode(a);
  return bare.length > 0 && bare === bareCode(b);
}

export interface CatalogueCode {
  partNo: string;
  /** "superseded" means this code lost a merge and hands on to another. */
  status?: string | null;
  supersededBy?: string | null;
}

/**
 * The catalogue, keyed by bare form, pointing at the code to file against.
 * A live code beats a superseded one; a superseded code hands on to the one
 * that replaced it. Where two live codes share a bare form — the catalogue
 * has not been merged yet — the cleanest wins: fewest stray marks, then the
 * shortest, then alphabetical, so the answer never depends on row order.
 */
export function indexByBareCode(codes: Iterable<CatalogueCode>): Map<string, string> {
  const groups = new Map<string, CatalogueCode[]>();
  for (const c of codes) {
    const bare = bareCode(c.partNo);
    if (!bare) continue;
    const list = groups.get(bare);
    if (list) list.push(c); else groups.set(bare, [c]);
  }

  const cleanest = (a: CatalogueCode, b: CatalogueCode) =>
    strayMarks(a.partNo) - strayMarks(b.partNo)
    || a.partNo.length - b.partNo.length
    || a.partNo.localeCompare(b.partNo);

  const index = new Map<string, string>();
  for (const [bare, list] of groups) {
    const live = list.filter((c) => c.status !== "superseded");
    if (live.length > 0) {
      index.set(bare, [...live].sort(cleanest)[0].partNo);
    } else {
      const best = [...list].sort(cleanest)[0];
      index.set(bare, best.supersededBy ?? best.partNo);
    }
  }
  return index;
}

/**
 * The part an incoming code belongs to, when it is only a new spelling of
 * one we already hold. Returns null when the code is new, or when it is
 * already the catalogue's own spelling and needs no decision.
 */
export function matchPartCode(code: string, index: Map<string, string>): { partNo: string; bare: string } | null {
  const bare = bareCode(code);
  if (!bare) return null;
  const partNo = index.get(bare);
  if (!partNo || partNo === code) return null;
  return { partNo, bare };
}
