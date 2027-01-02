/**
 * HR and check-in, end to end through the gateway, on a database of its own.
 *
 * This file never touches .local/demo or DATABASE_URL: it points the engine
 * at a fresh temporary SQLite file before anything is imported, builds the
 * least it needs (two companies, three shops, an HR officer for everything,
 * one held to Road Stars, an owner and the developer), and adds employees
 * the way HR does, through the routes. Each test file runs in its own
 * process, so the environment set here is this file's alone.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "pf-hr-"));
process.env.PF_DB_FILE = join(dir, "hr.db");
process.env.PF_PRELOAD = "off";
process.env.PF_TRUST_PROXY = "1";
delete process.env.VERCEL;
if (process.env.DATABASE_URL || process.env.POSTGRES_URL) {
  /* The engine would open Postgres instead of the file above. */
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
}

const { handle } = await import("./gateway.ts");
const { getCtx } = await import("./ctx.ts");
const { userToSession, hashPassword, SESSION_COLUMNS } = await import("./session.ts");
const { hrRecipients } = await import("./people.ts");
const { writeKpi } = await import("./kpitracker.ts");
type SessionUser = Awaited<ReturnType<typeof userToSession>>;

const ctx = await getCtx();
const { store } = ctx;
test.after(async () => { await store.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }); });

/* ----------------------------------------------------------- the fixture */

for (const [code, name, kind, parent] of [["GRP", "The group", "group", null], ["RDS", "Road Stars", "company", "GRP"], ["ALA", "Al Amoudi", "company", "GRP"]] as const) {
  /* The boot has already written the group's structure; this adds only what is missing. */
  await store.run("INSERT INTO companies (code, name, kind, parent_code) VALUES (?, ?, ?, ?) ON CONFLICT (code) DO NOTHING", [code, name, kind, parent]);
}
/* Road Stars' main store has a position for the geofence; its branch has none. */
for (const [code, co, name, kind, lat, lng] of [
  ["RDS-01", "RDS", "Road Stars main store", "store", 25.2, 55.3],
  ["RDS-BR", "RDS", "Road Stars branch", "branch", null, null],
  ["ALA-01", "ALA", "Al Amoudi main store", "store", null, null],
] as const) {
  await store.run(
    `INSERT INTO locations (code, company_code, name, kind, lat, lng, active) VALUES (?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT (code) DO UPDATE SET company_code = excluded.company_code, name = excluded.name, kind = excluded.kind, lat = excluded.lat, lng = excluded.lng, active = 1`,
    [code, co, name, kind, lat, lng]);
}

const users: Record<string, SessionUser> = {};
async function addUser(key: string, role: string, scope?: string) {
  const { hash, salt } = hashPassword("not-used-1234");
  const r = await store.run(
    "INSERT INTO users (email, name, role, password_hash, password_salt, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
    [`${key}@test.invalid`, key, role, hash, salt, Date.now()]);
  if (scope) await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, 'company', ?)", [r.lastId, scope]);
  users[key] = await session(r.lastId!);
}
async function session(id: number): Promise<SessionUser> {
  const row = await store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    `SELECT ${SESSION_COLUMNS} FROM users WHERE id = ?`, [id]);
  return userToSession(ctx, row!);
}
await addUser("hr", "hr");
await addUser("hrRds", "hr", "RDS");
await addUser("owner", "owner");
await addUser("dev", "developer");

const SHOP_V4 = "94.200.10.4";
const SHOP_V6 = "2001:db8:aa:bb:1111:2222:3333:4444";
type Res = { status: number; body: Record<string, unknown> };
const call = async (user: SessionUser, method: string, path: string, body?: unknown, opts: { ip?: string; key?: string; query?: Record<string, string> } = {}): Promise<Res> => {
  const headers: Record<string, string> = {};
  if (opts.ip) headers["x-forwarded-for"] = opts.ip;
  if (opts.key) headers["idempotency-key"] = opts.key;
  const r = await handle({ method, path, query: opts.query ?? {}, body, user, headers });
  return { status: r.status, body: r.body as Record<string, unknown> };
};
const ok = (r: Res, what: string) => assert.equal(r.status, 200, `${what}: ${JSON.stringify(r.body)}`);
const err = (r: Res) => String((r.body as { error?: string }).error ?? "");
const setting = (key: string, value: string) => store.run(
  "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, value, Date.now()]);

/* --------------------------------------------------------- the empty DB */

test("on an empty database every HR, People and KPI read answers 200 and says why it is empty", async () => {
  const reads: Array<[string, Record<string, string>?]> = [
    ["hr/overview"], ["hr/people"], ["hr/leave"], ["hr/attendance"], ["hr/trends"], ["hr/places"],
    ["people/inbox"], ["people/clock"], ["people/networks"], ["scheme/person"], ["kpi/mine"], ["kpi/overview"],
  ];
  for (const [path, query] of reads) {
    const r = await call(users.hr.permissions.includes("tasks.viewall") ? users.hr : users.owner, "GET", path, undefined, { query });
    assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
  }
  const ov = (await call(users.hr, "GET", "hr/overview")).body;
  assert.match(String(ov.emptyReason), /No employees yet/);
  const ppl = (await call(users.hr, "GET", "hr/people")).body;
  assert.match(String(ppl.emptyReason), /No employees yet — add one/);
  const reg = (await call(users.hr, "GET", "hr/attendance")).body;
  assert.equal(reg.available, false);
  assert.match(String(reg.reason), /No employees yet/);
  const scheme = (await call(users.hr, "GET", "scheme/person")).body;
  assert.equal(scheme.available, false);
  assert.match(String(scheme.reason), /No reward tracker loaded yet/);
  assert.match(String((await call(users.hr, "GET", "people/clock")).body.emptyReason), /No employees yet/);
  /* A sign-in with no employee behind it is told so, not refused with a 500. */
  const staffless = await call(users.hr, "GET", "people/me");
  assert.equal(staffless.status, 200);
  assert.equal(staffless.body.linked, false);
});

/* ------------------------------------------------------ adding people */

const codes: Record<string, string> = {};
test("HR adds an employee: the next free code, validated, scoped and audited", async () => {
  const a = await call(users.hr, "POST", "hr/person/create",
    { name: "Ahmed Counter", companyCode: "RDS", locationCode: "RDS-01", role: "salesman", jobTitle: "Senior counter salesman",
      startedOn: "2025-01-05", phone: "+971 50 123 4567", visaExpiresOn: "2027-06-30", monthlyTarget: 80000, leaveDaysYear: 30 });
  ok(a, "create");
  assert.equal(a.body.code, "RDS-0001");
  codes.ahmed = String(a.body.code);
  const b = await call(users.hr, "POST", "hr/person/create", { name: "Bilal Store", companyCode: "RDS", locationCode: "RDS-01", role: "storeman", leaveDaysYear: 30 });
  ok(b, "second create");
  assert.equal(b.body.code, "RDS-0002");
  codes.bilal = String(b.body.code);
  const c = await call(users.hr, "POST", "hr/person/create", { code: "ala-77", name: "Chris Amoudi", companyCode: "ALA", locationCode: "ALA-01", role: "manager", leaveDaysYear: 22 });
  ok(c, "create with a given code");
  assert.equal(c.body.code, "ALA-77");
  codes.chris = "ALA-77";

  const row = await store.one<{ source: string; is_salesman: number; job_title: string; leave_days_taken: number }>(
    "SELECT source, is_salesman, job_title, leave_days_taken FROM employees WHERE code = ?", [codes.ahmed]);
  assert.equal(row?.source, "app");
  assert.equal(Number(row?.is_salesman), 1);
  assert.equal(row?.job_title, "Senior counter salesman");
  assert.equal(Number(row?.leave_days_taken), 0);
  const audited = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE action = 'hr.person.created' AND target = ?", [codes.ahmed]);
  assert.equal(Number(audited?.n), 1);

  const refusals: Array<[unknown, number, RegExp]> = [
    [{ name: "X", companyCode: "RDS" }, 400, /needs a name/],
    [{ name: "Dup", companyCode: "RDS", code: "RDS-0001" }, 409, /already/],
    [{ name: "Neg", companyCode: "RDS", leaveDaysYear: -5 }, 400, /between 0 and 60/],
    [{ name: "Tgt", companyCode: "RDS", role: "salesman", monthlyTarget: "x" }, 400, /must be a number/],
    [{ name: "Visa", companyCode: "RDS", visaExpiresOn: "2026-99-99" }, 400, /not a real date/],
    [{ name: "Phone", companyCode: "RDS", phone: "call me" }, 400, /phone number/],
    [{ name: "Shop", companyCode: "RDS", locationCode: "ALA-01" }, 400, /another company/],
    [{ name: "Role", companyCode: "RDS", role: "pilot" }, 400, /A role is one of/],
    [{ name: "Nowhere", companyCode: "ZZZ" }, 403, /not one you keep records for/],
  ];
  for (const [body, status, re] of refusals) {
    const r = await call(users.hr, "POST", "hr/person/create", body);
    assert.equal(r.status, status, JSON.stringify(body));
    assert.match(err(r), re);
  }
  const scoped = await call(users.hrRds, "POST", "hr/person/create", { name: "Outside", companyCode: "ALA" });
  assert.equal(scoped.status, 403, "HR held to Road Stars cannot put somebody on Al Amoudi's file");
});

test("HR changes a record: only real changes, validated, with before and after kept", async () => {
  const r = await call(users.hr, "POST", "hr/person/save", { code: codes.ahmed, phone: "+971 50 999 0000", leaveDaysYear: 30 });
  ok(r, "save");
  assert.deepEqual(r.body.changed, ["phone"], "an unchanged field is not written");
  const row = await store.one<{ detail: string }>("SELECT detail FROM audit WHERE action = 'hr.person.changed' AND target = ? ORDER BY id DESC LIMIT 1", [codes.ahmed]);
  assert.deepEqual(JSON.parse(row!.detail), { before: { phone: "+971 50 123 4567" }, after: { phone: "+971 50 999 0000" } });

  ok(await call(users.hr, "POST", "hr/person/save", { code: codes.bilal, managerCode: codes.ahmed }), "a manager");
  const cycle = await call(users.hr, "POST", "hr/person/save", { code: codes.ahmed, managerCode: codes.bilal });
  assert.equal(cycle.status, 400);
  assert.match(err(cycle), /loop/);
  assert.equal((await call(users.hr, "POST", "hr/person/save", { code: codes.ahmed, managerCode: codes.chris })).status, 400, "a manager at another company");
  assert.equal((await call(users.hr, "POST", "hr/person/save", { code: codes.ahmed, leaveDaysYear: -5 })).status, 400);
  assert.equal((await call(users.hr, "POST", "hr/person/save", { code: codes.ahmed, monthlyTarget: "x" })).status, 400);
  assert.equal((await call(users.hr, "POST", "hr/person/save", { code: codes.ahmed, visaExpiresOn: "2026-02-30" })).status, 400);
  assert.equal((await call(users.hr, "POST", "hr/person/save", { code: codes.ahmed, status: "left" })).status, 400, "a leaver goes through Record a leaver");
  assert.equal((await call(users.hrRds, "POST", "hr/person/save", { code: codes.chris, phone: "+971 4 000 0000" })).status, 404);
  /* A target with decimals is kept, not cut to a whole number. */
  ok(await call(users.hr, "POST", "hr/person/save", { code: codes.ahmed, monthlyTarget: "80,000.50" }), "target");
  assert.equal(Number((await store.one<{ t: number }>("SELECT monthly_target AS t FROM employees WHERE code = ?", [codes.ahmed]))?.t), 80000.5);
});

/* ------------------------------------------------------------ sign-ins */

const staff: Record<string, SessionUser> = {};
test("HR gives an employee a sign-in: once, held to their company, with a seven-day link", async () => {
  const r = await call(users.hr, "POST", "people/login", { employeeCode: codes.ahmed, username: "Ahmed.K", email: "Ahmed@Test.invalid" });
  ok(r, "login");
  assert.match(String(r.body.setupPath), /^\/set-password\?token=/);
  const id = Number(r.body.userId);
  staff.ahmed = await session(id);
  assert.deepEqual(staff.ahmed.scope.companies, ["RDS"]);
  assert.equal(staff.ahmed.role, "employee");
  assert.equal(staff.ahmed.username, "ahmed.k", "a username is kept in lower case");
  assert.equal(staff.ahmed.email, "ahmed@test.invalid");
  const tok = await store.one<{ expires_at: number; created_at: number }>("SELECT expires_at, created_at FROM password_tokens WHERE user_id = ?", [id]);
  assert.equal(Number(tok!.expires_at) - Number(tok!.created_at), 7 * 86_400_000);

  const again = await call(users.hr, "POST", "people/login", { employeeCode: codes.ahmed, username: "ahmed.other" });
  assert.equal(again.status, 409);
  const taken = await call(users.hr, "POST", "people/login", { employeeCode: codes.bilal, username: "bilal", email: "ahmed@test.invalid" });
  assert.equal(taken.status, 409, "an email already in use");
  const takenName = await call(users.hr, "POST", "people/login", { employeeCode: codes.bilal, username: "AHMED.K" });
  assert.equal(takenName.status, 409, "a username already in use, whatever the letter case");
  assert.match(String(takenName.body.error), /username/);
  assert.equal((await call(users.hr, "POST", "people/login", { employeeCode: codes.bilal })).status, 400, "a username is needed");
  ok(await call(users.hr, "POST", "people/login", { employeeCode: codes.bilal, username: "bilal", email: "bilal@test.invalid" }), "bilal's login");
  staff.bilal = await session(Number((await store.one<{ id: number }>("SELECT id FROM users WHERE email = 'bilal@test.invalid'"))!.id));
  assert.equal((await call(users.hrRds, "POST", "people/login", { employeeCode: codes.chris, username: "chris" })).status, 404);

  /* The database itself holds one active sign-in per employee. */
  const { hash, salt } = hashPassword("x-1234567");
  await assert.rejects(store.run(
    "INSERT INTO users (email, name, role, password_hash, password_salt, active, created_at, employee_code) VALUES ('dupe@test.invalid', 'Dupe', 'employee', ?, ?, 1, ?, ?)",
    [hash, salt, Date.now(), codes.ahmed]), /UNIQUE/i);
});

test("the employee sees their own day, and why check-in would fail before they tap", async () => {
  const r = await call(staff.ahmed, "GET", "people/me", undefined, { ip: "198.51.100.20" });
  ok(r, "me");
  const clock = r.body.clock as { here: { why: string; code: string; family: string }; canTry: boolean; rule: string };
  assert.equal(clock.rule, "network", "Wi-Fi only is the default");
  assert.equal(clock.here.code, "no-network");
  assert.match(clock.here.why, /No Wi-Fi is registered for Road Stars main store/);
  assert.equal(clock.canTry, false);
  const none = await call(staff.ahmed, "GET", "people/me");
  assert.equal((none.body.clock as { here: { code: string } }).here.code, "no-ip", "no trusted address, no Wi-Fi check-in");
});

/* ------------------------------------------------------- store networks */

test("only a shop's public network is registered, in one spelling, IPv6 as its /64", async () => {
  for (const address of ["10.0.0.1", "192.168.1.1", "100.64.3.3", "5.0.0.0/8", "fd00::1", "fe80::1", ":", "1.2.3.4/24/1"]) {
    const r = await call(users.hr, "POST", "people/networks", { locationCode: "RDS-01", address });
    assert.equal(r.status, 400, address);
  }
  const v6 = await call(users.hr, "POST", "people/networks", { locationCode: "RDS-01" }, { ip: SHOP_V6, key: "net-1" });
  ok(v6, "this device's IPv6 network");
  assert.equal(v6.body.address, "2001:db8:aa:bb::/64");
  assert.equal(v6.body.family, "IPv6");
  const dupe = await call(users.hr, "POST", "people/networks", { locationCode: "RDS-01", address: "2001:0DB8:00AA:00BB::/64" });
  assert.equal(dupe.status, 409, "the same network in another spelling");
  ok(await call(users.hr, "POST", "people/networks", { locationCode: "RDS-01", address: "94.200.9.9" }), "an old v4 address");
  const scoped = await call(users.hrRds, "POST", "people/networks", { locationCode: "ALA-01", address: "94.201.1.1" });
  assert.equal(scoped.status, 403);

  /* The line got a new address: replace the old one in one step. */
  const list = (await call(users.hr, "GET", "people/networks", undefined, { ip: SHOP_V4 })).body as { shops: Array<{ code: string; networks: Array<{ id: number; address: string; family: string }> }>; you: { ip: string; family: string; network: string } };
  assert.deepEqual(list.you, { ...list.you, ip: SHOP_V4, family: "IPv4", network: SHOP_V4 });
  const old = list.shops.find((s) => s.code === "RDS-01")!.networks.find((n) => n.address === "94.200.9.9")!;
  const rep = await call(users.hr, "POST", "people/networks", { locationCode: "RDS-01", replaceId: old.id }, { ip: SHOP_V4 });
  ok(rep, "replace");
  const after = await store.query<{ address: string }>("SELECT address FROM location_networks WHERE location_code = 'RDS-01' ORDER BY address");
  assert.deepEqual(after.map((n) => n.address), ["2001:db8:aa:bb::/64", SHOP_V4]);
  const audited = await store.one<{ detail: string }>("SELECT detail FROM audit WHERE action = 'people.networks.replaced' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(JSON.parse(audited!.detail), { before: "94.200.9.9", after: SHOP_V4 });

  /* A shop's position needs a phone precise to 50 m, and a real shop. */
  assert.equal((await call(users.hr, "POST", "people/position", { locationCode: "RDS-BR", lat: 25.21, lng: 55.31 })).status, 400, "no accuracy");
  assert.equal((await call(users.hr, "POST", "people/position", { locationCode: "RDS-BR", lat: 25.21, lng: 55.31, accuracy: 400 })).status, 400);
  assert.equal((await call(users.hr, "POST", "people/position", { locationCode: "NOPE", lat: 25.21, lng: 55.31, accuracy: 10 })).status, 404);
  assert.equal((await call(users.hrRds, "POST", "people/position", { locationCode: "ALA-01", lat: 25.21, lng: 55.31, accuracy: 10 })).status, 403);
  /* The employee role cannot touch networks at all. */
  assert.equal((await call(staff.ahmed, "GET", "people/networks")).status, 403);
});

/* ------------------------------------------------------------ the clock */

const events = async (code: string) => store.query<{ id: number; kind: string; date: string; at: number; verified_by: string | null; review_status: string | null; voided_at: number | null }>(
  "SELECT id, kind, date, at, verified_by, review_status, voided_at FROM clock_events WHERE employee_code = ? ORDER BY at, id", [code]);

test("a check-in from any phone on the shop's IPv6 /64 is at the shop; a double tap is one event", async () => {
  const otherPhone = "2001:db8:aa:bb:9999:8888:7777:6666";
  const [a, b] = await Promise.all([
    call(staff.ahmed, "POST", "people/me/clock", { kind: "in" }, { ip: otherPhone }),
    call(staff.ahmed, "POST", "people/me/clock", { kind: "in" }, { ip: otherPhone }),
  ]);
  ok(a, "first tap"); ok(b, "second tap");
  const rows = await events(codes.ahmed);
  assert.equal(rows.length, 1, "two taps at once write one event");
  assert.equal(rows[0].verified_by, "network");
  assert.equal(rows[0].review_status, null, "a network check-in needs no review");
  assert.ok(a.body.duplicate === true || b.body.duplicate === true, "the second answer is the first event");

  const replay = await call(staff.ahmed, "POST", "people/me/clock", { kind: "in" }, { ip: otherPhone, key: "tap-1" });
  const again = await call(staff.ahmed, "POST", "people/me/clock", { kind: "in" }, { ip: otherPhone, key: "tap-1" });
  assert.deepEqual(again.body, replay.body, "the same key gives the same answer");
  assert.equal((await events(codes.ahmed)).length, 1);

  const net = await store.one<{ t: number | null }>("SELECT last_matched_at AS t FROM location_networks WHERE address = '2001:db8:aa:bb::/64'");
  assert.ok(net?.t, "the network records when it last matched");
});

test("off the shop's network the refusal says what this device is on; nothing is written", async () => {
  const r = await call(staff.bilal, "POST", "people/me/clock", { kind: "in" }, { ip: "2001:db8:cc:dd::1" });
  assert.equal(r.status, 403);
  assert.match(err(r), /2001:db8:cc:dd::1 \(IPv6\), which is not Road Stars main store's Wi-Fi/);
  /* With the rule at network, a position never counts, however close. */
  const gps = await call(staff.bilal, "POST", "people/me/clock", { kind: "in", lat: 25.2, lng: 55.3, accuracy: 20 }, { ip: "198.51.100.9" });
  assert.equal(gps.status, 403);
  assert.equal((await events(codes.bilal)).length, 0);
  /* Forged headers without a trusted proxy count for nothing. */
  process.env.PF_TRUST_PROXY = "0";
  try {
    const forged = await call(staff.bilal, "POST", "people/me/clock", { kind: "in" }, { ip: SHOP_V4 });
    assert.equal(forged.status, 403);
  } finally { process.env.PF_TRUST_PROXY = "1"; }
});

test("an overnight shift checks out against yesterday's check-in and counts its hours there", async () => {
  /* Bilal checked in five hours ago, on what was then the day before. */
  const now = Date.now();
  const yesterday = ctx.u.addDays(ctx.todayIso(), -1);
  await store.run("INSERT INTO clock_events (employee_code, at, date, kind, location_code, verified_by) VALUES (?, ?, ?, 'in', 'RDS-01', 'network')",
    [codes.bilal, now - 5 * 3_600_000, yesterday]);
  const out = await call(staff.bilal, "POST", "people/me/clock", { kind: "out" }, { ip: SHOP_V4 });
  ok(out, "check out");
  const rows = await events(codes.bilal);
  assert.equal(rows.at(-1)?.date, yesterday, "filed under the shift's own day");
  const att = await store.one<{ hours: number }>("SELECT hours FROM attendance WHERE employee_code = ? AND date = ?", [codes.bilal, yesterday]);
  assert.ok(Math.abs(Number(att?.hours) - 5) < 0.05, `five hours, got ${att?.hours}`);
  /* A check-in more than 18 hours old is a missed check-out, not an open shift. */
  await store.run("UPDATE clock_events SET voided_at = ? WHERE employee_code = ?", [now, codes.bilal]);
  await store.run("INSERT INTO clock_events (employee_code, at, date, kind, location_code, verified_by) VALUES (?, ?, ?, 'in', 'RDS-01', 'network')",
    [codes.bilal, now - 20 * 3_600_000, ctx.u.addDays(ctx.todayIso(), -1)]);
  const stale = await call(staff.bilal, "POST", "people/me/clock", { kind: "out" }, { ip: SHOP_V4 });
  assert.equal(stale.status, 409);
  assert.match(err(stale), /more than 18 hours/);
});

test("with GPS allowed, a position counts only with a believable accuracy, and HR reviews it", async () => {
  await setting("people.checkInRule", "network_or_gps");
  try {
    const at = (body: Record<string, unknown>) => call(staff.bilal, "POST", "people/me/clock", { kind: "in", ...body }, { ip: "198.51.100.9" });
    const missing = await at({ lat: 25.2004, lng: 55.3 });
    assert.equal(missing.status, 403);
    assert.match(err(missing), /did not say how precise/);
    assert.match(err(await at({ lat: 25.2004, lng: 55.3, accuracy: 0 })), /more precise than a phone can give/);
    assert.match(err(await at({ lat: 25.2004, lng: 55.3, accuracy: 250 })), /only good to about 250 m/);
    const far = await at({ lat: 25.2027, lng: 55.3, accuracy: 20 });
    assert.equal(far.status, 403);
    assert.match(err(far), /about 300 m from Road Stars main store; check-in works within 200 m/);
    assert.match(err(await at({ locationError: "denied" })), /Location is switched off/);
    const near = await at({ lat: 25.20045, lng: 55.3, accuracy: 30 });
    ok(near, "50 m away, 30 m accuracy");
    assert.equal(near.body.verifiedBy, "gps");
    assert.equal(near.body.needsReview, true);
    const row = (await events(codes.bilal)).at(-1)!;
    assert.equal(row.review_status, "pending");

    /* HR accepts it, or rejects it, and a rejected one stops counting. */
    const clock = (await call(users.hr, "GET", "people/clock")).body as { counts: { flagged: number } };
    assert.ok(clock.counts.flagged >= 1);
    assert.equal((await call(users.hr, "POST", "people/clock/review", { id: row.id, decision: "rejected" })).status, 400, "a rejection needs a reason");
    ok(await call(users.hr, "POST", "people/clock/review", { id: row.id, decision: "rejected", note: "Was at home" }), "reject");
    assert.equal((await call(users.hr, "POST", "people/clock/review", { id: row.id, decision: "accepted" })).status, 409, "reviewed once");
    const me = (await call(staff.bilal, "GET", "people/me", undefined, { ip: "198.51.100.9" })).body as { clock: { state: string } };
    assert.equal(me.clock.state, "out", "a rejected check-in does not leave them checked in");
    const note = await store.one<{ title: string }>("SELECT title FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1", [staff.bilal.id]);
    assert.match(String(note?.title), /did not accept your check-in/);
  } finally {
    await setting("people.checkInRule", "network");
  }
});

test("HR voids a clock event and corrects a time; the day is worked out again", async () => {
  const today = ctx.todayIso();
  const ahmedIn = (await events(codes.ahmed))[0];
  assert.equal((await call(users.hr, "POST", "people/clock/void", { id: ahmedIn.id })).status, 400, "a void needs a reason");
  ok(await call(users.hr, "POST", "people/clock/void", { id: ahmedIn.id, reason: "Tapped by mistake" }), "void");
  const kept = await store.one<{ voided_at: number; void_reason: string }>("SELECT voided_at, void_reason FROM clock_events WHERE id = ?", [ahmedIn.id]);
  assert.ok(kept?.voided_at, "the row stays, marked void");
  assert.equal(await store.one("SELECT 1 FROM attendance WHERE employee_code = ? AND date = ? AND note = 'From check-in'", [codes.ahmed, today]), undefined,
    "the day it made is taken away");

  for (const time of ["23:99", "24:00", "8am"]) {
    const r = await call(users.hr, "POST", "people/clock/correct", { employeeCode: codes.ahmed, date: today, time, kind: "in", reason: "Forgot" });
    assert.equal(r.status, 400, time);
  }
  const future = await call(users.hr, "POST", "people/clock/correct", { employeeCode: codes.ahmed, date: ctx.u.addDays(today, 1), time: "08:00", kind: "in", reason: "x" });
  assert.equal(future.status, 400);
  assert.equal((await call(users.hrRds, "POST", "people/clock/correct", { employeeCode: codes.chris, date: today, time: "00:01", kind: "in", reason: "x" })).status, 404);
  ok(await call(users.hr, "POST", "people/clock/correct", { employeeCode: codes.ahmed, date: ctx.u.addDays(today, -3), time: "08:00", kind: "in", reason: "Phone flat" }), "in");
  ok(await call(users.hr, "POST", "people/clock/correct", { employeeCode: codes.ahmed, date: ctx.u.addDays(today, -3), time: "16:30", kind: "out", reason: "Phone flat" }), "out");
  const day = await store.one<{ hours: number }>("SELECT hours FROM attendance WHERE employee_code = ? AND date = ?", [codes.ahmed, ctx.u.addDays(today, -3)]);
  assert.equal(Number(day?.hours), 8.5);
  const ev = await store.one<{ entered_by: string; reason: string; verified_by: string }>(
    "SELECT entered_by, reason, verified_by FROM clock_events WHERE employee_code = ? AND kind = 'out' AND entered_by IS NOT NULL", [codes.ahmed]);
  assert.deepEqual({ ...ev }, { entered_by: "hr", reason: "Phone flat", verified_by: "hr" });
});

/* ---------------------------------------------------------------- leave */

test("an employee's own leave: real dates, no overlap, no past holiday, a reason for the rest", async () => {
  const today = ctx.todayIso();
  const plus = (n: number) => ctx.u.addDays(today, n);
  const ask = (body: Record<string, unknown>) => call(staff.ahmed, "POST", "people/me/leave", body);
  assert.equal((await ask({ kind: "annual", from: "2026-02-30", to: "2026-03-02" })).status, 400);
  assert.equal((await ask({ kind: "annual", from: plus(-2), to: plus(1) })).status, 400, "a holiday in the past");
  assert.equal((await ask({ kind: "annual", from: plus(10), to: plus(80) })).status, 400, "over 60 days");
  assert.equal((await ask({ kind: "sick", from: plus(-1), to: plus(-1) })).status, 400, "sick leave needs a reason");
  assert.equal((await ask({ kind: "sick", from: plus(-8), to: plus(-8), reason: "Flu" })).status, 400, "more than 7 days back");
  ok(await ask({ kind: "annual", from: plus(20), to: plus(24) }), "annual leave");
  assert.equal((await ask({ kind: "annual", from: plus(24), to: plus(26) })).status, 409, "overlap");
  const hrHeard = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE 'Ahmed Counter asked for%'", [users.hrRds.id]);
  assert.ok(Number(hrHeard?.n) >= 1, "Road Stars' HR hears about it");
});

test("HR books leave for somebody: dates checked, no overlap, no clash of references", async () => {
  const today = ctx.todayIso();
  const plus = (n: number) => ctx.u.addDays(today, n);
  for (const [from, to] of [["zzz", "zzz"], ["2026-02-30", "2026-03-01"], ["2025-13-45", "2025-13-46"]]) {
    const r = await call(users.hr, "POST", "hr/leave/request", { employeeCode: codes.bilal, kind: "annual", from, to });
    assert.equal(r.status, 400, `${from}: ${JSON.stringify(r.body)}`);
  }
  const [a, b] = await Promise.all([
    call(users.hr, "POST", "hr/leave/request", { employeeCode: codes.bilal, kind: "annual", from: plus(30), to: plus(31) }),
    call(users.hr, "POST", "hr/leave/request", { employeeCode: codes.bilal, kind: "sick", from: plus(40), to: plus(42), reason: "Surgery" }),
  ]);
  ok(a, "first"); ok(b, "second");
  assert.notEqual(a.body.ref, b.body.ref);
  const over = await call(users.hr, "POST", "hr/leave/request", { employeeCode: codes.bilal, kind: "annual", from: plus(31), to: plus(33) });
  assert.equal(over.status, 409);
  const told = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE 'HR booked%'", [staff.bilal.id]);
  assert.equal(Number(told?.n), 2, "the employee hears that leave was booked for them");
});

test("deciding leave: once only, only annual leave spends the balance, scoped to the company", async () => {
  const pending = await store.query<{ ref: string; kind: string; days: number }>(
    "SELECT ref, kind, days FROM leave_requests WHERE employee_code = ? AND status = 'requested' ORDER BY from_date", [codes.bilal]);
  const annual = pending.find((l) => l.kind === "annual")!, sick = pending.find((l) => l.kind === "sick")!;
  const taken = async () => Number((await store.one<{ t: number }>("SELECT leave_days_taken AS t FROM employees WHERE code = ?", [codes.bilal]))?.t);

  ok(await call(users.hr, "POST", "hr/leave/decide", { ref: sick.ref, decision: "approved" }), "sick");
  assert.equal(await taken(), 0, "sick leave does not come off the annual balance");

  const [x, y] = await Promise.all([
    call(users.hr, "POST", "hr/leave/decide", { ref: annual.ref, decision: "approved" }),
    call(users.hr, "POST", "hr/leave/decide", { ref: annual.ref, decision: "approved" }),
  ]);
  assert.deepEqual([x.status, y.status].sort(), [200, 409], "two approvals at once: one wins");
  assert.equal(await taken(), 2, "the days are spent once");
  assert.equal((await call(users.hr, "POST", "hr/leave/decide", { ref: annual.ref, decision: "refused", reason: "No" })).status, 409);

  const mine = (await store.one<{ ref: string }>("SELECT ref FROM leave_requests WHERE employee_code = ? AND status = 'requested'", [codes.ahmed]))!;
  assert.equal((await call(users.hr, "POST", "hr/leave/decide", { ref: mine.ref, decision: "refused" })).status, 400, "a refusal needs a reason");
  const alaLeave = await call(users.hr, "POST", "hr/leave/request", { employeeCode: codes.chris, kind: "annual", from: ctx.u.addDays(ctx.todayIso(), 5), to: ctx.u.addDays(ctx.todayIso(), 6) });
  ok(alaLeave, "Al Amoudi leave");
  assert.equal((await call(users.hrRds, "POST", "hr/leave/decide", { ref: alaLeave.body.ref, decision: "approved" })).status, 404);

  /* Cancelling approved annual leave gives the days back; the employee cannot cancel what is already decided otherwise. */
  ok(await call(users.hr, "POST", "hr/leave/decide", { ref: mine.ref, decision: "approved" }), "approve ahmed");
  const before = Number((await store.one<{ t: number }>("SELECT leave_days_taken AS t FROM employees WHERE code = ?", [codes.ahmed]))?.t);
  ok(await call(staff.ahmed, "POST", "people/me/leave/cancel", { ref: mine.ref }), "cancel");
  const after = Number((await store.one<{ t: number }>("SELECT leave_days_taken AS t FROM employees WHERE code = ?", [codes.ahmed]))?.t);
  assert.equal(before - after, 5);
  assert.equal((await call(staff.ahmed, "POST", "people/me/leave/cancel", { ref: mine.ref })).status, 409);
});

test("approved leave is on the register; HR shortens or cancels it and the days come back", async () => {
  const today = ctx.todayIso();
  const day = (n: number) => ctx.u.addDays(today, n);
  await store.run(
    "INSERT INTO employees (code, name, company_code, location_code, role, status, leave_days_year, leave_days_taken) VALUES ('LV-T1', 'Layla', 'RDS', 'RDS-01', 'storeman', 'active', 30, 0)");
  const taken = async () => Number((await store.one<{ t: number }>("SELECT leave_days_taken AS t FROM employees WHERE code = 'LV-T1'"))?.t);
  const register = async () => (await store.query<{ date: string; status: string }>(
    "SELECT date, status FROM attendance WHERE employee_code = 'LV-T1' ORDER BY date")).map((r) => `${r.date} ${r.status}`);
  const book = async (from: string, to: string) => {
    const r = await call(users.hr, "POST", "hr/leave/request", { employeeCode: "LV-T1", kind: "annual", from, to });
    ok(r, "book");
    ok(await call(users.hr, "POST", "hr/leave/decide", { ref: r.body.ref, decision: "approved" }), "approve");
    return String(r.body.ref);
  };

  const ahead = await book(day(10), day(14));
  assert.equal(await taken(), 5);
  assert.deepEqual(await register(), [10, 11, 12, 13, 14].map((n) => `${day(n)} leave`), "approving puts every day on the register");

  const change = (body: Record<string, unknown>) => call(users.hr, "POST", "hr/leave/change", { ref: ahead, ...body });
  assert.equal((await change({ action: "shorten", lastDay: day(14) })).status, 400, "shortening needs an earlier last day");
  assert.equal((await change({ action: "shorten", lastDay: day(9) })).status, 400, "before the first day is a cancel");
  ok(await change({ action: "shorten", lastDay: day(11) }), "shorten");
  assert.equal(await taken(), 2, "three days back");
  assert.deepEqual(await register(), [`${day(10)} leave`, `${day(11)} leave`]);
  assert.equal(Number((await store.one<{ d: number }>("SELECT days AS d FROM leave_requests WHERE ref = ?", [ahead]))?.d), 2);
  assert.equal((await call(users.hrRds, "POST", "hr/leave/change", { ref: ahead, action: "cancel" })).status, 200, "HR for Road Stars may: Layla is theirs");
  assert.equal(await taken(), 0);
  assert.deepEqual(await register(), [], "cancelled leave leaves the register");

  /* Leave that has started cannot be cancelled, only shortened; a day they were in stays present. */
  ok(await call(users.hr, "POST", "hr/attendance/mark", { employeeCode: "LV-T1", date: day(-1), status: "present" }), "was in");
  const now = await book(day(-2), day(2));
  assert.deepEqual(await register(), [`${day(-2)} leave`, `${day(-1)} present`, `${day(0)} leave`, `${day(1)} leave`, `${day(2)} leave`]);
  assert.equal((await call(users.hr, "POST", "hr/leave/change", { ref: now, action: "cancel" })).status, 409);
  ok(await call(users.hr, "POST", "hr/leave/change", { ref: now, action: "shorten", lastDay: day(-1) }), "came back early");
  assert.equal(await taken(), 2);
  assert.deepEqual(await register(), [`${day(-2)} leave`, `${day(-1)} present`]);
});

test("on each work anniversary unused annual leave carries over, up to the cap, and a corrected start date rolls nothing", async () => {
  const { runJob } = await import("./jobs.ts");
  const today = ctx.todayIso();
  const anniversary = ctx.u.addDays(today, -10);
  const started = `${Number(anniversary.slice(0, 4)) - 3}${anniversary.slice(4)}`;
  const yearBefore = `${Number(anniversary.slice(0, 4)) - 1}${anniversary.slice(4)}`;
  await store.run(
    "INSERT INTO employees (code, name, company_code, role, status, started_on, leave_days_year, leave_days_taken) VALUES ('LY-T1', 'Yusuf', 'RDS', 'storeman', 'active', ?, 30, 20)", [started]);
  const row = async () => (await store.one<{ taken: number; carried: number | null; from: string | null }>(
    "SELECT leave_days_taken AS taken, leave_days_carried AS carried, leave_year_from AS \"from\" FROM employees WHERE code = 'LY-T1'"))!;
  const run = async () => assert.equal((await runJob(ctx, "people.leaveyear")).outcome, "ok");

  await run();
  assert.deepEqual({ ...(await row()) }, { taken: 20, carried: null, from: anniversary }, "first sight only notes the year");

  await store.run("UPDATE employees SET leave_year_from = ? WHERE code = 'LY-T1'", [yearBefore]);
  await run();
  assert.deepEqual({ ...(await row()) }, { taken: 0, carried: 10, from: anniversary }, "10 unused days carry");
  assert.equal(((await call(users.hr, "GET", "hr/person", undefined, { query: { code: "LY-T1" } })).body.person as { leaveDaysLeft: number }).leaveDaysLeft, 40, "and count in the balance");

  await store.run("UPDATE employees SET leave_year_from = ? WHERE code = 'LY-T1'", [yearBefore]);
  await run();
  assert.equal(Number((await row()).carried), 15, "40 unused, the default cap of 15 carries");

  await store.run("UPDATE employees SET leave_year_from = ?, leave_days_taken = 4 WHERE code = 'LY-T1'", [ctx.u.addDays(anniversary, -30)]);
  await run();
  assert.deepEqual({ ...(await row()) }, { taken: 4, carried: 15, from: anniversary }, "a start date moved by a month is followed, not rolled");
});

/* --------------------------------------------------------------- papers */

test("a paper request only moves forward", async () => {
  ok(await call(staff.ahmed, "POST", "people/me/papers", { kind: "salary_certificate" }), "ask");
  const ref = (await store.one<{ ref: string }>("SELECT ref FROM doc_requests WHERE employee_code = ?", [codes.ahmed]))!.ref;
  assert.equal((await call(users.hr, "POST", "people/papers/update", { ref, status: "collected" })).status, 409, "not collected before it is ready");
  ok(await call(users.hr, "POST", "people/papers/update", { ref, status: "refused", note: "Visa pending" }), "refuse");
  assert.equal((await call(users.hr, "POST", "people/papers/update", { ref, status: "ready" })).status, 409, "refused is final");
  const told = await store.one<{ title: string }>("SELECT title FROM notifications WHERE user_id = ? AND link_ref = ?", [staff.ahmed.id, ref]);
  assert.match(String(told?.title), /was refused/);
  ok(await call(staff.ahmed, "POST", "people/me/papers", { kind: "salary_certificate" }), "ask again");
  const ref2 = (await store.one<{ ref: string }>("SELECT ref FROM doc_requests WHERE employee_code = ? AND status = 'requested'", [codes.ahmed]))!.ref;
  ok(await call(users.hr, "POST", "people/papers/update", { ref: ref2, status: "ready" }), "ready");
  ok(await call(users.hr, "POST", "people/papers/update", { ref: ref2, status: "collected" }), "collected");
  assert.equal((await call(users.hr, "POST", "people/papers/update", { ref: ref2, status: "ready" })).status, 409);
  assert.equal((await call(users.hrRds, "POST", "people/papers/update", { ref: ref2, status: "ready" })).status, 409);
});

/* ------------------------------------------------------------ register */

test("the register lists everybody, so HR can mark a fresh day; marks are checked", async () => {
  const day = ctx.u.addDays(ctx.todayIso(), -10);
  const reg = (await call(users.hr, "GET", "hr/attendance", undefined, { query: { date: day } })).body as { rows: Array<{ code: string; status: string | null }>; marked: number };
  assert.ok(reg.rows.some((r) => r.code === codes.chris && r.status === null), "an unmarked person is on the list");
  const mark = (body: Record<string, unknown>) => call(users.hr, "POST", "hr/attendance/mark", { employeeCode: codes.chris, date: day, status: "present", ...body });
  ok(await mark({ hours: 7.5 }), "7.5 hours");
  assert.equal(Number((await store.one<{ h: number }>("SELECT hours AS h FROM attendance WHERE employee_code = ? AND date = ?", [codes.chris, day]))?.h), 7.5);
  assert.equal((await mark({ lateMinutes: -30 })).status, 400);
  assert.equal((await mark({ hours: 30 })).status, 400);
  assert.equal((await mark({ date: "2025-13-45" })).status, 400);
  assert.equal((await mark({ status: "holiday" })).status, 400);
  ok(await mark({ status: "sick" }), "remark");
  const audited = await store.one<{ detail: string }>("SELECT detail FROM audit WHERE action = 'hr.attendance.changed' ORDER BY id DESC LIMIT 1");
  assert.equal(JSON.parse(audited!.detail).before.status, "present");
});

/* ------------------------------------------------------- who hears what */

test("requests go to the company's own HR, never the developer, and to the owner only when there is no HR", async () => {
  const rds = await hrRecipients(store, "RDS");
  assert.ok(rds.includes(users.hr.id) && rds.includes(users.hrRds.id));
  assert.ok(!rds.includes(users.dev.id), "the developer never hears about leave");
  assert.ok(!rds.includes(users.owner.id), "the owner does not when HR is there");
  const ala = await hrRecipients(store, "ALA");
  assert.ok(ala.includes(users.hr.id) && !ala.includes(users.hrRds.id), "HR held to Road Stars hears nothing of Al Amoudi");
  assert.ok(!(await hrRecipients(store, "RDS", users.hr.id)).includes(users.hr.id), "the person asking is left out");
  await store.run("UPDATE users SET active = 0 WHERE id IN (?, ?)", [users.hr.id, users.hrRds.id]);
  try {
    const fallback = await hrRecipients(store, "RDS");
    assert.deepEqual(fallback, [users.owner.id], "with no HR, the owner hears so nothing is lost");
  } finally {
    await store.run("UPDATE users SET active = 1 WHERE id IN (?, ?)", [users.hr.id, users.hrRds.id]);
  }
});

/* -------------------------------------------------------------- leavers */

test("a leaver's sign-in is switched off with their sessions, and their open requests cancelled, in one step", async () => {
  await store.run("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES ('t-bilal', ?, ?, ?)", [staff.bilal.id, Date.now(), Date.now() + 86_400_000]);
  const open = await store.one<{ n: number }>(/* waiting requests, and approved leave that starts after the last day: both are cancelled */
    "SELECT COUNT(*) AS n FROM leave_requests WHERE employee_code = ? AND (status = 'requested' OR (status = 'approved' AND from_date > ?))", [codes.bilal, ctx.todayIso()]);
  ok(await call(staff.bilal, "POST", "people/me/leave", { kind: "annual", from: ctx.u.addDays(ctx.todayIso(), 60), to: ctx.u.addDays(ctx.todayIso(), 61) }), "pending leave");
  assert.equal((await call(users.hr, "POST", "hr/person/leaver", { code: codes.bilal, endedOn: ctx.u.addDays(ctx.todayIso(), 3) })).status, 400, "not in the future");
  const r = await call(users.hr, "POST", "hr/person/leaver", { code: codes.bilal, endedOn: ctx.todayIso(), reason: "Resigned" });
  ok(r, "leaver");
  assert.deepEqual(r.body.signIns, ["bilal"], "named by username");
  assert.equal(Number(r.body.leave), Number(open?.n ?? 0) + 1);
  assert.equal(Number((await store.one<{ a: number }>("SELECT active AS a FROM users WHERE id = ?", [staff.bilal.id]))?.a), 0);
  assert.equal(await store.one("SELECT 1 FROM sessions WHERE user_id = ?", [staff.bilal.id]), undefined);
  const me = await call(staff.bilal, "GET", "people/me");
  assert.equal(me.status, 403, "the leaver's own page is closed even if a session survived");
  assert.equal((await call(users.hr, "POST", "hr/person/leaver", { code: codes.bilal })).status, 409);
  assert.equal((await call(users.hr, "POST", "people/login", { employeeCode: codes.bilal, username: "bilal2" })).status, 409);
  assert.equal((await call(users.hr, "POST", "hr/leave/request", { employeeCode: codes.bilal, kind: "annual", from: ctx.u.addDays(ctx.todayIso(), 70), to: ctx.u.addDays(ctx.todayIso(), 71) })).status, 409);
  const people = (await call(users.hr, "GET", "people/clock")).body as { people: Array<{ code: string }> };
  assert.ok(!people.people.some((p) => p.code === codes.bilal), "a leaver is off today's list");
});

test("HR cannot switch off an owner's sign-in by recording the owner's employee record as a leaver", async () => {
  const e = await call(users.hr, "POST", "hr/person/create", { name: "Owner On Payroll", companyCode: "RDS", locationCode: "RDS-01", role: "manager", leaveDaysYear: 30 });
  ok(e, "create");
  const code = String(e.body.code);
  await store.run("UPDATE users SET employee_code = ? WHERE id = ?", [code, users.owner.id]);
  try {
    const r = await call(users.hr, "POST", "hr/person/leaver", { code, endedOn: ctx.todayIso() });
    assert.equal(r.status, 403, "the owner holds access HR lacks");
    assert.equal(Number((await store.one<{ a: number }>("SELECT active AS a FROM users WHERE id = ?", [users.owner.id]))?.a), 1);
    assert.equal((await store.one<{ s: string }>("SELECT status AS s FROM employees WHERE code = ?", [code]))?.s === "left", false, "nothing was recorded");
  } finally {
    await store.run("UPDATE users SET employee_code = NULL WHERE id = ?", [users.owner.id]);
  }
});

/* ------------------------------------------------------------ KPIs, scheme */

test("a KPI target is a number, for somebody who exists", async () => {
  assert.equal((await call(users.owner, "POST", "kpi/assign", { userId: users.hr.id, key: "kpi_x_unknown" })).status, 400);
  const def = (await import("../lib/sx/constants.ts")).KPI_DEFS.find((d) => d.better !== "neither")!;
  assert.equal((await call(users.owner, "POST", "kpi/assign", { userId: users.hr.id, key: def.key, target: "x" })).status, 400);
  assert.equal((await call(users.owner, "POST", "kpi/assign", { userId: 999_999, key: def.key, target: 5 })).status, 404);
  ok(await call(users.owner, "POST", "kpi/assign", { userId: users.hr.id, key: def.key, target: "12.5" }), "assign");
});

test("KPIs can only be set for people inside your own access", async () => {
  await addUser("staffRds", "employee", "RDS");
  await addUser("staffAla", "employee", "ALA");
  await addUser("opsRds", "ops", "RDS");
  const def = (await import("../lib/sx/constants.ts")).KPI_DEFS.find((d) => d.better !== "neither")!;
  const assign = (as: SessionUser, who: SessionUser) => call(as, "POST", "kpi/assign", { userId: who.id, key: def.key, target: 5 });
  ok(await assign(users.hrRds, users.staffRds), "HR held to Road Stars sets a Road Stars person's KPI");
  assert.equal((await assign(users.hrRds, users.staffAla)).status, 403, "not an Al Amoudi person's");
  assert.equal((await assign(users.hrRds, users.owner)).status, 403, "nor the owner's, who sees everything");
  assert.equal((await call(users.hrRds, "DELETE", "kpi/assign", undefined, { query: { userId: String(users.staffAla.id), key: def.key } })).status, 403);
  ok(await assign(users.owner, users.staffAla), "the owner sees everyone");
  const seen = (await call(users.opsRds, "GET", "kpi/overview")).body.rows as Array<{ userId: number }>;
  assert.ok(seen.some((r) => r.userId === users.staffRds.id), "the overview shows their own people");
  assert.ok(!seen.some((r) => r.userId === users.staffAla.id), "and nobody else's");
});

test("a reward tracker loaded by HR held to one company replaces that company's rows only", async () => {
  const month = (name: string, company: string | null) => ({ employee: name, month: "2026-01", store: null, targetPct: 1, gate: null, marginPct: null, costOfSales: null, purchases: null, status: "OK", note: null });
  const sheet = (names: Array<[string, string | null]>) => ({
    sheet: { months: names.map(([n, c]) => month(n, c)), periods: [], statusFormula: null, answerFormula: null },
    who: new Map(names.map(([n, c]) => [n, { employeeCode: null, companyCode: c, companyName: c }])),
    defects: [], stated: { target: null, achieved: null }, statedMonth: null, names: names.map(([n]) => n), breakAt: null, note: "test",
  });
  await writeKpi(store, sheet([["Rashid", "RDS"], ["Amal", "ALA"], ["Nobody", null]]) as never, { filename: "all.xlsx", by: "hr" });
  await writeKpi(store, sheet([["Rashid", "RDS"], ["Nobody", null]]) as never, { filename: "rds.xlsx", by: "hrRds", companies: ["RDS"] });
  const left = await store.query<{ employee_name: string }>("SELECT employee_name FROM kpi_tracker_months ORDER BY employee_name");
  assert.deepEqual(left.map((r) => r.employee_name), ["Amal", "Nobody", "Rashid"], "Al Amoudi's row and the unplaced one stay");
});

test("nobody decides their own leave or marks their own day; opening balances can be set; no start date means a calendar leave year", async () => {
  const { runJob } = await import("./jobs.ts");
  const today = ctx.todayIso();
  /* the HR manager is an employee too */
  await store.run("INSERT INTO employees (code, name, company_code, role, status, leave_days_year, leave_days_taken) VALUES ('SELF-1', 'Hana HR', 'RDS', 'admin', 'active', 30, 0)");
  await store.run("UPDATE users SET employee_code = 'SELF-1' WHERE id = ?", [users.hr.id]);
  const from = ctx.u.addDays(today, 30), to = ctx.u.addDays(today, 31);
  await store.run(
    "INSERT INTO leave_requests (ref, employee_code, kind, from_date, to_date, days, status, requested_on) VALUES ('LV-SELF', 'SELF-1', 'annual', ?, ?, 2, 'requested', ?)", [from, to, today]);

  const own = await call(users.hr, "POST", "hr/leave/decide", { ref: "LV-SELF", decision: "approved" });
  assert.equal(own.status, 403, JSON.stringify(own.body));
  assert.match(err(own), /cannot decide leave for yourself/);
  assert.equal((await call(users.hr, "POST", "hr/attendance/mark", { employeeCode: "SELF-1", status: "present" })).status, 403);
  assert.equal((await call(users.hr, "POST", "hr/person/save", { code: "SELF-1", leaveDaysYear: 45 })).status, 403);
  ok(await call(users.hr, "POST", "hr/person/save", { code: "SELF-1", leaveDaysYear: 30, jobTitle: "HR manager" }), "their own other details");
  ok(await call(users.owner, "POST", "hr/leave/decide", { ref: "LV-SELF", decision: "approved" }), "the owner decides it");

  /* opening balances for somebody else */
  ok(await call(users.hr, "POST", "hr/person/save", { code: codes.bilal, leaveDaysTaken: 12, leaveDaysCarried: 3.5 }), "opening balance");
  const b = await store.one<{ t: number; c: number }>("SELECT leave_days_taken AS t, leave_days_carried AS c FROM employees WHERE code = ?", [codes.bilal]);
  assert.deepEqual([Number(b!.t), Number(b!.c)], [12, 3.5]);

  /* no start date: last year's "taken" does not run on for ever */
  await store.run(
    "INSERT INTO employees (code, name, company_code, role, status, leave_days_year, leave_days_taken, leave_year_from) VALUES ('NS-1', 'No Start', 'RDS', 'salesman', 'active', 30, 22, ?)",
    [`${Number(today.slice(0, 4)) - 1}-01-01`]);
  await runJob(ctx, "people.leaveyear", "console");
  const ns = await store.one<{ t: number; c: number; f: string }>("SELECT leave_days_taken AS t, leave_days_carried AS c, leave_year_from AS f FROM employees WHERE code = 'NS-1'");
  assert.deepEqual([Number(ns!.t), Number(ns!.c), ns!.f], [0, 8, `${today.slice(0, 4)}-01-01`]);
  await store.run("UPDATE users SET employee_code = NULL WHERE id = ?", [users.hr.id]);
});

test("the employee file: papers with expiry, a scan, reminders; holidays; the monthly report; a transfer; a manager's word", async () => {
  const { runJob } = await import("./jobs.ts");
  const today = ctx.todayIso();
  const code = "DOC-1";
  await store.run("INSERT INTO employees (code, name, company_code, location_code, role, status, started_on, leave_days_year, leave_days_taken) VALUES (?, 'Omar Docs', 'RDS', 'RDS-01', 'storeman', 'active', '2020-01-01', 30, 0)", [code]);

  /* papers */
  const soon = ctx.u.addDays(today, 20);
  ok(await call(users.hrRds, "POST", "hr/document", { employeeCode: code, kind: "emirates_id", number: "784-1990-1234567-1", expiresOn: soon }), "emirates id");
  ok(await call(users.hrRds, "POST", "hr/document", { employeeCode: code, kind: "passport", expiresOn: ctx.u.addDays(today, 400) }), "passport");
  assert.equal((await call(users.hrRds, "POST", "hr/document", { employeeCode: code, kind: "selfie" })).status, 400);
  assert.equal((await call(users.hrRds, "POST", "hr/document", { employeeCode: code, kind: "visa", issuedOn: today, expiresOn: ctx.u.addDays(today, -1) })).status, 400, "cannot run out before it was issued");
  const file = (await call(users.hrRds, "GET", "hr/documents", undefined, { query: { code } })).body as { rows: Array<{ id: number; kind: string; state: string; daysLeft: number }>; missing: string[] };
  const eid = file.rows.find((r) => r.kind === "emirates_id")!;
  assert.deepEqual([eid.state, eid.daysLeft], ["soon", 20]);
  assert.ok(file.missing.includes("Residence visa") && !file.missing.includes("Passport"));

  /* a scan: a PDF or a picture, downloaded, never shown */
  const up = (name: string) => handle({ method: "POST", path: "hr/document/file", query: { employeeCode: code, id: String(eid.id) }, user: users.hrRds, headers: {},
    body: { filename: name, bytes: 4, data: new Uint8Array([37, 80, 68, 70]) } });
  assert.equal((await up("virus.exe")).status, 400);
  assert.equal((await up("eid.pdf")).status, 200);
  const got = await handle({ method: "GET", path: "hr/document/file", query: { id: String(eid.id) }, body: undefined, user: users.hrRds, headers: {} });
  assert.match((got.body as { headers: Record<string, string> }).headers["content-disposition"], /^attachment; filename="eid.pdf"/);

  /* another company's HR sees none of it */
  await addUser("hrAla", "hr", "ALA");
  assert.equal((await call(users.hrAla, "GET", "hr/documents", undefined, { query: { code } })).status, 404);
  assert.equal((await handle({ method: "GET", path: "hr/document/file", query: { id: String(eid.id) }, body: undefined, user: users.hrAla, headers: {} })).status, 404);

  const exp = (await call(users.hrRds, "GET", "hr/documents/expiring")).body as { rows: Array<{ employeeCode: string; kind: string }>; soon: number };
  assert.ok(exp.rows.some((r) => r.employeeCode === code && r.kind === "emirates_id") && !exp.rows.some((r) => r.employeeCode === code && r.kind === "passport"));
  await runJob(ctx, "people.documents", "console");
  const note = await store.one<{ title: string }>("SELECT title FROM notifications WHERE title LIKE 'Omar Docs:%' ORDER BY id DESC LIMIT 1");
  assert.equal(note?.title, "Omar Docs: emirates id is running out");
  const before = Number((await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE 'Omar Docs:%'"))!.n);
  await runJob(ctx, "people.documents", "console");
  assert.equal(Number((await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE 'Omar Docs:%'"))!.n), before, "said once");

  /* the monthly report: a fixed month, so the weekdays are known. June 2026: 30 days, 4 Sundays. */
  await setting("people.weeklyOff", "sun"); store.invalidateSettings();
  ok(await call(users.hrRds, "POST", "hr/holidays", { date: "2026-06-16", name: "Islamic New Year" }), "holiday");
  for (const [date, status, hours, late] of [["2026-06-01", "present", 8, 0], ["2026-06-02", "present", 10.5, 25], ["2026-06-03", "absent", null, null], ["2026-06-04", "sick", null, null]] as const) {
    await store.run("INSERT INTO attendance (employee_code, date, status, hours, late_minutes) VALUES (?, ?, ?, ?, ?)", [code, date, status, hours, late]);
  }
  await store.run("INSERT INTO leave_requests (ref, employee_code, kind, from_date, to_date, days, status, requested_on) VALUES ('LV-M1', ?, 'unpaid', '2026-06-08', '2026-06-09', 2, 'approved', '2026-06-01')", [code]);
  const m = (await call(users.hrRds, "GET", "hr/monthly", undefined, { query: { month: "2026-06" } })).body as { rows: Array<Record<string, unknown>> };
  const row = m.rows.find((r) => r.code === code)!;
  assert.deepEqual(
    [row.workingDays, row.present, row.absent, row.sick, row.sickFullPay, row.unpaidLeave, row.lateDays, row.lateMinutes, row.hours, row.overtimeHours],
    [25, 2, 1, 1, 1, 2, 1, 25, 18.5, 2.5], JSON.stringify(row));
  const csv = await handle({ method: "GET", path: "hr/monthly", query: { month: "2026-06", format: "csv" }, body: undefined, user: users.hrRds, headers: {} });
  assert.match(String((csv.body as { raw: string }).raw), /DOC-1,Omar Docs,RDS/);

  /* a no-show, once the switch is on: only people who use check-in, never on their day off */
  await setting("people.autoAbsent", "1"); store.invalidateSettings();
  const yesterday = ctx.u.addDays(today, -1);
  await store.run("INSERT INTO clock_events (employee_code, date, kind, at, method) VALUES (?, ?, 'in', ?, 'network')", [code, ctx.u.addDays(today, -9), Date.now() - 9 * 86_400_000]).catch(async () => {
    await store.run("INSERT INTO clock_events (employee_code, date, kind, at) VALUES (?, ?, 'in', ?)", [code, ctx.u.addDays(today, -9), Date.now() - 9 * 86_400_000]);
  });
  const { weekdayOf } = await import("./people.ts");
  await store.run("UPDATE employees SET weekly_off = NULL WHERE code = ?", [code]);
  await setting("people.weeklyOff", weekdayOf(yesterday) === "sun" ? "fri" : "sun"); store.invalidateSettings();
  await runJob(ctx, "people.absent", "console");
  assert.equal((await store.one<{ status: string }>("SELECT status FROM attendance WHERE employee_code = ? AND date = ?", [code, yesterday]))?.status, "absent");

  /* a transfer keeps the record */
  assert.equal((await call(users.hrRds, "POST", "hr/person/transfer", { code, companyCode: "ALA" })).status, 400, "HR held to one company cannot move somebody out of it");
  ok(await call(users.hr, "POST", "hr/person/transfer", { code, companyCode: "ALA", locationCode: "ALA-01" }), "transfer");
  const moved = await store.one<{ company_code: string; location_code: string; leave_days_year: number }>("SELECT company_code, location_code, leave_days_year FROM employees WHERE code = ?", [code]);
  assert.deepEqual({ ...moved }, { company_code: "ALA", location_code: "ALA-01", leave_days_year: 30 });
  assert.equal(Number((await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM employee_documents WHERE employee_code = ?", [code]))!.n), 2, "their papers came with them");
});

test("a manager sees their team and gives their word on its leave; HR still decides", async () => {
  const today = ctx.todayIso();
  await store.run("INSERT INTO employees (code, name, company_code, role, status, leave_days_year, leave_days_taken) VALUES ('MG-1', 'Mona Manager', 'RDS', 'manager', 'active', 30, 0), ('MG-2', 'Tariq Team', 'RDS', 'storeman', 'active', 30, 0)");
  await store.run("UPDATE employees SET manager_code = 'MG-1' WHERE code = 'MG-2'");
  await addUser("mona", "employee", "RDS"); await addUser("tariq", "employee", "RDS");
  await store.run("UPDATE users SET employee_code = 'MG-1' WHERE id = ?", [users.mona.id]);
  await store.run("UPDATE users SET employee_code = 'MG-2' WHERE id = ?", [users.tariq.id]);
  const from = ctx.u.addDays(today, 40), to = ctx.u.addDays(today, 41);
  const asked = await call(users.tariq, "POST", "people/me/leave", { kind: "annual", from, to });
  ok(asked, "leave asked");
  const ref = String(asked.body.ref);
  assert.ok(await store.one("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'Tariq Team asked%'", [users.mona.id]), "the manager is told");

  const team = (await call(users.mona, "GET", "people/team")).body as { isManager: boolean; team: unknown[]; leave: Array<{ ref: string }> };
  assert.deepEqual([team.isManager, team.team.length, team.leave.map((l) => l.ref)], [true, 1, [ref]]);
  assert.equal(((await call(users.tariq, "GET", "people/team")).body as { isManager: boolean }).isManager, false);
  assert.equal((await call(users.tariq, "POST", "people/team/leave", { ref, decision: "supported" })).status, 404, "not on somebody who does not report to you");
  assert.equal((await call(users.mona, "POST", "people/team/leave", { ref, decision: "not_supported" })).status, 400, "a refusal needs a reason");
  ok(await call(users.mona, "POST", "people/team/leave", { ref, decision: "supported" }), "supported");
  const row = ((await call(users.hrRds, "GET", "hr/leave", undefined, { query: { status: "requested" } })).body as { rows: Array<{ ref: string; managerDecision: string; managerBy: string }> }).rows.find((r) => r.ref === ref)!;
  assert.deepEqual([row.managerDecision, row.managerBy], ["supported", "Mona Manager"]);
  assert.equal((await store.one<{ status: string }>("SELECT status FROM leave_requests WHERE ref = ?", [ref]))?.status, "requested", "HR still decides");
});

test("HR's rules are the company's own: kinds of leave, what spends the balance, papers, reminders, sick tiers and job roles come from Settings", async () => {
  const today = ctx.todayIso();
  const save = (values: Record<string, string>) => call(users.owner, "PUT", "settings", { values });
  ok(await save({
    "people.leaveKinds": "annual, sick, Compassionate, marriage", "people.leaveFromBalance": "annual,marriage", "people.leaveBackdated": "sick,compassionate",
    "people.documentKinds": "passport,emirates_id,trade_licence", "people.requiredDocuments": "passport,trade_licence",
    "people.expiryReminderDays": "45,10", "people.sickFullPayDays": "1", "people.sickHalfPayDays": "1", "people.jobRoles": "salesman,cashier", "people.annualLeaveDays": "22",
  }), "settings");
  await store.run("INSERT INTO employees (code, name, company_code, location_code, role, status, started_on, leave_days_year, leave_days_taken) VALUES ('CU-1', 'Cara Custom', 'RDS', 'RDS-01', 'salesman', 'active', '2020-01-01', 30, 0)");
  await addUser("cara", "employee", "RDS");
  await store.run("UPDATE users SET employee_code = 'CU-1' WHERE id = ?", [users.cara.id]);

  /* what the forms are offered */
  const places = (await call(users.hrRds, "GET", "hr/places")).body as { roles: string[]; leaveKinds: Array<{ key: string; label: string }>; annualLeaveDays: number };
  assert.deepEqual([places.roles, places.annualLeaveDays], [["salesman", "cashier"], 22]);
  assert.deepEqual(places.leaveKinds.map((k) => k.label), ["Annual leave", "Sick leave", "Compassionate leave", "Marriage leave"]);
  const me = (await call(users.cara, "GET", "people/me")).body as { leaveKinds: Array<{ key: string; backdated: boolean; fromBalance: boolean }> };
  assert.deepEqual(me.leaveKinds.find((k) => k.key === "compassionate"), { key: "compassionate", label: "Compassionate leave", backdated: true, fromBalance: false });

  /* a kind taken off the list is refused; the company's own is booked, and spends the balance because Settings says so */
  assert.equal((await call(users.cara, "POST", "people/me/leave", { kind: "study", from: ctx.u.addDays(today, 50), to: ctx.u.addDays(today, 50), reason: "exam" })).status, 400);
  ok(await call(users.cara, "POST", "people/me/leave", { kind: "compassionate", from: ctx.u.addDays(today, -2), to: ctx.u.addDays(today, -2), reason: "family" }), "backdated, as Settings allows");
  const asked = await call(users.cara, "POST", "people/me/leave", { kind: "marriage", from: ctx.u.addDays(today, 50), to: ctx.u.addDays(today, 52), reason: "wedding" });
  ok(asked, "marriage leave");
  ok(await call(users.hrRds, "POST", "hr/leave/decide", { ref: asked.body.ref, decision: "approved" }), "approved");
  assert.equal(Number((await store.one<{ t: number }>("SELECT leave_days_taken AS t FROM employees WHERE code = 'CU-1'"))!.t), 3, "it came off the allowance");

  /* papers */
  ok(await call(users.hrRds, "POST", "hr/document", { employeeCode: "CU-1", kind: "trade_licence", expiresOn: ctx.u.addDays(today, 40) }), "the company's own paper");
  assert.equal((await call(users.hrRds, "POST", "hr/document", { employeeCode: "CU-1", kind: "visa" })).status, 400, "no longer a kind");
  const file = (await call(users.hrRds, "GET", "hr/documents", undefined, { query: { code: "CU-1" } })).body as { missing: string[]; rows: Array<{ label: string }> };
  assert.deepEqual([file.missing, file.rows.map((r) => r.label)], [["Passport"], ["Trade licence"]]);
  const { runJob } = await import("./jobs.ts");
  await runJob(ctx, "people.documents", "console");
  assert.ok(await store.one("SELECT 1 FROM notifications WHERE title = 'Cara Custom: trade licence is running out'"), "told at 45 days, the company's own reminder");

  /* the role list, and the sick tiers in the monthly report */
  assert.equal((await call(users.hrRds, "POST", "hr/person/save", { code: "CU-1", role: "driver" })).status, 400);
  ok(await call(users.hrRds, "POST", "hr/person/save", { code: "CU-1", role: "cashier" }), "cashier");
  for (const d of ["2026-03-02", "2026-03-03", "2026-03-04"]) await store.run("INSERT INTO attendance (employee_code, date, status) VALUES ('CU-1', ?, 'sick')", [d]);
  const row = ((await call(users.hrRds, "GET", "hr/monthly", undefined, { query: { month: "2026-03" } })).body as { rows: Array<Record<string, unknown>> }).rows.find((r) => r.code === "CU-1")!;
  assert.deepEqual([row.sickFullPay, row.sickHalfPay, row.sickUnpaid], [1, 1, 1]);

  /* back to the defaults, and the standard kinds are offered again */
  for (const k of ["leaveKinds", "leaveFromBalance", "leaveBackdated", "documentKinds", "requiredDocuments", "expiryReminderDays", "sickFullPayDays", "sickHalfPayDays", "jobRoles", "annualLeaveDays"]) {
    ok(await call(users.owner, "POST", "settings/reset", { key: `people.${k}` }), `reset ${k}`);
  }
  const back = (await call(users.hrRds, "GET", "hr/places")).body as { leaveKinds: Array<{ key: string }> };
  assert.ok(back.leaveKinds.some((k) => k.key === "study") && !back.leaveKinds.some((k) => k.key === "marriage"));
});

/* ------------------------------------------- warnings and checklists */

test("warnings: HR gives and withdraws, the person acknowledges their own, nobody warns themselves", async () => {
  await addUser("wanda", "employee", "RDS");
  await addUser("hrSelf", "hr", "RDS");
  ok(await call(users.hr, "POST", "hr/person/create", { code: "WRN-1", name: "Wanda Warned", companyCode: "RDS", locationCode: "RDS-01" }), "person");
  ok(await call(users.hr, "POST", "hr/person/create", { code: "WRN-2", name: "Hana Officer", companyCode: "RDS" }), "officer");
  await store.run("UPDATE users SET employee_code = 'WRN-1' WHERE id = ?", [users.wanda.id]);
  await store.run("UPDATE users SET employee_code = 'WRN-2' WHERE id = ?", [users.hrSelf.id]);
  const body = { employeeCode: "WRN-1", kind: "written", reason: "Late three times", expected: "On time" };

  assert.equal((await call(users.wanda, "POST", "hr/warning", body)).status, 403, "hr.manage only");
  assert.equal((await call(users.hrSelf, "POST", "hr/warning", { ...body, employeeCode: "WRN-2" })).status, 403, "not to yourself");
  assert.equal((await call(users.hrRds, "POST", "hr/warning", { ...body, employeeCode: codes.chris })).status, 404, "another company");
  assert.equal((await call(users.hr, "POST", "hr/warning", { ...body, kind: "stern" })).status, 400);
  ok(await call(users.hr, "POST", "hr/warning", body), "warn");
  assert.ok(await store.one("SELECT 1 FROM notifications WHERE user_id = ? AND title = 'Written warning on your record'", [users.wanda.id]));

  const mine = async () => ((await call(users.wanda, "GET", "people/me")).body as { warnings: Array<{ id: number; ackAt: number | null; withdrawnAt: number | null }> }).warnings;
  const id = (await mine())[0].id;
  assert.equal((await call(users.hrSelf, "POST", "people/me/warning/ack", { id })).status, 404, "not somebody else's");
  assert.equal((await call(users.hrRds, "POST", "hr/warning/withdraw", { id, employeeCode: "WRN-2" })).status, 404, "the id must be that person's");
  ok(await call(users.wanda, "POST", "people/me/warning/ack", { id }), "ack");
  assert.ok((await mine())[0].ackAt);
  ok(await call(users.hr, "POST", "hr/warning/withdraw", { id, employeeCode: "WRN-1" }), "withdraw");
  const seen = (await call(users.hr, "GET", "hr/warnings", undefined, { query: { code: "WRN-1" } })).body as { rows: Array<{ withdrawnAt: number | null }> };
  assert.equal(seen.rows.length, 1, "never deleted");
  assert.ok(seen.rows[0].withdrawnAt);
});

test("checklists come from Settings, record who and when, and the leaving one can start during notice", async () => {
  type Lists = { lists: Array<{ list: string; open: boolean; items: Array<{ item: string; done: boolean; doneBy: string | null; doneAt: number | null }> }> };
  const read = async () => (await call(users.hr, "GET", "hr/checklist", undefined, { query: { code: "WRN-1" } })).body as unknown as Lists;
  await setting("people.joiningChecklist", "Contract signed,Keys given");
  assert.deepEqual((await read()).lists.filter((l) => l.open).map((l) => [l.list, l.items.map((i) => i.item)]), [["joining", ["Contract signed", "Keys given"]]]);
  const tick = { employeeCode: "WRN-1", list: "joining", item: "Keys given", done: true };
  ok(await call(users.hr, "POST", "hr/checklist", tick), "tick");
  const got = (await read()).lists[0].items[1];
  assert.deepEqual([got.done, got.doneBy], [true, "hr"]);
  assert.ok(got.doneAt);
  assert.equal((await call(users.hr, "POST", "hr/checklist", { ...tick, item: "Made up" })).status, 400);
  assert.equal((await call(users.hrSelf, "POST", "hr/checklist", { ...tick, employeeCode: "WRN-2" })).status, 403, "not your own");
  assert.equal((await call(users.hrRds, "POST", "hr/checklist", { ...tick, employeeCode: codes.chris })).status, 404);
  ok(await call(users.hr, "POST", "hr/checklist", { ...tick, done: false }), "untick");
  assert.equal((await read()).lists[0].items[1].done, false);

  /* notice is given: still at work, with no end date yet */
  const first = (await read()).lists[1].items[0].item;
  ok(await call(users.hr, "POST", "hr/checklist", { ...tick, list: "leaving", item: first }), "leaving");
  assert.deepEqual((await read()).lists.map((l) => [l.list, l.open]), [["joining", true], ["leaving", true]]);
  await store.run("DELETE FROM settings WHERE key = 'people.joiningChecklist'");
});
