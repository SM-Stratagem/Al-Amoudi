/**
 * Staff sign-ins for the TEST FIXTURE, so "My workplace" has somebody to test.
 *
 * Two employees get a login of the `employee` role: one at Road Stars, one at
 * Mazaya. Each gets two weeks of check-ins that agree with the attendance
 * register, their shop gets an example network from the documentation
 * address range, and HR finds one leave request and one paper request
 * waiting, with the notification that announced them.
 *
 * Called only by seed/generate.ts. Never run against a real database: real
 * staff are added on the People pages.
 */
import { randomBytes, scryptSync } from "node:crypto";
import type { Store } from "../server/db.ts";
import { hrRecipients, notify } from "../server/people.ts";
import { usernameFromEmail } from "../server/identity.ts";

/* RFC 5737 documentation range: it can never be a real shop's address. The
   presenter registers their own network from the Store networks page. */
const EXAMPLE_NETWORK = "203.0.113.0/28";
const EXAMPLE_IP = "203.0.113.5";

const STAFF = [
  { email: "staff1@essaygroup.ae", company: "RDS", shop: "RDS-01" },
  { email: "staff2@essaygroup.ae", company: "MZY", shop: "MZY-01" },
] as const;

/** Dubai has no daylight saving: local = UTC + 4. */
const dubai = (date: string, minutes: number) => Date.parse(`${date}T00:00:00Z`) + (minutes - 240) * 60_000;
const minutesOf = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + (m || 0); };

export async function seedStaff(store: Store, password: string, today: string): Promise<number> {
  const startSetting = await store.one<{ value: string }>("SELECT value FROM settings WHERE key = 'people.shiftStart'");
  const shiftStart = minutesOf(startSetting?.value ?? "08:00");
  let made = 0;

  for (const s of STAFF) {
    if (await store.one("SELECT id FROM users WHERE email = ?", [s.email])) continue;
    const emp = await store.one<{ code: string; name: string }>(
      `SELECT code, name FROM employees
        WHERE company_code = ? AND location_code = ? AND status = 'active'
          AND code NOT IN (SELECT employee_code FROM users WHERE employee_code IS NOT NULL)
        ORDER BY is_salesman DESC, code LIMIT 1`, [s.company, s.shop]);
    if (!emp) continue;

    const salt = randomBytes(16).toString("hex");
    const hash = scryptSync(password, salt, 64).toString("hex");
    const r = await store.run(
      `INSERT INTO users (email, username, name, role, password_hash, password_salt, active, two_factor_enabled, created_at, employee_code)
       VALUES (?, ?, ?, 'employee', ?, ?, 1, 0, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
      [s.email, usernameFromEmail(s.email), emp.name, hash, salt, Date.now(), emp.code]);
    const id = r.lastId ?? (await store.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [s.email]))?.id;
    if (!id) continue;
    await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, 'company', ?)", [id, s.company]);
    made++;

    await store.run(
      `INSERT INTO location_networks (location_code, address, label, added_by, added_at)
       VALUES (?, ?, 'Example only: replace with the shop''s own Wi-Fi', 'Demo', ?)
       ON CONFLICT (location_code, address) DO NOTHING`, [s.shop, EXAMPLE_NETWORK, Date.now()]);

    /* Two weeks of check-ins that match the register, ending yesterday:
       today is left open for the presenter to check in live. */
    const days = await store.query<{ date: string; hours: number; late_minutes: number | null }>(
      `SELECT date, hours, late_minutes FROM attendance
        WHERE employee_code = ? AND status = 'present' AND date < ? ORDER BY date DESC LIMIT 12`, [emp.code, today]);
    for (const d of days) {
      const inAt = dubai(d.date, shiftStart + Number(d.late_minutes ?? 0) - 6);
      const outAt = inAt + Math.round(Number(d.hours) * 60) * 60_000;
      for (const [kind, at] of [["in", inAt], ["out", outAt]] as const) {
        await store.run(
          `INSERT INTO clock_events (employee_code, at, date, kind, location_code, verified_by, ip)
           VALUES (?, ?, ?, ?, ?, 'network', ?)`, [emp.code, at, d.date, kind, s.shop, EXAMPLE_IP]);
      }
      await store.run("UPDATE attendance SET note = 'From check-in' WHERE employee_code = ? AND date = ?", [emp.code, d.date]);
    }

    /* Something for HR to act on. */
    const hr = await hrRecipients(store, s.company, id);
    const stamp = Date.now().toString(36).toUpperCase();
    if (s.company === "RDS") {
      const from = shift(today, 21), to = shift(today, 25);
      const ref = `LV-${stamp}`;
      await store.run(
        `INSERT INTO leave_requests (ref, employee_code, kind, from_date, to_date, days, status, requested_on, reason, requested_by)
         VALUES (?, ?, 'annual', ?, ?, 5, 'requested', ?, 'Family visit', ?)`, [ref, emp.code, from, to, today, emp.name]);
      await notify(store, hr, { kind: "leave", title: `${emp.name} asks for 5 days of annual leave`,
        body: `${from} to ${to}. Family visit.`, linkKind: "leave", linkRef: ref });
    } else {
      const ref = `PR-${stamp}`;
      await store.run(
        `INSERT INTO doc_requests (ref, employee_code, kind, addressed_to, purpose, needed_by, status, requested_at)
         VALUES (?, ?, 'salary_certificate', 'Emirates NBD', 'Car loan', ?, 'requested', ?)`,
        [ref, emp.code, shift(today, 7), Date.now()]);
      await notify(store, hr, { kind: "paper", title: `${emp.name} asks for a salary certificate`,
        body: "For Emirates NBD: car loan.", linkKind: "paper", linkRef: ref });
    }
  }
  return made;
}

function shift(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
