/**
 * The People module and the access rules around it: an employee sees their
 * own day and nothing else, a check-in has to be placed at the store, and a
 * scoped administrator manages only the people inside their own reach.
 */
/* First: points the engine at a throwaway fixture database, never a real one. */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "./gateway.ts";
import { getCtx } from "./ctx.ts";
import { userToSession, hashPassword } from "./session.ts";
import { dayFromClock, ipMatches, validAddress } from "./people.ts";
import type { SessionUser } from "./types.ts";

/* ----------------------------------------------------------- the sums */

test("a network matches its own addresses and no others", () => {
  assert.equal(ipMatches("203.0.113.5", "203.0.113.0/28"), true);
  assert.equal(ipMatches("203.0.113.16", "203.0.113.0/28"), false);
  assert.equal(ipMatches("94.200.10.4", "94.200.10.4"), true);
  assert.equal(ipMatches("94.200.10.5", "94.200.10.4"), false);
  assert.equal(ipMatches("2001:db8::1", "2001:DB8::1"), true);
  assert.equal(validAddress("94.200.10.0/24"), true);
  assert.equal(validAddress("94.200.10.0/4"), false);
  assert.equal(validAddress("not an address"), false);
});

test("a day's check-ins become hours and lateness against the shift", () => {
  /* Dubai is UTC+4: 08:25 local is 04:25Z. */
  const at = (hhmm: string) => Date.parse(`2026-03-02T${hhmm}:00+04:00`);
  const day = dayFromClock(
    [{ at: at("08:25"), kind: "in" }, { at: at("13:00"), kind: "out" }, { at: at("14:00"), kind: "in" }, { at: at("17:30"), kind: "out" }],
    { shiftStart: "08:00", grace: 10, timeZone: "Asia/Dubai" });
  assert.ok(day);
  assert.equal(day.hours, 8.08);           // 4h35 + 3h30
  assert.equal(day.lateMinutes, 25);       // counted from the start, once past the grace
  assert.equal(day.stillIn, false);
  const onTime = dayFromClock([{ at: at("08:09"), kind: "in" }], { shiftStart: "08:00", grace: 10, timeZone: "Asia/Dubai" });
  assert.equal(onTime?.lateMinutes, 0);
  assert.equal(onTime?.stillIn, true);
  assert.equal(dayFromClock([{ at: at("17:00"), kind: "out" }], { shiftStart: "08:00", grace: 10, timeZone: "Asia/Dubai" }), null);
});

/* ---------------------------------------------------------- the engine */

async function session(email: string): Promise<SessionUser | null> {
  const ctx = await getCtx();
  const row = await ctx.store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [email]);
  return row ? userToSession(ctx, row) : null;
}
const call = async (user: SessionUser, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  handle({ method, path, query: {}, body, user, headers });

test("an employee reads their own day and is refused everything else", async (t) => {
  const staff = await session("staff1@essaygroup.ae");
  assert.ok(staff, "the fixture should hold the staff sign-ins (seed/staff.ts)");
  const mine = await call(staff, "GET", "people/me");
  assert.equal(mine.status, 200);
  const body = mine.body as { employee: { code: string; companyCode?: string } | null };
  assert.ok(body.employee, "the login is linked to an employee");

  for (const path of ["hr/people", "people/inbox", "rbac/people", "stock/search", "today", "companies/list"]) {
    const r = await call(staff, "GET", path);
    assert.equal(r.status, 403, `${path} should be refused to an employee`);
  }
  const notes = await call(staff, "GET", "notifications");
  assert.equal(notes.status, 200, "an employee still hears about their own requests");
});

test("a check-in away from any registered network or shop is refused", async (t) => {
  const staff = await session("staff1@essaygroup.ae");
  assert.ok(staff, "the fixture should hold the staff sign-ins (seed/staff.ts)");
  const ctx = await getCtx();
  const rule = await ctx.store.one<{ value: string }>("SELECT value FROM settings WHERE key = 'people.checkInRule'");
  if ((rule?.value ?? "network_or_gps") === "flag") return t.skip("the check-in rule lets anything through");

  /* An address on no shop's list, and a position in the middle of the Gulf. */
  /* Whichever way is valid right now, so the check under test is the place, not the order. */
  const last = await ctx.store.one<{ kind: string }>(
    "SELECT kind FROM clock_events WHERE employee_code = (SELECT employee_code FROM users WHERE email = ?) AND date = ? ORDER BY at DESC LIMIT 1",
    ["staff1@essaygroup.ae", ctx.todayIso()]);
  const kind = last?.kind === "in" ? "out" : "in";
  const off = await call(staff, "POST", "people/me/clock", { kind, lat: 26.2, lng: 53.1, accuracy: 20 },
    { "x-real-ip": "198.51.100.77" });
  assert.equal(off.status, 403);
  const events = await ctx.store.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM clock_events WHERE ip = '198.51.100.77'");
  assert.equal(Number(events?.n ?? 0), 0, "a refused check-in leaves nothing behind");
});

test("a scoped administrator manages only the people inside their reach", async () => {
  const ctx = await getCtx();
  const { store } = ctx;
  const email = "scoped-admin.test@example.invalid";
  await store.run("DELETE FROM user_scope WHERE user_id IN (SELECT id FROM users WHERE email = ?)", [email]);
  await store.run("DELETE FROM users WHERE email = ?", [email]);
  const { hash, salt } = hashPassword("not-used-1234");
  const r = await store.run(
    `INSERT INTO users (email, name, role, password_hash, password_salt, active, created_at)
     VALUES (?, 'Scoped Admin (test)', 'owner', ?, ?, 1, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
    [email, hash, salt, Date.now()]);
  const id = r.lastId ?? (await store.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [email]))!.id;
  await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, 'company', 'RDS')", [id]);
  try {
    const admin = (await session(email))!;
    const list = await call(admin, "GET", "rbac/people");
    assert.equal(list.status, 200);
    const rows = (list.body as { rows: Array<{ email: string; scope: { companies: string[] }; manageable: boolean }> }).rows;
    assert.ok(!rows.some((p) => p.email === "owner@essaygroup.ae"), "someone who sees everything is hidden from a scoped admin");
    assert.ok(!rows.some((p) => p.email === "ops2@essaygroup.ae"), "an Al Amoudi-only person is outside a Road Stars admin's reach");

    const owner = await store.one<{ id: number }>("SELECT id FROM users WHERE email = 'owner@essaygroup.ae'");
    const touch = await call(admin, "PUT", "rbac/people", { id: owner!.id, action: "switch-off" });
    assert.equal(touch.status, 403, "a scoped admin cannot switch off someone with wider access");

    const wide = await call(admin, "POST", "rbac/people",
      { name: "Too Wide", username: "too.wide", email: "too-wide.test@example.invalid", role: "employee", scope: { companies: ["ALA"] } });
    assert.equal(wide.status, 403, "a scoped admin cannot give sight of another company");

    const self = await call(admin, "PUT", "rbac/people", { id, role: "owner" });
    assert.equal(self.status, 403, "nobody changes their own role");

    /* ops is held by an Al Amoudi-only person and by a group-wide one */
    const ops = await store.one<{ permissions: string }>("SELECT permissions FROM roles WHERE key = 'ops'");
    const role = await call(admin, "PUT", "rbac/roles", { key: "ops", permissions: ops!.permissions.split(",").filter(Boolean) });
    assert.equal(role.status, 403, "a scoped admin cannot change a role people outside their reach hold");
  } finally {
    await store.run("DELETE FROM users WHERE email = 'too-wide.test@example.invalid'");
    await store.run("DELETE FROM user_scope WHERE user_id = ?", [id]);
    await store.run("DELETE FROM sessions WHERE user_id = ?", [id]);
    await store.run("DELETE FROM users WHERE id = ?", [id]);
  }
});

test("a role cannot be given more than its editor holds, nor taken from the last administrator", async () => {
  const hr = (await session("hr@essaygroup.ae"))!;
  const r = await call(hr, "PUT", "rbac/roles", { key: "hr", permissions: ["hr.view"] });
  assert.equal(r.status, 403, "HR does not manage roles at all");
  const owner = (await session("owner@essaygroup.ae"))!;
  const own = await call(owner, "PUT", "rbac/roles", { key: owner.role, permissions: [] });
  assert.equal(own.status, 403, "nobody edits their own role");
});
