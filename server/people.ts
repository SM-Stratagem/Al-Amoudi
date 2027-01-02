/**
 * What the People module and HR share: who should hear about a request, how
 * a check-in is known to be at the store, and the small sums behind both.
 */
import type { Querier } from "./db.ts";
import { ROLE_PERMISSIONS } from "../lib/sx/constants.ts";

/* ------------------------------------------------------------ who hears */

/**
 * The people who handle HR for a company: active users whose role carries
 * hr.manage and whose access reaches that company. A scoped HR officer at
 * Road Stars hears about Road Stars and nobody else's leave.
 *
 * The owner's role holds every permission, hr.manage included, but an
 * employee's leave request is for the company's HR, not the owner's inbox.
 * So whoever holds hr.manage without also managing sign-ins (users.manage)
 * hears first; the owner hears only when the company has no such person, so
 * a request is never sent to nobody. The developer account (platform.admin)
 * looks after the software and never hears about anyone's leave.
 */
export async function hrRecipients(store: Querier, companyCode: string, except: number | null = null): Promise<number[]> {
  const users = await store.query<{ id: number; role: string }>("SELECT id, role FROM users WHERE active = 1");
  const roles = new Map((await store.query<{ key: string; permissions: string }>("SELECT key, permissions FROM roles"))
    .map((r) => [r.key, (r.permissions ?? "").split(",").filter(Boolean)]));
  const scopes = await store.query<{ user_id: number; kind: string; value: string }>("SELECT user_id, kind, value FROM user_scope");
  const locs = await store.query<{ code: string; region: string | null }>(
    "SELECT code, region FROM locations WHERE company_code = ?", [companyCode]);
  const locCodes = new Set(locs.map((l) => l.code));
  const regions = new Set(locs.map((l) => l.region).filter((r): r is string => !!r));

  const dedicated: number[] = [], broad: number[] = [];
  for (const user of users) {
    if (user.id === except) continue;
    const perms = roles.get(user.role) ?? [...(ROLE_PERMISSIONS[user.role] ?? [])];
    if (!perms.includes("hr.manage") || perms.includes("platform.admin")) continue;
    const mine = scopes.filter((s) => s.user_id === user.id);
    const of = (kind: string) => mine.filter((s) => s.kind === kind).map((s) => s.value);
    const companies = of("company"), locations = of("location"), regs = of("region");
    if (companies.length > 0 && !companies.includes(companyCode)) continue;
    if (locations.length > 0 && !locations.some((l) => locCodes.has(l))) continue;
    if (regs.length > 0 && !regs.some((r) => regions.has(r))) continue;
    (perms.includes("users.manage") ? broad : dedicated).push(user.id);
  }
  return dedicated.length > 0 ? dedicated : broad;
}

/** The sign-in an employee record is linked to, if it has one. */
export async function userOfEmployee(store: Querier, employeeCode: string): Promise<number | null> {
  const row = await store.one<{ id: number }>(
    "SELECT id FROM users WHERE employee_code = ? AND active = 1", [employeeCode]);
  return row?.id ?? null;
}

export interface Note { kind: string; title: string; body?: string | null; linkKind?: string | null; linkRef?: string | null }

export async function notify(store: Querier, userIds: number[], n: Note): Promise<number> {
  const at = Date.now();
  for (const id of new Set(userIds)) {
    await store.run(
      `INSERT INTO notifications (user_id, at, kind, title, body, link_kind, link_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, at, n.kind, n.title, n.body ?? null, n.linkKind ?? null, n.linkRef ?? null]);
  }
  return new Set(userIds).size;
}

/* ------------------------------------------------- where is the request */

/*
 * A phone on the store's Wi-Fi reaches us from the store's public address;
 * that is the only part of "which network am I on" a web page can know. So
 * everything below is about reading that address honestly: in either family,
 * in any of the ways it can be written, and only from a header a browser
 * cannot forge.
 *
 * An address is held as a BigInt of 32 or 128 bits. Comparing text was the
 * old way, and it made 2001:db8::1 and 2001:0db8::0001 two different places.
 */

export type Family = 4 | 6;
export interface Ip { family: Family; bits: bigint }

const V4_MAX = (1n << 32n) - 1n;
const V6_MAX = (1n << 128n) - 1n;
const widthOf = (f: Family) => (f === 4 ? 32 : 128);

/** a.b.c.d, each part 0-255 written without a leading zero (01 reads as octal in some tools). */
function parseV4(s: string): bigint | null {
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  let out = 0n;
  for (const part of m.slice(1)) {
    if (part.length > 1 && part.startsWith("0")) return null;
    const n = Number(part);
    if (n > 255) return null;
    out = (out << 8n) | BigInt(n);
  }
  return out;
}

/** Any IPv6 spelling: full, :: compressed, or ending in a dotted IPv4. */
function parseV6(input: string): bigint | null {
  let s = input.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(s) || !s.includes(":")) return null;
  /* A trailing dotted IPv4 fills the last two groups. */
  let tailV4: bigint | null = null;
  if (s.includes(".")) {
    const at = s.lastIndexOf(":");
    tailV4 = parseV4(s.slice(at + 1));
    if (tailV4 === null) return null;
    s = `${s.slice(0, at + 1)}${(tailV4 >> 16n).toString(16)}:${(tailV4 & 0xffffn).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  const all = [...head, ...tail];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  if (halves.length === 1 && all.length !== 8) return null;
  if (halves.length === 2 && all.length > 7) return null;
  const filled = halves.length === 2 ? [...head, ...Array(8 - all.length).fill("0"), ...tail] : all;
  let out = 0n;
  for (const g of filled) out = (out << 16n) | BigInt(parseInt(g, 16));
  return out;
}

/**
 * One address, in either family. An IPv4 address carried inside IPv6
 * (::ffff:94.200.1.2, which some proxies hand on) is the IPv4 address: the
 * shop's line is the same line however the request was wrapped.
 */
export function parseIp(raw: string): Ip | null {
  const s = raw.trim();
  if (s === "") return null;
  const v4 = parseV4(s);
  if (v4 !== null) return { family: 4, bits: v4 };
  const v6 = parseV6(s);
  if (v6 === null) return null;
  if (v6 >> 32n === 0xffffn) return { family: 4, bits: v6 & V4_MAX };
  return { family: 6, bits: v6 };
}

/** The one way each address is written: dotted IPv4, or RFC 5952 IPv6. */
export function formatIp(ip: Ip): string {
  if (ip.family === 4) {
    return [24n, 16n, 8n, 0n].map((sh) => String((ip.bits >> sh) & 0xffn)).join(".");
  }
  const g = Array.from({ length: 8 }, (_, i) => Number((ip.bits >> BigInt((7 - i) * 16)) & 0xffffn));
  /* The longest run of two or more zero groups becomes "::"; the first wins a tie. */
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = (xs: number[]) => xs.map((x) => x.toString(16)).join(":");
  if (best === -1) return hex(g);
  return `${hex(g.slice(0, best))}::${hex(g.slice(best + bestLen))}`;
}

const maskOf = (family: Family, prefix: number): bigint => {
  const w = BigInt(widthOf(family));
  const all = family === 4 ? V4_MAX : V6_MAX;
  return prefix === 0 ? 0n : (all >> (w - BigInt(prefix))) << (w - BigInt(prefix));
};

export interface Network { family: Family; base: bigint; prefix: number }

/** "a.b.c.d", "a.b.c.d/nn", "2001:db8::1" or "2001:db8::/64", read exactly. */
export function parseNetwork(raw: string): Network | null {
  const s = raw.trim();
  const parts = s.split("/");
  if (parts.length > 2) return null;
  const ip = parseIp(parts[0]);
  if (!ip) return null;
  let prefix = widthOf(ip.family);
  if (parts.length === 2) {
    if (!/^(0|[1-9]\d{0,2})$/.test(parts[1])) return null;
    prefix = Number(parts[1]);
    /* ::ffff:a.b.c.d/120 is a.b.c.d/24. */
    if (ip.family === 4 && parts[0].includes(":")) prefix -= 96;
    if (prefix < 0 || prefix > widthOf(ip.family)) return null;
  }
  return { family: ip.family, base: ip.bits & maskOf(ip.family, prefix), prefix };
}

export function formatNetwork(n: Network): string {
  const addr = formatIp({ family: n.family, bits: n.base });
  return n.prefix === widthOf(n.family) ? addr : `${addr}/${n.prefix}`;
}

/* Ranges no shop's connection to the internet can come from. A registration
   in one of them would either match nobody or match everybody behind the
   same carrier, which is worse. */
const RESERVED: Array<{ net: string; why: string }> = [
  { net: "0.0.0.0/8", why: "is not a real internet address" },
  { net: "10.0.0.0/8", why: "is a private address inside a network, which every shop's Wi-Fi uses" },
  { net: "100.64.0.0/10", why: "is a carrier's shared address (CGNAT), used by thousands of phones at once" },
  { net: "127.0.0.0/8", why: "is this machine's own loopback address" },
  { net: "169.254.0.0/16", why: "is a link-local address that never leaves the room" },
  { net: "172.16.0.0/12", why: "is a private address inside a network, which every shop's Wi-Fi uses" },
  { net: "192.168.0.0/16", why: "is a private address inside a network, which every shop's Wi-Fi uses" },
  { net: "224.0.0.0/3", why: "is a multicast or reserved address, not a connection" },
  { net: "::/127", why: "is not a real internet address" },
  { net: "fe80::/10", why: "is a link-local address that never leaves the room" },
  { net: "fc00::/7", why: "is a private (unique local) address inside a network" },
  { net: "ff00::/8", why: "is a multicast address, not a connection" },
];
const RESERVED_NETS = RESERVED.map((r) => ({ ...r, n: parseNetwork(r.net)! }));
const GLOBAL_V6 = parseNetwork("2000::/3")!;

const contains = (outer: Network, inner: Network) =>
  outer.family === inner.family && outer.prefix <= inner.prefix
  && (inner.base & maskOf(outer.family, outer.prefix)) === outer.base;
const overlaps = (a: Network, b: Network) => contains(a, b) || contains(b, a);

/** Why an address or range cannot be a shop's public network, or null when it can. */
export function reservedReason(n: Network): string | null {
  for (const r of RESERVED_NETS) if (overlaps(r.n, n)) return r.why;
  if (n.family === 6 && !contains(GLOBAL_V6, n)) return "is not a public internet address";
  return null;
}

/** The widest range a shop may register: a /16 of IPv4, a /32 of IPv6. Wider takes in other people's homes. */
export const WIDEST = { 4: 16, 6: 32 } as const;
/** An IPv6 address registered without a range stands for its /64 unless told otherwise. */
export const V6_PREFIX_DEFAULT = 64;
export const V6_PREFIX_CHOICES = [48, 56, 64] as const;

export type NetworkCheck =
  | { ok: true; address: string; family: Family; prefix: number }
  | { ok: false; reason: string };

/**
 * Everything a store network must be before it is saved, and the one way it
 * is written once it is. An IPv6 address alone becomes its /64 (or the
 * chosen /48 to /64): phones on IPv6 make up a new private address every day
 * or so, and only the network part stays the shop's.
 */
export function checkNetwork(raw: string, o: { v6Prefix?: number } = {}): NetworkCheck {
  const text = raw.trim();
  const n = parseNetwork(text);
  if (!n) {
    return { ok: false, reason: "That is not an internet address we can read. Write it like 94.200.12.34, a range like 94.200.12.0/24, or an IPv6 address like 2001:db8:12:34::1." };
  }
  if (n.family === 6 && !text.includes("/")) {
    const want = o.v6Prefix ?? V6_PREFIX_DEFAULT;
    const prefix = Number.isInteger(want) && want >= 48 && want <= 64 ? want : V6_PREFIX_DEFAULT;
    n.prefix = prefix;
    n.base &= maskOf(6, prefix);
  }
  const shown = formatNetwork(n);
  const why = reservedReason(n);
  if (why) {
    return { ok: false, reason: `${shown} ${why}. Register the address the internet sees: open this page on the store's Wi-Fi and use "Use the network I'm on now".` };
  }
  if (n.prefix < WIDEST[n.family]) {
    return { ok: false, reason: `${shown} is too wide: it would take in other people's connections. The widest allowed is /${WIDEST[n.family]} for ${n.family === 4 ? "IPv4" : "IPv6"}.` };
  }
  return { ok: true, address: shown, family: n.family, prefix: n.prefix };
}

/** True when an address or range can be registered as a shop's network. */
export function validAddress(address: string): boolean {
  return checkNetwork(address).ok;
}

/**
 * Does this request's address belong to a registered network? Both sides
 * are read, not compared as text, so any spelling of the same address
 * matches. A network saved before ranges existed is an exact address.
 */
export function ipMatches(ip: string, address: string): boolean {
  const a = parseIp(stripPort(ip));
  const n = parseNetwork(address);
  if (!a || !n || a.family !== n.family) return false;
  return (a.bits & maskOf(n.family, n.prefix)) === n.base;
}

/** "[2001:db8::1]:443" and "94.200.1.2:5123" as the bare address. */
function stripPort(raw: string): string {
  const s = raw.trim();
  const bracket = s.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracket) return bracket[1];
  const v4port = s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (v4port) return v4port[1];
  return s;
}

export interface ClientAddress { ip: string; family: Family }

/**
 * The address a request came from, and only from a header nobody but our
 * own proxy can set.
 *
 * On Vercel the edge overwrites x-vercel-forwarded-for and x-real-ip with
 * the connecting address, so a browser cannot forge them there; on Railway
 * the edge does the same for x-real-ip (RAILWAY_ENVIRONMENT_NAME is set by
 * the platform). Anywhere
 * else every one of those headers is whatever the client sent, so
 * x-forwarded-for is read only when PF_TRUST_PROXY=1 says a proxy we run
 * sits in front and replaces it. Otherwise there is no address, Wi-Fi
 * check-in is off, and the page says so: a forged "I am at the shop" is
 * worse than none.
 */
export function clientAddress(
  headers: Record<string, string | undefined>,
  env: Record<string, string | undefined> = process.env,
): ClientAddress | null {
  const first = (v: string | undefined) => (v ?? "").split(",")[0].trim();
  let raw = "";
  if (env.VERCEL) {
    raw = first(headers["x-vercel-forwarded-for"]) || first(headers["x-real-ip"]);
  } else if (env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT) {
    /* Railway's public edge replaces any x-real-ip the caller sent with the
       connecting address; its x-forwarded-for has no stable hop order. */
    raw = first(headers["x-real-ip"]);
  } else if (env.PF_TRUST_PROXY === "1") {
    raw = first(headers["x-forwarded-for"]) || first(headers["x-real-ip"]);
  }
  if (!raw) return null;
  const ip = parseIp(stripPort(raw));
  return ip ? { ip: formatIp(ip), family: ip.family } : null;
}

export function clientIp(headers: Record<string, string | undefined>, env?: Record<string, string | undefined>): string | null {
  return clientAddress(headers, env)?.ip ?? null;
}

/** "IPv4" or "IPv6", for a sentence. */
export const familyLabel = (f: Family | null | undefined) => (f === 6 ? "IPv6" : f === 4 ? "IPv4" : null);

/** Metres between two points on the earth. */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/* ------------------------------------------------------------ the clock */

/** The local hour and minute of a moment, in the company's time zone. */
export function localMinutes(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(new Date(at));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/** "08:05" as minutes after midnight; null for anything that is not a real time of day. */
export function hhmm(s: string | null | undefined): number | null {
  const m = String(s ?? "").trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export const hhmmToMinutes = (s: string): number => hhmm(s) ?? 8 * 60;

/** A real calendar day written YYYY-MM-DD. 2026-02-30 is not one, though a Date would roll it over. */
export function realDate(s: string | null | undefined): string | null {
  const v = String(s ?? "").trim();
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
    && Number(m[1]) >= 1900 && Number(m[1]) <= 2200 ? v : null;
}

/** The local day a moment falls on, in the company's time zone. */
export function localDate(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/**
 * The moment a local day and time happened, in the company's time zone. The
 * offset is read for that day, so a zone with summer time is right on both
 * sides of the change; it is checked by turning the answer back into a
 * local day and time, and null when that time does not exist on that day.
 */
export function localMoment(date: string, time: string, timeZone: string): number | null {
  const mins = hhmm(time);
  if (realDate(date) === null || mins === null) return null;
  const wall = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), Math.floor(mins / 60), mins % 60);
  /* How far the zone's clock is from UTC at a moment: its wall time read as UTC, less the moment. */
  const offsetAt = (at: number) => {
    const d = localDate(at, timeZone);
    return Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) + localMinutes(at, timeZone) * 60_000
      - Math.floor(at / 60_000) * 60_000;
  };
  let at = wall - offsetAt(wall);
  at = wall - offsetAt(at);
  return localDate(at, timeZone) === date && localMinutes(at, timeZone) === mins ? at : null;
}

/**
 * A day's clock events, as the day's attendance: present from the first
 * check-in, hours to the last check-out, late by how far the first check-in
 * fell after the shift start and its grace.
 */
export function dayFromClock(events: Array<{ at: number; kind: string }>, o: { shiftStart: string; grace: number; timeZone: string }) {
  const sorted = [...events].sort((a, b) => a.at - b.at);
  const firstIn = sorted.find((e) => e.kind === "in");
  if (!firstIn) return null;
  let worked = 0, open: number | null = null;
  for (const e of sorted) {
    if (e.kind === "in" && open === null) open = e.at;
    if (e.kind === "out" && open !== null) { worked += e.at - open; open = null; }
  }
  const startMin = localMinutes(firstIn.at, o.timeZone);
  const late = Math.max(0, startMin - hhmmToMinutes(o.shiftStart) - o.grace);
  return {
    status: "present" as const,
    hours: worked > 0 ? Math.round((worked / 3_600_000) * 100) / 100 : null,
    lateMinutes: late > 0 ? late + o.grace : 0,
    stillIn: open !== null,
  };
}

/* What HR may change in Settings → People and check-in is held here and
   refreshed from the settings on every request and every job run
   (applyHrSettings). The lists are changed in place, so everything that
   imported them sees the company's own. */
const PAPER_LABELS: Record<string, string> = {
  salary_certificate: "Salary certificate", employment_letter: "Employment letter (to whom it may concern)",
  salary_transfer: "Salary transfer letter for a bank", noc_travel: "No-objection letter for travel or a visa",
  experience_letter: "Experience letter", payslip: "Copy of a payslip", passport_release: "Passport release from safe keeping",
};
export const PAPER_KINDS: Array<{ key: string; label: string }> = Object.entries(PAPER_LABELS).map(([key, label]) => ({ key, label }));
export const PAPER_STATUS = ["requested", "in_progress", "ready", "collected", "refused", "cancelled"] as const;
export const TZ = process.env.PF_TIMEZONE ?? "Asia/Dubai";

/* ------------------------------------------------------ shared by HR and People */

const LEAVE_DEFAULTS: Record<string, string> = {
  annual: "Annual leave", sick: "Sick leave", unpaid: "Unpaid leave", emergency: "Emergency leave",
  maternity: "Maternity leave", parental: "Parental leave", bereavement: "Bereavement leave", hajj: "Hajj leave", study: "Study leave",
};
export const LEAVE_KINDS: string[] = Object.keys(LEAVE_DEFAULTS);
export const LEAVE_LABEL: Record<string, string> = { ...LEAVE_DEFAULTS };

const DOCUMENT_LABELS: Record<string, string> = {
  passport: "Passport", emirates_id: "Emirates ID", visa: "Residence visa", labour_card: "Labour card / work permit",
  insurance: "Medical insurance", contract: "Employment contract", probation: "Probation end", driving_licence: "Driving licence", other: "Other",
};
/** The papers in an employee's file that carry a date. */
export const DOCUMENT_KINDS: Array<{ key: string; label: string }> = Object.entries(DOCUMENT_LABELS).map(([key, label]) => ({ key, label }));

/** The rest of what HR sets: numbers and short lists, read where they are used. */
export const HR = {
  /** kinds of leave that come off the yearly allowance */
  fromBalance: new Set<string>(["annual"]),
  /** kinds that may be booked after the fact (within people.sickBackdateDays) */
  backdated: new Set<string>(["sick", "emergency"]),
  /** papers every employee's file is expected to hold */
  requiredDocuments: ["passport", "emirates_id", "visa", "labour_card", "insurance", "contract"],
  /** days before expiry HR is told, longest first; 0 (run out) is always told */
  reminderDays: [60, 30, 14, 7],
  /** how far ahead the Papers tab looks */
  horizonDays: 90,
  sickFullPayDays: 15, sickHalfPayDays: 30,
  jobRoles: ["salesman", "storeman", "driver", "manager", "admin", "accounts", "other"],
  annualLeaveDays: 30,
};

/** "compassionate" → "Compassionate leave"; "trade_licence" → "Trade licence". */
const nameOf = (key: string, suffix = "") => {
  const words = key.replace(/[_-]+/g, " ").trim();
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  return suffix && !label.toLowerCase().endsWith(suffix.trim()) ? `${label}${suffix}` : label;
};
const keysOf = (raw: string | undefined, fallback: string[]) => {
  const keys = (raw ?? "").split(",").map((k) => k.trim().toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "")).filter(Boolean).slice(0, 40);
  return keys.length ? [...new Set(keys)] : fallback;
};
const numOf = (raw: string | undefined, fallback: number, lo: number, hi: number) => {
  const n = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : fallback;
};

/** Bring the lists above in line with Settings. Cheap, and safe to call often. */
export function applyHrSettings(v: Record<string, string | undefined>): void {
  const fill = (target: Array<{ key: string; label: string }>, keys: string[], labels: Record<string, string>, suffix = "") => {
    target.length = 0;
    for (const key of keys) target.push({ key, label: labels[key] ?? nameOf(key, suffix) });
  };
  const leave = keysOf(v["people.leaveKinds"], Object.keys(LEAVE_DEFAULTS));
  /* annual leave is what the balance is about: it cannot be switched off */
  if (!leave.includes("annual")) leave.unshift("annual");
  LEAVE_KINDS.length = 0; LEAVE_KINDS.push(...leave);
  for (const k of Object.keys(LEAVE_LABEL)) delete LEAVE_LABEL[k];
  /* a kind taken off the list keeps its name, for the requests already made with it */
  for (const k of new Set([...Object.keys(LEAVE_DEFAULTS), ...leave])) LEAVE_LABEL[k] = LEAVE_DEFAULTS[k] ?? nameOf(k, " leave");
  fill(DOCUMENT_KINDS, keysOf(v["people.documentKinds"], Object.keys(DOCUMENT_LABELS)), DOCUMENT_LABELS);
  fill(PAPER_KINDS, keysOf(v["people.paperKinds"], Object.keys(PAPER_LABELS)), PAPER_LABELS);
  HR.fromBalance = new Set(keysOf(v["people.leaveFromBalance"], ["annual"]));
  HR.backdated = new Set(keysOf(v["people.leaveBackdated"], ["sick", "emergency"]));
  HR.requiredDocuments = keysOf(v["people.requiredDocuments"], ["passport", "emirates_id", "visa", "labour_card", "insurance", "contract"]);
  const days = (v["people.expiryReminderDays"] ?? "").split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0 && n <= 365);
  HR.reminderDays = (days.length ? [...new Set(days)] : [60, 30, 14, 7]).sort((a, b) => b - a);
  HR.horizonDays = numOf(v["people.expiryHorizonDays"], 90, 7, 365);
  HR.sickFullPayDays = numOf(v["people.sickFullPayDays"], 15, 0, 366);
  HR.sickHalfPayDays = numOf(v["people.sickHalfPayDays"], 30, 0, 366);
  HR.jobRoles = keysOf(v["people.jobRoles"], ["salesman", "storeman", "driver", "manager", "admin", "accounts", "other"]);
  HR.annualLeaveDays = numOf(v["people.annualLeaveDays"], 30, 0, 365);
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** "sun".."sat" for a YYYY-MM-DD day (a calendar day has one weekday whatever the timezone). */
export const weekdayOf = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
/** Is this a day the person is expected in? Their own weekly day off wins over the company's. */
export function isWorkingDay(day: string, o: { weeklyOff: string; own?: string | null; holidays: ReadonlySet<string> }): boolean {
  const off = (o.own && WEEKDAYS.includes(o.own) ? o.own : o.weeklyOff);
  return !o.holidays.has(day) && weekdayOf(day) !== off;
}

/** The kinds of leave that come off the yearly allowance (annual, unless Settings says more); the rest are counted, not spent. */
export const spendsBalance = (kind: string) => HR.fromBalance.has(kind);

/** Annual leave left: this year's allowance, plus what was carried in from
 *  last year, less what has been taken. Unknown while there is no allowance. */
export function leaveLeft(e: { leave_days_year: number | null; leave_days_taken: number | null; leave_days_carried?: number | null }): number | null {
  if (e.leave_days_year === null || e.leave_days_year === undefined) return null;
  return Number(e.leave_days_year) + Number(e.leave_days_carried ?? 0) - Number(e.leave_days_taken ?? 0);
}

/** The attendance note that marks a day as written by a leave request, so
 *  cancelling or shortening it takes back exactly its own days. */
const leaveNote = (ref: string) => `Leave ${ref}`;

/** Put approved leave on the attendance register, one line a day. A day the
 *  person was actually in (checked in, or marked present) stays present. */
export async function writeLeaveDays(q: Querier, l: { ref: string; employee_code: string; kind: string; from_date: string; to_date: string }): Promise<void> {
  const status = l.kind === "sick" ? "sick" : "leave";
  for (let d = l.from_date; d <= l.to_date; d = addDay(d)) {
    await q.run(
      `INSERT INTO attendance (employee_code, date, status, hours, late_minutes, note) VALUES (?, ?, ?, NULL, NULL, ?)
       ON CONFLICT (employee_code, date) DO UPDATE SET status = excluded.status, hours = NULL, late_minutes = NULL, note = excluded.note
       WHERE attendance.status <> 'present'`,
      [l.employee_code, d, status, leaveNote(l.ref)]);
  }
}

/** Take a request's days off the register from `from` onwards (all of them by default). */
export async function clearLeaveDays(q: Querier, ref: string, employeeCode: string, from = "0000-01-01"): Promise<void> {
  await q.run("DELETE FROM attendance WHERE employee_code = ? AND note = ? AND date >= ?", [employeeCode, leaveNote(ref), from]);
}

function addDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** The day this person's current leave year began: the latest anniversary of
 *  their start date on or before today. A 29 February start counts from
 *  28 February in other years. Null when they have not started yet. */
export function leaveYearStart(startedOn: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(startedOn) || startedOn.slice(0, 10) > today) return null;
  const [, m, d] = startedOn.slice(0, 10).split("-").map(Number);
  const on = (y: number) => {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${y}-${String(m).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
  };
  const y = Number(today.slice(0, 4));
  return on(y) <= today ? on(y) : on(y - 1);
}

/** A request's reference: the time, and a random tail so two in the same millisecond never collide. */
export function newRef(prefix: string): string {
  const tail = Array.from({ length: 4 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
  return `${prefix}-${Date.now().toString(36)}${tail}`.toUpperCase();
}

/** How long an open check-in stays open. A shift past midnight checks out against it; anything older is a missed check-out. */
export const OPEN_SHIFT_MS = 18 * 3_600_000;
/** A second tap of the same button inside this is the same tap. */
export const SAME_TAP_MS = 2 * 60_000;
/** What a phone's reported accuracy must be for its position to count, in metres. Under 5 is what location-faking apps report. */
export const GPS_ACCURACY = { min: 5, max: 100 } as const;

/** Paper requests move one way. Cancelled is the employee's; HR cannot undo collected or refused. */
export const PAPER_NEXT: Record<string, string[]> = {
  requested: ["in_progress", "ready", "refused"],
  in_progress: ["ready", "refused"],
  ready: ["collected"],
  collected: [], refused: [], cancelled: [],
};

export const WARNING_KINDS: Record<string, string> = { verbal: "Verbal warning", written: "Written warning", final: "Final warning" };

/** A person's warnings, newest first; withdrawn ones stay on the list. */
export async function warningsOf(q: Querier, employeeCode: string) {
  const rows = await q.query<Record<string, unknown>>("SELECT * FROM employee_warnings WHERE employee_code = ? ORDER BY date DESC, id DESC", [employeeCode]);
  const at = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map((r) => ({
    id: Number(r.id), kind: String(r.kind), label: WARNING_KINDS[String(r.kind)] ?? String(r.kind), date: String(r.date),
    reason: String(r.reason), expected: String(r.expected), issuedBy: (r.issued_by ?? null) as string | null, issuedAt: Number(r.issued_at),
    ackBy: (r.ack_by ?? null) as string | null, ackAt: at(r.ack_at),
    withdrawnBy: (r.withdrawn_by ?? null) as string | null, withdrawnAt: at(r.withdrawn_at), withdrawnReason: (r.withdrawn_reason ?? null) as string | null,
  }));
}

/**
 * Nobody decides their own leave, marks their own attendance or corrects
 * their own check-ins, whatever they hold: a second person does it. Throws a
 * 403 when `employeeCode` is the signed-in person's own record.
 */
export async function refuseOwn(ctx: { store: Querier; bad: (m: string, s?: number) => never }, userId: number, employeeCode: string, what: string): Promise<void> {
  const row = await ctx.store.one<{ employee_code: string | null }>("SELECT employee_code FROM users WHERE id = ?", [userId]);
  if (row?.employee_code && row.employee_code === employeeCode) {
    ctx.bad(`You cannot ${what} yourself. Ask another HR manager or the owner to do it.`, 403);
  }
}
