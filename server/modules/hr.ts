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

        const present = await store.one<{ present: number; absent: number; leave: number; late: number }>(
          `SELECT
             SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
             SUM(CASE WHEN a.status = 'absent'  THEN 1 ELSE 0 END) AS absent,
             SUM(CASE WHEN a.status IN ('leave','sick') THEN 1 ELSE 0 END) AS leave,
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

        const marked = n(present?.present) + n(present?.absent) + n(present?.leave);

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
                onLeave: n(present?.leave), late: n(present?.late),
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

      /** Approve or refuse a leave request. The only write HR makes. */
      "POST hr/leave/decide": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { ref?: string; decision?: string; reason?: string };
        const ref = u.str(b.ref);
        const decision = u.str(b.decision);
        if (!ref) bad("Choose a request first.");
        if (decision !== "approved" && decision !== "refused") bad("A decision is either approved or refused.");

        const row = await store.one<{ ref: string; status: string; employee_code: string; days: number }>(
          "SELECT ref, status, employee_code, days FROM leave_requests WHERE ref = ?", [ref]);
        if (!row) bad("We could not find that request.", 404);
        if (row.status !== "requested") bad(`That request was already ${row.status}.`, 409);

        await store.run(
          "UPDATE leave_requests SET status = ?, decided_on = ?, decided_by = ?, reason = ? WHERE ref = ?",
          [decision, ctx.todayIso(), req.user.name, u.str(b.reason) ?? null, ref]);

        /* Approving leave spends the employee's balance. Refusing does not. */
        if (decision === "approved") {
          await store.run(
            "UPDATE employees SET leave_days_taken = COALESCE(leave_days_taken,0) + ? WHERE code = ?",
            [Number(row.days), row.employee_code]);
        }
        return { ok: true, ref, status: decision, message: `Leave ${decision}.` };
      },
    },

    idem: ["POST hr/leave/decide"],
  };
};
