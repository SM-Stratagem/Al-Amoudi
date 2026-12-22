/**
 * Signing in by username (stream H): by username, phone number or email; a
 * temporary password that has to be changed first; a sign-in with no email
 * address at all; duplicates refused; and the demo shortcuts on the sign-in
 * page, which are there only while the server and the setting both allow.
 *
 * Runs on its own copy of the test fixture (server/test-db.ts).
 */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { TEST_PASSWORD } from "./test-db.ts";

/* The sign-in throttle keys on x-real-ip, which only a known host's edge is
   trusted to set (server/people.ts clientAddress); these tests play Railway. */
process.env.RAILWAY_ENVIRONMENT_NAME ??= "test";

const { handle } = await import("./gateway.ts");
const { getCtx } = await import("./ctx.ts");
const { userToSession, sessionFromToken, ANONYMOUS, SESSION_COLUMNS } = await import("./session.ts");
type SessionUser = import("./types.ts").SessionUser;

const ctx = await getCtx();
const { store } = ctx;

async function as(username: string): Promise<SessionUser> {
  const row = await store.one<{ id: number; email: string | null; name: string; role: string; active: number; two_factor_enabled: number }>(
    `SELECT ${SESSION_COLUMNS} FROM users WHERE username = ?`, [username]);
  assert.ok(row, `the fixture should hold the sign-in ${username}`);
  return userToSession(ctx, row);
}

type Res = { status: number; body: Record<string, unknown> };
let ipCounter = 10;
/** Each sign-in attempt from its own address, so the network throttle never decides a test. */
const freshIp = () => ({ "x-real-ip": `198.51.100.${ipCounter++}` });
const call = async (user: SessionUser, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  (await handle({ method, path, query: {}, body, user, headers })) as unknown as Res;
const signIn = (body: Record<string, unknown>) => call(ANONYMOUS, "POST", "auth/sign-in", body, freshIp());

const REFUSAL = "That username and password do not match an account.";

test("the fixture's sign-ins all have a username, the demo ones the part of their address before the @", async () => {
  const missing = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE username IS NULL");
  assert.equal(Number(missing?.n), 0);
  for (const [email, username] of [["owner@essaygroup.ae", "owner"], ["s.owner1@essaygroup.ae", "s.owner1"],
    ["accounts1@essaygroup.ae", "accounts1"], ["ops1@essaygroup.ae", "ops1"], ["hr@essaygroup.ae", "hr"],
    ["staff1@essaygroup.ae", "staff1"], ["staff2@essaygroup.ae", "staff2"]]) {
    const row = await store.one<{ username: string }>("SELECT username FROM users WHERE email = ?", [email]);
    assert.equal(row?.username, username, email);
  }
});

test("sign in by username in any case, by email, or the old way with { email }", async () => {
  for (const login of ["owner", "OWNER", " Owner ", "owner@essaygroup.ae", "Owner@EssayGroup.ae"]) {
    const r = await signIn({ login, password: TEST_PASSWORD });
    assert.equal(r.status, 200, `${login}: ${JSON.stringify(r.body)}`);
    assert.equal(typeof r.body.token, "string");
    assert.equal(r.body.mustChangePassword, false);
    assert.equal((r.body.user as { username: string }).username, "owner");
  }
  const old = await signIn({ email: "owner@essaygroup.ae", password: TEST_PASSWORD });
  assert.equal(old.status, 200, "the older body still works");

  const ok = await store.one<{ target: string }>(
    "SELECT target FROM audit WHERE action = 'auth.signin' AND outcome = 'ok' ORDER BY id DESC LIMIT 1");
  assert.equal(ok?.target, "owner", "the log names the username, however they typed it");
});

test("sign in by phone number, written any way", async () => {
  const dev = await as("developer");
  const ops = await as("ops1");
  const set = await call(dev, "PUT", "rbac/people", { id: ops.id, phone: "050 222 3344" });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal((await store.one<{ phone: string }>("SELECT phone FROM users WHERE id = ?", [ops.id]))?.phone, "+971502223344");
  for (const login of ["0502223344", "+971 50 222 3344", "00971502223344"]) {
    const r = await signIn({ login, password: TEST_PASSWORD });
    assert.equal(r.status, 200, `${login}: ${JSON.stringify(r.body)}`);
  }
});

test("a password hashed at the old scrypt cost still signs in, and is rehashed at the new one", async () => {
  const { hashPassword, verifyPassword } = await import("./session.ts");
  const made = hashPassword("a-good-long-password");
  assert.ok(made.salt.startsWith("v2$"), "new hashes carry the cost they were made at");
  assert.ok(verifyPassword("a-good-long-password", made.hash, made.salt));
  assert.ok(!verifyPassword("not-it", made.hash, made.salt));

  const salt = async () => (await store.one<{ s: string }>("SELECT password_salt AS s FROM users WHERE username = 's.owner1'"))!.s;
  assert.ok(!(await salt()).startsWith("v2$"), "the fixture was hashed the old way");
  assert.equal((await signIn({ login: "s.owner1", password: TEST_PASSWORD })).status, 200);
  assert.ok((await salt()).startsWith("v2$"), "a good sign-in upgrades the hash");
  assert.equal((await signIn({ login: "s.owner1", password: TEST_PASSWORD })).status, 200, "and the new hash signs in");
});

test("a wrong password, or nobody by that name, gets the same plain refusal", async () => {
  const wrong = await signIn({ login: "accounts1", password: "not-the-password" });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, REFUSAL);
  const nobody = await signIn({ login: "nobody.here", password: "not-the-password" });
  assert.equal(nobody.status, 401);
  assert.equal(nobody.body.error, REFUSAL);
  const empty = await signIn({ login: "", password: "x" });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error, "Enter your username and password.");
  await store.run("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE username = 'accounts1'");
});

test("a duplicate username, phone number or email address is a 409 that says which", async () => {
  const dev = await as("developer");
  const base = { name: "Dup Test", role: "employee", scope: { companies: ["RDS"] } };
  const name = await call(dev, "POST", "rbac/people", { ...base, username: "Owner" });
  assert.equal(name.status, 409);
  assert.match(String(name.body.error), /username owner/);
  const phone = await call(dev, "POST", "rbac/people", { ...base, username: "dup.phone", phone: "+971502223344" });
  assert.equal(phone.status, 409);
  assert.match(String(phone.body.error), /phone number/);
  const email = await call(dev, "POST", "rbac/people", { ...base, username: "dup.email", email: "OWNER@essaygroup.ae" });
  assert.equal(email.status, 409);
  assert.match(String(email.body.error), /email address/);
  const bad = await call(dev, "POST", "rbac/people", { ...base, username: "x" });
  assert.equal(bad.status, 400, "a username that breaks the rules");
  const noName = await call(dev, "POST", "rbac/people", { ...base, name: "No username" });
  assert.equal(noName.status, 400);
  assert.equal(noName.body.error, "Enter a username.");

  /* Editing somebody into another person's username is refused too. */
  const ops = await as("ops1");
  const edit = await call(dev, "PUT", "rbac/people", { id: ops.id, username: "owner" });
  assert.equal(edit.status, 409);
  assert.equal((await store.one<{ username: string }>("SELECT username FROM users WHERE id = ?", [ops.id]))?.username, "ops1");
});

test("a temporary password: they can sign in, can do nothing but change it, and the flag clears", async () => {
  const dev = await as("developer");
  const made = await call(dev, "POST", "rbac/people", {
    name: "Temp Person", username: "temp.person", phone: "0503334455", role: "employee",
    scope: { companies: ["RDS"] }, password: "temporary-pass-1",
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.setupPath, null, "no link when a password was typed");
  assert.equal(made.body.invited, false);

  const tooShort = await call(dev, "POST", "rbac/people", { name: "x", username: "temp.short", role: "employee", scope: { companies: ["RDS"] }, password: "short" });
  assert.equal(tooShort.status, 400);

  const r = await signIn({ login: "temp.person", password: "temporary-pass-1" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.mustChangePassword, true);
  const me = await sessionFromToken(ctx, String(r.body.token));
  assert.ok(me);
  assert.equal(me.mustChangePassword, true);
  assert.equal(me.phone, "+971503334455");

  const held = await call(me, "GET", "people/me");
  assert.equal(held.status, 403);
  assert.equal(held.body.code, "change-password");
  const who = await call(me, "GET", "me");
  assert.equal(who.status, 200, "they can still read who they are");
  assert.equal(who.body.mustChangePassword, true);

  const headers = { "x-pf-session": String(r.body.token) };
  const same = await call(me, "POST", "account/password", { current: "temporary-pass-1", next: "temporary-pass-1" }, headers);
  assert.equal(same.status, 400, "the temporary one cannot be kept");
  const wrong = await call(me, "POST", "account/password", { current: "not-it", next: "my-own-password-1" }, headers);
  assert.equal(wrong.status, 401);
  const changed = await call(me, "POST", "account/password", { current: "temporary-pass-1", next: "my-own-password-1" }, headers);
  assert.equal(changed.status, 200, JSON.stringify(changed.body));

  const after = await sessionFromToken(ctx, String(r.body.token));
  assert.ok(after, "the session they changed it from carries on");
  assert.equal(after.mustChangePassword, false);
  assert.equal((await call(after, "GET", "people/me")).status, 200, "and everything opens");
  assert.equal((await signIn({ login: "temp.person", password: "my-own-password-1" })).body.mustChangePassword, false);

  /* An administrator sets a new temporary one: signed out, and back to changing it. */
  const reset = await call(dev, "PUT", "rbac/people", { id: after.id, action: "set-password", password: "another-temp-22" });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.equal(await sessionFromToken(ctx, String(r.body.token)), null, "their sessions ended");
  const again = await signIn({ login: "temp.person", password: "another-temp-22" });
  assert.equal(again.body.mustChangePassword, true);
  assert.equal((await call(dev, "PUT", "rbac/people", { id: after.id, action: "set-password" })).status, 400, "a password is needed");
});

test("a sign-in with no email address works from start to finish, and nothing says null", async () => {
  const dev = await as("developer");
  const made = await call(dev, "POST", "rbac/people", {
    name: "No Email Person", username: "no.email", phone: "+971 50 444 5566", role: "employee", scope: { companies: ["MZY"] },
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.match(String(made.body.setupPath), /^\/set-password\?token=/);
  const token = decodeURIComponent(String(made.body.setupPath).split("token=")[1]);

  const set = await call(ANONYMOUS, "POST", "auth/set-password", { token, password: "a-good-long-password" });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.username, "no.email");
  assert.equal(set.body.email, null);
  assert.match(String(set.body.message), /Sign in as no\.email/);

  const r = await signIn({ login: "no.email", password: "a-good-long-password" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const me = await sessionFromToken(ctx, String(r.body.token));
  assert.ok(me);
  assert.equal(me.email, null);
  assert.equal(me.username, "no.email");

  const meBody = (await call(me, "GET", "me")).body;
  assert.equal(meBody.email, null);
  assert.equal(meBody.username, "no.email");
  const account = (await call(me, "GET", "account/me", undefined, { "x-pf-session": String(r.body.token) })).body;
  assert.equal(account.email, null);
  assert.equal(account.username, "no.email");
  assert.equal(account.phone, "+971504445566");
  assert.equal(account.phoneConfirmed, false);

  const twoStep = await call(me, "POST", "account/two-step", { action: "start" });
  assert.equal(twoStep.status, 200);
  assert.ok(!String(twoStep.body.uri).includes("null"), "the authenticator app is told the username");
  assert.match(String(twoStep.body.uri), /no\.email/);

  const list = (await call(dev, "GET", "rbac/people", undefined)).body as { rows: Array<Record<string, unknown>> };
  const row = list.rows.find((p) => p.username === "no.email");
  assert.ok(row);
  assert.equal(row.email, null);
  assert.equal(row.phone, "+971504445566");
  assert.equal(row.phoneConfirmed, false);

  const audit = await store.query<{ action: string; target: string | null }>(
    "SELECT action, target FROM audit WHERE action IN ('auth.signin', 'auth.setpassword') AND target = 'no.email'");
  assert.deepEqual(audit.map((a) => a.action).sort(), ["auth.setpassword", "auth.signin"], "the log names them by username");

  /* Forgot password by username: the administrators hear about it. */
  const forgot = await call(ANONYMOUS, "POST", "auth/forgot", { login: "no.email" });
  assert.equal(forgot.status, 200);
  const told = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'reset' AND link_ref = ?", [String(me.id)]);
  assert.ok(Number(told?.n) > 0);
});

test("HR's sign-in for an employee takes a username and a phone number, and an email is optional", async () => {
  const hr = await as("hr");
  const emp = await store.one<{ code: string }>(
    `SELECT code FROM employees WHERE status = 'active' AND company_code = 'RDS'
        AND code NOT IN (SELECT employee_code FROM users WHERE employee_code IS NOT NULL) LIMIT 1`);
  assert.ok(emp, "the fixture should have an employee without a sign-in");
  const r = await call(hr, "POST", "people/login", { employeeCode: emp.code, username: "hr.made", phone: "0505556677" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.username, "hr.made");
  assert.equal(r.body.phone, "+971505556677");
  assert.equal(r.body.email, null);
});

test("the demo shortcuts show only while the server holds the demo password and the setting is on", async () => {
  const saved = process.env.PF_DEMO_PASSWORD;
  try {
    delete process.env.PF_DEMO_PASSWORD;
    const off = await call(ANONYMOUS, "GET", "auth/demo");
    assert.equal(off.status, 200);
    assert.deepEqual(off.body, { password: null, accounts: [] });

    process.env.PF_DEMO_PASSWORD = TEST_PASSWORD;
    const on = await call(ANONYMOUS, "GET", "auth/demo");
    assert.equal(on.body.password, TEST_PASSWORD);
    const accounts = on.body.accounts as Array<{ login: string; label: string }>;
    assert.equal(accounts[0]?.login, "owner", "the owner first");
    assert.equal(accounts[0]?.label, "Owner — the whole group");
    assert.ok(accounts.some((a) => a.login === "staff1" && a.label === "Staff — Road Stars: check in, leave, papers"));
    assert.ok(!accounts.some((a) => a.login === "developer"), "only the demo's own sign-ins");
    assert.ok(!accounts.some((a) => a.login.includes("@")), "usernames, not addresses");
    /* A shortcut that works: the password signs that person in. */
    assert.equal((await signIn({ login: accounts[0].login, password: String(on.body.password) })).status, 200);

    /* A platform administrator at the demo's domain is still never offered. */
    await store.run("UPDATE users SET role = 'developer' WHERE username = 'ops1'");
    const noConsole = (await call(ANONYMOUS, "GET", "auth/demo")).body.accounts as Array<{ login: string }>;
    assert.ok(!noConsole.some((a) => a.login === "ops1"), "no shortcut into the console");
    await store.run("UPDATE users SET role = 'ops' WHERE username = 'ops1'");

    await store.run("UPDATE users SET active = 0 WHERE username = 'staff2'");
    const fewer = (await call(ANONYMOUS, "GET", "auth/demo")).body.accounts as Array<{ login: string }>;
    assert.ok(!fewer.some((a) => a.login === "staff2"), "a switched-off sign-in is not offered");
    await store.run("UPDATE users SET active = 1 WHERE username = 'staff2'");

    const dev = await as("developer");
    const save = await call(dev, "PUT", "settings", { values: { "auth.demoSignIns": "0" } });
    assert.equal(save.status, 200, JSON.stringify(save.body));
    assert.deepEqual((await call(ANONYMOUS, "GET", "auth/demo")).body, { password: null, accounts: [] }, "the setting switches them off");
    await call(dev, "PUT", "settings", { values: { "auth.demoSignIns": "1" } });
  } finally {
    if (saved === undefined) delete process.env.PF_DEMO_PASSWORD; else process.env.PF_DEMO_PASSWORD = saved;
  }
});
