/** §12 — ESSAY Group's people.
 *
 *  Two kinds, deliberately separate:
 *    users      — the made-up people who sign in to the fixture
 *    employees  — everybody the group employs, including the counter
 *                 salesmen, who mostly never sign in to anything
 *
 *  A salesman appears in `employees` and not in `users`. That separation is
 *  what lets "daily sales by salesman" cover the whole counter rather than
 *  only the people with a login. */
import { Rng } from "./rng.ts";
import { ROLE_PERMISSIONS, ROLES } from "../lib/sx/constants.ts";
import { TRADING_COMPANIES, SITES } from "./companies.ts";

export interface SeedUser {
  email: string; name: string; role: string;
  companyScope: string[];          // empty = the whole group
  scope: Array<{ kind: "region" | "location" | "customer"; value: string }>;
  twoFactor: boolean;
}

export const DOMAIN = "essaygroup.ae";

export function buildPeople(
  _rng: Rng, _regions: string[], _branchCodes: string[], _depotCodes: string[],
): SeedUser[] {
  return [
    /* one owner, over everything */
    { email: `owner@${DOMAIN}`, name: "Group Owner", role: "owner",
      companyScope: [], scope: [], twoFactor: true },

    /* Whoever builds and looks after the platform. One account, outside the
       group's own domain because it is not a job in the business, and the
       only one /admin opens for. */
    { email: "developer@sm-stratagem.com", name: "Platform Developer", role: "developer",
      companyScope: [], scope: [], twoFactor: false },

    /* two super owners: every figure, no access control */
    { email: `s.owner1@${DOMAIN}`, name: "Super Owner — Retail", role: "super_owner",
      companyScope: [], scope: [], twoFactor: true },
    { email: `s.owner2@${DOMAIN}`, name: "Super Owner — Trading", role: "super_owner",
      companyScope: [], scope: [], twoFactor: false },

    /* two accountants: one group-wide, one who only keeps two companies */
    { email: `accounts1@${DOMAIN}`, name: "Group Accountant", role: "accounts",
      companyScope: [], scope: [], twoFactor: false },
    { email: `accounts2@${DOMAIN}`, name: "Accountant — Road Stars & Mazaya", role: "accounts",
      companyScope: ["RDS", "MZY"], scope: [], twoFactor: false },

    /* one HR administrator, group-wide, people only */
    { email: `hr@${DOMAIN}`, name: "HR Administrator", role: "hr",
      companyScope: [], scope: [], twoFactor: false },

    /* two in operations: one across the group, one on a single company, so
       the demo shows scoping working rather than only describing it */
    { email: `ops1@${DOMAIN}`, name: "Group Operations", role: "ops",
      companyScope: [], scope: [], twoFactor: false },
    { email: `ops2@${DOMAIN}`, name: "Operations — Al Amoudi", role: "ops",
      companyScope: ["ALA"], scope: [], twoFactor: false },
  ];
}

/* ------------------------------------------------------------- employees */

export interface SeedEmployee {
  code: string; name: string; companyCode: string; locationCode: string | null;
  role: string; isSalesman: number; startedOn: string; endedOn: string | null;
  status: string; monthlyTarget: number | null; payBand: string;
  leaveDaysYear: number; leaveDaysTaken: number; visaExpiresOn: string;
  phone: string; managerCode: string | null;
}

const FIRST = ["Rashid", "Imran", "Sunil", "Joseph", "Anwar", "Vikram", "Tariq", "Nasser",
  "Bilal", "Rakesh", "Hamza", "Firoz", "Suresh", "Yousef", "Ajith", "Khalid",
  "Mehdi", "Pradeep", "Salim", "Faisal", "Noor", "Aisha", "Fatima", "Mariam"];
const LAST = ["Khan", "Nair", "Abdullah", "Mathew", "Hussain", "Sharma", "Ali", "Rahman",
  "Pillai", "Qureshi", "George", "Menon", "Haddad", "Iqbal", "Thomas", "Saeed"];

const BANDS = ["A", "B", "C", "D"];

export function buildEmployees(rng: Rng, today: string): SeedEmployee[] {
  const out: SeedEmployee[] = [];
  let n = 0;
  const used = new Set<string>();
  const nameFor = () => {
    for (let i = 0; i < 60; i++) {
      const name = `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
      if (!used.has(name)) { used.add(name); return name; }
    }
    return `${rng.pick(FIRST)} ${rng.pick(LAST)} ${used.size}`;
  };

  for (const site of SITES) {
    const company = TRADING_COMPANIES.find((c) => c.code === site.companyCode)!;
    /* a store runs a bigger counter than its branch */
    const salesmen = site.kind === "store" ? rng.int(4, 6) : rng.int(2, 3);
    const support = site.kind === "store" ? rng.int(3, 4) : 2;

    const managerCode = `E${String(++n).padStart(4, "0")}`;
    out.push({
      code: managerCode, name: nameFor(), companyCode: company.code, locationCode: site.code,
      role: "manager", isSalesman: 0,
      startedOn: `${rng.int(2013, 2020)}-0${rng.int(1, 9)}-01`, endedOn: null,
      status: "active", monthlyTarget: null, payBand: "A",
      leaveDaysYear: 30, leaveDaysTaken: rng.int(0, 22),
      visaExpiresOn: `${rng.int(2027, 2029)}-${String(rng.int(1, 12)).padStart(2, "0")}-${String(rng.int(1, 28)).padStart(2, "0")}`,
      phone: `05${rng.int(0, 9)}-${rng.int(1000000, 9999999)}`,
      managerCode: null,
    });

    for (let i = 0; i < salesmen; i++) {
      out.push({
        code: `E${String(++n).padStart(4, "0")}`, name: nameFor(),
        companyCode: company.code, locationCode: site.code,
        role: "salesman", isSalesman: 1,
        startedOn: `${rng.chance(0.18) ? 2026 : rng.int(2015, 2025)}-${String(rng.int(1, 12)).padStart(2, "0")}-01`,
        endedOn: null, status: "active",
        monthlyTarget: rng.int(14, 42) * 10_000,
        payBand: rng.pick(BANDS.slice(1)),
        leaveDaysYear: 30, leaveDaysTaken: rng.int(0, 26),
        visaExpiresOn: `${rng.int(2027, 2029)}-${String(rng.int(1, 12)).padStart(2, "0")}-${String(rng.int(1, 28)).padStart(2, "0")}`,
        phone: `05${rng.int(0, 9)}-${rng.int(1000000, 9999999)}`,
        managerCode,
      });
    }
    for (let i = 0; i < support; i++) {
      out.push({
        code: `E${String(++n).padStart(4, "0")}`, name: nameFor(),
        companyCode: company.code, locationCode: site.code,
        role: rng.pick(["storeman", "driver", "admin", "accounts"]),
        isSalesman: 0,
        startedOn: `${rng.chance(0.18) ? 2026 : rng.int(2016, 2025)}-${String(rng.int(1, 12)).padStart(2, "0")}-01`,
        endedOn: null, status: "active", monthlyTarget: null,
        payBand: rng.pick(BANDS.slice(1)),
        leaveDaysYear: 30, leaveDaysTaken: rng.int(0, 24),
        visaExpiresOn: `${rng.int(2027, 2029)}-${String(rng.int(1, 12)).padStart(2, "0")}-${String(rng.int(1, 28)).padStart(2, "0")}`,
        phone: `05${rng.int(0, 9)}-${rng.int(1000000, 9999999)}`,
        managerCode,
      });
    }
  }

  /* §12 keeps the awkward cases, because an HR screen that only shows tidy
     records is not worth opening: two people who left, three on leave now,
     and a handful whose visa is inside ninety days. */
  /* Leavers spread across the year, not all in this month: turnover is a
     rate over time, and six people leaving in one month is a crisis, not a
     pattern. */
  const leavers = rng.shuffle(out.filter((e) => e.role !== "manager")).slice(0, 6);
  for (const e of leavers) {
    e.status = "left";
    const back = new Date(`${today}T00:00:00Z`);
    back.setUTCDate(back.getUTCDate() - rng.int(10, 330));
    e.endedOn = back.toISOString().slice(0, 10);
  }
  for (const e of rng.shuffle(out.filter((e) => e.status === "active")).slice(0, 3)) {
    e.status = "on_leave";
  }
  const soon = new Date(`${today}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + rng.int(20, 80));
  for (const e of rng.shuffle(out.filter((e) => e.status === "active")).slice(0, 4)) {
    e.visaExpiresOn = soon.toISOString().slice(0, 10);
  }
  return out;
}

export function roleRows() {
  return ROLES.map((r) => ({
    key: r.key,
    label: r.label,
    builtIn: 1,
    permissions: (ROLE_PERMISSIONS[r.key] ?? []).join(","),
  }));
}
