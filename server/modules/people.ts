/**
 * People — the employee's own view, and HR's inbox for what employees ask.
 *
 * An employee signs in and sees one screen: check in and out, book leave,
 * ask for a paper. HR hears about every request through the bell, decides
 * it, and the employee hears back the same way.
 *
 * Checking in is tied to the store. A web page cannot read the name of the
 * Wi-Fi a phone is on, but every request from the store's Wi-Fi arrives
 * from the store's own internet address; HR registers that address once,
 * from a device on the store's Wi-Fi, and a check-in from it is known to be
 * at the store. Where the rule allows it, a phone's position inside the
 * store's geofence counts too. Every check-in records how it was known.
 *
 * Everything an employee route answers is about the employee linked to the
 * signed-in user (users.employee_code), and nobody else.
 */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import {
  PAPER_KINDS, PAPER_STATUS, TZ, clientIp, dayFromClock, hrRecipients, ipMatches, metresBetween,
  notify, userOfEmployee, validAddress,
} from "../people.ts";
import { hashPassword, newToken, tokenHash } from "../session.ts";

const LEAVE_KINDS = ["annual", "sick", "unpaid", "emergency"];
const LEAVE_LABEL: Record<string, string> = { annual: "Annual leave", sick: "Sick leave", unpaid: "Unpaid leave", emergency: "Emergency leave" };
const PAPER_LABEL = Object.fromEntries(PAPER_KINDS.map((k) => [k.key, k.label]));
const STATUS_LABEL: Record<string, string> = {
  requested: "Requested", in_progress: "Being prepared", ready: "Ready to collect",
  collected: "Collected", refused: "Refused", cancelled: "Cancelled",
};

interface Employee {
  code: string; name: string; company_code: string; location_code: string | null; role: string;
  status: string; leave_days_year: number | null; leave_days_taken: number | null; manager_code: string | null;
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /** The employee behind this sign-in, or a plain refusal. */
  const me = async (req: Req): Promise<Employee> => {
    const row = await store.one<{ employee_code: string | null }>("SELECT employee_code FROM users WHERE id = ?", [req.user.id]);
    if (!row?.employee_code) {
      bad("Your sign-in is not linked to an employee record yet. Ask HR to link it.", 409);
    }
    const e = await store.one<Employee>(
      `SELECT code, name, company_code, location_code, role, status, leave_days_year, leave_days_taken, manager_code
         FROM employees WHERE code = ?`, [row!.employee_code!]);
    if (!e) bad("The employee record linked to your sign-in is no longer on file. Ask HR.", 409);
    return e!;
  };

  /** HR sees the companies its access reaches, like everything else. */
  const companyClause = async (req: Req, col = "e.company_code") => {
    const scope = await u.locationScope(req);
    if (scope.codes === null) return { clause: "", params: [] as string[], codes: null as string[] | null };
    const rows = scope.codes.length === 0 ? [] : await store.query<{ company_code: string }>(
      `SELECT DISTINCT company_code FROM locations WHERE code IN (${scope.codes.map(() => "?").join(",")})`, scope.codes);
    const codes = rows.map((r) => r.company_code);
    if (codes.length === 0) return { clause: " AND 1 = 0", params: [] as string[], codes };
    return { clause: ` AND ${col} IN (${codes.map(() => "?").join(",")})`, params: codes, codes };
  };

  const settings = async () => ({
    rule: (await store.setting("people.checkInRule", "network_or_gps")) || "network_or_gps",
    fence: await u.num("people.geofenceMeters", 200),
    shiftStart: (await store.setting("people.shiftStart", "08:00")) || "08:00",
    grace: await u.num("people.lateGraceMinutes", 10),
    sickBack: await u.num("people.sickBackdateDays", 7),
  });

  /** The company's shops, each with its registered networks and position. */
  const shopsOf = async (company: string) => {
    const shops = await store.query<{ code: string; name: string; lat: number | null; lng: number | null }>(
      "SELECT code, name, lat, lng FROM locations WHERE company_code = ? AND kind IN ('store','branch','cdc') AND active = 1", [company]);
    const nets = shops.length === 0 ? [] : await store.query<{ id: number; location_code: string; address: string }>(
      `SELECT id, location_code, address FROM location_networks WHERE location_code IN (${shops.map(() => "?").join(",")})`,
      shops.map((s) => s.code));
    return shops.map((s) => ({ ...s, networks: nets.filter((n) => n.location_code === s.code) }));
  };

  /** Where this request is, as far as the store's network and the phone's position can say. */
  const placeOf = async (req: Req, e: Employee, pos: { lat: number | null; lng: number | null; accuracy: number | null }) => {
    const cfg = await settings();
    const shops = await shopsOf(e.company_code);
    const ip = clientIp(req.headers);
    /* Prefer the person's own shop when two match. */
    const ordered = [...shops].sort((a, b) => Number(b.code === e.location_code) - Number(a.code === e.location_code));
    if (ip) {
      for (const s of ordered) {
        const hit = s.networks.find((n) => ipMatches(ip, n.address));
        if (hit) return { verifiedBy: "network" as const, location: s.code, locationName: s.name, ip, distance: null, networkId: hit.id, cfg };
      }
    }
    if (cfg.rule !== "network" && pos.lat !== null && pos.lng !== null) {
      let best: { s: (typeof shops)[number]; d: number } | null = null;
      for (const s of ordered) {
        if (s.lat === null || s.lng === null) continue;
        const d = metresBetween({ lat: pos.lat, lng: pos.lng }, { lat: Number(s.lat), lng: Number(s.lng) });
        if (!best || d < best.d) best = { s, d };
      }
      /* A position only counts when it is precise enough to tell the shop
         from the street outside it. */
      const precise = pos.accuracy === null || pos.accuracy <= Math.max(100, cfg.fence);
      if (best && precise && best.d <= cfg.fence) {
        return { verifiedBy: "gps" as const, location: best.s.code, locationName: best.s.name, ip, distance: Math.round(best.d), networkId: null, cfg };
      }
      if (best) return { verifiedBy: null, location: null, locationName: null, ip, distance: Math.round(best.d), networkId: null, cfg, nearest: best.s.name };
    }
    return { verifiedBy: null, location: null, locationName: null, ip, distance: null, networkId: null, cfg };
  };

  /** Rewrite the day's attendance line from its clock events. */
  const settleDay = async (employeeCode: string, date: string) => {
    const cfg = await settings();
    const events = await store.query<{ at: number; kind: string }>(
      "SELECT at, kind FROM clock_events WHERE employee_code = ? AND date = ? ORDER BY at", [employeeCode, date]);
    const day = dayFromClock(events.map((e) => ({ at: Number(e.at), kind: e.kind })), { shiftStart: cfg.shiftStart, grace: cfg.grace, timeZone: TZ });
    if (!day) return null;
    await store.run(
      `INSERT INTO attendance (employee_code, date, status, hours, late_minutes, note)
       VALUES (?, ?, 'present', ?, ?, 'From check-in')
       ON CONFLICT (employee_code, date) DO UPDATE SET
         status = 'present', hours = excluded.hours, late_minutes = excluded.late_minutes, note = excluded.note`,
      [employeeCode, date, day.hours, day.lateMinutes]);
    return day;
  };

  const leaveRow = (r: Record<string, unknown>) => ({
    ref: r.ref, kind: r.kind, kindLabel: LEAVE_LABEL[String(r.kind)] ?? r.kind,
    from: r.from_date, to: r.to_date, days: Number(r.days), status: r.status,
    requestedOn: r.requested_on, decidedOn: r.decided_on ?? null, decidedBy: r.decided_by ?? null,
    reason: r.reason ?? null, decisionNote: r.decision_note ?? null, requestedBy: r.requested_by ?? null,
  });
  const paperRow = (r: Record<string, unknown>) => ({
    ref: r.ref, kind: r.kind, kindLabel: PAPER_LABEL[String(r.kind)] ?? r.kind,
    addressedTo: r.addressed_to ?? null, purpose: r.purpose ?? null, neededBy: r.needed_by ?? null,
    status: r.status, statusLabel: STATUS_LABEL[String(r.status)] ?? r.status,
    requestedAt: Number(r.requested_at), updatedAt: r.updated_at === null ? null : Number(r.updated_at),
    handledBy: r.handled_by ?? null, hrNote: r.hr_note ?? null,
  });

  const ref = (prefix: string) => `${prefix}-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 36).toString(36).toUpperCase()}`;

  return {
    action: "people",
    routes: {
      /* ============================================== the employee's own */

      /** Everything on "My workplace", in one call. */
      "GET people/me": async (req) => {
        u.need(req, "self.service");
        const linked = await store.one<{ employee_code: string | null }>("SELECT employee_code FROM users WHERE id = ?", [req.user.id]);
        if (!linked?.employee_code) {
          return { linked: false, message: "Your sign-in is not linked to an employee record yet. HR links it from People." };
        }
        const e = await me(req);
        const today = ctx.todayIso();
        const cfg = await settings();
        const events = await store.query<{ at: number; kind: string; location_code: string | null; verified_by: string | null; distance_m: number | null; reason: string | null }>(
          "SELECT at, kind, location_code, verified_by, distance_m, reason FROM clock_events WHERE employee_code = ? AND date = ? ORDER BY at",
          [e.code, today]);
        const last = events.at(-1);
        const place = await placeOf(req, e, { lat: null, lng: null, accuracy: null });
        const shops = await shopsOf(e.company_code);
        const attendance = await store.query<{ date: string; status: string; hours: number | null; late_minutes: number | null; note: string | null }>(
          "SELECT date, status, hours, late_minutes, note FROM attendance WHERE employee_code = ? AND date >= ? ORDER BY date DESC",
          [e.code, u.addDays(today, -30)]);
        const leave = await store.query<Record<string, unknown>>(
          "SELECT * FROM leave_requests WHERE employee_code = ? ORDER BY requested_on DESC, id DESC LIMIT 30", [e.code]);
        const papers = await store.query<Record<string, unknown>>(
          "SELECT * FROM doc_requests WHERE employee_code = ? ORDER BY requested_at DESC LIMIT 30", [e.code]);
        const loc = e.location_code
          ? await store.one<{ name: string }>("SELECT name FROM locations WHERE code = ?", [e.location_code]) : null;
        const company = await store.one<{ name: string }>("SELECT name FROM companies WHERE code = ?", [e.company_code]);
        const pending = leave.filter((l) => l.status === "requested" && l.kind === "annual").reduce((a, l) => a + Number(l.days), 0);
        const left = e.leave_days_year === null ? null : Number(e.leave_days_year) - Number(e.leave_days_taken ?? 0);

        return {
          linked: true,
          today,
          employee: {
            code: e.code, name: e.name, role: e.role, status: e.status,
            company: e.company_code, companyName: company?.name ?? e.company_code,
            location: e.location_code, locationName: loc?.name ?? null,
          },
          clock: {
            state: last?.kind === "in" ? "in" : "out",
            events: events.map((x) => ({
              at: Number(x.at), kind: x.kind,
              location: x.location_code === e.location_code ? loc?.name ?? x.location_code : x.location_code,
              verifiedBy: x.verified_by, distance: x.distance_m, reason: x.reason,
            })),
            rule: cfg.rule, fence: cfg.fence, shiftStart: cfg.shiftStart, grace: cfg.grace,
            /* What the network says right now, before any position is sent. */
            here: { onStoreNetwork: place.verifiedBy === "network", location: place.locationName, ip: place.ip },
            shopsWithNetwork: shops.filter((s) => s.networks.length > 0).map((s) => s.name),
            shopsWithPosition: shops.filter((s) => s.lat !== null && s.lng !== null).map((s) => s.name),
          },
          attendance: attendance.map((a) => ({ date: a.date, status: a.status, hours: a.hours, lateMinutes: a.late_minutes, note: a.note })),
          leaveBalance: { year: e.leave_days_year, taken: e.leave_days_taken, left, pending },
          leave: leave.map(leaveRow),
          papers: papers.map(paperRow),
          paperKinds: PAPER_KINDS,
          leaveKinds: LEAVE_KINDS.map((k) => ({ key: k, label: LEAVE_LABEL[k] })),
          sickBackdateDays: cfg.sickBack,
        };
      },

      /** Check in or out, from the store. */
      "POST people/me/clock": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const b = (req.body ?? {}) as { kind?: string; lat?: unknown; lng?: unknown; accuracy?: unknown };
        const kind = u.str(b.kind);
        if (kind !== "in" && kind !== "out") bad("Say whether you are checking in or out.");
        const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
        const pos = { lat: num(b.lat), lng: num(b.lng), accuracy: num(b.accuracy) };
        if (pos.lat !== null && (Math.abs(pos.lat) > 90 || pos.lng === null || Math.abs(pos.lng) > 180)) bad("That position is not one we can read.");

        const now = Date.now();
        const date = ctx.todayIso();
        const last = await store.one<{ kind: string; at: number }>(
          "SELECT kind, at FROM clock_events WHERE employee_code = ? AND date = ? ORDER BY at DESC LIMIT 1", [e.code, date]);
        const time = (at: number) => new Date(at).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
        if (kind === "in" && last?.kind === "in") bad(`You are already checked in, since ${time(Number(last.at))}.`, 409);
        if (kind === "out" && last?.kind !== "in") bad("You are not checked in, so there is nothing to check out of.", 409);

        const place = await placeOf(req, e, pos);
        if (!place.verifiedBy && place.cfg.rule !== "flag") {
          const why = place.cfg.rule === "network"
            ? "Check-in only works on the store's Wi-Fi, and this device is not on a network registered for any of your company's shops."
            : place.distance !== null
              ? `You are about ${place.distance.toLocaleString("en-GB")} m from ${"nearest" in place ? place.nearest : "the nearest shop"}, and check-in works within ${place.cfg.fence} m, or on the store's Wi-Fi.`
              : "We could not tell that you are at the store. Connect to the store's Wi-Fi, or allow this page to use your location, and try again.";
          bad(why, 403);
        }

        await store.run(
          `INSERT INTO clock_events (employee_code, at, date, kind, location_code, verified_by, ip, lat, lng, accuracy_m, distance_m, reason, entered_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [e.code, now, date, kind, place.location ?? e.location_code, place.verifiedBy, place.ip,
            pos.lat, pos.lng, pos.accuracy, place.distance,
            place.verifiedBy ? null : "Not at a known store network or position; allowed by the check-in rule and flagged for HR."]);
        if (place.networkId) await store.run("UPDATE location_networks SET last_matched_at = ? WHERE id = ?", [now, place.networkId]);
        const day = await settleDay(e.code, date);

        /* A check-in nobody could place is the one thing HR needs to hear about. */
        if (!place.verifiedBy) {
          await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
            kind: "people", title: `${e.name} checked ${kind} away from the store`,
            body: "Not on a registered store network and not inside a shop's geofence. Check-ins shows it flagged.",
            linkKind: "checkins", linkRef: date,
          });
        }
        const how = place.verifiedBy === "network" ? `on ${place.locationName}'s network`
          : place.verifiedBy === "gps" ? `${place.distance} m from ${place.locationName}`
          : "flagged for HR: not at a known store";
        return {
          ok: true, kind, at: now, verifiedBy: place.verifiedBy, location: place.locationName,
          lateMinutes: kind === "in" ? day?.lateMinutes ?? 0 : null, hours: day?.hours ?? null,
          message: `Checked ${kind} at ${time(now)}, ${how}.`
            + (kind === "in" && (day?.lateMinutes ?? 0) > 0 ? ` That is ${day!.lateMinutes} minutes after the ${place.cfg.shiftStart} start.` : ""),
        };
      },

      /** Book leave for yourself. HR hears about it straight away. */
      "POST people/me/leave": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const b = (req.body ?? {}) as { kind?: string; from?: string; to?: string; reason?: string };
        const kind = u.str(b.kind) ?? "annual";
        const from = u.str(b.from), to = u.str(b.to);
        if (!LEAVE_KINDS.includes(kind)) bad("Leave is annual, sick, unpaid or emergency.");
        if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) bad("Give the first and last day of the leave.");
        if (to < from) bad("The last day cannot come before the first.");
        const today = ctx.todayIso();
        const cfg = await settings();
        /* Sick and emergency leave is often booked after the fact; a holiday is not. */
        const earliest = kind === "sick" || kind === "emergency" ? u.addDays(today, -cfg.sickBack) : today;
        if (from < earliest) {
          bad(kind === "sick" || kind === "emergency"
            ? `${LEAVE_LABEL[kind]} can be booked up to ${cfg.sickBack} days back. For anything older, speak to HR.`
            : "Leave cannot start in the past. For a day already gone, speak to HR.");
        }
        const days = u.daysBetween(from, to) + 1;
        if (days > 60) bad("That is longer than leave booked here can be. Speak to HR.");
        const clash = await store.one<{ ref: string; from_date: string; to_date: string }>(
          `SELECT ref, from_date, to_date FROM leave_requests
            WHERE employee_code = ? AND status IN ('requested','approved') AND from_date <= ? AND to_date >= ?`, [e.code, to, from]);
        if (clash) bad(`That overlaps ${clash.ref} (${clash.from_date} to ${clash.to_date}). Cancel that one first.`, 409);
        const reason = u.str(b.reason);
        if (kind !== "annual" && !reason) bad("Say briefly why, so HR can approve it.");

        const r = ref("LV");
        await store.run(
          `INSERT INTO leave_requests (ref, employee_code, kind, from_date, to_date, days, status, requested_on, reason, requested_by)
           VALUES (?, ?, ?, ?, ?, ?, 'requested', ?, ?, 'self')`,
          [r, e.code, kind, from, to, days, today, reason]);
        const told = await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
          kind: "people", title: `${e.name} asked for ${days} day${days === 1 ? "" : "s"} of ${LEAVE_LABEL[kind].toLowerCase()}`,
          body: `${from} to ${to}${reason ? `: ${reason}` : ""}`, linkKind: "leave", linkRef: r,
        });
        const left = e.leave_days_year === null ? null : Number(e.leave_days_year) - Number(e.leave_days_taken ?? 0);
        return {
          ok: true, ref: r, days,
          message: `Sent to HR as ${r}.` + (told === 0 ? " Nobody handles HR for your company yet, so tell your manager too." : "")
            + (kind === "annual" && left !== null && days > left ? ` You have ${left} days left and this asks for ${days}; HR will see that.` : ""),
        };
      },

      "POST people/me/leave/cancel": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const r = u.str((req.body as { ref?: string } | null)?.ref);
        if (!r) bad("Choose a request first.");
        const row = await store.one<{ status: string; from_date: string; days: number; kind: string }>(
          "SELECT status, from_date, days, kind FROM leave_requests WHERE ref = ? AND employee_code = ?", [r, e.code]);
        if (!row) bad("We could not find that request.", 404);
        if (row.status === "approved" && row.from_date <= ctx.todayIso()) bad("That leave has started. Speak to HR to change it.", 409);
        if (row.status !== "requested" && row.status !== "approved") bad(`That request is already ${row.status}.`, 409);
        await store.run("UPDATE leave_requests SET status = 'cancelled', decided_on = ?, decided_by = ? WHERE ref = ?",
          [ctx.todayIso(), e.name, r]);
        if (row.status === "approved") {
          const had = await store.one<{ t: number | null }>("SELECT leave_days_taken AS t FROM employees WHERE code = ?", [e.code]);
          await store.run("UPDATE employees SET leave_days_taken = ? WHERE code = ?",
            [Math.max(0, Number(had?.t ?? 0) - Number(row.days)), e.code]);
        }
        await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
          kind: "people", title: `${e.name} cancelled ${r}`, body: `${row.days} days of ${LEAVE_LABEL[row.kind]?.toLowerCase() ?? row.kind}`,
          linkKind: "leave", linkRef: r,
        });
        return { ok: true, message: `${r} cancelled.` };
      },

      /** Ask HR for a paper: a salary certificate, an NOC, a letter for the bank. */
      "POST people/me/papers": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const b = (req.body ?? {}) as { kind?: string; addressedTo?: string; purpose?: string; neededBy?: string };
        const kind = u.str(b.kind);
        if (!kind || !PAPER_LABEL[kind]) bad("Choose which paper you need.");
        const neededBy = u.str(b.neededBy);
        if (neededBy && (!/^\d{4}-\d{2}-\d{2}$/.test(neededBy) || neededBy < ctx.todayIso())) bad("The date you need it by has to be today or later.");
        const open = await store.one<{ ref: string }>(
          "SELECT ref FROM doc_requests WHERE employee_code = ? AND kind = ? AND status IN ('requested','in_progress')", [e.code, kind]);
        if (open) bad(`You already have ${open.ref} open for this. HR is on it.`, 409);
        const r = ref("DOC");
        await store.run(
          `INSERT INTO doc_requests (ref, employee_code, kind, addressed_to, purpose, needed_by, status, requested_at)
           VALUES (?, ?, ?, ?, ?, ?, 'requested', ?)`,
          [r, e.code, kind, u.str(b.addressedTo), u.str(b.purpose), neededBy, Date.now()]);
        const told = await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
          kind: "people", title: `${e.name} asked for a ${PAPER_LABEL[kind].toLowerCase()}`,
          body: [u.str(b.addressedTo) && `For ${u.str(b.addressedTo)}`, neededBy && `needed by ${neededBy}`].filter(Boolean).join(", ") || null,
          linkKind: "paper", linkRef: r,
        });
        return { ok: true, ref: r, message: `Sent to HR as ${r}.` + (told === 0 ? " Nobody handles HR for your company yet." : "") };
      },

      "POST people/me/papers/cancel": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const r = u.str((req.body as { ref?: string } | null)?.ref);
        if (!r) bad("Choose a request first.");
        const row = await store.one<{ status: string }>("SELECT status FROM doc_requests WHERE ref = ? AND employee_code = ?", [r, e.code]);
        if (!row) bad("We could not find that request.", 404);
        if (row.status !== "requested" && row.status !== "in_progress") bad(`That request is already ${STATUS_LABEL[row.status]?.toLowerCase() ?? row.status}.`, 409);
        await store.run("UPDATE doc_requests SET status = 'cancelled', updated_at = ? WHERE ref = ?", [Date.now(), r]);
        return { ok: true, message: `${r} cancelled.` };
      },

      /* =================================================== HR's side */

      /** What employees have asked for and nobody has answered. */
      "GET people/inbox": async (req) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const leave = await store.query<Record<string, unknown>>(
          `SELECT l.*, e.name, e.company_code, e.location_code, e.leave_days_year, e.leave_days_taken
             FROM leave_requests l JOIN employees e ON e.code = l.employee_code
            WHERE l.status = 'requested'${c.clause} ORDER BY l.from_date`, c.params);
        const papers = await store.query<Record<string, unknown>>(
          `SELECT d.*, e.name, e.company_code, e.location_code
             FROM doc_requests d JOIN employees e ON e.code = d.employee_code
            WHERE 1 = 1${c.clause} ORDER BY CASE WHEN d.status IN ('requested','in_progress','ready') THEN 0 ELSE 1 END, d.requested_at DESC
            LIMIT 200`, c.params);
        const recent = await store.query<Record<string, unknown>>(
          `SELECT l.*, e.name, e.company_code FROM leave_requests l JOIN employees e ON e.code = l.employee_code
            WHERE l.status <> 'requested'${c.clause} ORDER BY COALESCE(l.decided_on, l.requested_on) DESC LIMIT 30`, c.params);
        const who = (r: Record<string, unknown>) => ({ employee: r.employee_code, name: r.name, company: r.company_code, location: r.location_code ?? null });
        return {
          leave: leave.map((r) => ({
            ...leaveRow(r), ...who(r),
            left: r.leave_days_year === null ? null : Number(r.leave_days_year) - Number(r.leave_days_taken ?? 0),
          })),
          papers: papers.map((r) => ({ ...paperRow(r), ...who(r) })),
          decided: recent.map((r) => ({ ...leaveRow(r), ...who(r) })),
          counts: {
            leave: leave.length,
            papers: papers.filter((p) => p.status === "requested" || p.status === "in_progress").length,
            ready: papers.filter((p) => p.status === "ready").length,
          },
          canManage: req.user.permissions.includes("hr.manage"),
          statuses: PAPER_STATUS.map((s) => ({ key: s, label: STATUS_LABEL[s] })),
        };
      },

      /** Move a paper on. The employee hears when it is ready, or refused. */
      "POST people/papers/update": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { ref?: string; status?: string; note?: string };
        const r = u.str(b.ref), status = u.str(b.status);
        if (!r) bad("Choose a request first.");
        if (!status || !(PAPER_STATUS as readonly string[]).includes(status) || status === "cancelled") bad("Choose what has happened to it.");
        const c = await companyClause(req);
        const row = await store.one<{ employee_code: string; kind: string; status: string; name: string }>(
          `SELECT d.employee_code, d.kind, d.status, e.name FROM doc_requests d JOIN employees e ON e.code = d.employee_code
            WHERE d.ref = ?${c.clause}`, [r, ...c.params]);
        if (!row) bad("We could not find that request, or it is not yours to handle.", 404);
        if (row.status === "cancelled" || row.status === "collected") bad(`That request is already ${STATUS_LABEL[row.status].toLowerCase()}.`, 409);
        const note = u.str(b.note);
        if (status === "refused" && !note) bad("Say why it is refused; the employee will read it.");
        await store.run("UPDATE doc_requests SET status = ?, updated_at = ?, handled_by = ?, hr_note = COALESCE(?, hr_note) WHERE ref = ?",
          [status, Date.now(), req.user.name, note, r]);
        const user = await userOfEmployee(store, row.employee_code);
        if (user && (status === "ready" || status === "refused" || status === "in_progress")) {
          await notify(store, [user], {
            kind: "people",
            title: status === "ready" ? `Your ${PAPER_LABEL[row.kind]?.toLowerCase() ?? "paper"} is ready to collect`
              : status === "refused" ? `Your request for a ${PAPER_LABEL[row.kind]?.toLowerCase() ?? "paper"} was refused`
              : `HR is preparing your ${PAPER_LABEL[row.kind]?.toLowerCase() ?? "paper"}`,
            body: note, linkKind: "my-paper", linkRef: r,
          });
        }
        return { ok: true, message: `${r} is now ${STATUS_LABEL[status].toLowerCase()}.${user ? "" : " This person has no sign-in, so tell them yourself."}` };
      },

      /** Who checked in, when, and how it was known; and who has not. */
      "GET people/clock": async (req, _res, q) => {
        u.need(req, "hr.view");
        const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date ?? "") ? q.date : ctx.todayIso();
        const c = await companyClause(req);
        const events = await store.query<{
          id: number; employee_code: string; name: string; company_code: string; at: number; kind: string;
          location_code: string | null; verified_by: string | null; ip: string | null; distance_m: number | null;
          reason: string | null; entered_by: string | null;
        }>(`SELECT k.id, k.employee_code, e.name, e.company_code, k.at, k.kind, k.location_code, k.verified_by, k.ip,
                   k.distance_m, k.reason, k.entered_by
              FROM clock_events k JOIN employees e ON e.code = k.employee_code
             WHERE k.date = ?${c.clause} ORDER BY k.at`, [date, ...c.params]);
        const staff = await store.query<{ code: string; name: string; company_code: string; location_code: string | null; linked: number }>(
          `SELECT e.code, e.name, e.company_code, e.location_code,
                  CASE WHEN EXISTS (SELECT 1 FROM users x WHERE x.employee_code = e.code AND x.active = 1) THEN 1 ELSE 0 END AS linked
             FROM employees e WHERE e.status = 'active'${c.clause} ORDER BY e.name`, c.params);
        const att = await store.query<{ employee_code: string; status: string; hours: number | null; late_minutes: number | null }>(
          `SELECT a.employee_code, a.status, a.hours, a.late_minutes FROM attendance a JOIN employees e ON e.code = a.employee_code
            WHERE a.date = ?${c.clause}`, [date, ...c.params]);
        const names = new Map((await store.query<{ code: string; name: string }>("SELECT code, name FROM locations")).map((r) => [r.code, r.name]));
        const people = staff.map((s) => {
          const mine = events.filter((e) => e.employee_code === s.code);
          const a = att.find((x) => x.employee_code === s.code);
          return {
            code: s.code, name: s.name, company: s.company_code, location: s.location_code,
            locationName: s.location_code ? names.get(s.location_code) ?? s.location_code : null,
            hasSignIn: Number(s.linked) === 1,
            firstIn: mine.find((e) => e.kind === "in")?.at ?? null,
            lastOut: [...mine].reverse().find((e) => e.kind === "out")?.at ?? null,
            state: mine.at(-1)?.kind === "in" ? "in" : mine.length > 0 ? "out" : "none",
            flagged: mine.some((e) => !e.verified_by),
            status: a?.status ?? null, hours: a?.hours ?? null, lateMinutes: a?.late_minutes ?? null,
          };
        })
          /* The people who check in themselves come first: they are the ones this page is about. */
          .sort((a, b) => Number(b.state !== "none" || b.hasSignIn) - Number(a.state !== "none" || a.hasSignIn));
        return {
          date,
          people,
          events: events.map((e) => ({
            id: e.id, employee: e.employee_code, name: e.name, at: Number(e.at), kind: e.kind,
            location: e.location_code ? names.get(e.location_code) ?? e.location_code : null,
            verifiedBy: e.verified_by, ip: e.ip, distance: e.distance_m, reason: e.reason, enteredBy: e.entered_by,
          })),
          counts: {
            in: people.filter((p) => p.state === "in").length,
            done: people.filter((p) => p.state === "out").length,
            none: people.filter((p) => p.state === "none" && p.hasSignIn).length,
            flagged: people.filter((p) => p.flagged).length,
            late: people.filter((p) => (p.lateMinutes ?? 0) > 0).length,
          },
          canManage: req.user.permissions.includes("hr.manage"),
        };
      },

      /** Put a missed check-in or check-out right. Kept as HR's, with the reason. */
      "POST people/clock/correct": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { employeeCode?: string; date?: string; time?: string; kind?: string; reason?: string };
        const code = u.str(b.employeeCode), date = u.str(b.date), time = u.str(b.time), kind = u.str(b.kind), reason = u.str(b.reason);
        if (!code) bad("Choose a person first.");
        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > ctx.todayIso()) bad("Give a day that has happened.");
        if (!time || !/^\d{1,2}:\d{2}$/.test(time)) bad("Give the time as hours and minutes, like 08:05.");
        if (kind !== "in" && kind !== "out") bad("Say whether this is a check-in or a check-out.");
        if (!reason) bad("Say why it is being corrected. It stays on the record.");
        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string; location_code: string | null }>(
          `SELECT e.code, e.name, e.location_code FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to correct.", 404);
        /* The time is the store's local time on that day. */
        const [h, m] = time.split(":").map(Number);
        const probe = new Date(`${date}T12:00:00Z`);
        const offsetMin = (() => {
          const local = new Date(probe.toLocaleString("en-US", { timeZone: TZ }));
          const utc = new Date(probe.toLocaleString("en-US", { timeZone: "UTC" }));
          return Math.round((local.getTime() - utc.getTime()) / 60_000);
        })();
        const at = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), h, m) - offsetMin * 60_000;
        if (at > Date.now()) bad("That time has not happened yet.");
        await store.run(
          `INSERT INTO clock_events (employee_code, at, date, kind, location_code, verified_by, reason, entered_by)
           VALUES (?, ?, ?, ?, ?, 'hr', ?, ?)`, [code, at, date, kind, who.location_code, reason, req.user.name]);
        await settleDay(code, date);
        const user = await userOfEmployee(store, code);
        if (user) {
          await notify(store, [user], { kind: "people", title: `HR added a check-${kind} at ${time} on ${date}`, body: reason, linkKind: "my-day", linkRef: date });
        }
        return { ok: true, message: `Check-${kind} at ${time} added for ${who.name}.` };
      },

      /* ------------------------------------------------- store networks */

      /** Each shop, its registered networks and its position, and the address this device is on. */
      "GET people/networks": async (req) => {
        u.needAny(req, ["hr.manage", "settings.manage"]);
        const scope = await u.locationScope(req);
        const shops = await store.query<{ code: string; name: string; company_code: string; kind: string; lat: number | null; lng: number | null }>(
          `SELECT code, name, company_code, kind, lat, lng FROM locations
            WHERE kind IN ('store','branch','cdc') AND active = 1${scope.clause("code")} ORDER BY company_code, code`, scope.params);
        const nets = shops.length === 0 ? [] : await store.query<{ id: number; location_code: string; address: string; label: string | null; added_by: string | null; added_at: number; last_matched_at: number | null }>(
          `SELECT id, location_code, address, label, added_by, added_at, last_matched_at FROM location_networks
            WHERE location_code IN (${shops.map(() => "?").join(",")}) ORDER BY added_at`, shops.map((s) => s.code));
        const ip = clientIp(req.headers);
        const cfg = await settings();
        return {
          you: { ip, matches: ip ? nets.filter((n) => ipMatches(ip, n.address)).map((n) => n.location_code) : [] },
          rule: cfg.rule, fence: cfg.fence,
          shops: shops.map((s) => ({
            code: s.code, name: s.name, company: s.company_code, kind: s.kind,
            lat: s.lat === null ? null : Number(s.lat), lng: s.lng === null ? null : Number(s.lng),
            networks: nets.filter((n) => n.location_code === s.code).map((n) => ({
              id: n.id, address: n.address, label: n.label, addedBy: n.added_by, addedAt: Number(n.added_at),
              lastMatchedAt: n.last_matched_at === null ? null : Number(n.last_matched_at),
            })),
          })),
        };
      },

      /** Register a shop's network: by default the one this device is on now. */
      "POST people/networks": async (req) => {
        u.needAny(req, ["hr.manage", "settings.manage"]);
        const b = (req.body ?? {}) as { locationCode?: string; address?: string; label?: string };
        const loc = u.str(b.locationCode);
        if (!loc) bad("Choose the shop first.");
        if (!(await u.depotVisible(req, loc))) bad("That shop is not one you look after.", 403);
        const shop = await store.one<{ name: string }>("SELECT name FROM locations WHERE code = ?", [loc]);
        if (!shop) bad("We do not know that shop.", 404);
        const address = u.str(b.address) ?? clientIp(req.headers);
        if (!address) bad("We could not see this device's internet address. Type the store's address instead.");
        if (!validAddress(address)) bad("That is not an internet address we can use. Write it like 94.200.12.34, or a range like 94.200.12.0/24.");
        if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(address)) {
          bad("That is a private address inside a network, which every shop's Wi-Fi uses. Register the address the internet sees instead: open this page on the store's Wi-Fi and use \"This device's network\".");
        }
        const dupe = await store.one<{ id: number }>("SELECT id FROM location_networks WHERE location_code = ? AND address = ?", [loc, address]);
        if (dupe) bad("That network is already registered for this shop.", 409);
        await store.run(
          "INSERT INTO location_networks (location_code, address, label, added_by, added_at) VALUES (?, ?, ?, ?, ?)",
          [loc, address, u.str(b.label), req.user.name, Date.now()]);
        return { ok: true, message: `${address} registered for ${shop.name}. Check-ins from that network now count as at the store.` };
      },

      "DELETE people/networks": async (req, _res, q) => {
        u.needAny(req, ["hr.manage", "settings.manage"]);
        const id = u.int((req.body as { id?: unknown } | null)?.id ?? q.id);
        if (!id) bad("Choose a network first.");
        const row = await store.one<{ location_code: string; address: string }>("SELECT location_code, address FROM location_networks WHERE id = ?", [id]);
        if (!row) bad("That network is not registered.", 404);
        if (!(await u.depotVisible(req, row.location_code))) bad("That shop is not one you look after.", 403);
        await store.run("DELETE FROM location_networks WHERE id = ?", [id]);
        return { ok: true, message: `${row.address} removed.` };
      },

      /** Set where a shop is, for the geofence: usually "where I am standing now". */
      "POST people/position": async (req) => {
        u.needAny(req, ["hr.manage", "settings.manage"]);
        const b = (req.body ?? {}) as { locationCode?: string; lat?: unknown; lng?: unknown };
        const loc = u.str(b.locationCode);
        const lat = Number(b.lat), lng = Number(b.lng);
        if (!loc) bad("Choose the shop first.");
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) bad("That position is not one we can read.");
        if (!(await u.depotVisible(req, loc))) bad("That shop is not one you look after.", 403);
        await store.run("UPDATE locations SET lat = ?, lng = ? WHERE code = ?", [lat, lng, loc]);
        return { ok: true, message: "Position saved. Check-ins within the geofence of it now count as at the shop." };
      },

      /* ------------------------------------------- sign-ins for staff */

      /**
       * Give an employee a sign-in of their own: the Employee role, held to
       * their company, with a one-time link to set a password. HR can do
       * this; it cannot make any other kind of account.
       */
      "POST people/login": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { employeeCode?: string; email?: string };
        const code = u.str(b.employeeCode);
        const email = u.str(b.email)?.toLowerCase() ?? null;
        if (!code) bad("Choose a person first.");
        if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) bad("Give an email address they can sign in with.");
        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string; company_code: string }>(
          `SELECT e.code, e.name, e.company_code FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours.", 404);
        const linked = await store.one<{ email: string }>("SELECT email FROM users WHERE employee_code = ? AND active = 1", [code]);
        if (linked) bad(`${who.name} already signs in as ${linked.email}.`, 409);
        const taken = await store.one<{ id: number; employee_code: string | null; role: string }>(
          "SELECT id, employee_code, role FROM users WHERE email = ?", [email]);
        if (taken) bad("That email address already belongs to a sign-in. Use another, or link it from Team & access.", 409);

        const { hash, salt } = hashPassword(newToken());
        const created = await store.run(
          `INSERT INTO users (email, name, role, password_hash, password_salt, active, created_at, employee_code)
           VALUES (?, ?, 'employee', ?, ?, 1, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
          [email, who.name, hash, salt, Date.now(), code]);
        const userId = created.lastId;
        if (!userId) bad("The sign-in could not be made. Try again.", 500);
        await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, 'company', ?)", [userId, who.company_code]);
        const token = newToken();
        await store.run(
          `INSERT INTO password_tokens (user_id, token_hash, purpose, created_at, expires_at, created_by)
           VALUES (?, ?, 'invite', ?, ?, ?)`,
          [userId, tokenHash(token), Date.now(), Date.now() + 7 * 86_400_000, req.user.name]);
        return {
          ok: true, userId, email,
          setupPath: `/set-password?token=${encodeURIComponent(token)}`,
          message: `${who.name} can now sign in as ${email} once they set a password. Send them the link; it works once, for seven days.`,
        };
      },
    },

    idem: [
      "POST people/me/leave", "POST people/me/papers", "POST people/papers/update",
      "POST people/clock/correct", "POST people/networks", "POST people/login",
    ],
  };
};
