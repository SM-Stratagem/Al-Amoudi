/** §6 HR operations.
 *
 *  Headcount, attendance, leave and the dates a UAE operation must not miss.
 *
 *  Deliberately narrow. This holds no salaries — employees carry a pay band,
 *  not a figure — and no personal identifiers beyond a name, a phone and a
 *  visa expiry. An operations dashboard should answer "who is in today" and
 *  "whose visa runs out next month"; it has no business being a personnel
 *  file, and the data request does not ask for one. */
import type { Ctx, ModuleDef } from "../types.ts";
import { notify, userOfEmployee } from "../people.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** HR is scoped by company like everything else. */
  const companyClause = async (req: Parameters<typeof u.need>[0], col = "e.company_code") => {
    const scope = await u.locationScope(req);
    if (scope.codes === null) return { clause: "", params: [] as string[] };
    const rows = await store.query<{ company_code: string }>(
      `SELECT DISTINCT company_code FROM locations WHERE code IN (${scope.codes.map(() => "?").join(",") || "''"})`,
      scope.codes);
    const codes = rows.map((r) => r.company_code);
    if (codes.length === 0) return { clause: ` AND 1 = 0`, params: [] as string[] };
    return { clause: ` AND ${col} IN (${codes.map(() => "?").join(",")})`, params: codes };
  };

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

        return {
          asOf: today,
          headcount: { active, onLeave, left, total: active + onLeave },
          byCompany: [...new Set(head.map((h) => h.company_code))].map((code) => ({
            companyCode: code,
            active: head.filter((h) => h.company_code === code && h.status === "active").reduce((a, h) => a + Number(h.n), 0),
            onLeave: head.filter((h) => h.company_code === code && h.status === "on_leave").reduce((a, h) => a + Number(h.n), 0),
          })),
          /* Nobody marked yet is not the same as nobody in. */
          today: marked === 0
            ? { available: false, reason: "Attendance has not been marked for today yet." }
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
        if (status) { where.push("e.status = ?"); params.push(status); }
        if (search) { where.push("(LOWER(e.name) LIKE ? OR LOWER(e.code) LIKE ?)"); params.push(`%${search.toLowerCase()}%`, `%${search.toLowerCase()}%`); }

        const total = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM employees e WHERE ${where.join(" AND ")}${c.clause}`,
          [...params, ...c.params]);

        const rows = await store.query<{
          code: string; name: string; company_code: string; location_code: string | null;
          role: string; is_salesman: number; status: string; started_on: string | null;
          pay_band: string | null; leave_days_year: number | null; leave_days_taken: number | null;
          visa_expires_on: string | null; phone: string | null;
        }>(`SELECT code, name, company_code, location_code, role, is_salesman, status,
                   started_on, pay_band, leave_days_year, leave_days_taken, visa_expires_on, phone
              FROM employees e WHERE ${where.join(" AND ")}${c.clause}
             ORDER BY e.name LIMIT ? OFFSET ?`,
          [...params, ...c.params, limit, offset]);

        return {
          total: Number(total?.n ?? 0),
          rows: rows.map((r) => ({
            code: r.code, name: r.name, companyCode: r.company_code,
            locationCode: r.location_code, role: r.role,
            isSalesman: Number(r.is_salesman) === 1, status: r.status,
            startedOn: r.started_on, payBand: r.pay_band,
            leaveDaysYear: r.leave_days_year === null ? null : Number(r.leave_days_year),
            leaveDaysTaken: r.leave_days_taken === null ? null : Number(r.leave_days_taken),
            leaveDaysLeft: r.leave_days_year === null || r.leave_days_taken === null
              ? null : Number(r.leave_days_year) - Number(r.leave_days_taken),
            visaExpiresOn: r.visa_expires_on, phone: r.phone,
          })),
        };
      },

      /** Leave, with the decisions on it. */
      "GET hr/leave": async (req, _res, q) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const status = u.str(q.status);
        const { limit, offset } = u.page(q);
        const where = status ? " AND l.status = ?" : "";
        const params = status ? [status] : [];

        const rows = await store.query<{
          ref: string; employee_code: string; name: string; company_code: string; kind: string;
          from_date: string; to_date: string; days: number; status: string;
          requested_on: string; decided_on: string | null; decided_by: string | null;
        }>(`SELECT l.ref, l.employee_code, e.name, e.company_code, l.kind, l.from_date, l.to_date,
                   l.days, l.status, l.requested_on, l.decided_on, l.decided_by
              FROM leave_requests l JOIN employees e ON e.code = l.employee_code
             WHERE 1 = 1${where}${c.clause}
             ORDER BY l.from_date DESC LIMIT ? OFFSET ?`,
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
          })),
        };
      },

      /** Attendance for one day, per location. */
      "GET hr/attendance": async (req, _res, q) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const date = u.str(q.date) ?? ctx.todayIso();

        const rows = await store.query<{
          employee_code: string; name: string; company_code: string; location_code: string | null;
          status: string; hours: number | null; late_minutes: number | null;
        }>(`SELECT a.employee_code, e.name, e.company_code, e.location_code,
                   a.status, a.hours, a.late_minutes
              FROM attendance a JOIN employees e ON e.code = a.employee_code
             WHERE a.date = ?${c.clause}
             ORDER BY e.location_code, e.name`, [date, ...c.params]);

        return {
          date,
          available: rows.length > 0,
          reason: rows.length === 0 ? "Attendance has not been marked for this day." : null,
          rows: rows.map((r) => ({
            code: r.employee_code, name: r.name, companyCode: r.company_code,
            locationCode: r.location_code, status: r.status,
            hours: r.hours === null ? null : Number(r.hours),
            lateMinutes: r.late_minutes === null ? null : Number(r.late_minutes),
          })),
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
          `SELECT SUM(COALESCE(e.leave_days_year,0) - COALESCE(e.leave_days_taken,0)) AS owed,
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
        const c = await companyClause(req);

        const p = await store.one<{
          code: string; name: string; company_code: string; location_code: string | null;
          role: string; is_salesman: number; status: string; started_on: string | null;
          ended_on: string | null; pay_band: string | null; monthly_target: number | null;
          leave_days_year: number | null; leave_days_taken: number | null;
          visa_expires_on: string | null; phone: string | null; manager_code: string | null;
        }>(`SELECT e.code, e.name, e.company_code, e.location_code, e.role, e.is_salesman, e.status,
                   e.started_on, e.ended_on, e.pay_band, e.monthly_target, e.leave_days_year,
                   e.leave_days_taken, e.visa_expires_on, e.phone, e.manager_code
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

        const login = await store.one<{ email: string }>(
          "SELECT email FROM users WHERE employee_code = ? AND active = 1", [code]);
        return {
          signIn: login ? { email: login.email } : null,
          person: {
            code: p.code, name: p.name, companyCode: p.company_code, locationCode: p.location_code,
            role: p.role, isSalesman: Number(p.is_salesman) === 1, status: p.status,
            startedOn: p.started_on, endedOn: p.ended_on, payBand: p.pay_band,
            monthlyTarget: p.monthly_target === null ? null : Number(p.monthly_target),
            leaveDaysYear: p.leave_days_year === null ? null : Number(p.leave_days_year),
            leaveDaysTaken: p.leave_days_taken === null ? null : Number(p.leave_days_taken),
            leaveDaysLeft: p.leave_days_year === null || p.leave_days_taken === null
              ? null : Number(p.leave_days_year) - Number(p.leave_days_taken),
            visaExpiresOn: p.visa_expires_on, phone: p.phone,
            visaDaysLeft: p.visa_expires_on ? u.daysBetween(today, p.visa_expires_on) : null,
            yearsOfService: p.started_on
              ? Math.round((u.daysBetween(p.started_on, today) / 365.25) * 10) / 10 : null,
            managerCode: p.manager_code, managerName: manager?.name ?? null,
          },
          reports: reports.map((r) => ({ code: r.code, name: r.name, role: r.role })),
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

      /** Mark one person for one day. The register, kept by hand. */
      "POST hr/attendance/mark": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as {
          employeeCode?: string; date?: string; status?: string;
          hours?: number; lateMinutes?: number; note?: string;
        };
        const code = u.str(b.employeeCode);
        const date = u.str(b.date) ?? ctx.todayIso();
        const status = u.str(b.status);
        if (!code) bad("Choose a person first.");
        if (!status || !["present", "absent", "leave", "off", "sick"].includes(status)) {
          bad("A day is one of: present, absent, leave, off or sick.");
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) bad("That is not a date we can read.");
        if (date > ctx.todayIso()) bad("Attendance cannot be marked for a day that has not happened.");

        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string }>(
          `SELECT e.code, e.name FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to mark.", 404);

        const hours = u.int(b.hours);
        const late = u.int(b.lateMinutes);
        await store.run(
          `INSERT INTO attendance (employee_code, date, status, hours, late_minutes, note)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (employee_code, date) DO UPDATE SET
             status = excluded.status, hours = excluded.hours,
             late_minutes = excluded.late_minutes, note = excluded.note`,
          [code, date, status, hours, late, u.str(b.note)]);

        return { ok: true, message: `${who.name} marked ${status} for ${date}.`, employeeCode: code, date, status };
      },

      /** Raise a leave request on somebody's behalf. The counter has no login. */
      "POST hr/leave/request": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as {
          employeeCode?: string; kind?: string; from?: string; to?: string; reason?: string;
        };
        const code = u.str(b.employeeCode);
        const kind = u.str(b.kind) ?? "annual";
        const from = u.str(b.from);
        const to = u.str(b.to);
        if (!code) bad("Choose a person first.");
        if (!["annual", "sick", "unpaid", "emergency"].includes(kind)) bad("Leave is annual, sick, unpaid or emergency.");
        if (!from || !to) bad("Give the first and last day of the leave.");
        if (to < from) bad("The last day cannot come before the first.");

        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string; leave_days_year: number | null; leave_days_taken: number | null }>(
          `SELECT e.code, e.name, e.leave_days_year, e.leave_days_taken FROM employees e
            WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to act for.", 404);

        const days = u.daysBetween(from, to) + 1;
        if (days > 120) bad("That is longer than any leave this product is built to hold.");

        const left = who.leave_days_year === null || who.leave_days_taken === null
          ? null : Number(who.leave_days_year) - Number(who.leave_days_taken);

        const ref = `LV-${Date.now().toString(36).toUpperCase()}`;
        await store.run(
          `INSERT INTO leave_requests (ref, employee_code, kind, from_date, to_date, days, status, requested_on, reason, requested_by)
           VALUES (?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?)`,
          [ref, code, kind, from, to, days, ctx.todayIso(), u.str(b.reason), req.user.name]);

        return {
          ok: true, ref, days,
          /* Said plainly rather than refused: an operation that cannot book
             somebody's emergency leave because a balance is short is an
             operation nobody uses twice. */
          message: kind === "annual" && left !== null && days > left
            ? `Raised ${ref}. Note that ${who.name} has ${left} days left and this asks for ${days}.`
            : `Raised ${ref} for ${who.name}: ${days} days.`,
        };
      },

      /** Change a person's record. Never their pay — the band is as far as
       *  this product goes, and there is no salary column to change. */
      "POST hr/person/save": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = u.str(b.code);
        if (!code) bad("Choose a person first.");

        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string }>(
          `SELECT e.code, e.name FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to change.", 404);

        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        const put = (col: string, value: string | number | null) => { sets.push(`${col} = ?`); params.push(value); };

        if (b.name !== undefined) {
          const name = u.str(b.name);
          if (!name) bad("A person needs a name.");
          put("name", name);
        }
        if (b.locationCode !== undefined) {
          const loc = u.str(b.locationCode);
          if (loc) {
            const found = await store.one<{ code: string }>("SELECT code FROM locations WHERE code = ? AND active = 1", [loc]);
            if (!found) bad("We do not know that location.");
          }
          put("location_code", loc);
        }
        if (b.role !== undefined) {
          const role = u.str(b.role);
          if (!role || !["salesman", "storeman", "driver", "manager", "admin", "accounts"].includes(role)) {
            bad("A role is one of: salesman, storeman, driver, manager, admin or accounts.");
          }
          put("role", role);
          put("is_salesman", role === "salesman" ? 1 : 0);
        }
        if (b.status !== undefined) {
          const st = u.str(b.status);
          if (!st || !["active", "on_leave", "left"].includes(st)) bad("A status is active, on_leave or left.");
          put("status", st);
          if (st === "left") put("ended_on", ctx.todayIso());
        }
        if (b.monthlyTarget !== undefined) put("monthly_target", u.int(b.monthlyTarget));
        if (b.payBand !== undefined) put("pay_band", u.str(b.payBand));
        if (b.leaveDaysYear !== undefined) put("leave_days_year", u.int(b.leaveDaysYear));
        if (b.phone !== undefined) put("phone", u.str(b.phone));
        if (b.visaExpiresOn !== undefined) {
          const v = u.str(b.visaExpiresOn);
          if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) bad("That is not a date we can read.");
          put("visa_expires_on", v);
        }
        if (b.managerCode !== undefined) {
          const m = u.str(b.managerCode);
          if (m) {
            if (m === code) bad("Nobody reports to themselves.");
            const found = await store.one<{ code: string }>("SELECT code FROM employees WHERE code = ?", [m]);
            if (!found) bad("We do not know that manager.");
          }
          put("manager_code", m);
        }

        if (sets.length === 0) bad("Nothing was changed.");
        await store.run(`UPDATE employees SET ${sets.join(", ")} WHERE code = ?`, [...params, code]);
        return { ok: true, code, message: `Saved ${who.name}.` };
      },

      /** Approve or refuse a leave request. The only write HR makes. */
      "POST hr/leave/decide": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { ref?: string; decision?: string; reason?: string };
        const ref = u.str(b.ref);
        const decision = u.str(b.decision);
        if (!ref) bad("Choose a request first.");
        if (decision !== "approved" && decision !== "refused") bad("A decision is either approved or refused.");

        /* Only leave for a company this person looks after. Without this,
           HR held to one company could approve another company's leave. */
        const c = await companyClause(req);
        const row = await store.one<{ ref: string; status: string; employee_code: string; days: number; kind: string; from_date: string; to_date: string; name: string }>(
          `SELECT l.ref, l.status, l.employee_code, l.days, l.kind, l.from_date, l.to_date, e.name
             FROM leave_requests l JOIN employees e ON e.code = l.employee_code
            WHERE l.ref = ?${c.clause}`, [ref, ...c.params]);
        if (!row) bad("We could not find that request, or it is not yours to decide.", 404);
        if (row.status !== "requested") bad(`That request was already ${row.status}.`, 409);
        const note = u.str(b.reason) ?? null;
        if (decision === "refused" && !note) bad("Say why it is refused; the employee will read it.");

        /* The decision note is kept apart from the employee's own reason,
           which this used to overwrite. */
        await store.run(
          "UPDATE leave_requests SET status = ?, decided_on = ?, decided_by = ?, decision_note = ? WHERE ref = ?",
          [decision, ctx.todayIso(), req.user.name, note, ref]);

        /* Approving leave spends the employee's balance. Refusing does not. */
        if (decision === "approved") {
          await store.run(
            "UPDATE employees SET leave_days_taken = COALESCE(leave_days_taken,0) + ? WHERE code = ?",
            [Number(row.days), row.employee_code]);
        }
        const user = await userOfEmployee(store, row.employee_code);
        if (user) {
          await notify(store, [user], {
            kind: "people",
            title: `Your leave from ${row.from_date} to ${row.to_date} was ${decision}`,
            body: note, linkKind: "my-leave", linkRef: ref,
          });
        }
        return { ok: true, ref, status: decision, message: `Leave ${decision} for ${row.name}.${user ? " They have been told." : " They have no sign-in, so tell them yourself."}` };
      },
    },

    idem: ["POST hr/leave/decide", "POST hr/leave/request", "POST hr/attendance/mark", "POST hr/person/save"],
  };
};
