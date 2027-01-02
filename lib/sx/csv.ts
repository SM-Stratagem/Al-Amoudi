/** CSV text for a download, shared by the server export and the table buttons. */

/* A spreadsheet runs a cell that starts = + - @ (or a tab / return) as a
   formula, so such text is given a leading apostrophe. Plain figures
   ("-12", "+5.4%", "-1,234.00") stay as they are. */
const FORMULA = /^[=+\-@\t\r]/;
const FIGURE = /^[+-]?[\d,]*\.?\d+%?$/;

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (typeof v === "string" && FORMULA.test(s) && !FIGURE.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvLines = (rows: unknown[][]): string => rows.map((r) => r.map(csvCell).join(",")).join("\n");
