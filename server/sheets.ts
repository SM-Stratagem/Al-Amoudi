/**
 * Spreadsheets, read without a dependency.
 *
 * Every file a customer's ERP hands over arrives as one of four things, and
 * this reads all four into the same shape — sheets of rows of cells:
 *
 *  - .xlsx            a zip of XML. node:zlib inflates the one method it uses.
 *  - .xls, Excel 97+  BIFF8 records inside an OLE2 compound file.
 *  - .xls, Excel 5    BIFF5, the same container, single-byte text.
 *  - .xls, Excel 2–4  BIFF2–4 records with NO container at all — a bare
 *                     record stream. Crystal Reports writes its "Excel"
 *                     export this way, which is why the Al Amoudi ledger
 *                     defeated every Node reader and had to go through
 *                     LibreOffice on a Mac. It is the simplest of the four.
 *  - .csv             text, as a fallback.
 *
 * A number is a number and a string is a string; nothing is reformatted, so
 * a value that is wrong in the file arrives here exactly as wrong, to be
 * dealt with by whoever knows what it should have been.
 *
 * ponytail: no encrypted workbooks, no zip64, no shared formulas' text in
 * .xls (their cached results ARE read, which is what an import wants).
 */
import { inflateRawSync } from "node:zlib";

export type CellValue = string | number | boolean | null;

export interface Sheet {
  name: string;
  /** Dense rows, row 0 first. A missing cell is null. */
  rows: CellValue[][];
  /** Formula text by "row,col", where the format keeps it (xlsx only). */
  formulas: Map<string, string>;
}

export interface Workbook {
  format: "xlsx" | "xls-biff8" | "xls-biff5" | "xls-biff4" | "xls-biff3" | "xls-biff2" | "csv";
  sheets: Sheet[];
}

export class SheetError extends Error {}

export function readWorkbook(input: Uint8Array): Workbook {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.length < 8) throw new SheetError("That file is empty.");
  if (buf.readUInt32LE(0) === 0x04034b50) return readXlsx(buf);
  if (buf.readUInt32LE(0) === 0xe011cfd0 && buf.readUInt32LE(4) === 0xe11ab1a1) return readCompound(buf);
  const first = buf.readUInt16LE(0);
  if (first === 0x0009 || first === 0x0209 || first === 0x0409 || first === 0x0809) {
    return readBiffStream(buf, "Sheet1");
  }
  /* Anything else had better be text. A PDF or an image is said plainly. */
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") {
    throw new SheetError("That is a PDF. Export the report as Excel or CSV instead — a PDF is a picture of the figures, not the figures.");
  }
  const text = buf.toString("utf8");
  if (/[\u0000-\u0008]/.test(text.slice(0, 2000))) {
    throw new SheetError("That file is not a spreadsheet we can read. Use .xlsx, .xls or .csv.");
  }
  return { format: "csv", sheets: [{ name: "Sheet1", rows: parseCsv(text), formulas: new Map() }] };
}

/* ================================================================ csv */

export function parseCsv(text: string): CellValue[][] {
  const out: CellValue[][] = [];
  let row: CellValue[] = [], cell = "", quoted = false;
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); out.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

/* =============================================================== xlsx */

function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66_000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new SheetError("That .xlsx is damaged: it has no table of contents.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new SheetError("That .xlsx is damaged.");
    const flags = buf.readUInt16LE(p + 8);
    if (flags & 1) throw new SheetError("That workbook is password-protected. Save a copy without the password and upload that.");
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const local = buf.readUInt32LE(p + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compressed);
    if (method !== 0 && method !== 8) throw new SheetError(`That workbook uses a compression we cannot read (${name}).`);
    out.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const unescapeXml = (s: string) => s
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, "&");

const colIndex = (letters: string) => {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export const colLetters = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

function readXlsx(buf: Buffer): Workbook {
  const files = unzip(buf);
  const text = (p: string) => {
    const f = files.get(p);
    if (!f) throw new SheetError(`That .xlsx has no ${p}; it is not a workbook we can read.`);
    return f.toString("utf8");
  };
  const strings = files.has("xl/sharedStrings.xml")
    ? [...text("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
        [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1])).join(""))
    : [];
  /* Attributes in either order: Excel writes Id first, LibreOffice and
     Google Sheets write Target first. */
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]+)"`).exec(tag)?.[1];
  const rels = new Map([...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)]
    .map((m) => [attr(m[0], "Id"), attr(m[0], "Target")] as const)
    .filter((p): p is readonly [string, string] => !!p[0] && !!p[1]));

  const sheets: Sheet[] = [];
  for (const m of text("xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name");
    const target = rels.get(attr(m[0], "r:id") ?? "");
    if (!name || !target) continue;
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const rows: CellValue[][] = [];
    const formulas = new Map<string, string>();
    for (const row of text(path).matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rn = Number(/\br="(\d+)"/.exec(row[1])?.[1] ?? rows.length + 1) - 1;
      const out: CellValue[] = rows[rn] ?? [];
      for (const c of (row[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /\br="([A-Z]+)\d+"/.exec(c[1])?.[1];
        const ci = ref ? colIndex(ref) : out.length;
        const type = /\bt="([a-zA-Z]+)"/.exec(c[1])?.[1] ?? "n";
        const body = c[2] ?? "";
        const f = /<f[^>]*>([\s\S]*?)<\/f>/.exec(body)?.[1];
        if (f) formulas.set(`${rn},${ci}`, unescapeXml(f));
        const v = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
        const inline = /<is>([\s\S]*?)<\/is>/.exec(body)?.[1];
        let value: CellValue = null;
        if (inline !== undefined) value = [...inline.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1])).join("");
        else if (v !== undefined) {
          if (type === "s") value = strings[Number(v)] ?? null;
          else if (type === "str" || type === "e") value = unescapeXml(v);
          else if (type === "b") value = v === "1";
          else { const n = Number(v); value = Number.isFinite(n) ? n : null; }
        }
        while (out.length < ci) out.push(null);
        out[ci] = value;
      }
      while (rows.length < rn) rows.push([]);
      rows[rn] = out;
    }
    sheets.push({ name: unescapeXml(name), rows: rows.map((r) => r ?? []), formulas });
  }
  if (sheets.length === 0) throw new SheetError("That workbook has no sheets in it.");
  return { format: "xlsx", sheets };
}

/* ======================================================== compound file */

/** OLE2 / CFB: the container .xls has used since Excel 5. */
function readCompound(buf: Buffer): Workbook {
  const sectorSize = 1 << buf.readUInt16LE(30);
  const miniSize = 1 << buf.readUInt16LE(32);
  const fatSectors = buf.readUInt32LE(44);
  const dirStart = buf.readUInt32LE(48);
  const miniCutoff = buf.readUInt32LE(56);
  const miniFatStart = buf.readUInt32LE(60);
  let difatStart = buf.readUInt32LE(68);
  const END = 0xfffffffe, FREE = 0xffffffff;
  const at = (s: number) => 512 + s * sectorSize;
  if (sectorSize !== 512 && sectorSize !== 4096) throw new SheetError("That .xls is damaged.");

  /* the FAT is listed in the header, then in a chain of DIFAT sectors */
  const fatList: number[] = [];
  for (let i = 0; i < 109 && fatList.length < fatSectors; i++) fatList.push(buf.readUInt32LE(76 + i * 4));
  let guard = 0;
  while (fatList.length < fatSectors && difatStart !== END && difatStart !== FREE && guard++ < 10_000) {
    const base = at(difatStart);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per && fatList.length < fatSectors; i++) fatList.push(buf.readUInt32LE(base + i * 4));
    difatStart = buf.readUInt32LE(base + per * 4);
  }
  const fat: number[] = [];
  for (const s of fatList) {
    const base = at(s);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(buf.readUInt32LE(base + i * 4));
  }
  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    for (let s = start, n = 0; s !== END && s !== FREE && s < table.length && n < 1_000_000; s = table[s], n++) out.push(s);
    return out;
  };
  const readChain = (start: number) => Buffer.concat(chain(start, fat).map((s) => buf.subarray(at(s), at(s) + sectorSize)));

  const dir = readChain(dirStart);
  interface Entry { name: string; type: number; start: number; size: number }
  const entries: Entry[] = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nameLen = dir.readUInt16LE(o + 64);
    entries.push({
      name: dir.toString("utf16le", o, o + Math.max(0, nameLen - 2)),
      type: dir[o + 66], start: dir.readUInt32LE(o + 116), size: dir.readUInt32LE(o + 120),
    });
  }
  const root = entries.find((e) => e.type === 5);
  const book = entries.find((e) => e.type === 2 && /^(Workbook|Book)$/i.test(e.name));
  if (!book) throw new SheetError("That .xls holds no workbook. It may be a different Office file renamed.");

  let stream: Buffer;
  if (book.size < miniCutoff && root) {
    const miniStream = readChain(root.start);
    const miniFat: number[] = [];
    const mf = readChain(miniFatStart);
    for (let i = 0; i + 4 <= mf.length; i += 4) miniFat.push(mf.readUInt32LE(i));
    stream = Buffer.concat(chain(book.start, miniFat).map((s) => miniStream.subarray(s * miniSize, (s + 1) * miniSize)));
  } else {
    stream = readChain(book.start);
  }
  return readBiffStream(stream.subarray(0, book.size), null);
}

/* ================================================================ BIFF */

/** The record stream itself, any version from 2 to 8. */
function readBiffStream(b: Buffer, loneName: string | null): Workbook {
  let version = 0;
  let codepage = 1252;
  let sst: string[] = [];
  const sheetNames: Array<{ pos: number; name: string }> = [];
  const sheets: Sheet[] = [];
  let cur: Sheet | null = null;
  let depth = 0;
  let pendingString: { r: number; c: number } | null = null;

  const latin = (bytes: Buffer) => decodeSingleByte(bytes, codepage);
  const put = (r: number, c: number, v: CellValue) => {
    if (!cur) return;
    while (cur.rows.length <= r) cur.rows.push([]);
    const row = cur.rows[r];
    while (row.length < c) row.push(null);
    row[c] = v;
  };
  /* BIFF8 strings: a length, a flag byte, and either 8- or 16-bit chars. */
  const str8 = (d: Buffer, o: number, lenBytes: 1 | 2): { s: string; next: number } => {
    const len = lenBytes === 1 ? d[o] : d.readUInt16LE(o);
    let p = o + lenBytes;
    const flags = d[p++];
    const wide = flags & 1;
    const rich = flags & 8 ? d.readUInt16LE(p) : 0; if (flags & 8) p += 2;
    const ext = flags & 4 ? d.readUInt32LE(p) : 0; if (flags & 4) p += 4;
    const s = wide ? d.toString("utf16le", p, p + len * 2) : latin(d.subarray(p, p + len));
    p += wide ? len * 2 : len;
    return { s, next: p + rich * 4 + ext };
  };
  const label = (d: Buffer, o: number): string =>
    version >= 8 ? str8(d, o, 2).s : latin(d.subarray(o + 2, o + 2 + d.readUInt16LE(o)));

  let i = 0;
  while (i + 4 <= b.length) {
    const id = b.readUInt16LE(i);
    const len = b.readUInt16LE(i + 2);
    const start = i;
    const d = b.subarray(i + 4, i + 4 + len);
    i += 4 + len;

    switch (id) {
      case 0x0009: case 0x0209: case 0x0409: case 0x0809: {     // BOF
        depth++;
        if (id === 0x0809) {
          const v = d.readUInt16LE(0);
          version = v === 0x0600 ? 8 : 5;
          const type = d.readUInt16LE(2);
          if (type === 0x0010 || type === 0x0020) {
            const name = sheetNames.find((s) => s.pos === start)?.name ?? `Sheet${sheets.length + 1}`;
            cur = { name, rows: [], formulas: new Map() }; sheets.push(cur);
          }
        } else {
          version = id === 0x0009 ? 2 : id === 0x0209 ? 3 : 4;
          cur = { name: loneName ?? `Sheet${sheets.length + 1}`, rows: [], formulas: new Map() };
          sheets.push(cur);
        }
        break;
      }
      case 0x000a:                                                // EOF
        depth--;
        if (depth <= 0) cur = null;
        break;
      case 0x0042: codepage = d.readUInt16LE(0); break;          // CODEPAGE
      case 0x0085: {                                              // BOUNDSHEET
        const pos = d.readUInt32LE(0);
        const name = version >= 8 ? str8(d, 6, 1).s : latin(d.subarray(7, 7 + d[6]));
        sheetNames.push({ pos, name });
        break;
      }
      case 0x00fc: {                                              // SST, with its CONTINUEs
        const parts: Buffer[] = [d];
        while (i + 4 <= b.length && b.readUInt16LE(i) === 0x003c) {
          const l = b.readUInt16LE(i + 2);
          parts.push(b.subarray(i + 4, i + 4 + l));
          i += 4 + l;
        }
        sst = readSst(parts, latin);
        break;
      }
      case 0x00fd:                                                // LABELSST
        put(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)] ?? null);
        break;
      case 0x0004:                                                // LABEL, BIFF2
        put(d.readUInt16LE(0), d.readUInt16LE(2), latin(d.subarray(8, 8 + d[7])));
        break;
      case 0x0204: case 0x00d6:                                   // LABEL, RSTRING
        put(d.readUInt16LE(0), d.readUInt16LE(2), label(d, 6));
        break;
      case 0x0003:                                                // NUMBER, BIFF2
        put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(7));
        break;
      case 0x0203:                                                // NUMBER
        put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6));
        break;
      case 0x0002:                                                // INTEGER, BIFF2
        put(d.readUInt16LE(0), d.readUInt16LE(2), d.readUInt16LE(7));
        break;
      case 0x027e:                                                // RK
        put(d.readUInt16LE(0), d.readUInt16LE(2), rk(d.readInt32LE(6)));
        break;
      case 0x00bd: {                                              // MULRK
        const r = d.readUInt16LE(0);
        let c = d.readUInt16LE(2);
        for (let p = 4; p + 6 <= d.length - 2; p += 6, c++) put(r, c, rk(d.readInt32LE(p + 2)));
        break;
      }
      case 0x0205: {                                              // BOOLERR
        const v = d[6], err = d[7];
        put(d.readUInt16LE(0), d.readUInt16LE(2), err ? null : v === 1);
        break;
      }
      case 0x0006: case 0x0406: case 0x0206: {                    // FORMULA: its cached result
        const r = d.readUInt16LE(0), c = d.readUInt16LE(2);
        const res = d.subarray(6, 14);
        if (res.length === 8 && res.readUInt16LE(6) === 0xffff) {
          if (res[0] === 0) pendingString = { r, c };
          else if (res[0] === 1) put(r, c, res[2] === 1);
          else put(r, c, null);
        } else if (res.length === 8) put(r, c, res.readDoubleLE(0));
        break;
      }
      case 0x0207: case 0x0007:                                   // STRING, after a FORMULA
        if (pendingString) {
          put(pendingString.r, pendingString.c,
            version >= 8 ? str8(d, 0, 2).s : latin(d.subarray(id === 0x0007 ? 1 : 2, (id === 0x0007 ? 1 : 2) + (id === 0x0007 ? d[0] : d.readUInt16LE(0)))));
          pendingString = null;
        }
        break;
      default: break;
    }
  }
  if (sheets.length === 0) throw new SheetError("That .xls holds no worksheet.");
  const format = (["xls-biff2", "xls-biff2", "xls-biff2", "xls-biff3", "xls-biff4", "xls-biff5", "xls-biff5", "xls-biff5", "xls-biff8"] as const)[version] ?? "xls-biff8";
  return { format, sheets };
}

function rk(v: number): number {
  const div100 = v & 1;
  let n: number;
  if (v & 2) n = v >> 2;
  else {
    const tmp = Buffer.alloc(8);
    tmp.writeInt32LE(v & ~3, 4);
    n = tmp.readDoubleLE(0);
  }
  return div100 ? n / 100 : n;
}

/** The shared strings table, whose strings may break across CONTINUE
 *  records — and when they do, the next part starts with a fresh flag byte
 *  that says whether the rest is 8- or 16-bit. */
function readSst(parts: Buffer[], latin: (b: Buffer) => string): string[] {
  let pi = 0, p = 8;
  const total = parts[0].readUInt32LE(4);
  const out: string[] = [];
  const need = (n: number) => { if (p + n > parts[pi].length && pi + 1 < parts.length) { pi++; p = 0; } };
  for (let s = 0; s < total && pi < parts.length; s++) {
    need(3);
    const d0 = parts[pi];
    if (p + 3 > d0.length) break;
    let len = d0.readUInt16LE(p); p += 2;
    let flags = d0[p++];
    let rich = 0, ext = 0;
    if (flags & 8) { rich = d0.readUInt16LE(p); p += 2; }
    if (flags & 4) { ext = d0.readUInt32LE(p); p += 4; }
    let text = "";
    while (len > 0) {
      let d = parts[pi];
      if (p >= d.length) { pi++; if (pi >= parts.length) break; d = parts[pi]; p = 0; flags = d[p++]; }
      const wide = flags & 1;
      const can = Math.min(len, Math.floor((d.length - p) / (wide ? 2 : 1)));
      text += wide ? d.toString("utf16le", p, p + can * 2) : latin(d.subarray(p, p + can));
      p += wide ? can * 2 : can;
      len -= can;
    }
    out.push(text);
    let skip = rich * 4 + ext;
    while (skip > 0 && pi < parts.length) {
      const room = parts[pi].length - p;
      if (skip <= room) { p += skip; skip = 0; } else { skip -= room; pi++; p = 0; }
    }
  }
  return out;
}

/** Excel 5 and older store text in the workbook's code page. 1252 covers
 *  the Latin export every Gulf ERP produces; 1256 (Arabic) is mapped by
 *  TextDecoder where the runtime has it. */
function decodeSingleByte(bytes: Buffer, codepage: number): string {
  const label = codepage === 1256 ? "windows-1256" : codepage === 1200 ? "utf-16le" : "windows-1252";
  try { return new TextDecoder(label).decode(bytes); } catch { return bytes.toString("latin1"); }
}

/* ============================================================ helpers */

/** A cell as text, the way a person reading the sheet would see it. */
export function cellText(v: CellValue | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return v.trim();
}

/** A cell as a number: a number, or text such as "1,676,644.02". */
export function cellNumber(v: CellValue | undefined): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/,/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
