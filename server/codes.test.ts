/**
 * One-time codes in the sign-in flows (stream H): a forgotten password
 * reset with a code, a code at sign-in for the roles the administrator
 * chose, confirming a phone number, and a setup link sent to a phone.
 *
 * Every message goes out in TEST MODE, so nothing leaves the machine: the
 * code is read back from the message log, the way an administrator would in
 * /admin → Messages.
 *
 * Runs on its own copy of the test fixture (server/test-db.ts).
 */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { TEST_PASSWORD } from "./test-db.ts";

const { handle } = await import("./gateway.ts");
const { getCtx } = await import("./ctx.ts");
const { userToSession, ANONYMOUS, SESSION_COLUMNS } = await import("./session.ts");
type SessionUser = import("./types.ts").SessionUser;

const ctx = await getCtx();
const { store } = ctx;

type Res = { status: number; body: Record<string, unknown> };
let ip = 20;
const call = async (user: SessionUser, method: string, path: string, body?: unknown) =>
  (await handle({ method, path, query: {}, body, user, headers: { "x-real-ip": `203.0.113.${ip++}`, origin: "https://site.test" } })) as unknown as Res;
const anon = (method: string, path: string, body?: unknown) => call(ANONYMOUS, method, path, body);

async function as(username: string): Promise<SessionUser> {
  const row = await store.one<Parameters<typeof userToSession>[1]>(`SELECT ${SESSION_COLUMNS} FROM users WHERE username = ?`, [username]);
  assert.ok(row, username);
  return userToSession(ctx, row);
}

/** The code in the newest test-mode message. */
async function lastCode(): Promise<string> {
  const row = await store.one<{ preview: string | null }>("SELECT preview FROM message_log WHERE status = 'test' ORDER BY id DESC LIMIT 1");
  const m = /\b(\d{6})\b/.exec(row?.preview ?? "");
  assert.ok(m, `a code in the log: ${row?.preview}`);
  return m[1];
}

async function fresh(values: Record<string, string> = {}) {
  await store.setSetting("messaging.testMode", "1");
  await store.setSetting("messaging.channelOrder", values.order ?? "whatsapp,sms");
  await store.setSetting("messaging.resendSeconds", "0");
  await store.setSetting("messaging.maxPerHour", "50");
  await store.setSetting("auth.codeAtSignIn", values.codeAtSignIn ?? "");
  await store.run("DELETE FROM otp_codes");
  await store.run("DELETE FROM message_log");
  await store.run("DELETE FROM auth_throttle");
}

const STAFF_PHONE = "+971501112233";
await store.run("UPDATE users SET phone = ?, phone_verified_at = NULL WHERE username = 'staff1'", [STAFF_PHONE]);

test("forgot password: a code to the phone, then a new password with it", async () => {
  await fresh();
  const asked = await anon("POST", "auth/forgot", { login: "staff1" });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  assert.equal(asked.body.next, "code");
  const code = await lastCode();

  const wrong = await anon("POST", "auth/reset-with-code", { login: "staff1", code: code === "000000" ? "111111" : "000000", password: "A-new-passw0rd!" });
  assert.equal(wrong.status, 400);

  const short = await anon("POST", "auth/reset-with-code", { login: "staff1", code, password: "short" });
  assert.equal(short.status, 400, "the password rule still holds");

  const done = await anon("POST", "auth/reset-with-code", { login: "staff1", code, password: "A-new-passw0rd!" });
  assert.equal(done.status, 200, JSON.stringify(done.body));

  const again = await anon("POST", "auth/reset-with-code", { login: "staff1", code, password: "Another-passw0rd!" });
  assert.equal(again.status, 400, "a code works once");

  const signIn = await anon("POST", "auth/sign-in", { login: "staff1", password: "A-new-passw0rd!" });
  assert.equal(signIn.status, 200, "the new password signs in");
  const old = await anon("POST", "auth/sign-in", { login: "staff1", password: TEST_PASSWORD });
  assert.equal(old.status, 401, "the old one does not");
  /* put it back for the other tests */
  await anon("POST", "auth/forgot", { login: "staff1" });
  const back = await anon("POST", "auth/reset-with-code", { login: "staff1", code: await lastCode(), password: TEST_PASSWORD });
  assert.equal(back.status, 200);
});

test("forgot password answers the same for a name that is not an account, and sends nothing", async () => {
  await fresh();
  const r = await anon("POST", "auth/forgot", { login: "nobody-here" });
  assert.equal(r.status, 200);
  const sent = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM message_log");
  assert.equal(Number(sent?.n), 0);
  const real = await anon("POST", "auth/forgot", { login: "staff1" });
  assert.equal(real.body.message, r.body.message, "the same words either way");
});

test("forgot password with no way to send a code tells the administrators instead", async () => {
  await fresh();
  await store.setSetting("messaging.testMode", "0");
  await store.setSetting("messaging.whatsappProvider", "off");
  await store.setSetting("messaging.smsProvider", "off");
  await store.run("DELETE FROM notifications WHERE kind = 'reset'");
  const r = await anon("POST", "auth/forgot", { login: "staff1" });
  assert.equal(r.status, 200);
  const told = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'reset'");
  assert.ok(Number(told?.n) > 0, "an administrator was told");
});

test("a code at sign-in for the chosen roles, never for the platform administrator", async () => {
  await fresh({ codeAtSignIn: "employee,developer" });
  const first = await anon("POST", "auth/sign-in", { login: "staff1", password: TEST_PASSWORD });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.needsCode, true);
  assert.equal(first.body.token, undefined, "no session before the code");
  const code = await lastCode();

  const bad = await anon("POST", "auth/sign-in", { login: "staff1", password: TEST_PASSWORD, code: code === "000000" ? "111111" : "000000" });
  assert.equal(bad.status, 401);

  const ok = await anon("POST", "auth/sign-in", { login: "staff1", password: TEST_PASSWORD, code });
  assert.equal(ok.status, 200);
  assert.equal(typeof ok.body.token, "string");

  const wrongPassword = await anon("POST", "auth/sign-in", { login: "staff1", password: "not-the-password" });
  assert.equal(wrongPassword.status, 401, "a wrong password never sends a code");

  const dev = await store.one<{ username: string }>("SELECT username FROM users WHERE role = 'developer' AND active = 1 LIMIT 1");
  if (dev) {
    const d = await anon("POST", "auth/sign-in", { login: dev.username, password: TEST_PASSWORD });
    assert.notEqual(d.body.needsCode, true, "the console cannot be locked out by this setting");
  }
  await store.setSetting("auth.codeAtSignIn", "");
});

test("confirm a phone number: the code only goes to that number, then it is marked confirmed", async () => {
  await fresh({ order: "push,whatsapp,sms" });
  const staff = await as("staff1");
  const sent = await call(staff, "POST", "account/phone/code", {});
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.notEqual(sent.body.channel, "push", "the app cannot prove a number is yours");
  const code = await lastCode();
  const wrong = await call(staff, "POST", "account/phone/confirm", { code: code === "000000" ? "111111" : "000000" });
  assert.equal(wrong.status, 400);
  const ok = await call(staff, "POST", "account/phone/confirm", { code });
  assert.equal(ok.status, 200);
  const row = await store.one<{ phone_verified_at: number | null }>("SELECT phone_verified_at FROM users WHERE username = 'staff1'");
  assert.ok(row?.phone_verified_at);
  const signedOut = await anon("POST", "account/phone/code", {});
  assert.equal(signedOut.status, 401);
});

test("an administrator sends a setup link to a phone by WhatsApp or SMS", async () => {
  await fresh();
  const owner = await as("owner");
  const staff = await store.one<{ id: number }>("SELECT id FROM users WHERE username = 'staff1'");
  const r = await call(owner, "PUT", "rbac/people", { id: staff?.id, action: "send-link" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.match(String(r.body.setupPath), /^\/set-password\?token=/);
  const log = await store.one<{ preview: string; purpose: string }>("SELECT preview, purpose FROM message_log ORDER BY id DESC LIMIT 1");
  assert.equal(log?.purpose, "link");
  assert.match(log?.preview ?? "", /https:\/\/site\.test\/set-password\?token=/);
  assert.match(log?.preview ?? "", /staff1/, "the message says their username");

  const nophone = await store.one<{ id: number }>("SELECT id FROM users WHERE phone IS NULL AND role <> 'developer' AND username <> 'owner' LIMIT 1");
  if (nophone) {
    const n = await call(owner, "PUT", "rbac/people", { id: nophone.id, action: "send-link" });
    assert.equal(n.status, 400, "no phone, nothing to send to");
  }
});
