/**
 * People — the employee's own view, and HR's inbox for what employees ask.
 *
 * An employee signs in and sees one screen: check in and out, book leave,
 * ask for a paper. HR hears about every request through the bell, decides
 * it, and the employee hears back the same way.
 *
 * Checking in is tied to the store. A web page cannot read the name of the
 * Wi-Fi a phone is on, but every request from the store's Wi-Fi arrives
 * from the store's own internet address; it is registered once, from a
 * device on the store's Wi-Fi, and a check-in from it is known to be at the
 * store. That is the default and the only proof that cannot be typed in.
 * Where a company turns it on, a phone's position inside the store's
 * geofence counts too, but a phone reports its own position, so every such
 * check-in waits for HR to accept it. Every check-in records how it was known.
 *
 * Everything an employee route answers is about the employee linked to the
 * signed-in user (users.employee_code), and nobody else.
 */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { giveMailbox } from "../mailbox.ts";
import type { Querier } from "../db.ts";
import {
  GPS_ACCURACY, HR, LEAVE_KINDS, LEAVE_LABEL, OPEN_SHIFT_MS, PAPER_KINDS, PAPER_NEXT, PAPER_STATUS, SAME_TAP_MS, TZ,
  V6_PREFIX_DEFAULT, checkNetwork, clientAddress, dayFromClock, familyLabel, hhmm, hrRecipients, ipMatches,
  clearLeaveDays, formatNetwork, leaveLeft, localDate, localMoment, metresBetween, newRef, notify, parseNetwork, realDate, spendsBalance, userOfEmployee,
  refuseOwn, warningsOf,
} from "../people.ts";
import { audit } from "../audit.ts";
import { hashPassword, newToken, tokenHash } from "../session.ts";
import {
  assertIdentityFree, identityConflict, loginName, normalizeEmail, normalizePhone, normalizeUsername,
} from "../identity.ts";

/* read live: HR may change the list in Settings */
const PAPER_LABEL = new Proxy({} as Record<string, string>, { get: (_t, k) => PAPER_KINDS.find((p) => p.key === k)?.label });
const STATUS_LABEL: Record<string, string> = {
  requested: "Requested", in_progress: "Being prepared", ready: "Ready to collect",
  collected: "Collected", refused: "Refused", cancelled: "Cancelled",
};
const RULES = ["network", "network_or_gps", "flag"];
/** Who may register a shop's network: a store manager with people.networks, or HR, or whoever runs settings. */
const NETWORK_PERMS = ["people.networks", "hr.manage", "settings.manage"];

interface Employee {
  code: string; name: string; company_code: string; location_code: string | null; role: string;
  status: string; leave_days_year: number | null; leave_days_taken: number | null; leave_days_carried: number | null; manager_code: string | null;
}

/** A check-in or check-out that still counts: not voided, not rejected by HR. */
const COUNTS = "voided_at IS NULL AND COALESCE(review_status, '') <> 'rejected'";

/** Thrown inside a clock transaction when another tap got there first; the caller reads again. */
class Raced extends Error {}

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
      `SELECT code, name, company_code, location_code, role, status, leave_days_year, leave_days_taken, leave_days_carried, manager_code
         FROM employees WHERE code = ?`, [row!.employee_code!]);
    if (!e) bad("The employee record linked to your sign-in is no longer on file. Ask HR.", 409);
    /* A leaver's sign-in is switched off when HR records them, but a record
       set to "left" by any other road must close My workplace too. */
    if (e!.status === "left") bad("Your employment has ended, so My workplace is closed. Speak to HR if this is wrong.", 403);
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

  /**
   * The check-in settings, each held to what it can sensibly be. A rule
   * nobody recognises is the strictest one, not the loosest; a geofence of
   * -5 or 99,999 m is the default, not "nowhere" or "the whole country".
   */
  const settings = async () => {
    const rawRule = String(await store.setting("people.checkInRule", "network") ?? "");
    const within = (v: number, lo: number, hi: number, dflt: number) => (Number.isFinite(v) && v >= lo && v <= hi ? v : dflt);
    const shift = String(await store.setting("people.shiftStart", "08:00") ?? "");
    const v6 = await u.num("people.ipv6Prefix", V6_PREFIX_DEFAULT);
    return {
      rule: RULES.includes(rawRule) ? rawRule : "network",
      fence: within(await u.num("people.geofenceMeters", 200), 25, 1000, 200),
      shiftStart: hhmm(shift) === null ? "08:00" : shift,
      grace: within(await u.num("people.lateGraceMinutes", 10), 0, 120, 10),
      sickBack: within(await u.num("people.sickBackdateDays", 7), 0, 60, 7),
      v6Prefix: [48, 56, 64].includes(v6) ? v6 : V6_PREFIX_DEFAULT,
    };
  };
  type Cfg = Awaited<ReturnType<typeof settings>>;

  /** The company's shops, each with its registered networks and position. */
  const shopsOf = async (company: string) => {
    const shops = await store.query<{ code: string; name: string; lat: number | null; lng: number | null }>(
      "SELECT code, name, lat, lng FROM locations WHERE company_code = ? AND kind IN ('store','branch','cdc') AND active = 1 ORDER BY code", [company]);
    const nets = shops.length === 0 ? [] : await store.query<{ id: number; location_code: string; address: string }>(
      `SELECT id, location_code, address FROM location_networks WHERE location_code IN (${shops.map(() => "?").join(",")})`,
      shops.map((s) => s.code));
    return shops.map((s) => ({ ...s, networks: nets.filter((n) => n.location_code === s.code) }));
  };

  interface Pos { lat: number | null; lng: number | null; accuracy: number | null; error: string | null }

  /**
   * Where this request is, as far as the store's network and the phone's
   * position can say, and, when neither places it, exactly why not, in
   * words the person can act on.
   */
  const placeOf = async (req: Req, e: Employee, pos: Pos, cfg: Cfg) => {
    const shops = await shopsOf(e.company_code);
    const addr = clientAddress(req.headers);
    const ip = addr?.ip ?? null, family = addr?.family ?? null;
    const own = shops.find((s) => s.code === e.location_code) ?? null;
    const shopName = own?.name ?? (shops.length === 1 ? shops[0].name : "your shop");
    const base = { ip, family, distance: null as number | null, networkId: null as number | null, nearest: null as string | null };

    /* Prefer the person's own shop when two match. */
    const ordered = [...shops].sort((a, b) => Number(b.code === e.location_code) - Number(a.code === e.location_code));
    if (ip) {
      for (const s of ordered) {
        const hit = s.networks.find((n) => ipMatches(ip, n.address));
        if (hit) return { ...base, verifiedBy: "network" as const, location: s.code, locationName: s.name, networkId: hit.id, why: null, code: "ok" };
      }
    }

    /* Why the network did not place it. */
    const anyNetwork = shops.some((s) => s.networks.length > 0);
    const ownHasNetwork = own ? own.networks.length > 0 : anyNetwork;
    let netCode: string, netWhy: string;
    if (!ip) {
      netCode = "no-ip";
      netWhy = "We cannot see this device's internet address here, so Wi-Fi check-in cannot work. Tell HR.";
    } else if (!ownHasNetwork) {
      netCode = "no-network";
      netWhy = `No Wi-Fi is registered for ${shopName} yet, so check-in cannot work there. HR has been told.`;
    } else {
      netCode = "wrong-network";
      netWhy = `This device is on ${ip} (${familyLabel(family)}), which is not ${shopName}'s Wi-Fi. Join the shop's Wi-Fi and try again.`;
    }
    const refused = { ...base, verifiedBy: null, location: null, locationName: null };
    if (cfg.rule !== "network_or_gps") return { ...refused, why: netWhy, code: netCode };

    /* Where the company allows it, the phone's own report of where it is. */
    const placed = ordered.filter((s) => s.lat !== null && s.lng !== null);
    const gps = (code: string, why: string) => ({ ...refused, why, code });
    if (pos.lat === null || pos.lng === null) {
      if (pos.error === "denied") return gps("location-refused", "Location is switched off for this site, so your position cannot count. Allow location for this site in your browser settings, or join the shop's Wi-Fi.");
      if (pos.error) return gps("location-unavailable", "Your phone could not find where it is just now. Try again in the open, or join the shop's Wi-Fi.");
      return gps(netCode, `${netWhy} Or allow this page to use your location.`);
    }
    if (placed.length === 0) return gps("no-shop-position", `${netWhy} ${shopName} has no map position set, so your phone's location cannot count either.`);
    let best: { s: (typeof shops)[number]; d: number } | null = null;
    for (const s of placed) {
      const d = metresBetween({ lat: pos.lat, lng: pos.lng }, { lat: Number(s.lat), lng: Number(s.lng) });
      if (!best || d < best.d) best = { s, d };
    }
    const d = Math.round(best!.d);
    const near = { ...refused, distance: d, nearest: best!.s.name };
    /* A position counts only when the phone says how sure it is, and the
       answer is one a real phone gives: within 100 m to tell the shop from
       the street, and not the 0 or 1 m that location-faking apps report. */
    if (pos.accuracy === null) return { ...near, code: "accuracy-missing", why: "Your phone did not say how precise its location is, so it cannot count. Turn on precise location, or join the shop's Wi-Fi." };
    if (pos.accuracy > GPS_ACCURACY.max) return { ...near, code: "accuracy-poor", why: `Your phone's location is only good to about ${Math.round(pos.accuracy)} m; it needs to be within ${GPS_ACCURACY.max} m. Step outside or near a window and try again, or join the shop's Wi-Fi.` };
    if (pos.accuracy < GPS_ACCURACY.min) return { ...near, code: "accuracy-implausible", why: "Your phone reported a location more precise than a phone can give, so it cannot count. Join the shop's Wi-Fi." };
    if (d > cfg.fence) return { ...near, code: "too-far", why: `You are about ${d.toLocaleString("en-GB")} m from ${best!.s.name}; check-in works within ${cfg.fence} m of the shop, or on its Wi-Fi.` };
    return { ...near, verifiedBy: "gps" as const, location: best!.s.code, locationName: best!.s.name, why: null, code: "ok" };
  };

  /** Tell HR once a day that a shop has no network registered, and nobody can check in there. */
  const tellHrNoNetwork = async (e: Employee, req: Req) => {
    const shop = e.location_code ?? e.company_code;
    const title = `Nobody can check in at ${shop}: no Wi-Fi is registered`;
    const since = Date.now() - 20 * 3_600_000;
    const sent = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE title = ? AND at >= ?", [title, since]);
    if (Number(sent?.n ?? 0) > 0) return;
    await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
      kind: "people", title,
      body: `${e.name} tried to check in. Open Store networks on a device on the shop's Wi-Fi and use "Use the network I'm on now".`,
      linkKind: "networks", linkRef: shop,
    });
  };

  /** The last check-in or check-out that still counts, inside the open-shift window. */
  const lastEvent = (q: Querier, code: string, now: number) =>
    q.one<{ id: number; kind: string; at: number; date: string; location_code: string | null }>(
      `SELECT id, kind, at, date, location_code FROM clock_events
        WHERE employee_code = ? AND ${COUNTS} AND at >= ? ORDER BY at DESC, id DESC LIMIT 1`,
      [code, now - OPEN_SHIFT_MS]);

  /** Rewrite the day's attendance line from the clock events that still count. */
  const settleDay = async (q: Querier, employeeCode: string, date: string, cfg: Cfg) => {
    const events = await q.query<{ at: number; kind: string }>(
      `SELECT at, kind FROM clock_events WHERE employee_code = ? AND date = ? AND ${COUNTS} ORDER BY at`, [employeeCode, date]);
    /* somebody on a later shift is late against their own start, not the company's */
    const own = await q.one<{ shift_start: string | null }>("SELECT shift_start FROM employees WHERE code = ?", [employeeCode]);
    const shiftStart = own?.shift_start && hhmm(own.shift_start) !== null ? own.shift_start : cfg.shiftStart;
    const day = dayFromClock(events.map((e) => ({ at: Number(e.at), kind: e.kind })), { shiftStart, grace: cfg.grace, timeZone: TZ });
    if (!day) {
      /* Every event of the day voided: the line it made goes, a line HR marked by hand stays. */
      await q.run("DELETE FROM attendance WHERE employee_code = ? AND date = ? AND note = 'From check-in'", [employeeCode, date]);
      return null;
    }
    await q.run(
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
    next: PAPER_NEXT[String(r.status)] ?? [],
  });
  const time = (at: number) => new Date(at).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const text = (v: unknown, max: number, what: string) => {
    const s = u.str(v);
    if (s && s.length > max) bad(`${what} is too long: keep it under ${max} characters.`);
    return s;
  };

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
        const now = Date.now();
        const cfg = await settings();
        const last = await lastEvent(store, e.code, now);
        /* An overnight shift still open shows the day it started on. */
        const openDate = last?.kind === "in" && last.date !== today ? last.date : null;
        const events = await store.query<{ at: number; kind: string; location_code: string | null; verified_by: string | null; distance_m: number | null; reason: string | null; review_status: string | null; voided_at: number | null }>(
          `SELECT at, kind, location_code, verified_by, distance_m, reason, review_status, voided_at FROM clock_events
            WHERE employee_code = ? AND date IN (?, ?) ORDER BY at`,
          [e.code, today, openDate ?? today]);
        const place = await placeOf(req, e, { lat: null, lng: null, accuracy: null, error: null }, cfg);
        const shops = await shopsOf(e.company_code);
        const attendance = await store.query<{ date: string; status: string; hours: number | null; late_minutes: number | null; note: string | null }>(
          "SELECT date, status, hours, late_minutes, note FROM attendance WHERE employee_code = ? AND date >= ? ORDER BY date DESC",
          [e.code, u.addDays(today, -30)]);
        const leave = await store.query<Record<string, unknown>>(
          "SELECT * FROM leave_requests WHERE employee_code = ? ORDER BY requested_on DESC, id DESC LIMIT 30", [e.code]);
        const papers = await store.query<Record<string, unknown>>(
          "SELECT * FROM doc_requests WHERE employee_code = ? ORDER BY requested_at DESC LIMIT 30", [e.code]);
        const names = new Map(shops.map((s) => [s.code, s.name]));
        const company = await store.one<{ name: string }>("SELECT name FROM companies WHERE code = ?", [e.company_code]);
        const pending = leave.filter((l) => l.status === "requested" && spendsBalance(String(l.kind))).reduce((a, l) => a + Number(l.days), 0);
        const left = leaveLeft(e);
        const gpsPossible = cfg.rule === "network_or_gps" && shops.some((s) => s.lat !== null && s.lng !== null);
        const flagAnyway = cfg.rule === "flag";

        return {
          linked: true,
          today,
          employee: {
            code: e.code, name: e.name, role: e.role, status: e.status,
            company: e.company_code, companyName: company?.name ?? e.company_code,
            location: e.location_code, locationName: e.location_code ? names.get(e.location_code) ?? e.location_code : null,
          },
          clock: {
            state: last?.kind === "in" ? "in" : "out",
            since: last?.kind === "in" ? Number(last.at) : null,
            openFrom: openDate,
            events: events.map((x) => ({
              at: Number(x.at), kind: x.kind,
              location: x.location_code ? names.get(x.location_code) ?? x.location_code : null,
              verifiedBy: x.verified_by, distance: x.distance_m, reason: x.reason,
              review: x.voided_at !== null ? "voided" : x.review_status ?? null,
            })),
            rule: cfg.rule, fence: cfg.fence, shiftStart: cfg.shiftStart, grace: cfg.grace,
            /* What the network says right now, before any position is sent,
               and, when it cannot place this device, why. */
            here: {
              onStoreNetwork: place.verifiedBy === "network", location: place.locationName,
              ip: place.ip, family: familyLabel(place.family),
              why: place.verifiedBy === "network" ? null : place.why, code: place.code,
            },
            /* Whether tapping the button can work from here: on the network, or by position where that is on. */
            canTry: place.verifiedBy === "network" || gpsPossible || flagAnyway,
            gpsPossible,
            shopsWithNetwork: shops.filter((s) => s.networks.length > 0).map((s) => s.name),
            shopsWithPosition: shops.filter((s) => s.lat !== null && s.lng !== null).map((s) => s.name),
            canRegisterNetwork: NETWORK_PERMS.some((p) => req.user.permissions.includes(p)),
          },
          attendance: attendance.map((a) => ({ date: a.date, status: a.status, hours: a.hours === null ? null : Number(a.hours), lateMinutes: a.late_minutes, note: a.note })),
          leaveBalance: { year: e.leave_days_year === null ? null : Number(e.leave_days_year), carried: e.leave_days_carried === null ? null : Number(e.leave_days_carried), taken: e.leave_days_taken === null ? null : Number(e.leave_days_taken), left, pending },
          leave: leave.map(leaveRow),
          papers: papers.map(paperRow),
          warnings: await warningsOf(store, e.code),
          paperKinds: PAPER_KINDS,
          leaveKinds: LEAVE_KINDS.map((k) => ({ key: k, label: LEAVE_LABEL[k], backdated: HR.backdated.has(k), fromBalance: HR.fromBalance.has(k) })),
          sickBackdateDays: cfg.sickBack,
        };
      },

      /**
       * Check in or out, from the store.
       *
       * A second tap of the same button inside two minutes is the same tap
       * and answers with the event already written. A check-out finds the
       * open check-in even when it was yesterday evening, up to 18 hours
       * back, and is filed under that shift's day. The write itself is a
       * compare-and-set on the employee's clock counter, so two taps that
       * arrive together write one event between them on either engine.
       */
      "POST people/me/clock": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const b = (req.body ?? {}) as { kind?: string; lat?: unknown; lng?: unknown; accuracy?: unknown; locationError?: unknown };
        const kind = u.str(b.kind);
        if (kind !== "in" && kind !== "out") bad("Say whether you are checking in or out.");
        const pos: Pos = { lat: num(b.lat), lng: num(b.lng), accuracy: num(b.accuracy), error: u.str(b.locationError) };
        if (pos.lat !== null && (Math.abs(pos.lat) > 90 || pos.lng === null || Math.abs(pos.lng) > 180)) bad("That position is not one we can read.");
        if (pos.accuracy !== null && pos.accuracy < 0) bad("That position is not one we can read.");
        const cfg = await settings();

        const place = await placeOf(req, e, pos, cfg);
        if (!place.verifiedBy && cfg.rule !== "flag") {
          if (place.code === "no-network") await tellHrNoNetwork(e, req);
          bad(place.why ?? "We could not tell that you are at the store.", 403);
        }
        /* A position is the phone's own word, and a flagged check-in is no proof at all: HR looks at both. */
        const review = place.verifiedBy === "network" ? null : "pending";

        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const out = await store.tx(async (t) => {
              const now = Date.now();
              const seq = Number((await t.one<{ s: number | null }>("SELECT clock_seq AS s FROM employees WHERE code = ?", [e.code]))?.s ?? 0);
              const last = await lastEvent(t, e.code, now);
              if (last && last.kind === kind && now - Number(last.at) <= SAME_TAP_MS) {
                return { duplicate: true as const, at: Number(last.at), date: last.date, day: null };
              }
              if (kind === "in" && last?.kind === "in") {
                bad(`You are already checked in, since ${time(Number(last.at))}${last.date !== ctx.todayIso() ? " yesterday" : ""}.`, 409);
              }
              if (kind === "out" && last?.kind !== "in") {
                const stale = await t.one<{ at: number }>(
                  `SELECT at FROM clock_events WHERE employee_code = ? AND ${COUNTS} ORDER BY at DESC, id DESC LIMIT 1`, [e.code]);
                bad(stale && Number(stale.at) < now - OPEN_SHIFT_MS
                  ? "Your last check-in was more than 18 hours ago, so it cannot be closed from here. Ask HR to add the check-out."
                  : "You are not checked in, so there is nothing to check out of.", 409);
              }
              const moved = await t.run("UPDATE employees SET clock_seq = ? WHERE code = ? AND COALESCE(clock_seq, 0) = ?", [seq + 1, e.code, seq]);
              if (moved.changes !== 1) throw new Raced();
              /* A check-out belongs to the shift it closes, even past midnight. */
              const date = kind === "out" && last ? last.date : ctx.todayIso();
              await t.run(
                `INSERT INTO clock_events (employee_code, at, date, kind, location_code, verified_by, ip, lat, lng, accuracy_m, distance_m, reason, entered_by, review_status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
                [e.code, now, date, kind, place.location ?? e.location_code, place.verifiedBy, place.ip,
                  pos.lat, pos.lng, pos.accuracy, place.distance,
                  place.verifiedBy ? null : `Not at a known store network or position (${place.why ?? "no reason"}); allowed by the check-in rule and flagged for HR.`,
                  review]);
              if (place.networkId) await t.run("UPDATE location_networks SET last_matched_at = ? WHERE id = ?", [now, place.networkId]);
              const day = await settleDay(t, e.code, date, cfg);
              return { duplicate: false as const, at: now, date, day };
            });

            if (out.duplicate) {
              return { ok: true, duplicate: true, kind, at: out.at, message: `Already checked ${kind} at ${time(out.at)}.` };
            }
            /* A check-in nobody could place is the one thing HR needs to hear about at once. */
            if (!place.verifiedBy) {
              await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
                kind: "people", title: `${e.name} checked ${kind} away from the store`,
                body: "Not on a registered store network and not inside a shop's geofence. Check-ins shows it, waiting for your review.",
                linkKind: "checkins", linkRef: out.date,
              });
            }
            const how = place.verifiedBy === "network" ? `on ${place.locationName}'s Wi-Fi`
              : place.verifiedBy === "gps" ? `${place.distance} m from ${place.locationName} by your phone's location; HR will confirm it`
              : "flagged for HR: not at a known store";
            const day = out.day;
            return {
              ok: true, kind, at: out.at, verifiedBy: place.verifiedBy, location: place.locationName, needsReview: review === "pending",
              lateMinutes: kind === "in" ? day?.lateMinutes ?? 0 : null, hours: day?.hours ?? null,
              message: `Checked ${kind} at ${time(out.at)}, ${how}.`
                + (kind === "in" && (day?.lateMinutes ?? 0) > 0 ? ` That is ${day!.lateMinutes} minutes after the ${cfg.shiftStart} start.` : "")
                + (kind === "out" && day?.hours ? ` ${day.hours} hours that day.` : ""),
            };
          } catch (err) {
            if (err instanceof Raced) continue;
            throw err;
          }
        }
        bad("Too many taps at once. Wait a moment and look at your day before trying again.", 409);
      },

      /** Book leave for yourself. HR hears about it straight away. */
      "POST people/me/leave": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const b = (req.body ?? {}) as { kind?: string; from?: string; to?: string; reason?: string };
        const kind = u.str(b.kind) ?? "annual";
        if (!LEAVE_KINDS.includes(kind)) bad(`Leave is one of: ${LEAVE_KINDS.map((k) => LEAVE_LABEL[k].toLowerCase()).join(", ")}.`);
        const from = realDate(u.str(b.from)), to = realDate(u.str(b.to));
        if (!from || !to) bad("Give the first and last day of the leave as real dates.");
        if (to < from) bad("The last day cannot come before the first.");
        const today = ctx.todayIso();
        const cfg = await settings();
        /* Sick and emergency leave is often booked after the fact; a holiday is not. */
        const earliest = HR.backdated.has(kind) ? u.addDays(today, -cfg.sickBack) : today;
        if (from < earliest) {
          bad(HR.backdated.has(kind)
            ? `${LEAVE_LABEL[kind]} can be booked up to ${cfg.sickBack} days back. For anything older, speak to HR.`
            : "Leave cannot start in the past. For a day already gone, speak to HR.");
        }
        const days = u.daysBetween(from, to) + 1;
        if (days > 60) bad("That is longer than leave booked here can be. Speak to HR.");
        const reason = text(b.reason, 500, "The reason");
        if (kind !== "annual" && !reason) bad("Say briefly why, so HR can approve it.");
        const clash = await store.one<{ ref: string; from_date: string; to_date: string }>(
          `SELECT ref, from_date, to_date FROM leave_requests
            WHERE employee_code = ? AND status IN ('requested','approved') AND from_date <= ? AND to_date >= ?`, [e.code, to, from]);
        if (clash) bad(`That overlaps ${clash.ref} (${clash.from_date} to ${clash.to_date}). Cancel that one first.`, 409);

        const r = newRef("LV");
        await store.run(
          `INSERT INTO leave_requests (ref, employee_code, kind, from_date, to_date, days, status, requested_on, reason, requested_by)
           VALUES (?, ?, ?, ?, ?, ?, 'requested', ?, ?, 'self')`,
          [r, e.code, kind, from, to, days, today, reason]);
        const told = await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
          kind: "people", title: `${e.name} asked for ${days} day${days === 1 ? "" : "s"} of ${LEAVE_LABEL[kind].toLowerCase()}`,
          body: `${from} to ${to}${reason ? `: ${reason}` : ""}`, linkKind: "leave", linkRef: r,
        });
        /* their line manager has to cover the shift: told too, and asked for a word before HR decides */
        const boss = e.manager_code ? await userOfEmployee(store, e.manager_code) : null;
        if (boss && boss !== req.user.id) {
          await notify(store, [boss], {
            kind: "people", title: `${e.name} asked for ${days} day${days === 1 ? "" : "s"} of ${LEAVE_LABEL[kind].toLowerCase()}`,
            body: `${from} to ${to}. Say whether the shop can cover it, in My workplace → My team.`, linkKind: "url", linkRef: "/dashboard/me?tab=team",
          });
        }
        const left = leaveLeft(e);
        return {
          ok: true, ref: r, days,
          message: `Sent to HR as ${r}.` + (told === 0 ? " Nobody handles HR for your company yet, so tell your manager too." : "")
            + (spendsBalance(kind) && left !== null && days > left ? ` You have ${left} days left and this asks for ${days}; HR will see that.` : ""),
        };
      },

      /* ------------------------------------------------ a manager's team */

      /** The people who report to this person: who is in today, and leave waiting for a word. */
      "GET people/team": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const today = ctx.todayIso();
        const team = await store.query<{ code: string; name: string; role: string; job_title: string | null; status: string }>(
          "SELECT code, name, role, job_title, status FROM employees WHERE manager_code = ? AND status <> 'left' ORDER BY name", [e.code]);
        if (team.length === 0) return { team: [], leave: [], isManager: false };
        const marks = team.map(() => "?").join(",");
        const codes = team.map((t) => t.code);
        const att = await store.query<{ employee_code: string; status: string; late_minutes: number | null }>(
          `SELECT employee_code, status, late_minutes FROM attendance WHERE date = ? AND employee_code IN (${marks})`, [today, ...codes]);
        const leave = await store.query<Record<string, unknown>>(
          `SELECT l.ref, l.employee_code, e.name, l.kind, l.from_date, l.to_date, l.days, l.status, l.reason, l.manager_decision, l.manager_note
             FROM leave_requests l JOIN employees e ON e.code = l.employee_code
            WHERE l.employee_code IN (${marks}) AND (l.status = 'requested' OR (l.status = 'approved' AND l.to_date >= ?))
            ORDER BY l.from_date`, [...codes, today]);
        return {
          isManager: true,
          team: team.map((t) => {
            const a = att.find((x) => x.employee_code === t.code);
            return { code: t.code, name: t.name, role: t.job_title ?? t.role, today: a?.status ?? null, lateMinutes: Number(a?.late_minutes ?? 0) };
          }),
          leave: leave.map((l) => ({
            ref: l.ref, employeeCode: l.employee_code, name: l.name, kind: l.kind, label: LEAVE_LABEL[String(l.kind)] ?? l.kind,
            from: l.from_date, to: l.to_date, days: Number(l.days), status: l.status, reason: l.reason,
            managerDecision: l.manager_decision, managerNote: l.manager_note,
          })),
        };
      },

      /** The manager's word on a report's leave: HR still decides, with this in front of them. */
      "POST people/team/leave": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const b = (req.body ?? {}) as { ref?: string; decision?: string; note?: string };
        const ref = u.str(b.ref), decision = u.str(b.decision);
        const note = text(b.note, 300, "The note");
        if (!ref) bad("Choose a request first.");
        if (decision !== "supported" && decision !== "not_supported") bad("Say whether you support it or not.");
        if (decision === "not_supported" && !note) bad("Say why the shop cannot cover it; HR will read it.");
        const row = await store.one<{ ref: string; status: string; employee_code: string; name: string; company_code: string; days: number }>(
          `SELECT l.ref, l.status, l.employee_code, x.name, x.company_code, l.days FROM leave_requests l JOIN employees x ON x.code = l.employee_code
            WHERE l.ref = ? AND x.manager_code = ?`, [ref!, e.code]);
        if (!row) bad("We could not find that request, or the person does not report to you.", 404);
        if (row!.status !== "requested") bad(`That request was already ${row!.status}.`, 409);
        await store.run("UPDATE leave_requests SET manager_decision = ?, manager_by = ?, manager_on = ?, manager_note = ? WHERE ref = ? AND status = 'requested'",
          [decision!, e.name, ctx.todayIso(), note, ref!]);
        await notify(store, await hrRecipients(store, row!.company_code, req.user.id), {
          kind: "people", title: `${e.name} ${decision === "supported" ? "supports" : "does not support"} ${row!.name}'s leave`,
          body: note ?? `${row!.days} day${Number(row!.days) === 1 ? "" : "s"}. It is waiting for your decision.`, linkKind: "leave", linkRef: ref!,
        });
        return { ok: true, message: decision === "supported" ? "HR has been told you support it." : "HR has been told why it cannot be covered." };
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
        /* Cancelled only from the state it was read in, so an HR decision
           landing at the same moment cannot leave days spent on a request
           that is cancelled, or refunded on one that is approved. */
        await store.tx(async (t) => {
          const moved = await t.run("UPDATE leave_requests SET status = 'cancelled', decided_on = ?, decided_by = ? WHERE ref = ? AND status = ?",
            [ctx.todayIso(), e.name, r, row.status]);
          if (moved.changes !== 1) bad("That request changed just now. Look at it again.", 409);
          if (row.status === "approved" && spendsBalance(row.kind)) {
            await t.run("UPDATE employees SET leave_days_taken = CASE WHEN COALESCE(leave_days_taken, 0) - ? < 0 THEN 0 ELSE COALESCE(leave_days_taken, 0) - ? END WHERE code = ?",
              [Number(row.days), Number(row.days), e.code]);
          }
          if (row.status === "approved") await clearLeaveDays(t, r, e.code);
        });
        await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
          kind: "people", title: `${e.name} cancelled ${r}`, body: `${row.days} days of ${LEAVE_LABEL[row.kind]?.toLowerCase() ?? row.kind}`,
          linkKind: "leave", linkRef: r,
        });
        return { ok: true, message: `${r} cancelled.` };
      },

      /** "I have seen it": recorded once, and it does not mean they agree. */
      "POST people/me/warning/ack": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const id = u.int((req.body as { id?: unknown } | null)?.id) ?? 0;
        const r = await store.run(
          "UPDATE employee_warnings SET ack_by = ?, ack_at = ? WHERE id = ? AND employee_code = ? AND ack_at IS NULL AND withdrawn_at IS NULL",
          [req.user.name, Date.now(), id, e.code]);
        if (r.changes === 0) bad("We could not find a warning of yours waiting to be acknowledged.", 404);
        return { ok: true, message: "Acknowledged." };
      },

      /** Ask HR for a paper: a salary certificate, an NOC, a letter for the bank. */
      "POST people/me/papers": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const b = (req.body ?? {}) as { kind?: string; addressedTo?: string; purpose?: string; neededBy?: string };
        const kind = u.str(b.kind);
        if (!kind || !PAPER_LABEL[kind]) bad("Choose which paper you need.");
        const neededRaw = u.str(b.neededBy);
        const neededBy = neededRaw ? realDate(neededRaw) : null;
        if (neededRaw && (!neededBy || neededBy < ctx.todayIso())) bad("The date you need it by has to be a real day, today or later.");
        const addressedTo = text(b.addressedTo, 200, "Who it is addressed to"), purpose = text(b.purpose, 500, "What it is for");
        const open = await store.one<{ ref: string }>(
          "SELECT ref FROM doc_requests WHERE employee_code = ? AND kind = ? AND status IN ('requested','in_progress')", [e.code, kind]);
        if (open) bad(`You already have ${open.ref} open for this. HR is on it.`, 409);
        const r = newRef("DOC");
        await store.run(
          `INSERT INTO doc_requests (ref, employee_code, kind, addressed_to, purpose, needed_by, status, requested_at)
           VALUES (?, ?, ?, ?, ?, ?, 'requested', ?)`,
          [r, e.code, kind, addressedTo, purpose, neededBy, Date.now()]);
        const told = await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
          kind: "people", title: `${e.name} asked for a ${PAPER_LABEL[kind].toLowerCase()}`,
          body: [addressedTo && `For ${addressedTo}`, neededBy && `needed by ${neededBy}`].filter(Boolean).join(", ") || null,
          linkKind: "paper", linkRef: r,
        });
        return { ok: true, ref: r, message: `Sent to HR as ${r}.` + (told === 0 ? " Nobody handles HR for your company yet." : "") };
      },

      "POST people/me/papers/cancel": async (req) => {
        u.need(req, "self.service");
        const e = await me(req);
        const r = u.str((req.body as { ref?: string } | null)?.ref);
        if (!r) bad("Choose a request first.");
        const row = await store.one<{ status: string; kind: string }>("SELECT status, kind FROM doc_requests WHERE ref = ? AND employee_code = ?", [r, e.code]);
        if (!row) bad("We could not find that request.", 404);
        if (row.status !== "requested" && row.status !== "in_progress") bad(`That request is already ${STATUS_LABEL[row.status]?.toLowerCase() ?? row.status}.`, 409);
        const moved = await store.run("UPDATE doc_requests SET status = 'cancelled', updated_at = ? WHERE ref = ? AND status = ?", [Date.now(), r, row.status]);
        if (moved.changes !== 1) bad("That request changed just now. Look at it again.", 409);
        await notify(store, await hrRecipients(store, e.company_code, req.user.id), {
          kind: "people", title: `${e.name} cancelled ${r}`, body: PAPER_LABEL[row.kind] ?? row.kind, linkKind: "paper", linkRef: r,
        });
        return { ok: true, message: `${r} cancelled.` };
      },

      /* =================================================== HR's side */

      /** What employees have asked for and nobody has answered. */
      "GET people/inbox": async (req) => {
        u.need(req, "hr.view");
        const c = await companyClause(req);
        const leave = await store.query<Record<string, unknown>>(
          `SELECT l.*, e.name, e.company_code, e.location_code, e.leave_days_year, e.leave_days_taken, e.leave_days_carried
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
        const staff = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM employees e WHERE e.status <> 'left'${c.clause}`, c.params);
        const who = (r: Record<string, unknown>) => ({ employee: r.employee_code, name: r.name, company: r.company_code, location: r.location_code ?? null });
        return {
          leave: leave.map((r) => ({
            ...leaveRow(r), ...who(r),
            left: leaveLeft(r as { leave_days_year: number | null; leave_days_taken: number | null; leave_days_carried: number | null }),
            spendsBalance: spendsBalance(String(r.kind)),
          })),
          papers: papers.map((r) => ({ ...paperRow(r), ...who(r) })),
          decided: recent.map((r) => ({ ...leaveRow(r), ...who(r) })),
          counts: {
            leave: leave.length,
            papers: papers.filter((p) => p.status === "requested" || p.status === "in_progress").length,
            ready: papers.filter((p) => p.status === "ready").length,
          },
          employees: Number(staff?.n ?? 0),
          emptyReason: Number(staff?.n ?? 0) === 0 ? "No employees yet — add one on People, then give them a sign-in so they can ask for leave and papers here." : null,
          canManage: req.user.permissions.includes("hr.manage"),
          statuses: PAPER_STATUS.map((s) => ({ key: s, label: STATUS_LABEL[s] })),
        };
      },

      /** Move a paper on. The employee hears when it is ready, or refused. It only moves forward. */
      "POST people/papers/update": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { ref?: string; status?: string; note?: string };
        const r = u.str(b.ref), status = u.str(b.status);
        if (!r) bad("Choose a request first.");
        if (!status || !(PAPER_STATUS as readonly string[]).includes(status) || status === "cancelled") bad("Choose what has happened to it.");
        const note = text(b.note, 500, "The note");
        const c = await companyClause(req);
        const row = await store.one<{ employee_code: string; kind: string; status: string; name: string }>(
          `SELECT d.employee_code, d.kind, d.status, e.name FROM doc_requests d JOIN employees e ON e.code = d.employee_code
            WHERE d.ref = ?${c.clause}`, [r, ...c.params]);
        if (!row) bad("We could not find that request, or it is not yours to handle.", 404);
        if (!(PAPER_NEXT[row.status] ?? []).includes(status)) {
          bad((PAPER_NEXT[row.status] ?? []).length === 0
            ? `That request is already ${STATUS_LABEL[row.status].toLowerCase()}.`
            : `A request that is ${STATUS_LABEL[row.status].toLowerCase()} can only become ${(PAPER_NEXT[row.status]).map((s) => STATUS_LABEL[s].toLowerCase()).join(" or ")}.`, 409);
        }
        if (status === "refused" && !note) bad("Say why it is refused; the employee will read it.");
        /* The note is this step's note: a refusal reason does not linger on a later step. */
        const moved = await store.run("UPDATE doc_requests SET status = ?, updated_at = ?, handled_by = ?, hr_note = ? WHERE ref = ? AND status = ?",
          [status, Date.now(), req.user.name, note, r, row.status]);
        if (moved.changes !== 1) bad("That request changed just now. Look at it again.", 409);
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
        const date = realDate(q.date) ?? ctx.todayIso();
        const c = await companyClause(req);
        const events = await store.query<{
          id: number; employee_code: string; name: string; company_code: string; at: number; kind: string;
          location_code: string | null; verified_by: string | null; ip: string | null; distance_m: number | null;
          accuracy_m: number | null; reason: string | null; entered_by: string | null; review_status: string | null;
          reviewed_by: string | null; review_note: string | null; voided_at: number | null; voided_by: string | null; void_reason: string | null;
        }>(`SELECT k.id, k.employee_code, e.name, e.company_code, k.at, k.kind, k.location_code, k.verified_by, k.ip,
                   k.distance_m, k.accuracy_m, k.reason, k.entered_by, k.review_status, k.reviewed_by, k.review_note,
                   k.voided_at, k.voided_by, k.void_reason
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
        const counts = (e: (typeof events)[number]) => e.voided_at === null && e.review_status !== "rejected";
        const people = staff.map((s) => {
          const mine = events.filter((e) => e.employee_code === s.code && counts(e));
          const a = att.find((x) => x.employee_code === s.code);
          return {
            code: s.code, name: s.name, company: s.company_code, location: s.location_code,
            locationName: s.location_code ? names.get(s.location_code) ?? s.location_code : null,
            hasSignIn: Number(s.linked) === 1,
            firstIn: mine.find((e) => e.kind === "in")?.at ?? null,
            lastOut: [...mine].reverse().find((e) => e.kind === "out")?.at ?? null,
            state: mine.at(-1)?.kind === "in" ? "in" : mine.length > 0 ? "out" : "none",
            flagged: mine.some((e) => e.review_status === "pending"),
            status: a?.status ?? null, hours: a?.hours === null || a?.hours === undefined ? null : Number(a.hours), lateMinutes: a?.late_minutes ?? null,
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
            verifiedBy: e.verified_by, ip: e.ip, distance: e.distance_m, accuracy: e.accuracy_m, reason: e.reason, enteredBy: e.entered_by,
            review: e.review_status, reviewedBy: e.reviewed_by, reviewNote: e.review_note,
            voided: e.voided_at !== null, voidedBy: e.voided_by, voidReason: e.void_reason,
          })),
          counts: {
            in: people.filter((p) => p.state === "in").length,
            done: people.filter((p) => p.state === "out").length,
            none: people.filter((p) => p.state === "none" && p.hasSignIn).length,
            flagged: events.filter((e) => e.voided_at === null && e.review_status === "pending").length,
            late: people.filter((p) => (p.lateMinutes ?? 0) > 0).length,
          },
          emptyReason: staff.length === 0 ? "No employees yet — add one on People, then give them a sign-in so they can check in." : null,
          canManage: req.user.permissions.includes("hr.manage"),
        };
      },

      /** Put a missed check-in or check-out right. Kept as HR's, with the reason. */
      "POST people/clock/correct": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { employeeCode?: string; date?: string; time?: string; kind?: string; reason?: string };
        const code = u.str(b.employeeCode), kind = u.str(b.kind);
        const date = realDate(u.str(b.date)), time = u.str(b.time);
        const reason = text(b.reason, 500, "The reason");
        if (!code) bad("Choose a person first.");
        if (!date || date > ctx.todayIso()) bad("Give a day that has happened.");
        if (hhmm(time) === null) bad("Give the time as hours and minutes, like 08:05, between 00:00 and 23:59.");
        if (kind !== "in" && kind !== "out") bad("Say whether this is a check-in or a check-out.");
        if (!reason) bad("Say why it is being corrected. It stays on the record.");
        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string; location_code: string | null }>(
          `SELECT e.code, e.name, e.location_code FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours to correct.", 404);
        await refuseOwn(ctx, req.user.id, who.code, "correct a check-in for");
        /* The time is the store's local time on that day; a check-out after
           midnight for an overnight shift is entered on the shift's own day
           with its real time, so it is taken as the next morning. */
        let at = localMoment(date, time!, TZ);
        if (at === null) bad("That time does not exist on that day in the store's time zone.");
        if (kind === "out") {
          const firstIn = await store.one<{ at: number }>(
            `SELECT MIN(at) AS at FROM clock_events WHERE employee_code = ? AND date = ? AND kind = 'in' AND ${COUNTS}`, [code, date]);
          if (firstIn?.at && at < Number(firstIn.at)) at = localMoment(u.addDays(date, 1), time!, TZ) ?? at;
        }
        if (at > Date.now()) bad("That time has not happened yet.");
        const cfg = await settings();
        await store.tx(async (t) => {
          await t.run(
            `INSERT INTO clock_events (employee_code, at, date, kind, location_code, verified_by, reason, entered_by)
             VALUES (?, ?, ?, ?, ?, 'hr', ?, ?)`, [code, at, date, kind, who.location_code, reason, req.user.name]);
          await settleDay(t, code, date, cfg);
        });
        const user = await userOfEmployee(store, code);
        if (user) {
          await notify(store, [user], { kind: "people", title: `HR added a check-${kind} at ${time} on ${date}`, body: reason, linkKind: "my-day", linkRef: date });
        }
        return { ok: true, message: `Check-${kind} at ${time} added for ${who.name}${localDate(at, TZ) !== date ? " (the next morning)" : ""}.` };
      },

      /** Take a check-in or check-out off the record. The row stays, marked void with the reason, and stops counting. */
      "POST people/clock/void": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { id?: unknown; reason?: string };
        const id = u.int(b.id);
        const reason = text(b.reason, 500, "The reason");
        if (!id) bad("Choose a check-in first.");
        if (!reason) bad("Say why it is being voided. It stays on the record.");
        const c = await companyClause(req);
        const ev = await store.one<{ employee_code: string; date: string; kind: string; at: number; voided_at: number | null; name: string }>(
          `SELECT k.employee_code, k.date, k.kind, k.at, k.voided_at, e.name FROM clock_events k JOIN employees e ON e.code = k.employee_code
            WHERE k.id = ?${c.clause}`, [id, ...c.params]);
        if (!ev) bad("We could not find that check-in, or it is not yours to change.", 404);
        await refuseOwn(ctx, req.user.id, ev.employee_code, "void a check-in for");
        if (ev.voided_at !== null) bad("That one is already void.", 409);
        const cfg = await settings();
        await store.tx(async (t) => {
          const moved = await t.run("UPDATE clock_events SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ? AND voided_at IS NULL",
            [Date.now(), req.user.name, reason, id]);
          if (moved.changes !== 1) bad("That one is already void.", 409);
          await settleDay(t, ev.employee_code, ev.date, cfg);
        });
        const user = await userOfEmployee(store, ev.employee_code);
        if (user) await notify(store, [user], { kind: "people", title: `HR took off your check-${ev.kind} at ${time(Number(ev.at))} on ${ev.date}`, body: reason, linkKind: "my-day", linkRef: ev.date });
        return { ok: true, message: `Check-${ev.kind} at ${time(Number(ev.at))} for ${ev.name} is void. Their day has been worked out again.` };
      },

      /** Accept or reject a check-in that waits for review: one by the phone's position, or one nobody could place. */
      "POST people/clock/review": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { id?: unknown; decision?: string; note?: string };
        const id = u.int(b.id), decision = u.str(b.decision);
        const note = text(b.note, 500, "The note");
        if (!id) bad("Choose a check-in first.");
        if (decision !== "accepted" && decision !== "rejected") bad("A check-in is either accepted or rejected.");
        if (decision === "rejected" && !note) bad("Say why it is rejected; the employee will read it.");
        const c = await companyClause(req);
        const ev = await store.one<{ employee_code: string; date: string; kind: string; at: number; review_status: string | null; voided_at: number | null; name: string }>(
          `SELECT k.employee_code, k.date, k.kind, k.at, k.review_status, k.voided_at, e.name FROM clock_events k JOIN employees e ON e.code = k.employee_code
            WHERE k.id = ?${c.clause}`, [id, ...c.params]);
        if (!ev) bad("We could not find that check-in, or it is not yours to review.", 404);
        await refuseOwn(ctx, req.user.id, ev.employee_code, "review a check-in for");
        if (ev.voided_at !== null) bad("That one is void, so there is nothing to review.", 409);
        if (ev.review_status !== "pending") bad(ev.review_status ? `That one was already ${ev.review_status}.` : "That one needs no review: the store's network placed it.", 409);
        const cfg = await settings();
        await store.tx(async (t) => {
          const moved = await t.run(
            "UPDATE clock_events SET review_status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND review_status = 'pending'",
            [decision, req.user.name, Date.now(), note, id]);
          if (moved.changes !== 1) bad("Somebody reviewed it just now. Look at it again.", 409);
          if (decision === "rejected") await settleDay(t, ev.employee_code, ev.date, cfg);
        });
        const user = await userOfEmployee(store, ev.employee_code);
        if (user && decision === "rejected") {
          await notify(store, [user], { kind: "people", title: `HR did not accept your check-${ev.kind} at ${time(Number(ev.at))} on ${ev.date}`, body: note, linkKind: "my-day", linkRef: ev.date });
        }
        return { ok: true, message: `${ev.name}'s check-${ev.kind} at ${time(Number(ev.at))} ${decision}.` };
      },

      /* ------------------------------------------------- store networks */

      /** Each shop, its registered networks and position, and the address this device is on. */
      "GET people/networks": async (req) => {
        u.needAny(req, NETWORK_PERMS);
        const scope = await u.locationScope(req);
        const shops = await store.query<{ code: string; name: string; company_code: string; kind: string; lat: number | null; lng: number | null }>(
          `SELECT code, name, company_code, kind, lat, lng FROM locations
            WHERE kind IN ('store','branch','cdc') AND active = 1${scope.clause("code")} ORDER BY company_code, code`, scope.params);
        const nets = shops.length === 0 ? [] : await store.query<{ id: number; location_code: string; address: string; label: string | null; added_by: string | null; added_at: number; last_matched_at: number | null }>(
          `SELECT id, location_code, address, label, added_by, added_at, last_matched_at FROM location_networks
            WHERE location_code IN (${shops.map(() => "?").join(",")}) ORDER BY added_at`, shops.map((s) => s.code));
        const addr = clientAddress(req.headers);
        const cfg = await settings();
        const mine = addr ? checkNetwork(addr.ip, { v6Prefix: cfg.v6Prefix }) : null;
        return {
          you: {
            ip: addr?.ip ?? null, family: familyLabel(addr?.family), network: mine?.ok ? mine.address : null,
            /* Why this device's address could not be registered, when it could not. */
            problem: !addr
              ? "This server cannot see device addresses: it is not behind a proxy it trusts. Type the shop's address instead, or ask whoever runs the server."
              : mine && !mine.ok ? mine.reason : null,
            matches: addr ? nets.filter((n) => ipMatches(addr.ip, n.address)).map((n) => n.location_code) : [],
          },
          rule: cfg.rule, fence: cfg.fence, v6Prefix: cfg.v6Prefix, now: Date.now(),
          /* the daily clean-up removes a network unused this long; 0 keeps them */
          expiryDays: Math.max(0, await u.num("people.networkExpiryDays", 60)),
          shops: shops.map((s) => ({
            code: s.code, name: s.name, company: s.company_code, kind: s.kind,
            lat: s.lat === null ? null : Number(s.lat), lng: s.lng === null ? null : Number(s.lng),
            networks: nets.filter((n) => n.location_code === s.code).map((n) => ({
              id: n.id, address: n.address, label: n.label, addedBy: n.added_by, addedAt: Number(n.added_at),
              family: familyLabel(parseNetwork(n.address)?.family),
              lastMatchedAt: n.last_matched_at === null ? null : Number(n.last_matched_at),
            })),
          })),
          emptyReason: shops.length === 0 ? "No shops you look after are set up yet. Shops come from Locations." : null,
        };
      },

      /**
       * Register a shop's network: by default the one this device is on now.
       * With `replaceId`, the new network takes the place of an old one of
       * the same shop in one step, for when the shop's line got a new
       * address. An IPv6 address is stored as its /64 (or the /48 to /64
       * chosen), because every phone on the shop's Wi-Fi shares that part.
       */
      "POST people/networks": async (req) => {
        u.needAny(req, NETWORK_PERMS);
        const b = (req.body ?? {}) as { locationCode?: string; address?: string; label?: string; v6Prefix?: unknown; replaceId?: unknown };
        const loc = u.str(b.locationCode);
        if (!loc) bad("Choose the shop first.");
        if (!(await u.depotVisible(req, loc))) bad("That shop is not one you look after.", 403);
        const shop = await store.one<{ name: string }>("SELECT name FROM locations WHERE code = ? AND active = 1", [loc]);
        if (!shop) bad("We do not know that shop.", 404);
        const label = text(b.label, 80, "The label");
        const cfg = await settings();
        const v6Prefix = b.v6Prefix === undefined || b.v6Prefix === null || b.v6Prefix === "" ? cfg.v6Prefix : Number(b.v6Prefix);
        if (![48, 56, 64].includes(v6Prefix)) bad("An IPv6 network is registered as its /64, /56 or /48.");
        const typed = u.str(b.address);
        if (typed && typed.length > 60) bad("That is not an internet address we can read.");
        const raw = typed ?? clientAddress(req.headers)?.ip ?? null;
        if (!raw) bad("We could not see this device's internet address. Type the shop's address instead.");
        const net = checkNetwork(raw, { v6Prefix });
        if (!net.ok) bad(net.reason);
        const replaceId = b.replaceId === undefined || b.replaceId === null || b.replaceId === "" ? null : u.int(b.replaceId);
        if (b.replaceId !== undefined && b.replaceId !== null && b.replaceId !== "" && !replaceId) bad("Choose which network it replaces.");

        const existing = await store.query<{ id: number; address: string }>("SELECT id, address FROM location_networks WHERE location_code = ?", [loc]);
        const same = existing.find((n) => { const p = parseNetwork(n.address); return (p ? formatNetwork(p) : n.address) === net.address; });
        if (same) bad(`${net.address} is already registered for ${shop.name}.`, 409);
        const old = replaceId ? existing.find((n) => n.id === replaceId) : null;
        if (replaceId && !old) bad("The network it was to replace is not registered for this shop.", 404);

        await store.tx(async (t) => {
          if (old) await t.run("DELETE FROM location_networks WHERE id = ? AND location_code = ?", [old.id, loc]);
          await t.run(
            "INSERT INTO location_networks (location_code, address, label, added_by, added_at) VALUES (?, ?, ?, ?, ?)",
            [loc, net.address, label ?? (typed ? null : "Shop Wi-Fi"), req.user.name, Date.now()]);
        });
        if (old) await audit(ctx, req, { action: "people.networks.replaced", target: loc, detail: { before: old.address, after: net.address } }).catch(() => {});
        return {
          ok: true, address: net.address, family: familyLabel(net.family),
          message: old
            ? `${net.address} now stands for ${shop.name} in place of ${old.address}.`
            : `${net.address} (${familyLabel(net.family)}) registered for ${shop.name}. Check-ins from that network now count as at the shop.`,
        };
      },

      "DELETE people/networks": async (req, _res, q) => {
        u.needAny(req, NETWORK_PERMS);
        const id = u.int((req.body as { id?: unknown } | null)?.id ?? q.id);
        if (!id) bad("Choose a network first.");
        const row = await store.one<{ location_code: string; address: string; label: string | null }>("SELECT location_code, address, label FROM location_networks WHERE id = ?", [id]);
        if (!row) bad("That network is not registered.", 404);
        if (!(await u.depotVisible(req, row.location_code))) bad("That shop is not one you look after.", 403);
        await store.run("DELETE FROM location_networks WHERE id = ?", [id]);
        await audit(ctx, req, { action: "people.networks.removed", target: row.location_code, detail: { before: row } }).catch(() => {});
        return { ok: true, message: `${row.address} removed.` };
      },

      /** Set where a shop is, for the geofence: "where I am standing now", from a phone precise to 50 m. */
      "POST people/position": async (req) => {
        u.needAny(req, NETWORK_PERMS);
        const b = (req.body ?? {}) as { locationCode?: string; lat?: unknown; lng?: unknown; accuracy?: unknown };
        const loc = u.str(b.locationCode);
        const lat = num(b.lat), lng = num(b.lng), accuracy = num(b.accuracy);
        if (!loc) bad("Choose the shop first.");
        if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) bad("That position is not one we can read.");
        if (accuracy === null) bad("This device did not say how precise its position is. Use a phone with location on, standing in the shop.");
        if (accuracy > 50) bad(`This device's position is only good to about ${Math.round(accuracy)} m; a shop's position needs 50 m or better. Use a phone, standing in the shop, and try again.`);
        if (!(await u.depotVisible(req, loc))) bad("That shop is not one you look after.", 403);
        const before = await store.one<{ lat: number | null; lng: number | null; name: string }>("SELECT lat, lng, name FROM locations WHERE code = ?", [loc]);
        if (!before) bad("We do not know that shop.", 404);
        const moved = await store.run("UPDATE locations SET lat = ?, lng = ? WHERE code = ?", [lat, lng, loc]);
        if (moved.changes !== 1) bad("We do not know that shop.", 404);
        await audit(ctx, req, { action: "people.position.moved", target: loc, detail: { before: { lat: before.lat, lng: before.lng }, after: { lat, lng, accuracy } } }).catch(() => {});
        return { ok: true, message: `${before.name}'s position saved, good to about ${Math.round(accuracy)} m.` };
      },

      /* ------------------------------------------- sign-ins for staff */

      /**
       * Give an employee a sign-in of their own: the Employee role, held to
       * their company, with a username and a phone number (the one on their
       * record when none is given), and either a temporary password they
       * change at their first sign-in or a one-time link to set their own.
       * An email address is optional. HR can do this; it cannot make any
       * other kind of account. The user, its scope and its link are made
       * together or not at all.
       */
      "POST people/login": async (req) => {
        u.need(req, "hr.manage");
        const b = (req.body ?? {}) as { employeeCode?: string; username?: string; phone?: string; email?: string; password?: string };
        const code = u.str(b.employeeCode);
        if (!code) bad("Choose a person first.");
        const username = normalizeUsername(b.username);
        let phone = normalizePhone(b.phone);
        const email = normalizeEmail(b.email);
        let temp: string | null = null;
        if (typeof b.password === "string" && b.password !== "") {
          const min = Math.max(8, Number(await store.setting("security.passwordLength", "10")) || 10);
          if (b.password.length < min) bad(`A temporary password needs at least ${min} characters.`);
          if (b.password.length > 200) bad("A password can be 200 characters at most.");
          temp = b.password;
        }
        const c = await companyClause(req);
        const who = await store.one<{ code: string; name: string; company_code: string; status: string; phone: string | null }>(
          `SELECT e.code, e.name, e.company_code, e.status, e.phone FROM employees e WHERE e.code = ?${c.clause}`, [code, ...c.params]);
        if (!who) bad("We could not find that person, or they are not yours.", 404);
        if (who.status === "left") bad(`${who.name} has left, so they cannot be given a sign-in.`, 409);
        if (!phone && who.phone) {
          /* The number on their record, if it is one we can read. */
          try { phone = normalizePhone(who.phone); } catch { phone = null; }
          if (phone && await store.one("SELECT id FROM users WHERE phone = ?", [phone])) phone = null;
        }

        const token = newToken();
        let userId: number | null = null;
        try {
          await store.tx(async (t) => {
            const linked = await t.one<{ email: string | null; username: string | null }>(
              "SELECT email, username FROM users WHERE employee_code = ? AND active = 1", [code]);
            if (linked) bad(`${who.name} already signs in as ${loginName(linked)}.`, 409);
            await assertIdentityFree(t, { username, phone, email });
            const { hash, salt } = hashPassword(temp ?? newToken());
            const created = await t.run(
              `INSERT INTO users (email, username, phone, name, role, password_hash, password_salt, active, created_at,
                                  employee_code, must_change_password)
               VALUES (?, ?, ?, ?, 'employee', ?, ?, 1, ?, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
              [email, username, phone, who.name, hash, salt, Date.now(), code, temp ? 1 : 0]);
            userId = created.lastId;
            if (!userId) throw new Error("the new sign-in has no id");
            await t.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, 'company', ?)", [userId, who.company_code]);
            if (!temp) {
              await t.run(
                `INSERT INTO password_tokens (user_id, token_hash, purpose, created_at, expires_at, created_by)
                 VALUES (?, ?, 'invite', ?, ?, ?)`,
                [userId, tokenHash(token), Date.now(), Date.now() + 7 * 86_400_000, req.user.name]);
            }
          });
        } catch (err) {
          /* Two HR people giving the same person a sign-in at once: the unique index stops the second. */
          const conflict = identityConflict(err);
          if (conflict) throw conflict;
          throw err;
        }
        const mailbox = userId ? await giveMailbox(store, userId) : null;
        const mailLine = mailbox ? ` Their mailbox is ${mailbox}.` : "";
        if (temp) {
          return {
            ok: true, userId, username, phone, email, setupPath: null, mailbox,
            message: `${who.name} can sign in now as ${username} with the temporary password. They will choose their own the first time.${mailLine}`,
          };
        }
        return {
          ok: true, userId, username, phone, email, mailbox,
          setupPath: `/set-password?token=${encodeURIComponent(token)}`,
          message: `${who.name} can sign in as ${username} once they set a password. Send them the link; it works once, for seven days.${mailLine}`,
        };
      },
    },

    idem: [
      "POST people/me/clock", "POST people/me/leave", "POST people/me/papers", "POST people/papers/update",
      "POST people/clock/correct", "POST people/clock/void", "POST people/clock/review",
      "POST people/networks", "POST people/login",
    ],
  };
};
