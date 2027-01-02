/**
 * HR — the employee file and the month's paperwork:
 *
 *   documents   every dated paper (passport, Emirates ID, visa, labour card,
 *               insurance, contract, probation) with its expiry and a scan;
 *   holidays    the company's public holidays;
 *   monthly     one line per person for the accountant: days in, absent, on
 *               each kind of leave, late, hours and overtime;
 *   transfer    moving somebody to another company without losing their record;
 *   warnings    verbal, written and final, withdrawn rather than deleted;
 *   checklists  what is done when somebody joins or leaves (items from Settings).
 *
 * No salary is held here or anywhere: the monthly report is days and hours,
 * for whoever runs payroll to price.
 */
import { csvLines } from "../../lib/sx/csv.ts";
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { DOCUMENT_KINDS, HR, LEAVE_KINDS, LEAVE_LABEL, WARNING_KINDS, isWorkingDay, notify, realDate, refuseOwn, userOfEmployee, warningsOf } from "../people.ts";

const MAX_FILE = 5 * 1024 * 1024;

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** The companies this reader keeps HR records for: null means all. */
  const companies = async (req: Req): Promise<string[] | null> => {
    const scope = await u.locationScope(req);
    if (scope.codes === null) return null;
    if (scope.codes.length === 0) return [];
    return (await store.query<{ company_code: string }>(
      `SELECT DISTINCT company_code FROM locations WHERE code IN (${scope.codes.map(() => "?").join(",")})`, scope.codes)).map((r) => r.company_code);
  };
  const inCompanies = (codes: string[] | null, col: string) =>
    codes === null ? { clause: "", params: [] as string[] }
      : codes.length === 0 ? { clause: " AND 1 = 0", params: [] as string[] }
        : { clause: ` AND ${col} IN (${codes.map(() => "?").join(",")})`, params: codes };

  const employee = async (req: Req, code: string | null) => {
    if (!code) bad("Choose a person first.");
    const c = inCompanies(await companies(req), "company_code");
    const e = await store.one<{ code: string; name: string; company_code: string; location_code: string | null; status: string; ended_on: string | null }>(
      `SELECT code, name, company_code, location_code, status, ended_on FROM employees WHERE code = ?${c.clause}`, [code!, ...c.params]);
    if (!e) bad("We could not find that person, or they are not yours to see.", 404);
    return e!;
  };
  const day = (v: unknown, what: string): string | null => {
    const s = u.str(v as string | undefined);
    if (s === null) return null;
    if (!realDate(s)) bad(`${what} is not a date we can read.`);
    return s;
  };
  const kindLabel = (k: string) => DOCUMENT_KINDS.find((d) => d.key === k)?.label ?? k;
  const daysTo = (expires: string | null, today: string) => (expires ? u.daysBetween(today, expires) : null);
  const state = (d: number | null) => d === null ? "no_date" : d < 0 ? "expired" : d <= 30 ? "soon" : d <= HR.horizonDays ? "upcoming" : "ok";

  const LISTS = ["joining", "leaving"] as const;
  const itemsOf = async (list: (typeof LISTS)[number]) =>
    [...new Set(String((await store.settings())[`people.${list}Checklist`] ?? "").split(",").map((x) => x.trim()).filter(Boolean))];
  const isLeaving = (e: { status: string; ended_on: string | null }) => e.status === "left" || !!e.ended_on;

  /** Tell the person, on their own sign-in if they have one. */
  const tell = async (code: string, title: string, body: string) => {
    const user = await userOfEmployee(store, code);
    if (user) await notify(store, [user], { kind: "people", title, body, linkKind: "url", linkRef: "/dashboard/me?tab=warnings" });
  };

  return {
    action: "hr",
    routes: {
      /* ------------------------------------------------------ documents */

      "GET hr/documents": async (req, _res, q) => {
        u.need(req, "hr.view");
        const e = await employee(req, u.str(q.code));
        const today = ctx.todayIso();
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, kind, number, issued_on, expires_on, note, file_name, updated_at, updated_by FROM employee_documents
            WHERE employee_code = ? ORDER BY CASE WHEN expires_on IS NULL THEN 1 ELSE 0 END, expires_on, id`, [e.code]);
        const have = new Set(rows.map((r) => String(r.kind)));
        return {
          employee: { code: e.code, name: e.name },
          kinds: DOCUMENT_KINDS,
          rows: rows.map((r) => {
            const left = daysTo(r.expires_on ? String(r.expires_on) : null, today);
            return {
              id: Number(r.id), kind: r.kind, label: kindLabel(String(r.kind)), number: r.number, issuedOn: r.issued_on, expiresOn: r.expires_on,
              note: r.note, fileName: r.file_name, daysLeft: left, state: state(left), updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
            };
          }),
          /* the papers a UAE employee's file is expected to hold, not yet on it */
          missing: DOCUMENT_KINDS.filter((k) => HR.requiredDocuments.includes(k.key) && !have.has(k.key))
            .map((k) => k.label),
          canManage: u.can(req, "hr.manage"),
        };
      },

      /** Everything running out, across the people this reader keeps. */
      "GET hr/documents/expiring": async (req, _res, q) => {
        u.need(req, "hr.view");
        const today = ctx.todayIso();
        const within = Math.min(365, Math.max(0, Number(q.days) || HR.horizonDays));
        const c = inCompanies(await companies(req), "e.company_code");
        const rows = await store.query<Record<string, unknown>>(
          `SELECT d.id, d.kind, d.number, d.expires_on, e.code, e.name, e.company_code, l.name AS shop
             FROM employee_documents d JOIN employees e ON e.code = d.employee_code
             LEFT JOIN locations l ON l.code = e.location_code
            WHERE e.status <> 'left' AND d.expires_on IS NOT NULL AND d.expires_on <> '' AND d.expires_on <= ?${c.clause}
            ORDER BY d.expires_on, e.name`, [u.addDays(today, within), ...c.params]);
        /* The visa date on the employee's own record counts too, until it is put on file as a paper. */
        const visas = await store.query<Record<string, unknown>>(
          `SELECT e.code, e.name, e.company_code, e.visa_expires_on, l.name AS shop FROM employees e LEFT JOIN locations l ON l.code = e.location_code
            WHERE e.status <> 'left' AND e.visa_expires_on IS NOT NULL AND e.visa_expires_on <> '' AND e.visa_expires_on <= ?${c.clause}
              AND NOT EXISTS (SELECT 1 FROM employee_documents d WHERE d.employee_code = e.code AND d.kind = 'visa')`,
          [u.addDays(today, within), ...c.params]);
        const out = [
          ...rows.map((r) => ({ id: Number(r.id), kind: String(r.kind), label: kindLabel(String(r.kind)), number: r.number, expiresOn: String(r.expires_on) })
            ).map((d, i) => ({ ...d, employeeCode: String(rows[i].code), name: String(rows[i].name), company: String(rows[i].company_code), shop: rows[i].shop })),
          ...visas.map((v) => ({ id: null, kind: "visa", label: "Residence visa", number: null, expiresOn: String(v.visa_expires_on),
            employeeCode: String(v.code), name: String(v.name), company: String(v.company_code), shop: v.shop })),
        ].map((d) => { const left = daysTo(d.expiresOn, today); return { ...d, daysLeft: left, state: state(left) }; })
          .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
        const people = Number((await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM employees e WHERE e.status <> 'left'${c.clause}`, c.params))?.n ?? 0);
        const withFile = Number((await store.one<{ n: number }>(
          `SELECT COUNT(DISTINCT e.code) AS n FROM employees e JOIN employee_documents d ON d.employee_code = e.code WHERE e.status <> 'left'${c.clause}`, c.params))?.n ?? 0);
        return {
          rows: out, within,
          expired: out.filter((d) => d.state === "expired").length, soon: out.filter((d) => d.state === "soon").length,
          people, peopleWithNoPapers: people - withFile, asOf: today,
        };
      },

      "POST hr/document": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const e = await employee(req, u.str(b.employeeCode as string | undefined));
        const kind = u.str(b.kind as string | undefined);
        if (!kind || !DOCUMENT_KINDS.some((k) => k.key === kind)) bad("Choose what kind of paper it is.");
        const number = u.str(b.number as string | undefined), note = u.str(b.note as string | undefined);
        if ((number ?? "").length > 60) bad("The number is too long: keep it under 60 characters.");
        if ((note ?? "").length > 300) bad("The note is too long: keep it under 300 characters.");
        const issued = day(b.issuedOn, "The issue date"), expires = day(b.expiresOn, "The expiry date");
        if (issued && expires && expires < issued) bad("It cannot run out before it was issued.");
        const id = u.int(b.id);
        const now = Date.now();
        if (id) {
          const r = await store.run(
            "UPDATE employee_documents SET kind = ?, number = ?, issued_on = ?, expires_on = ?, note = ?, updated_at = ?, updated_by = ? WHERE id = ? AND employee_code = ?",
            [kind!, number, issued, expires, note, now, req.user.name, id, e.code]);
          if (r.changes === 0) bad("We could not find that paper.", 404);
        } else {
          await store.run(
            "INSERT INTO employee_documents (employee_code, kind, number, issued_on, expires_on, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [e.code, kind!, number, issued, expires, note, now, req.user.name]);
        }
        /* the record's own visa date follows the paper, so the old reminder and this one never disagree */
        if (kind === "visa" && expires) await store.run("UPDATE employees SET visa_expires_on = ? WHERE code = ?", [expires, e.code]);
        return { ok: true, message: `${kindLabel(kind!)} saved for ${e.name}.` };
      },

      "POST hr/document/delete": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { id?: unknown; employeeCode?: string };
        const e = await employee(req, u.str(b.employeeCode));
        const r = await store.run("DELETE FROM employee_documents WHERE id = ? AND employee_code = ?", [u.int(b.id) ?? 0, e.code]);
        if (r.changes === 0) bad("We could not find that paper.", 404);
        return { ok: true, message: "Removed from the file." };
      },

      /** A scan of the paper: sent as a file (application/octet-stream), kept with it. */
      "POST hr/document/file": async (req, _res, q) => {
        u.need(req, "hr.manage");
        const e = await employee(req, u.str(q.employeeCode));
        const f = req.body as { filename?: string; bytes?: number; data?: Uint8Array } | undefined;
        if (!f?.data || !(f.data instanceof Uint8Array) || f.data.byteLength === 0) bad("Choose a file to attach.");
        if (f!.data!.byteLength > MAX_FILE) bad("That file is too big. The limit is 5 MB: scan it smaller.", 413);
        const name = String(f!.filename ?? "scan").replace(/[\r\n"\\/]/g, "_").slice(0, 120);
        if (!/\.(pdf|jpe?g|png|webp)$/i.test(name)) bad("Attach a PDF or a picture (JPG, PNG).");
        const r = await store.run("UPDATE employee_documents SET file_name = ?, file_data = ?, updated_at = ?, updated_by = ? WHERE id = ? AND employee_code = ?",
          [name, Buffer.from(f!.data!).toString("base64"), Date.now(), req.user.name, u.int(q.id) ?? 0, e.code]);
        if (r.changes === 0) bad("We could not find that paper.", 404);
        return { ok: true, message: `${name} attached.` };
      },

      "GET hr/document/file": async (req, _res, q) => {
        u.need(req, "hr.view");
        const c = inCompanies(await companies(req), "e.company_code");
        const f = await store.one<{ file_name: string | null; file_data: string | null }>(
          `SELECT d.file_name, d.file_data FROM employee_documents d JOIN employees e ON e.code = d.employee_code WHERE d.id = ?${c.clause}`,
          [u.int(q.id) ?? 0, ...c.params]);
        if (!f?.file_data) bad("There is no scan on that paper.", 404);
        const name = String(f!.file_name ?? "scan");
        /* always a download: a file somebody uploaded must not open as one of our pages */
        return {
          raw: new Uint8Array(Buffer.from(f!.file_data!, "base64")),
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
            "x-content-type-options": "nosniff",
          },
        };
      },

      /* ------------------------------------------------------- warnings */

      "GET hr/warnings": async (req, _res, q) => {
        u.need(req, "hr.view");
        const e = await employee(req, u.str(q.code));
        const company = await store.one<{ name: string }>("SELECT name FROM companies WHERE code = ?", [e.company_code]);
        return {
          employee: { code: e.code, name: e.name, companyName: company?.name ?? e.company_code },
          kinds: Object.entries(WARNING_KINDS).map(([key, label]) => ({ key, label })),
          rows: await warningsOf(store, e.code), today: ctx.todayIso(), canManage: u.can(req, "hr.manage"),
        };
      },

      "POST hr/warning": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const e = await employee(req, u.str(b.employeeCode as string | undefined));
        await refuseOwn(ctx, req.user.id, e.code, "give a warning to");
        const kind = u.str(b.kind as string | undefined);
        if (!kind || !Object.hasOwn(WARNING_KINDS, kind)) bad("Choose verbal, written or final.");
        const date = day(b.date, "The date") ?? ctx.todayIso();
        if (date > ctx.todayIso()) bad("A warning cannot be dated in the future.");
        const reason = u.str(b.reason as string | undefined), expected = u.str(b.expected as string | undefined);
        if (!reason) bad("Write the reason.");
        if (!expected) bad("Write what is expected from now on.");
        if (reason!.length > 1000 || expected!.length > 1000) bad("Keep each box under 1,000 characters.");
        await store.run(
          "INSERT INTO employee_warnings (employee_code, kind, date, reason, expected, issued_by, issued_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [e.code, kind!, date, reason!, expected!, req.user.name, Date.now()]);
        await tell(e.code, `${WARNING_KINDS[kind!]} on your record`, "Read it in My workplace and acknowledge it.");
        return { ok: true, message: `${WARNING_KINDS[kind!]} recorded for ${e.name}.` };
      },

      "POST hr/warning/withdraw": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { id?: unknown; employeeCode?: string; reason?: string };
        const e = await employee(req, u.str(b.employeeCode));
        await refuseOwn(ctx, req.user.id, e.code, "withdraw a warning from");
        const reason = u.str(b.reason);
        if ((reason ?? "").length > 300) bad("The reason is too long: keep it under 300 characters.");
        const r = await store.run(
          "UPDATE employee_warnings SET withdrawn_by = ?, withdrawn_at = ?, withdrawn_reason = ? WHERE id = ? AND employee_code = ? AND withdrawn_at IS NULL",
          [req.user.name, Date.now(), reason, u.int(b.id) ?? 0, e.code]);
        if (r.changes === 0) bad("We could not find that warning, or it is already withdrawn.", 404);
        await tell(e.code, "A warning on your record was withdrawn", reason ?? "See My workplace.");
        return { ok: true, message: "Warning withdrawn. It stays on file, marked withdrawn." };
      },

      /* ----------------------------------------------------- checklists */

      "GET hr/checklist": async (req, _res, q) => {
        u.need(req, "hr.view");
        const e = await employee(req, u.str(q.code));
        const ticks = await store.query<{ list: string; item: string; done_by: string | null; done_at: number }>(
          "SELECT list, item, done_by, done_at FROM employee_checklist WHERE employee_code = ? ORDER BY done_at, id", [e.code]);
        const lists = [];
        for (const list of LISTS) {
          const mine = ticks.filter((t) => t.list === list);
          /* an item taken out of Settings after it was ticked stays on this person's card */
          const items = [...new Set([...(await itemsOf(list)), ...mine.map((t) => t.item)])].map((item) => {
            const t = mine.find((x) => x.item === item);
            return { item, done: !!t, doneBy: t?.done_by ?? null, doneAt: t ? Number(t.done_at) : null };
          });
          /* open once it has begun or they have left; until then HR starts it when notice is given */
          lists.push({ list, items, open: list === "joining" || isLeaving(e) || mine.length > 0 });
        }
        return { lists, canManage: u.can(req, "hr.manage") };
      },

      "POST hr/checklist": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { employeeCode?: string; list?: string; item?: string; done?: boolean };
        const e = await employee(req, u.str(b.employeeCode));
        await refuseOwn(ctx, req.user.id, e.code, "tick the checklist of");
        const list = LISTS.find((l) => l === b.list), item = u.str(b.item);
        if (!list || !item) bad("Choose an item on the checklist.");
        if (b.done === false) {
          await store.run("DELETE FROM employee_checklist WHERE employee_code = ? AND list = ? AND item = ?", [e.code, list!, item!]);
        } else {
          if (!(await itemsOf(list!)).includes(item!)) bad("That item is not on the checklist in Settings.");
          await store.run(
            "INSERT INTO employee_checklist (employee_code, list, item, done_by, done_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (employee_code, list, item) DO NOTHING",
            [e.code, list!, item!, req.user.name, Date.now()]);
        }
        return { ok: true, message: "Checklist saved." };
      },

      /* ------------------------------------------------------- holidays */

      "GET hr/holidays": async (req) => {
        u.need(req, "hr.view");
        const rows = await store.query<{ date: string; name: string }>("SELECT date, name FROM public_holidays ORDER BY date DESC LIMIT 200");
        return { rows, canManage: u.can(req, "hr.manage") };
      },

      "POST hr/holidays": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { date?: string; name?: string; remove?: boolean };
        const date = day(b.date, "The date");
        if (!date) bad("Choose the date.");
        if (b.remove) {
          await store.run("DELETE FROM public_holidays WHERE date = ?", [date!]);
          return { ok: true, message: "Holiday removed." };
        }
        const name = u.str(b.name);
        if (!name || name.length > 80) bad("Give the holiday a name, under 80 characters.");
        await store.run("INSERT INTO public_holidays (date, name) VALUES (?, ?) ON CONFLICT (date) DO UPDATE SET name = excluded.name", [date!, name!]);
        /* nobody is absent on a holiday: a no-show already marked for that day comes off */
        await store.run("DELETE FROM attendance WHERE date = ? AND status = 'absent' AND note = 'No check-in'", [date!]);
        return { ok: true, message: `${name} added.` };
      },

      /* -------------------------------------------------------- monthly */

      /**
       * One line per person for a month: what whoever runs payroll needs,
       * and nothing about pay. ?format=csv downloads it.
       */
      "GET hr/monthly": async (req, res, q) => {
        u.need(req, "hr.view");
        const today = ctx.todayIso();
        const month = /^\d{4}-\d{2}$/.test(String(q.month)) ? String(q.month) : u.addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
        const first = `${month}-01`;
        const last = u.addDays(`${u.addDays(first, 31).slice(0, 7)}-01`, -1);
        const upTo = last < today ? last : today;
        const mine = await companies(req);
        const one = u.str(q.company);
        const codes = one ? (mine === null || mine.includes(one) ? [one] : []) : mine;
        const c = inCompanies(codes, "e.company_code");

        const people = await store.query<Record<string, unknown>>(
          `SELECT e.code, e.name, e.company_code, e.role, e.job_title, e.started_on, e.ended_on, e.status, e.weekly_off, l.name AS shop
             FROM employees e LEFT JOIN locations l ON l.code = e.location_code
            WHERE (e.started_on IS NULL OR e.started_on <= ?) AND (e.ended_on IS NULL OR e.ended_on >= ?)${c.clause}
            ORDER BY e.company_code, e.name`, [last, first, ...c.params]);
        const att = await store.query<{ employee_code: string; date: string; status: string; hours: number | null; late_minutes: number | null }>(
          `SELECT a.employee_code, a.date, a.status, a.hours, a.late_minutes FROM attendance a JOIN employees e ON e.code = a.employee_code
            WHERE a.date >= ? AND a.date <= ?${c.clause}`, [first, last, ...c.params]);
        const leave = await store.query<{ employee_code: string; kind: string; from_date: string; to_date: string }>(
          `SELECT r.employee_code, r.kind, r.from_date, r.to_date FROM leave_requests r JOIN employees e ON e.code = r.employee_code
            WHERE r.status = 'approved' AND r.from_date <= ? AND r.to_date >= ?${c.clause}`, [last, first, ...c.params]);
        /* sick days so far this calendar year, in order, for the pay tiers */
        const sickYear = await store.query<{ employee_code: string; date: string }>(
          `SELECT a.employee_code, a.date FROM attendance a JOIN employees e ON e.code = a.employee_code
            WHERE a.status = 'sick' AND a.date >= ? AND a.date <= ?${c.clause} ORDER BY a.date`, [`${month.slice(0, 4)}-01-01`, last, ...c.params]);
        const holidays = new Set((await store.query<{ date: string }>("SELECT date FROM public_holidays WHERE date >= ? AND date <= ?", [first, last])).map((h) => h.date));
        const cfg = await store.settings();
        const weeklyOff = (cfg["people.weeklyOff"] ?? "sun").trim() || "sun";
        const standard = Math.min(24, Math.max(1, Number(cfg["people.standardHours"] ?? 8) || 8));

        const days: string[] = [];
        for (let d = first; d <= last; d = u.addDays(d, 1)) days.push(d);
        const rows = people.map((p) => {
          const code = String(p.code);
          const mineAtt = att.filter((a) => a.employee_code === code);
          const from = p.started_on && String(p.started_on) > first ? String(p.started_on) : first;
          const to = p.ended_on && String(p.ended_on) < last ? String(p.ended_on) : last;
          const working = days.filter((d) => d >= from && d <= to && isWorkingDay(d, { weeklyOff, own: p.weekly_off as string | null, holidays }));
          const count = (s: string) => mineAtt.filter((a) => a.status === s).length;
          const present = count("present");
          const hours = mineAtt.reduce((a, x) => a + Number(x.hours ?? 0), 0);
          const overtime = mineAtt.reduce((a, x) => a + Math.max(0, Number(x.hours ?? 0) - standard), 0);
          const late = mineAtt.filter((a) => Number(a.late_minutes ?? 0) > 0);
          /* leave by kind, counted on the working days of this month it covers */
          const byKind: Record<string, number> = {};
          for (const l of leave.filter((x) => x.employee_code === code)) {
            const n = working.filter((d) => d >= l.from_date && d <= l.to_date).length;
            if (n) byKind[l.kind] = (byKind[l.kind] ?? 0) + n;
          }
          /* sick pay tiers, from Settings (UAE: the first 15 days of the year in full, the next 30 at half, the rest unpaid) */
          const sick = sickYear.filter((s) => s.employee_code === code).map((s) => s.date);
          const tier = { full: 0, half: 0, unpaid: 0 };
          sick.forEach((d, i) => { if (d >= first) { if (i < HR.sickFullPayDays) tier.full++; else if (i < HR.sickFullPayDays + HR.sickHalfPayDays) tier.half++; else tier.unpaid++; } });
          const marked = new Set(mineAtt.map((a) => a.date));
          return {
            code, name: p.name, company: p.company_code, shop: p.shop ?? null, role: p.job_title ?? p.role,
            joined: p.started_on && String(p.started_on) >= first ? p.started_on : null,
            left: p.ended_on && String(p.ended_on) <= last ? p.ended_on : null,
            workingDays: working.length, present, absent: count("absent"),
            annualLeave: byKind.annual ?? 0, sick: count("sick"), sickFullPay: tier.full, sickHalfPay: tier.half, sickUnpaid: tier.unpaid,
            unpaidLeave: byKind.unpaid ?? 0,
            otherLeave: Object.entries(byKind).filter(([k]) => !["annual", "sick", "unpaid"].includes(k)).reduce((a, [, n]) => a + n, 0),
            lateDays: late.length, lateMinutes: late.reduce((a, x) => a + Number(x.late_minutes ?? 0), 0),
            hours: Math.round(hours * 100) / 100, overtimeHours: Math.round(overtime * 100) / 100,
            /* working days up to today with nothing on the register: neither in, nor on leave, nor marked absent */
            notRecorded: working.filter((d) => d <= upTo && !marked.has(d)).length,
          };
        });

        if (q.format === "csv") {
          const head = ["Code", "Name", "Company", "Shop", "Role", "Joined", "Left", "Working days", "Present", "Absent", "Annual leave", "Sick",
            "Sick full pay", "Sick half pay", "Sick unpaid", "Unpaid leave", "Other leave", "Late days", "Late minutes", "Hours", "Overtime hours", "Not recorded"];
          const lines = rows.map((r) => [r.code, r.name, r.company, r.shop, r.role, r.joined, r.left, r.workingDays, r.present, r.absent, r.annualLeave, r.sick,
            r.sickFullPay, r.sickHalfPay, r.sickUnpaid, r.unpaidLeave, r.otherLeave, r.lateDays, r.lateMinutes, r.hours, r.overtimeHours, r.notRecorded]);
          res.headers["content-type"] = "text/csv; charset=utf-8";
          res.headers["content-disposition"] = `attachment; filename="attendance-${month}${one ? `-${one}` : ""}.csv"`;
          return { raw: `\ufeff${csvLines([head, ...lines])}\n`, headers: res.headers };
        }
        return {
          month, from: first, to: last, rows, standardHours: standard, weeklyOff, sickFullPayDays: HR.sickFullPayDays, sickHalfPayDays: HR.sickHalfPayDays, holidays: [...holidays].sort(),
          leaveKinds: LEAVE_KINDS.map((k) => ({ key: k, label: LEAVE_LABEL[k] })),
          totals: {
            people: rows.length, absent: rows.reduce((a, r) => a + r.absent, 0), lateDays: rows.reduce((a, r) => a + r.lateDays, 0),
            overtimeHours: Math.round(rows.reduce((a, r) => a + r.overtimeHours, 0) * 100) / 100, notRecorded: rows.reduce((a, r) => a + r.notRecorded, 0),
          },
          asOf: today,
        };
      },

      /* ------------------------------------------------------- transfer */

      /** Move somebody to another company of the group: same record, same history, same leave. */
      "POST hr/person/transfer": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { code?: string; companyCode?: string; locationCode?: string };
        const e = await employee(req, u.str(b.code));
        if (e.status === "left") bad(`${e.name} has left. Take them back on first.`);
        const to = u.str(b.companyCode);
        const mine = await companies(req);
        const target = to ? await store.one<{ code: string; name: string }>("SELECT code, name FROM companies WHERE code = ? AND COALESCE(kind, 'company') <> 'group'", [to]) : null;
        if (!target || (mine !== null && !mine.includes(target.code))) bad("Choose a company you keep records for.");
        if (target!.code === e.company_code) bad(`${e.name} already works for ${target!.name}. To change their shop, use Change.`);
        const shop = u.str(b.locationCode);
        if (shop && !(await store.one("SELECT code FROM locations WHERE code = ? AND company_code = ? AND active = 1", [shop, target!.code]))) {
          bad("That shop does not belong to the company you chose.");
        }
        await store.tx(async (t) => {
          await t.run("UPDATE employees SET company_code = ?, location_code = ?, manager_code = NULL WHERE code = ?", [target!.code, shop, e.code]);
          /* their sign-in follows them: what was held to the old company is held to the new one */
          const users = await t.query<{ id: number }>("SELECT id FROM users WHERE employee_code = ?", [e.code]);
          for (const x of users) {
            await t.run("UPDATE user_scope SET value = ? WHERE user_id = ? AND kind = 'company' AND value = ?", [target!.code, x.id, e.company_code]);
            await t.run("DELETE FROM user_scope WHERE user_id = ? AND kind = 'location' AND value IN (SELECT code FROM locations WHERE company_code = ?)", [x.id, e.company_code]);
            await t.run("DELETE FROM sessions WHERE user_id = ?", [x.id]);
          }
        });
        return { ok: true, message: `${e.name} now works for ${target!.name}. Their record, leave and history came with them.` };
      },
    },
  };
};
