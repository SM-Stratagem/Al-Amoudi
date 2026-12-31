#!/usr/bin/env node
/**
 * Writes a folder of CSV files shaped like an ERP export, so the reader and
 * the whole Wisdom path can be tried before Wisdom is connected.
 *
 *   node simulate.mjs --out ./sim [--months 12] [--items 400] [--seed 7] [--end 2026-12]
 *
 * The same seed always writes the same files. Store codes repeat across
 * companies ("01" in each), dates are day/month/year, a zero cost means
 * "unknown", and a few rows are deliberately awkward (a quoted comma in a
 * name, a credit note, an item the master does not list): the things a real
 * export does.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const COMPANIES = [
  { code: "RDS", stores: [["01", "Road Stars Main"], ["02", "Road Stars Al Saja'a"]] },
  { code: "MZY", stores: [["01", "Al Mazaya Main"], ["02", "Al Mazaya Al Nahda"]] },
  { code: "ALA", stores: [["01", "Al Amoudi Main"], ["02", "Al Amoudi Area 10"]] },
  { code: "MRS", stores: [["01", "MARS Main"]] },
];
/** Our store codes for the simulated Wisdom codes, for setting locations.erp_code in a test. */
export const STORE_MAP = { "RDS|01": "RDS-01", "RDS|02": "RDS-BR", "MZY|01": "MZY-01", "MZY|02": "MZY-BR", "ALA|01": "ALA-01", "ALA|02": "ALA-BR", "MRS|01": "MRS-01" };

const GROUPS = ["Filters", "Brakes", "Suspension", "Electrical", "Engine", "Cooling", "Body", "Lubricants"];
const BRANDS = ["Bosch", "Denso", "NGK", "Mann", "KYB", "Brembo", "Valeo", "Mobil"];
const SUPPLIERS = [["S-BOSCH", "Bosch Middle East"], ["S-DENSO", "Denso Gulf"], ["S-ALFUT", "Al Futtaim Parts, LLC"], ["S-GENP", "General Parts Trading"]];

function rng(seed) {
  let s = seed >>> 0 || 1;
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  return { next, int: (a, b) => a + Math.floor(next() * (b - a + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)], chance: (p) => next() < p };
}
const csv = (rows) => rows.map((r) => r.map((c) => {
  const s = c === null || c === undefined ? "" : String(c);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(",")).join("\n") + "\n";
const dmy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export function simulate(o = {}) {
  const r = rng(o.seed ?? 7);
  const nItems = o.items ?? 400, months = o.months ?? 12;
  const end = o.end ?? new Date().toISOString().slice(0, 7);
  const [ey, em] = end.split("-").map(Number);

  const items = [];
  for (let i = 1; i <= nItems; i++) {
    const cost = r.int(5, 400);
    items.push({ code: `${r.pick(["OF", "BP", "SA", "SP", "EB", "RD"])}-${String(1000 + i)}`, name: `${r.pick(BRANDS)} ${r.pick(GROUPS).toLowerCase().replace(/s$/, "")} ${i}`,
      group: r.pick(GROUPS), brand: r.pick(BRANDS), supplier: r.pick(SUPPLIERS)[0], cost: r.chance(0.03) ? 0 : cost, list: Math.round(cost * 1.6), trade: Math.round(cost * 1.35) });
  }
  items[0].name = 'Oil filter, heavy duty 5" (HD)';   // a quoted comma and a quote

  const files = {};
  files["stores.csv"] = csv([["CompanyId", "StoreCode", "StoreName", "IsActive"],
    ...COMPANIES.flatMap((c) => c.stores.map(([code, name]) => [c.code, code, name, 1]))]);
  files["suppliers.csv"] = csv([["SupplierCode", "SupplierName", "Country", "Currency", "Terms"],
    ...SUPPLIERS.map(([code, name]) => [code, name, "AE", "AED", "60 days"])]);
  files["items.csv"] = csv([["ItemCode", "ItemName", "GroupName", "Brand", "Barcode", "Unit", "SupplierCode", "ListPrice", "TradePrice", "Cost"],
    ...items.map((i, n) => [i.code, i.name, i.group, i.brand, `62${String(9000000 + n)}`, "EA", i.supplier, i.list, i.trade, i.cost])]);

  const customers = [], employees = [];
  for (const c of COMPANIES) {
    for (let n = 1; n <= 25; n++) customers.push([c.code, `C${String(n).padStart(4, "0")}`, `${r.pick(["Al Noor", "Emirates", "Gulf", "City", "Star"])} ${r.pick(["Garage", "Workshop", "Auto Service", "Motors"])} ${n}`, r.chance(0.3) ? 0 : r.int(5, 80) * 1000, r.int(0, 30) * 500, "30 days", 1]);
    for (const [store] of c.stores) for (let n = 1; n <= 3; n++) employees.push([c.code, `E${store}${n}`, `${r.pick(["Ahmed", "Imran", "Rashid", "Khalid", "Bilal", "Yusuf"])} ${r.pick(["Khan", "Ali", "Hussain", "Rahman"])}`, store, 1, "01/03/2021", ""]);
  }
  files["customers.csv"] = csv([["CompanyId", "CustomerCode", "CustomerName", "CreditLimit", "Balance", "Terms", "IsActive"], ...customers]);
  files["employees.csv"] = csv([["CompanyId", "EmpCode", "EmpName", "StoreCode", "IsSalesman", "JoinDate", "LeaveDate"], ...employees]);

  const sales = [["CompanyId", "DocType", "DocNo", "LineNo", "DocDate", "StoreCode", "ItemCode", "Qty", "NetAmount", "CostAmount", "CustomerCode", "SalesmanCode", "RowVer"]];
  const moves = [["CompanyId", "DocType", "DocNo", "LineNo", "DocDate", "StoreCode", "ItemCode", "Qty", "CostAmount", "RowVer"]];
  const onHand = new Map();
  let ver = 1000, inv = 50000, crn = 900, grn = 300;
  const totals = new Map();
  for (let m = months - 1; m >= 0; m--) {
    const d0 = new Date(Date.UTC(ey, em - 1 - m, 1));
    const month = d0.toISOString().slice(0, 7);
    const days = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + 1, 0)).getUTCDate();
    for (const c of COMPANIES) for (const [store] of c.stores) {
      /* a delivery at the start of the month */
      const g = `GRN-${grn++}`;
      for (let ln = 1; ln <= 30; ln++) {
        const it = r.pick(items), qty = r.int(5, 40);
        moves.push([c.code, "GRN", g, ln, dmy(`${month}-01`), store, it.code, qty, qty * (it.cost || 20), ver++]);
        const k = `${c.code}|${store}|${it.code}`; onHand.set(k, (onHand.get(k) ?? 0) + qty);
      }
      const invoices = r.int(40, 70);
      for (let n = 0; n < invoices; n++) {
        const day = String(r.int(1, days)).padStart(2, "0"), date = `${month}-${day}`;
        const doc = `INV-${inv++}`, cust = r.chance(0.3) ? "" : r.pick(customers.filter((x) => x[0] === c.code))[1];
        const man = `E${store}${r.int(1, 3)}`, lines = r.int(1, 4);
        for (let ln = 1; ln <= lines; ln++) {
          const it = r.pick(items), qty = r.int(1, 6), net = Math.round(qty * it.trade * (0.9 + r.next() * 0.15) * 100) / 100;
          sales.push([c.code, cust ? "INV" : "CS", doc, ln, dmy(date), store, it.code, qty, net, qty * it.cost, cust, man, ver++]);
          const k = `${c.code}|${store}|${it.code}`; onHand.set(k, (onHand.get(k) ?? 0) - qty);
          const tk = `${c.code}|${store}|${month}`; const t = totals.get(tk) ?? { lines: 0, qty: 0, netValue: 0 };
          t.lines++; t.qty += qty; t.netValue += net; totals.set(tk, t);
          /* now and then, part of it comes back */
          if (r.chance(0.03)) {
            sales.push([c.code, "CRN", `CRN-${crn++}`, 1, dmy(date), store, it.code, -1, -Math.round(net / qty * 100) / 100, -it.cost, cust, man, ver++]);
            onHand.set(k, (onHand.get(k) ?? 0) + 1);
            t.lines++; t.qty -= 1; t.netValue -= Math.round(net / qty * 100) / 100;
          }
        }
      }
    }
  }
  /* one line for an item the master never listed: it must be held, not lost */
  sales.push(["RDS", "INV", `INV-${inv++}`, 1, dmy(`${end}-02`), "01", "ZZ-UNKNOWN", 1, 50, 20, "", "E011", ver++]);
  files["sales.csv"] = csv(sales);
  files["movements.csv"] = csv(moves);
  files["stock.csv"] = csv([["CompanyId", "StoreCode", "ItemCode", "QtyOnHand", "QtyOnOrder"],
    ...[...onHand].map(([k, q]) => [...k.split("|"), q, 0])]);
  return {
    files,
    counts: { items: items.length, customers: customers.length, employees: employees.length, salesLines: sales.length - 1, movementLines: moves.length - 1, stockLines: onHand.size },
    totals: [...totals].map(([k, t]) => { const [company, storeCode, month] = k.split("|"); return { company, storeCode, month, lines: t.lines, qty: t.qty, netValue: Math.round(t.netValue * 100) / 100 }; }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
  const out = resolve(arg("out", "./sim"));
  const sim = simulate({ months: Number(arg("months", 12)), items: Number(arg("items", 400)), seed: Number(arg("seed", 7)), end: arg("end") });
  mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(sim.files)) writeFileSync(join(out, name), text);
  console.log(`Wrote ${Object.keys(sim.files).length} files to ${out}:`, sim.counts);
}
