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

  const out: number[] = [];
  for (const user of users) {
    if (user.id === except) continue;
    const perms = roles.get(user.role) ?? [...(ROLE_PERMISSIONS[user.role] ?? [])];
    if (!perms.includes("hr.manage")) continue;
    const mine = scopes.filter((s) => s.user_id === user.id);
    const of = (kind: string) => mine.filter((s) => s.kind === kind).map((s) => s.value);
    const companies = of("company"), locations = of("location"), regs = of("region");
    if (companies.length > 0 && !companies.includes(companyCode)) continue;
    if (locations.length > 0 && !locations.some((l) => locCodes.has(l))) continue;
    if (regs.length > 0 && !regs.some((r) => regions.has(r))) continue;
    out.push(user.id);
  }
  return out;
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

/**
 * The address a request came from, as the host's proxy reports it. A phone
 * on the store's Wi-Fi reaches us from the store's public address; that is
 * the only part of "which network am I on" a web page can know.
 */
export function clientIp(headers: Record<string, string>): string | null {
  const raw = headers["x-real-ip"] || (headers["x-forwarded-for"] ?? "").split(",")[0] || "";
  const ip = raw.trim().replace(/^::ffff:/i, "");
  return ip === "" ? null : ip;
}

const v4 = (ip: string): number | null => {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
};

/** True when an address is a valid IP, or an IPv4 range written a.b.c.d/nn. */
export function validAddress(address: string): boolean {
  const [ip, bits] = address.split("/");
  if (bits !== undefined) {
    const n = Number(bits);
    return v4(ip) !== null && Number.isInteger(n) && n >= 8 && n <= 32;
  }
  return v4(ip) !== null || /^[0-9a-f:]+$/i.test(ip) && ip.includes(":");
}

/** Does this request's address belong to a registered network? */
export function ipMatches(ip: string, address: string): boolean {
  const [base, bits] = address.split("/");
  if (bits === undefined) return ip.toLowerCase() === base.toLowerCase();
  const a = v4(ip), b = v4(base), n = Number(bits);
  if (a === null || b === null) return false;
  const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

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

export const hhmmToMinutes = (s: string): number => {
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 8 * 60;
};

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

export const PAPER_KINDS: Array<{ key: string; label: string }> = [
  { key: "salary_certificate", label: "Salary certificate" },
  { key: "employment_letter", label: "Employment letter (to whom it may concern)" },
  { key: "salary_transfer", label: "Salary transfer letter for a bank" },
  { key: "noc_travel", label: "No-objection letter for travel or a visa" },
  { key: "experience_letter", label: "Experience letter" },
  { key: "payslip", label: "Copy of a payslip" },
  { key: "passport_release", label: "Passport release from safe keeping" },
];
export const PAPER_STATUS = ["requested", "in_progress", "ready", "collected", "refused", "cancelled"] as const;
export const TZ = process.env.PF_TIMEZONE ?? "Asia/Dubai";
