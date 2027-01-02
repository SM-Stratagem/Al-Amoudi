/** §6 HR operations.
 *
 *  Headcount, attendance, leave and the dates a UAE operation must not miss.
 *
 *  Deliberately narrow. This holds no salaries — employees carry a pay band,
 *  not a figure — and no personal identifiers beyond a name, a phone and a
 *  visa expiry. An operations dashboard should answer "who is in today" and
 *  "whose visa runs out next month"; it has no business being a personnel
 *  file, and the data request does not ask for one. */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { LEAVE_KINDS, LEAVE_LABEL, clearLeaveDays, leaveLeft, leaveYearStart, HR, newRef, notify, realDate, refuseOwn, spendsBalance, userOfEmployee, writeLeaveDays } from "../people.ts";
import { audit } from "../audit.ts";
import { featuresOff } from "../../lib/domain/features.ts";

/** The fixed roles the rest of the product groups people by. The person's own job title sits beside it. */
/** What an employee record holds, as the API names it, for before-and-after in the audit log. */
const FIELDS: Record<string, string> = {
  name: "name", locationCode: "location_code", role: "role", jobTitle: "job_title", isSalesman: "is_salesman",
  status: "status", startedOn: "started_on", endedOn: "ended_on", monthlyTarget: "monthly_target", payBand: "pay_band",
  weeklyOff: "weekly_off", shiftStart: "shift_start",
  leaveDaysYear: "leave_days_year", leaveDaysTaken: "leave_days_taken", leaveDaysCarried: "leave_days_carried", phone: "phone", visaExpiresOn: "visa_expires_on", managerCode: "manager_code",
};

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** HR is scoped by company like everything else. */
  const companyClause = async (req: Req, col = "e.company_code") => {
    const scope = await u.locationScope(req);
    if (scope.codes === null) return { clause: "", params: [] as string[], codes: null as string[] | null };
    const rows = await store.query<{ company_code: string }>(
      `SELECT DISTINCT company_code FROM locations WHERE code IN (${scope.codes.map(() => "?").join(",") || "''"})`,
      scope.codes);
    const codes = rows.map((r) => r.company_code);
    if (codes.length === 0) return { clause: ` AND 1 = 0`, params: [] as string[], codes };
    return { clause: ` AND ${col} IN (${codes.map(() => "?").join(",")})`, params: codes, codes };
  };

  /** The companies this HR person may keep records for, with their shops, for the forms. */
  const places = async (req: Req) => {
    const c = await companyClause(req, "code");
    const companies = await store.query<{ code: string; name: string }>(
      `SELECT code, name FROM companies WHERE COALESCE(kind, 'company') <> 'group'${c.clause} ORDER BY code`, c.params);
    const shops = companies.length === 0 ? [] : await store.query<{ code: string; name: string; company_code: string; kind: string }>(
      `SELECT code, name, company_code, kind FROM locations
        WHERE active = 1 AND company_code IN (${companies.map(() => "?").join(",")}) ORDER BY company_code, code`,
      companies.map((x) => x.code));
    return companies.map((co) => ({
      code: co.code, name: co.name,
      shops: shops.filter((s) => s.company_code === co.code).map((s) => ({ code: s.code, name: s.name, kind: s.kind })),
    }));
  };

  /* ------------------------------------------------- reading what HR types */

  const fail = (msg: string): never => bad(msg);
  const text = (v: unknown, max: number, what: string): string | null => {
    const s = u.str(v);
    if (s !== null && s.length > max) fail(`${what} is too long: keep it under ${max} characters.`);
    return s;
  };
  /** A number HR typed, or null when the box was left empty. Never a silent null for "x". */
  const amount = (v: unknown, what: string, lo: number, hi: number, step: "int" | "half" | "any" = "any"): number | null => {
    if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return null;
    const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, "").trim());
    if (!Number.isFinite(n)) fail(`${what} must be a number.`);
    if (n < lo || n > hi) fail(`${what} must be between ${lo.toLocaleString("en-GB")} and ${hi.toLocaleString("en-GB")}.`);
    if (step === "int" && !Number.isInteger(n)) fail(`${what} must be a whole number.`);
    if (step === "half" && !Number.isInteger(n * 2)) fail(`${what} must be in whole or half days.`);
    return n;
  };
  const dateOf = (v: unknown, what: string): string | null => {
    const s = u.str(v);
    if (s === null) return null;
    const d = realDate(s);
    if (!d) fail(`${what} is not a real date. Use the date picker, or write it as YYYY-MM-DD.`);
    return d;
  };
  const phoneOf = (v: unknown): string | null => {
    const s = text(v, 30, "The phone number");
    if (s !== null && !/^\+?[0-9 ()\-]{6,30}$/.test(s)) fail("Write the phone number with digits only, like +971 50 123 4567.");
    return s;
  };
  const roleOf = (v: unknown): string => {
    const r = u.str(v)?.toLowerCase() ?? null;
    if (!r || !HR.jobRoles.includes(r)) fail(`A role is one of: ${HR.jobRoles.join(", ")}.`);
    return r!;
  };

  /** A shop in this company, or a refusal. */
  const shopOf = async (company: string, code: string | null): Promise<string | null> => {
    if (!code) return null;
    const found = await store.one<{ company_code: string }>("SELECT company_code FROM locations WHERE code = ? AND active = 1", [code]);
    if (!found) fail("We do not know that shop.");
    if (found!.company_code !== company) fail("That shop belongs to another company.");
    return code;
  };

  /** A manager in the same company who does not, through anyone, report to this person. */
  const managerOf = async (company: string, code: string | null, self: string | null): Promise<string | null> => {
    if (!code) return null;
    if (code === self) fail("Nobody reports to themselves.");
    const m = await store.one<{ company_code: string; status: string }>("SELECT company_code, status FROM employees WHERE code = ?", [code]);
    if (!m) fail("We do not know that manager.");
    if (m!.company_code !== company) fail("A manager must work for the same company.");
    if (m!.status === "left") fail("That manager has left.");
    if (self) {
      let at: string | null = code;
      for (let i = 0; at && i < 50; i++) {
        const up: { manager_code: string | null } | undefined = await store.one<{ manager_code: string | null }>("SELECT manager_code FROM employees WHERE code = ?", [at]);
        at = up?.manager_code ?? null;
        if (at === self) fail("That would make a loop: the manager already reports, through others, to this person.");
      }
    }
    return code;
  };

  /** Write a before-and-after row beside the gateway's own, so a changed record can be read back.
   *  Why somebody was away or left is not in it: the log's readers need no HR access. */
  const recordChange = (req: Req, action: string, target: string, before: unknown, after: unknown) =>
    audit(ctx, req, { action, target, detail: { before, after } }).catch(() => {});

  return {
    action: "hr",
    routes: {
      /** The one screen an HR administrator opens in the morning. */
      "GET hr/overview": async (req) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const today = ctx.todayIso();

        const head = await store.query<{ company_code: string; status: string; n: number }>(
          `SELECT company_code, status, COUNT(*) AS n FROM employees e
            WHERE 1 = 1${c.clause} GROUP BY company_code, status`, c.params);

        const present = await store.one<{ present: number; absent: number; on_leave: number; late: number }>(
          `SELECT
             SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
             SUM(CASE WHEN a.status = 'absent'  THEN 1 ELSE 0 END) AS absent,
             SUM(CASE WHEN a.status IN ('leave','sick') THEN 1 ELSE 0 END) AS on_leave,
             SUM(CASE WHEN COALESCE(a.late_minutes,0) > 0 THEN 1 ELSE 0 END) AS late
           FROM attendance a JOIN employees e ON e.code = a.employee_code
           WHERE a.date = ?${c.clause}`, [today, ...c.params]);

        const pending = await store.query<{
          ref: string; employee_code: string; name: string; kind: string;
          from_date: string; to_date: string; days: number; requested_on: string;
        }>(`SELECT l.ref, l.employee_code, e.name, l.kind, l.from_date, l.to_date, l.days, l.requested_on
              FROM leave_requests l JOIN employees e ON e.code = l.employee_code
             WHERE l.status = 'requested'${c.clause}
             ORDER BY l.from_date LIMIT 50`, c.params);

        /* The ninety-day visa window. Nothing else in this product has a
           hard legal deadline attached to a person. */
        const visaSoon = await store.query<{
          code: string; name: string; company_code: string; location_code: string | null; visa_expires_on: string;
        }>(`SELECT code, name, company_code, location_code, visa_expires_on
              FROM employees e
             WHERE e.status <> 'left' AND e.visa_expires_on IS NOT NULL
               AND e.visa_expires_on <= ?${c.clause}
             ORDER BY e.visa_expires_on LIMIT 50`,
          [u.addDays(today, 90), ...c.params]);

        const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
        const active = head.filter((h) => h.status === "active").reduce((a, h) => a + Number(h.n), 0);
        const onLeave = head.filter((h) => h.status === "on_leave").reduce((a, h) => a + Number(h.n), 0);
        const left = head.filter((h) => h.status === "left").reduce((a, h) => a + Number(h.n), 0);

        const marked = n(present?.present) + n(present?.absent) + n(present?.on_leave);
        const nobody = active + onLeave + left === 0;

        return {
          asOf: today,
          emptyReason: nobody ? "No employees yet — add one on Everyone." : null,
          headcount: { active, onLeave, left, total: active + onLeave },
          byCompany: [...new Set(head.map((h) => h.company_code))].map((code) => ({
            companyCode: code,
            active: head.filter((h) => h.company_code === code && h.status === "active").reduce((a, h) => a + Number(h.n), 0),
            onLeave: head.filter((h) => h.company_code === code && h.status === "on_leave").reduce((a, h) => a + Number(h.n), 0),
          })),
          /* Nobody marked yet is not the same as nobody in. */
          today: marked === 0
            ? { available: false, reason: nobody ? "No employees yet — add one on Everyone." : "Attendance has not been marked for today yet." }
            : {
                available: true,
                present: n(present?.present), absent: n(present?.absent),
                onLeave: n(present?.on_leave), late: n(present?.late),
              },
          pendingLeave: pending.map((p) => ({
            ref: p.ref, employeeCode: p.employee_code, name: p.name, kind: p.kind,
            from: p.from_date, to: p.to_date, days: Number(p.days), requestedOn: p.requested_on,
          })),
          visaSoon: visaSoon.map((v) => ({
            code: v.code, name: v.name, companyCode: v.company_code,
            locationCode: v.location_code, expiresOn: v.visa_expires_on,
            daysLeft: u.daysBetween(today, v.visa_expires_on),
          })),
          source: "hr",
        };
      },

      /** The people list. */
      "GET hr/people": async (req, _res, q) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const { limit, offset } = u.page(q);
        const status = u.str(q.status);
        const search = u.str(q.q);

        const where: string[] = ["1 = 1"];
        const params: Array<string | number> = [];
        if (status) {
          if (!["active", "on_leave", "left"].includes(status)) bad("A status is active, on_leave or left.");
          where.push("e.status = ?"); params.push(status);
        }
        if (search) { where.push("(LOWER(e.name) LIKE ? OR LOWER(e.code) LIKE ?)"); params.push(`%${search.toLowerCase()}%`, `%${search.toLowerCase()}%`); }

        const total = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM employees e WHERE ${where.join(" AND ")}${c.clause}`,
          [...params, ...c.params]);

        const rows = await store.query<{
          code: string; name: string; company_code: string; location_code: string | null;
          role: string; job_title: string | null; is_salesman: number; status: string; started_on: string | null;
          pay_band: string | null; leave_days_year: number | null; leave_days_taken: number | null; leave_days_carried: number | null;
          visa_expires_on: string | null; phone: string | null; login: string | null;
        }>(`SELECT code, name, company_code, location_code, role, job_title, is_salesman, status,
                   started_on, pay_band, leave_days_year, leave_days_taken, leave_days_carried, visa_expires_on, phone,
                   (SELECT MIN(COALESCE(x.username, x.email)) FROM users x WHERE x.employee_code = e.code AND x.active = 1) AS login
              FROM employees e WHERE ${where.join(" AND ")}${c.clause}
             ORDER BY e.name, e.code LIMIT ? OFFSET ?`,
          [...params, ...c.params, limit, offset]);
        const any = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM employees e WHERE 1 = 1${c.clause}`, c.params);
        /* Open with People (HR) off, because Team & access picks a person from
           it: who they are, then, and nothing off their file. */
        const file = !featuresOff(await store.settings()).includes("hr");

        return {
          total: Number(total?.n ?? 0),
          /* An empty list after a search is not an empty company. */
          emptyReason: Number(any?.n ?? 0) === 0 ? "No employees yet — add one." : Number(total?.n ?? 0) === 0 ? "Nobody matches that search." : null,
          canManage: req.user.permissions.includes("hr.manage"),
          rows: rows.map((r) => ({
            code: r.code, name: r.name, companyCode: r.company_code,
            locationCode: r.location_code, role: r.role, jobTitle: r.job_title, signIn: r.login,
            isSalesman: Number(r.is_salesman) === 1, status: r.status,
            phone: r.phone,
            ...(file && {
              startedOn: r.started_on, payBand: r.pay_band,
              leaveDaysYear: r.leave_days_year === null ? null : Number(r.leave_days_year),
              leaveDaysTaken: r.leave_days_taken === null ? null : Number(r.leave_days_taken),
              leaveDaysCarried: r.leave_days_carried === null ? null : Number(r.leave_days_carried),
              leaveDaysLeft: leaveLeft(r), visaExpiresOn: r.visa_expires_on,
            }),
          })),
        };
      },

      /** Leave, with the decisions on it. */
      "GET hr/leave": async (req, _res, q) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const status = u.str(q.status);
        if (status && !["requested", "approved", "refused", "cancelled"].includes(status)) bad("A leave status is requested, approved, refused or cancelled.");
        const { limit, offset } = u.page(q);
        const where = status ? " AND l.status = ?" : "";
        const params = status ? [status] : [];

        const rows = await store.query<{
          ref: string; employee_code: string; name: string; company_code: string; kind: string;
          from_date: string; to_date: string; days: number; status: string;
          requested_on: string; decided_on: string | null; decided_by: string | null;
          manager_decision: string | null; manager_by: string | null; manager_note: string | null;
        }>(`SELECT l.ref, l.employee_code, e.name, e.company_code, l.kind, l.from_date, l.to_date,
                   l.days, l.status, l.requested_on, l.decided_on, l.decided_by, l.manager_decision, l.manager_by, l.manager_note
              FROM leave_requests l JOIN employees e ON e.code = l.employee_code
             WHERE 1 = 1${where}${c.clause}
             ORDER BY l.from_date DESC, l.id DESC LIMIT ? OFFSET ?`,
          [...params, ...c.params, limit, offset]);

        const total = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM leave_requests l JOIN employees e ON e.code = l.employee_code
            WHERE 1 = 1${where}${c.clause}`, [...params, ...c.params]);

        return {
          total: Number(total?.n ?? 0),
          rows: rows.map((r) => ({
            ref: r.ref, employeeCode: r.employee_code, name: r.name,
            companyCode: r.company_code, kind: r.kind,
            from: r.from_date, to: r.to_date, days: Number(r.days),
            status: r.status, requestedOn: r.requested_on,
            decidedOn: r.decided_on, decidedBy: r.decided_by,
            managerDecision: r.manager_decision, managerBy: r.manager_by, managerNote: r.manager_note,
          })),
        };
      },

      /** The register for one day: everybody on the books, marked or not, so a fresh day can be marked. */
      "GET hr/attendance": async (req, _res, q) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const date = realDate(u.str(q.date)) ?? ctx.todayIso();

        const rows = await store.query<{
          code: string; name: string; company_code: string; location_code: string | null; emp_status: string;
          status: string | null; hours: number | null; late_minutes: number | null; note: string | null;
        }>(`SELECT e.code, e.name, e.company_code, e.location_code, e.status AS emp_status,
                   a.status, a.hours, a.late_minutes, a.note
              FROM employees e LEFT JOIN attendance a ON a.employee_code = e.code AND a.date = ?
             WHERE (e.status <> 'left' OR a.status IS NOT NULL OR e.ended_on >= ?)
               AND (e.started_on IS NULL OR e.started_on <= ?)${c.clause}
             ORDER BY e.location_code, e.name`, [date, date, date, ...c.params]);
        const marked = rows.filter((r) => r.status !== null).length;

        return {
          date,
          available: rows.length > 0,
          marked,
          reason: rows.length === 0 ? "No employees yet — add one on Everyone, then mark them here." : null,
          rows: rows.map((r) => ({
            code: r.code, name: r.name, companyCode: r.company_code,
            locationCode: r.location_code, status: r.status, note: r.note,
            hours: r.hours === null ? null : Number(r.hours),
            lateMinutes: r.late_minutes === null ? null : Number(r.late_minutes),
          })),
          canManage: req.user.permissions.includes("hr.manage"),
        };
      },

      /** The shape of the workforce: how it moves, who is in, who is leaving.
       *  Everything here is counted, never estimated. */
      "GET hr/trends": async (req) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const today = ctx.todayIso();
        const months = u.monthsBack(12);
        const from = u.addDays(today, -29);

        /* ---- who was in, day by day ---- */
        const days = await store.query<{ date: string; present: number; absent: number; on_leave: number; late: number }>(
          `SELECT a.date,
                  SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
                  SUM(CASE WHEN a.status = 'absent'  THEN 1 ELSE 0 END) AS absent,
                  SUM(CASE WHEN a.status IN ('leave','sick') THEN 1 ELSE 0 END) AS on_leave,
                  SUM(CASE WHEN COALESCE(a.late_minutes,0) > 0 THEN 1 ELSE 0 END) AS late
             FROM attendance a JOIN employees e ON e.code = a.employee_code
            WHERE a.date >= ?${c.clause}
            GROUP BY a.date ORDER BY a.date`, [from, ...c.params]);

        /* ---- joiners and leavers, twelve months ---- */
        const joiners = await store.query<{ m: string; n: number }>(
          `SELECT substr(e.started_on, 1, 7) AS m, COUNT(*) AS n FROM employees e
            WHERE e.started_on IS NOT NULL AND e.started_on >= ?${c.clause}
            GROUP BY substr(e.started_on, 1, 7)`, [`${months[0]}-01`, ...c.params]);
        const leavers = await store.query<{ m: string; n: number }>(
          `SELECT substr(e.ended_on, 1, 7) AS m, COUNT(*) AS n FROM employees e
            WHERE e.ended_on IS NOT NULL AND e.ended_on >= ?${c.clause}
            GROUP BY substr(e.ended_on, 1, 7)`, [`${months[0]}-01`, ...c.params]);

        /* ---- the shape of the payroll ---- */
        const byRole = await store.query<{ role: string; n: number }>(
          `SELECT e.role, COUNT(*) AS n FROM employees e
            WHERE e.status <> 'left'${c.clause} GROUP BY e.role ORDER BY 2 DESC`, c.params);

        const byLocation = await store.query<{
          location_code: string | null; name: string | null; n: number; salesmen: number;
        }>(`SELECT e.location_code, l.name, COUNT(*) AS n,
                   SUM(CASE WHEN e.is_salesman = 1 THEN 1 ELSE 0 END) AS salesmen
              FROM employees e LEFT JOIN locations l ON l.code = e.location_code
             WHERE e.status <> 'left'${c.clause}
             GROUP BY e.location_code, l.name ORDER BY 3 DESC`, c.params);

        /* ---- how long people stay ---- */
        const tenure = await store.query<{ started_on: string | null }>(
          `SELECT e.started_on FROM employees e WHERE e.status <> 'left'${c.clause}`, c.params);
        const BANDS = [
          { label: "Under a year", max: 1 }, { label: "1 to 3 years", max: 3 },
          { label: "3 to 5 years", max: 5 }, { label: "5 to 10 years", max: 10 },
          { label: "Over 10 years", max: 999 },
        ];
        const tenureBands = BANDS.map((b) => ({ label: b.label, count: 0 }));
        let tenureKnown = 0;
        for (const t of tenure) {
          if (!t.started_on) continue;
          tenureKnown += 1;
          const years = u.daysBetween(t.started_on, today) / 365.25;
          const i = BANDS.findIndex((b) => years < b.max);
          tenureBands[i === -1 ? BANDS.length - 1 : i].count += 1;
        }

        /* ---- the renewal window ---- */
        const visaBands = [
          { label: "Already past", to: today },
          { label: "Inside 30 days", to: u.addDays(today, 30) },
          { label: "31 to 60 days", to: u.addDays(today, 60) },
          { label: "61 to 90 days", to: u.addDays(today, 90) },
          { label: "Inside 6 months", to: u.addDays(today, 183) },
        ];
        const visaRows = await store.query<{ visa_expires_on: string }>(
          `SELECT e.visa_expires_on FROM employees e
            WHERE e.status <> 'left' AND e.visa_expires_on IS NOT NULL${c.clause}`, c.params);
        let seen = 0;
        const visa = visaBands.map((b) => {
          const n = visaRows.filter((r) => r.visa_expires_on <= b.to).length - seen;
          seen += n;
          return { label: b.label, count: n };
        });

        /* ---- leave taken, by month and by kind ---- */
        const leaveByMonth = await store.query<{ m: string; kind: string; days: number }>(
          `SELECT substr(l.from_date, 1, 7) AS m, l.kind, SUM(l.days) AS days
             FROM leave_requests l JOIN employees e ON e.code = l.employee_code
            WHERE l.status = 'approved' AND l.from_date >= ?${c.clause}
            GROUP BY substr(l.from_date, 1, 7), l.kind`, [`${months[0]}-01`, ...c.params]);

        /* ---- the leave the group owes ---- */
        const balance = await store.one<{ owed: number | null; people: number | null }>(
          `SELECT SUM(COALESCE(e.leave_days_year,0) + COALESCE(e.leave_days_carried,0) - COALESCE(e.leave_days_taken,0)) AS owed,
                  COUNT(*) AS people
             FROM employees e
            WHERE e.status <> 'left' AND e.leave_days_year IS NOT NULL${c.clause}`, c.params);

        /* ---- who is off in the next month ---- */
        const upcoming = await store.query<{
          ref: string; name: string; kind: string; from_date: string; to_date: string;
          days: number; location_code: string | null;
        }>(`SELECT l.ref, e.name, l.kind, l.from_date, l.to_date, l.days, e.location_code
              FROM leave_requests l JOIN employees e ON e.code = l.employee_code
             WHERE l.status = 'approved' AND l.to_date >= ? AND l.from_date <= ?${c.clause}
             ORDER BY l.from_date LIMIT 60`, [today, u.addDays(today, 30), ...c.params]);

        const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
        const marked = days.reduce((a, d) => a + Number(d.present) + Number(d.absent) + Number(d.on_leave), 0);
        const presentTotal = days.reduce((a, d) => a + Number(d.present), 0);
        const absentTotal = days.reduce((a, d) => a + Number(d.absent), 0);

        return {
          asOf: today,
          source: "hr",
          /* Nobody marked is not nobody in. */
          attendance: marked === 0
            ? { available: false as const, reason: "Attendance has not been marked on any day in the last month." }
            : {
                available: true as const,
                days: days.map((d) => ({
                  date: d.date, present: Number(d.present), absent: Number(d.absent),
                  onLeave: Number(d.on_leave), late: Number(d.late),
                })),
                absenceRate: presentTotal + absentTotal > 0
                  ? Math.round((absentTotal / (presentTotal + absentTotal)) * 1000) / 10 : null,
                lateRate: presentTotal > 0
                  ? Math.round((days.reduce((a, d) => a + Number(d.late), 0) / presentTotal) * 1000) / 10 : null,
              },
          movement: months.map((m) => ({
            month: m,
            joiners: Number(joiners.find((j) => j.m === m)?.n ?? 0),
            leavers: Number(leavers.find((j) => j.m === m)?.n ?? 0),
          })),
          byRole: byRole.map((r) => ({ role: r.role, count: Number(r.n) })),
          byLocation: byLocation.map((r) => ({
            code: r.location_code, name: r.name ?? r.location_code ?? "Not placed",
            count: Number(r.n), salesmen: Number(r.salesmen),
            link: r.location_code ? u.link("location", r.location_code, r.name ?? r.location_code) : null,
          })),
          tenure: tenureKnown === 0
            ? { available: false as const, reason: "No start date is on record for anybody." }
            : { available: true as const, bands: tenureBands },
          visa,
          leaveByMonth: months.map((m) => ({
            month: m,
            annual: Number(leaveByMonth.find((l) => l.m === m && l.kind === "annual")?.days ?? 0),
            sick: Number(leaveByMonth.find((l) => l.m === m && l.kind === "sick")?.days ?? 0),
            other: leaveByMonth.filter((l) => l.m === m && l.kind !== "annual" && l.kind !== "sick")
              .reduce((a, l) => a + Number(l.days), 0),
          })),
          leaveOwed: { days: num(balance?.owed), people: num(balance?.people) },
          upcomingLeave: upcoming.map((r) => ({
            ref: r.ref, name: r.name, kind: r.kind, from: r.from_date, to: r.to_date,
            days: Number(r.days), locationCode: r.location_code,
            startsIn: u.daysBetween(today, r.from_date),
          })),
        };
      },

      /** One person: their record, their last month, and what they sell. */
      "GET hr/person": async (req, _res, q) => {
        u.need(req, "hr.view");
        const code = u.str(q.code);
        if (!code) bad("Choose a person first.");
        if (code.length > 40) bad("We could not find that person.", 404);
        const c = await companyClause(req);

        const p = await store.one<{
          code: string; name: string; company_code: string; location_code: string | null;
          role: string; job_title: string | null; is_salesman: number; status: string; started_on: string | null;
          ended_on: string | null; pay_band: string | null; monthly_target: number | null;
          leave_days_year: number | null; leave_days_taken: number | null; leave_days_carried: number | null; leave_year_from: string | null;
          visa_expires_on: string | null; phone: string | null; manager_code: string | null; weekly_off: string | null; shift_start: string | null;
        }>(`SELECT e.code, e.name, e.company_code, e.location_code, e.role, e.job_title, e.is_salesman, e.status,
                   e.started_on, e.ended_on, e.pay_band, e.monthly_target, e.leave_days_year,
                   e.leave_days_taken, e.leave_days_carried, e.leave_year_from, e.visa_expires_on, e.phone, e.manager_code, e.weekly_off, e.shift_start
              FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!p) bad("We could not find that person, or they are not yours to see.", 404);

        const today = ctx.todayIso();
        const att = await store.query<{ date: string; status: string; hours: number | null; late_minutes: number | null }>(
          `SELECT date, status, hours, late_minutes FROM attendance
            WHERE employee_code = ? AND date >= ? ORDER BY date DESC`, [code, u.addDays(today, -45)]);

        const leave = await store.query<{
          ref: string; kind: string; from_date: string; to_date: string; days: number;
          status: string; requested_on: string; decided_on: string | null; decided_by: string | null;
        }>(`SELECT ref, kind, from_date, to_date, days, status, requested_on, decided_on, decided_by
              FROM leave_requests WHERE employee_code = ? ORDER BY from_date DESC LIMIT 20`, [code]);

        const manager = p.manager_code
          ? await store.one<{ name: string }>("SELECT name FROM employees WHERE code = ?", [p.manager_code])
          : null;
        const reports = await store.query<{ code: string; name: string; role: string }>(
          "SELECT code, name, role FROM employees WHERE manager_code = ? AND status <> 'left' ORDER BY name", [code]);

        /* What they sell, but only for somebody allowed to see sales. */
        let sales: unknown = null;
        if (Number(p.is_salesman) === 1 && u.can(req, "sales.view")) {
          const months = u.monthsBack(6);
          const rows = await store.query<{ month: string; value: number | null; lines: number }>(
            `SELECT month, SUM(COALESCE(value,0)) AS value, COUNT(*) AS lines
               FROM movements WHERE salesman_code = ? AND kind IN ('sale','return') AND month >= ?
              GROUP BY month ORDER BY month`, [code, months[0]]);
          sales = {
            months: months.map((m) => ({
              month: m,
              value: rows.find((r) => r.month === m)?.value === undefined ? null
                : Number(rows.find((r) => r.month === m)!.value ?? 0),
              lines: Number(rows.find((r) => r.month === m)?.lines ?? 0),
            })),
            monthlyTarget: p.monthly_target === null ? null : Number(p.monthly_target),
          };
        }

        const present = att.filter((a) => a.status === "present").length;
        const absent = att.filter((a) => a.status === "absent").length;

        const login = await store.one<{ email: string | null; username: string | null; phone: string | null }>(
          "SELECT email, username, phone FROM users WHERE employee_code = ? AND active = 1", [code]);
        return {
          signIn: login ? { username: login.username, phone: login.phone, email: login.email } : null,
          person: {
            code: p.code, name: p.name, companyCode: p.company_code, locationCode: p.location_code,
            role: p.role, jobTitle: p.job_title, isSalesman: Number(p.is_salesman) === 1, status: p.status,
            startedOn: p.started_on, endedOn: p.ended_on, payBand: p.pay_band,
            monthlyTarget: p.monthly_target === null ? null : Number(p.monthly_target),
            leaveDaysYear: p.leave_days_year === null ? null : Number(p.leave_days_year),
            leaveDaysTaken: p.leave_days_taken === null ? null : Number(p.leave_days_taken),
            leaveDaysCarried: p.leave_days_carried === null ? null : Number(p.leave_days_carried),
            /* not noted yet (the nightly leave-year job does it): worked out the way it would */
            leaveYearFrom: p.leave_year_from ?? (p.started_on ? leaveYearStart(p.started_on, today) : null) ?? `${today.slice(0, 4)}-01-01`,
            leaveDaysLeft: leaveLeft(p),
            visaExpiresOn: p.visa_expires_on, phone: p.phone,
            visaDaysLeft: p.visa_expires_on ? u.daysBetween(today, p.visa_expires_on) : null,
            yearsOfService: p.started_on
              ? Math.round((u.daysBetween(p.started_on, today) / 365.25) * 10) / 10 : null,
            managerCode: p.manager_code, managerName: manager?.name ?? null,
            weeklyOff: p.weekly_off, shiftStart: p.shift_start,
          },
          reports: reports.map((r) => ({ code: r.code, name: r.name, role: r.role })),
          /* days that do not count as service, for the end-of-service estimate */
          unpaidDays: Number((await store.one<{ n: number }>(
            "SELECT COALESCE(SUM(days), 0) AS n FROM leave_requests WHERE employee_code = ? AND kind = 'unpaid' AND status = 'approved' AND from_date <= ?",
            [code, p.ended_on ?? today]))?.n ?? 0)
            + Number((await store.one<{ n: number }>(
              "SELECT COUNT(*) AS n FROM attendance WHERE employee_code = ? AND status = 'absent' AND date <= ?", [code, p.ended_on ?? today]))?.n ?? 0),
          attendance: att.length === 0
            ? { available: false as const, reason: "No attendance has been marked for this person." }
            : {
                available: true as const,
                days: att.map((a) => ({
                  date: a.date, status: a.status,
                  hours: a.hours === null ? null : Number(a.hours),
                  lateMinutes: a.late_minutes === null ? null : Number(a.late_minutes),
                })),
                presentDays: present, absentDays: absent,
                attendanceRate: present + absent > 0
                  ? Math.round((present / (present + absent)) * 1000) / 10 : null,
              },
          leave: leave.map((l) => ({
            ref: l.ref, kind: l.kind, from: l.from_date, to: l.to_date, days: Number(l.days),
            status: l.status, requestedOn: l.requested_on, decidedOn: l.decided_on, decidedBy: l.decided_by,
          })),
          sales,
          asOf: today, source: "hr",
        };
      },

      /** The companies and shops this person keeps records for: what the add and change forms offer. */
      "GET hr/places": async (req) => {
        u.need(req, "hr.view");
        const companies = await places(req);
        return {
          companies, roles: HR.jobRoles, leaveKinds: LEAVE_KINDS.map((k) => ({ key: k, label: LEAVE_LABEL[k] })), annualLeaveDays: HR.annualLeaveDays,
          emptyReason: companies.length === 0 ? "No companies you look after are set up yet, so nobody can be added." : null,
        };
      },

      /** Mark one person for one day. The register, kept by hand. */
      "POST hr/attendance/mark": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = u.str(b.employeeCode);
        const date = b.date === undefined || b.date === null || b.date === "" ? ctx.todayIso() : dateOf(b.date, "The day");
        const status = u.str(b.status);
        if (!code) bad("Choose a person first.");
        if (!status || !["present", "absent", "leave", "off", "sick"].includes(status)) {
          bad("A day is one of: present, absent, leave, off or sick.");
        }
        if (!date) bad("That is not a date we can read.");
        if (date > ctx.todayIso()) bad("Attendance cannot be marked for a day that has not happened.");
        const hours = amount(b.hours, "Hours", 0, 24);
        const late = amount(b.lateMinutes, "Minutes late", 0, 720, "int");
        const note = text(b.note, 300, "The note");

        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string; started_on: string | null; ended_on: string | null; status: string }>(
          `SELECT e.code, e.name, e.started_on, e.ended_on, e.status FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to mark.", 404);
        await refuseOwn(ctx, req.user.id, who.code, "mark attendance for");
        if (who.started_on && date < who.started_on) bad(`${who.name} started on ${who.started_on}, after that day.`);
        if (who.status === "left" && who.ended_on && date > who.ended_on) bad(`${who.name} left on ${who.ended_on}, before that day.`);

        const before = await store.one<{ status: string; hours: number | null; late_minutes: number | null; note: string | null }>(
          "SELECT status, hours, late_minutes, note FROM attendance WHERE employee_code = ? AND date = ?", [code, date]);
        await store.run(
          `INSERT INTO attendance (employee_code, date, status, hours, late_minutes, note)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (employee_code, date) DO UPDATE SET
             status = excluded.status, hours = excluded.hours,
             late_minutes = excluded.late_minutes, note = excluded.note`,
          [code, date, status, hours, late, note]);
        if (before) await recordChange(req, "hr.attendance.changed", `${code} ${date}`, before && { ...before, note: undefined }, { status, hours, late_minutes: late });

        return { ok: true, message: `${who.name} marked ${status} for ${date}.`, employeeCode: code, date, status };
      },

      /** Raise a leave request on somebody's behalf. The counter has no login. */
      "POST hr/leave/request": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = u.str(b.employeeCode);
        const kind = u.str(b.kind) ?? "annual";
        if (!code) bad("Choose a person first.");
        if (!LEAVE_KINDS.includes(kind)) bad(`Leave is one of: ${LEAVE_KINDS.map((k) => LEAVE_LABEL[k].toLowerCase()).join(", ")}.`);
        const from = dateOf(b.from, "The first day"), to = dateOf(b.to, "The last day");
        if (!from || !to) bad("Give the first and last day of the leave.");
        if (to < from) bad("The last day cannot come before the first.");
        const reason = text(b.reason, 500, "The reason");

        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string; status: string; company_code: string; leave_days_year: number | null; leave_days_taken: number | null; leave_days_carried: number | null }>(
          `SELECT e.code, e.name, e.status, e.company_code, e.leave_days_year, e.leave_days_taken, e.leave_days_carried FROM employees e
            WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to act for.", 404);
        if (who.status === "left") bad(`${who.name} has left, so no leave can be booked for them.`, 409);

        const days = u.daysBetween(from, to) + 1;
        if (days > 120) bad("That is longer than any leave this product is built to hold.");
        const clash = await store.one<{ ref: string; from_date: string; to_date: string }>(
          `SELECT ref, from_date, to_date FROM leave_requests
            WHERE employee_code = ? AND status IN ('requested','approved') AND from_date <= ? AND to_date >= ?`, [code, to, from]);
        if (clash) bad(`That overlaps ${clash.ref} (${clash.from_date} to ${clash.to_date}). Refuse or cancel that one first.`, 409);

        const left = leaveLeft(who);
        const ref = newRef("LV");
        await store.run(
          `INSERT INTO leave_requests (ref, employee_code, kind, from_date, to_date, days, status, requested_on, reason, requested_by)
           VALUES (?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?)`,
          [ref, code, kind, from, to, days, ctx.todayIso(), reason, req.user.name]);
        const user = await userOfEmployee(store, code);
        if (user) {
          await notify(store, [user], {
            kind: "people", title: `HR booked ${days} day${days === 1 ? "" : "s"} of ${LEAVE_LABEL[kind].toLowerCase()} for you`,
            body: `${from} to ${to}. It waits for a decision.`, linkKind: "my-leave", linkRef: ref,
          });
        }

        return {
          ok: true, ref, days,
          /* Said plainly rather than refused: an operation that cannot book
             somebody's emergency leave because a balance is short is an
             operation nobody uses twice. */
          message: spendsBalance(kind) && left !== null && days > left
            ? `Raised ${ref}. Note that ${who.name} has ${left} days left and this asks for ${days}.`
            : `Raised ${ref} for ${who.name}: ${days} day${days === 1 ? "" : "s"}. It waits for a decision.`,
        };
      },

      /**
       * Put somebody new on file. The code is the company's next free one
       * (RDS-0001, RDS-0002 …) unless HR gives the payroll's own. Recorded as
       * made in the app, so nothing that clears imported or demonstration
       * staff ever takes them away.
       */
      "POST hr/person/create": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const name = text(b.name, 120, "The name");
        if (!name || name.length < 2) bad("A person needs a name.");
        const company = u.str(b.companyCode)?.toUpperCase() ?? null;
        if (!company) bad("Choose the company they work for.");
        const mine = await places(req);
        const co = mine.find((x) => x.code === company);
        if (!co) bad("That company is not one you keep records for.", 403);
        const location = await shopOf(company, u.str(b.locationCode));
        const role = roleOf(b.role ?? "other");
        const jobTitle = text(b.jobTitle, 80, "The job title");
        const isSalesman = b.isSalesman === undefined || b.isSalesman === null ? role === "salesman" : b.isSalesman === true || b.isSalesman === 1 || b.isSalesman === "1";
        const startedOn = dateOf(b.startedOn, "The start date");
        if (startedOn && startedOn > u.addDays(ctx.todayIso(), 180)) bad("A start date more than six months ahead is too far out to put on file yet.");
        const phone = phoneOf(b.phone);
        const visa = dateOf(b.visaExpiresOn, "The visa expiry");
        const target = amount(b.monthlyTarget, "The monthly target", 0, 100_000_000);
        const leaveYear = amount(b.leaveDaysYear, "Leave days a year", 0, 60, "half");
        const payBand = text(b.payBand, 20, "The pay band");
        const manager = await managerOf(company, u.str(b.managerCode), null);
        let code = u.str(b.code)?.toUpperCase() ?? null;
        if (code !== null && !/^[A-Z0-9][A-Z0-9._-]{1,29}$/.test(code)) bad("A code is 2 to 30 letters, digits, dots, dashes or underscores, like RDS-0042.");

        for (let attempt = 0; attempt < 5; attempt++) {
          if (!code || attempt > 0 && !u.str(b.code)) {
            const rows = await store.query<{ code: string }>("SELECT code FROM employees WHERE code LIKE ?", [`${company}-%`]);
            const top = rows.map((r) => Number(r.code.slice(company.length + 1))).filter((n) => Number.isInteger(n)).reduce((a, n) => Math.max(a, n), 0);
            code = `${company}-${String(top + 1 + attempt).padStart(4, "0")}`;
          }
          const taken = await store.one<{ name: string }>("SELECT name FROM employees WHERE code = ?", [code]);
          if (taken) {
            if (u.str(b.code)) bad(`${code} is already ${taken.name}'s code.`, 409);
            continue;
          }
          try {
            await store.run(
              `INSERT INTO employees (code, name, company_code, location_code, role, job_title, is_salesman, started_on, status,
                                      monthly_target, pay_band, leave_days_year, leave_days_taken, visa_expires_on, phone, manager_code, source)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, 0, ?, ?, ?, 'app')`,
              [code, name, company, location, role, jobTitle, isSalesman ? 1 : 0, startedOn, isSalesman ? target : null,
                payBand, leaveYear, visa, phone, manager]);
          } catch (err) {
            /* Two people added at the same moment took the same next code: take the one after. */
            if (/unique|duplicate/i.test(String((err as Error)?.message ?? "")) && !u.str(b.code)) continue;
            throw err;
          }
          await recordChange(req, "hr.person.created", code, null,
            { name, company, location, role, jobTitle, isSalesman, startedOn, phone, visa, target, leaveYear, manager });
          return {
            ok: true, code,
            message: `${name} is on file as ${code} at ${co.name.replace(/\.+$/, "")}. Give them a sign-in from their record so they can check in and book leave.`,
          };
        }
        bad("We could not find a free code just now. Try again, or give the code yourself.", 409);
      },

      /** Change a person's record. Never their pay — the band is as far as
       *  this product goes, and there is no salary column to change. A leaver
       *  is recorded with hr/person/leaver, which also closes their sign-in. */
      "POST hr/person/save": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = u.str(b.code);
        if (!code) bad("Choose a person first.");

        const c = await companyClause(req);
        const who = await store.one<Record<string, unknown> & { code: string; name: string; company_code: string; role: string; status: string; started_on: string | null }>(
          `SELECT e.code, e.name, e.company_code, e.location_code, e.role, e.job_title, e.is_salesman, e.status, e.started_on, e.ended_on,
                  e.monthly_target, e.pay_band, e.leave_days_year, e.leave_days_taken, e.leave_days_carried, e.phone, e.visa_expires_on, e.manager_code,
                  e.weekly_off, e.shift_start
             FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to change.", 404);


        const next: Record<string, string | number | null> = {};
        if (b.name !== undefined) {
          const name = text(b.name, 120, "The name");
          if (!name || name.length < 2) bad("A person needs a name.");
          next.name = name;
        }
        if (b.locationCode !== undefined) next.location_code = await shopOf(who.company_code, u.str(b.locationCode));
        if (b.role !== undefined) {
          /* A role the import wrote that is not on the list stays as it is
             until somebody picks a new one; it does not block every other change. */
          const raw = u.str(b.role)?.toLowerCase() ?? null;
          if (raw !== who.role) {
            next.role = roleOf(raw);
            if (b.isSalesman === undefined) next.is_salesman = next.role === "salesman" ? 1 : 0;
          }
        }
        if (b.isSalesman !== undefined) next.is_salesman = b.isSalesman === true || b.isSalesman === 1 || b.isSalesman === "1" ? 1 : 0;
        if (b.jobTitle !== undefined) next.job_title = text(b.jobTitle, 80, "The job title");
        if (b.status !== undefined) {
          const st = u.str(b.status);
          if (st === "left") bad("Record a leaver with \"Record a leaver\": it also closes their sign-in.");
          if (!st || !["active", "on_leave"].includes(st)) bad("A status is active or on leave.");
          next.status = st;
          /* Taken back on: they are employed again, with no end date. */
          if (who.status === "left") next.ended_on = null;
        }
        if (b.startedOn !== undefined) next.started_on = dateOf(b.startedOn, "The start date");
        if (b.monthlyTarget !== undefined) next.monthly_target = amount(b.monthlyTarget, "The monthly target", 0, 100_000_000);
        if (b.payBand !== undefined) next.pay_band = text(b.payBand, 20, "The pay band");
        if (b.leaveDaysYear !== undefined) next.leave_days_year = amount(b.leaveDaysYear, "Leave days a year", 0, 60, "half");
        /* Opening balances: what they had already taken, and carried in, when the
           company started using this. Kept in the change history like any field. */
        if (b.leaveDaysTaken !== undefined) next.leave_days_taken = amount(b.leaveDaysTaken, "Leave days taken this year", 0, 365, "half") ?? 0;
        if (b.leaveDaysCarried !== undefined) next.leave_days_carried = amount(b.leaveDaysCarried, "Leave days carried in", 0, 365, "half") ?? 0;
        if (b.phone !== undefined) next.phone = phoneOf(b.phone);
        if (b.visaExpiresOn !== undefined) next.visa_expires_on = dateOf(b.visaExpiresOn, "The visa expiry");
        if (b.managerCode !== undefined) next.manager_code = await managerOf(who.company_code, u.str(b.managerCode), code);
        if (b.weeklyOff !== undefined) {
          const w = u.str(b.weeklyOff)?.toLowerCase() ?? null;
          if (w !== null && !["sun", "mon", "tue", "wed", "thu", "fri", "sat"].includes(w)) bad("A day off is a day of the week.");
          next.weekly_off = w;
        }
        if (b.shiftStart !== undefined) {
          const s = u.str(b.shiftStart);
          if (s !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) bad("Give the shift start as hours and minutes, like 13:00.");
          next.shift_start = s;
        }

        /* Only what actually changes is written, and kept with what it was. */
        const changed = Object.keys(next).filter((k) => String(who[k] ?? "") !== String(next[k] ?? ""));
        if (changed.length === 0) return { ok: true, code, changed: [], message: `Nothing to change for ${who.name}.` };
        if (changed.some((k) => k.startsWith("leave_days_"))) await refuseOwn(ctx, req.user.id, code, "change the leave balance of");
        await store.run(`UPDATE employees SET ${changed.map((k) => `${k} = ?`).join(", ")} WHERE code = ?`, [...changed.map((k) => next[k]), code]);
        await recordChange(req, "hr.person.changed", code,
          Object.fromEntries(changed.map((k) => [k, who[k] ?? null])), Object.fromEntries(changed.map((k) => [k, next[k]])));
        const label = Object.fromEntries(Object.entries(FIELDS).map(([api, col]) => [col, api]));
        return { ok: true, code, changed: changed.map((k) => label[k] ?? k), message: `Saved ${(next.name as string | undefined) ?? who.name}.` };
      },

      /**
       * Record that somebody has left. In one go: the record says left with
       * the last day, their sign-in is switched off and every session it has
       * ends, and anything they asked for that nobody has answered is
       * cancelled. Nothing is deleted; their history stays on file.
       */
      "POST hr/person/leaver": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = u.str(b.code);
        if (!code) bad("Choose a person first.");
        const endedOn = dateOf(b.endedOn, "The last day") ?? ctx.todayIso();
        const reason = text(b.reason, 300, "The reason");
        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string; status: string; started_on: string | null; ended_on: string | null }>(
          `SELECT e.code, e.name, e.status, e.started_on, e.ended_on FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to change.", 404);
        if (who.status === "left") bad(`${who.name} is already recorded as having left on ${who.ended_on ?? "an earlier day"}.`, 409);
        if (endedOn > ctx.todayIso()) bad("Record a leaver on or after their last day: their sign-in is switched off at once.");
        if (who.started_on && endedOn < who.started_on) bad(`${who.name} started on ${who.started_on}; the last day cannot be before that.`);

        /* Recording a leaver switches off their sign-in. A sign-in holding
           access HR lacks (an owner, an administrator) is not HR's to switch
           off: that is the users.manage check every other path makes. */
        const { userToSession } = await import("../session.ts");
        const linked = await store.query<Parameters<typeof userToSession>[1]>(
          "SELECT * FROM users WHERE employee_code = ? AND active = 1", [code]);
        const mine = new Set(req.user.permissions);
        for (const row of linked) {
          const theirs = (await userToSession(ctx, row)).permissions;
          if (theirs.some((p) => !mine.has(p))) {
            bad(`${who.name}'s sign-in has access you do not have. Ask an administrator to switch it off first, then record them as leaving.`, 403);
          }
        }

        const out = await store.tx(async (t) => {
          const moved = await t.run("UPDATE employees SET status = 'left', ended_on = ? WHERE code = ? AND status <> 'left'", [endedOn, code]);
          if (moved.changes !== 1) bad(`${who.name} was recorded as a leaver just now.`, 409);
          const users = await t.query<{ id: number; email: string | null; username: string | null }>(
            "SELECT id, email, username FROM users WHERE employee_code = ? AND active = 1", [code]);
          if (users.length > 0) {
            const ids = users.map((x) => x.id);
            const marks = ids.map(() => "?").join(",");
            await t.run(`UPDATE users SET active = 0 WHERE id IN (${marks})`, ids);
            await t.run(`DELETE FROM sessions WHERE user_id IN (${marks})`, ids);
          }
          const leave = await t.run(
            /* requests still waiting, and approved leave that starts after their last day:
               neither will happen, and it must not show in "Who is off" */
            "UPDATE leave_requests SET status = 'cancelled', decided_on = ?, decided_by = ?, decision_note = 'Left the company' WHERE employee_code = ? AND (status = 'requested' OR (status = 'approved' AND from_date > ?))",
            [ctx.todayIso(), req.user.name, code, endedOn]);
          await t.run("DELETE FROM attendance WHERE employee_code = ? AND date > ? AND status IN ('leave','sick')", [code, endedOn]);
          const papers = await t.run(
            "UPDATE doc_requests SET status = 'cancelled', updated_at = ?, handled_by = ?, hr_note = 'Left the company' WHERE employee_code = ? AND status IN ('requested','in_progress')",
            [Date.now(), req.user.name, code]);
          return { signIns: users.map((x) => x.username ?? x.email ?? String(x.id)), leave: leave.changes, papers: papers.changes };
        });
        await recordChange(req, "hr.person.left", code, { status: who.status }, { status: "left", endedOn, ...out });
        const bits = [
          out.signIns.length ? `their sign-in (${out.signIns.join(", ")}) is switched off` : "they had no sign-in",
          out.leave ? `${out.leave} leave request${out.leave === 1 ? "" : "s"} cancelled` : null,
          out.papers ? `${out.papers} paper request${out.papers === 1 ? "" : "s"} cancelled` : null,
        ].filter(Boolean);
        return { ok: true, code, ...out, message: `${who.name} recorded as leaving on ${endedOn}; ${bits.join(", ")}.` };
      },

      /**
       * Approve or refuse a leave request. The decision and the balance move
       * together, and only while it is still requested: two approvals at once spend the
       * days once, and only annual leave spends them at all.
       */
      "POST hr/leave/decide": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { ref?: string; decision?: string; reason?: string };
        const ref = u.str(b.ref);
        const decision = u.str(b.decision);
        if (!ref) bad("Choose a request first.");
        if (decision !== "approved" && decision !== "refused") bad("A decision is either approved or refused.");
        const note = text(b.reason, 500, "The reason");
        if (decision === "refused" && !note) bad("Say why it is refused; the employee will read it.");

        /* Only leave for a company this person looks after. Without this,
           HR held to one company could approve another company's leave. */
        const c = await companyClause(req);
        const row = await store.one<{ ref: string; status: string; employee_code: string; days: number; kind: string; from_date: string; to_date: string; name: string; company_code: string }>(
          `SELECT l.ref, l.status, l.employee_code, l.days, l.kind, l.from_date, l.to_date, e.name, e.company_code
             FROM leave_requests l JOIN employees e ON e.code = l.employee_code
            WHERE l.ref = ?${c.clause}`, [ref, ...c.params]);
        if (!row) bad("We could not find that request, or it is not yours to decide.", 404);
        await refuseOwn(ctx, req.user.id, row.employee_code, "decide leave for");
        if (row.status !== "requested") bad(`That request was already ${row.status}.`, 409);

        await store.tx(async (t) => {
          /* The decision note is kept apart from the employee's own reason,
             which this used to overwrite. */
          const moved = await t.run(
            "UPDATE leave_requests SET status = ?, decided_on = ?, decided_by = ?, decision_note = ? WHERE ref = ? AND status = 'requested'",
            [decision, ctx.todayIso(), req.user.name, note, ref]);
          if (moved.changes !== 1) {
            const now = await t.one<{ status: string }>("SELECT status FROM leave_requests WHERE ref = ?", [ref]);
            bad(`That request was already ${now?.status ?? "decided"}.`, 409);
          }
          if (decision === "approved" && spendsBalance(row.kind)) {
            await t.run("UPDATE employees SET leave_days_taken = COALESCE(leave_days_taken, 0) + ? WHERE code = ?",
              [Number(row.days), row.employee_code]);
          }
          if (decision === "approved") await writeLeaveDays(t, row);
        });
        const user = await userOfEmployee(store, row.employee_code);
        if (user) {
          await notify(store, [user], {
            kind: "people",
            title: `Your ${LEAVE_LABEL[row.kind]?.toLowerCase() ?? "leave"} from ${row.from_date} to ${row.to_date} was ${decision}`,
            body: note, linkKind: "my-leave", linkRef: ref,
          });
        }
        return {
          ok: true, ref, status: decision,
          message: `Leave ${decision} for ${row.name}.`
            + (decision === "approved" && spendsBalance(row.kind) ? ` ${row.days} day${Number(row.days) === 1 ? "" : "s"} taken off their annual leave.` : "")
            + (user ? " They have been told." : " They have no sign-in, so tell them yourself."),
        };
      },

      /**
       * Cancel approved leave that has not started, or shorten leave to an
       * earlier last day (they came back early, or plans changed). The days
       * given back return to their annual leave and come off the register.
       */
      "POST hr/leave/change": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { ref?: string; action?: string; lastDay?: string; reason?: string };
        const ref = u.str(b.ref);
        const action = u.str(b.action);
        if (!ref) bad("Choose a request first.");
        if (action !== "cancel" && action !== "shorten") bad("Leave is either cancelled or shortened.");
        const note = text(b.reason, 500, "The reason");
        const c = await companyClause(req);
        const row = await store.one<{ ref: string; status: string; employee_code: string; days: number; kind: string; from_date: string; to_date: string; name: string }>(
          `SELECT l.ref, l.status, l.employee_code, l.days, l.kind, l.from_date, l.to_date, e.name
             FROM leave_requests l JOIN employees e ON e.code = l.employee_code
            WHERE l.ref = ?${c.clause}`, [ref, ...c.params]);
        if (!row) bad("We could not find that request, or it is not yours to change.", 404);
        await refuseOwn(ctx, req.user.id, row.employee_code, "change approved leave for");
        if (row.status !== "approved") bad(`Only approved leave can be changed; this one is ${row.status}.`, 409);
        const today = ctx.todayIso();

        let lastDay = row.to_date;
        if (action === "cancel") {
          if (row.from_date <= today) bad("That leave has started. Shorten it to the day before they came back instead.", 409);
        } else {
          const asked = dateOf(b.lastDay, "The new last day");
          if (!asked) bad("Give the new last day.");
          if (asked < row.from_date) bad(`The leave starts on ${row.from_date}; to drop all of it, cancel it instead.`);
          if (asked >= row.to_date) bad(`The leave already ends on ${row.to_date}. Shortening means an earlier last day.`);
          lastDay = asked;
        }
        const back = action === "cancel" ? Number(row.days) : u.daysBetween(lastDay, row.to_date);

        await store.tx(async (t) => {
          const moved = action === "cancel"
            ? await t.run("UPDATE leave_requests SET status = 'cancelled', decided_on = ?, decided_by = ?, decision_note = ? WHERE ref = ? AND status = 'approved' AND to_date = ?",
                [today, req.user.name, note, ref, row.to_date])
            : await t.run("UPDATE leave_requests SET to_date = ?, days = ?, decision_note = ? WHERE ref = ? AND status = 'approved' AND to_date = ?",
                [lastDay, Number(row.days) - back, note, ref, row.to_date]);
          if (moved.changes !== 1) bad("That request changed just now. Look at it again.", 409);
          if (spendsBalance(row.kind)) {
            await t.run("UPDATE employees SET leave_days_taken = CASE WHEN COALESCE(leave_days_taken, 0) - ? < 0 THEN 0 ELSE COALESCE(leave_days_taken, 0) - ? END WHERE code = ?",
              [back, back, row.employee_code]);
          }
          await clearLeaveDays(t, ref, row.employee_code, action === "cancel" ? row.from_date : u.addDays(lastDay, 1));
        });
        await recordChange(req, "hr.leave.changed", ref, { to: row.to_date, status: row.status }, { to: action === "cancel" ? null : lastDay, status: action === "cancel" ? "cancelled" : "approved" });

        const user = await userOfEmployee(store, row.employee_code);
        const said = action === "cancel"
          ? `Your ${LEAVE_LABEL[row.kind]?.toLowerCase() ?? "leave"} from ${row.from_date} to ${row.to_date} was cancelled`
          : `Your ${LEAVE_LABEL[row.kind]?.toLowerCase() ?? "leave"} now ends on ${lastDay}`;
        if (user) await notify(store, [user], { kind: "people", title: said, body: note, linkKind: "my-leave", linkRef: ref });
        const given = spendsBalance(row.kind) ? ` ${back} day${back === 1 ? "" : "s"} back on their annual leave.` : "";
        return {
          ok: true, ref, status: action === "cancel" ? "cancelled" : "approved", to: action === "cancel" ? row.to_date : lastDay,
          message: `${action === "cancel" ? `Leave cancelled for ${row.name}.` : `${row.name}'s leave now ends on ${lastDay}.`}${given}`
            + (user ? " They have been told." : " They have no sign-in, so tell them yourself."),
        };
      },
    },

    idem: ["POST hr/leave/change", "POST hr/leave/decide", "POST hr/leave/request", "POST hr/attendance/mark", "POST hr/person/save",
      "POST hr/person/create", "POST hr/person/leaver"],
  };
};
