import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCtx, loadModules, resetCtx } from "./ctx.ts";
import { ANONYMOUS, hashPassword, revokeSessions, sessionFromToken } from "./session.ts";
import type { Req } from "./types.ts";

async function setup() {
  process.env.PF_OTP_PROVIDER = "console";
  resetCtx(); // modules are cached per process; each test needs its own
  const ctx = await buildCtx({ file: ":memory:", fresh: true });
  const { hash, salt } = hashPassword("correct-horse-1");
  await ctx.store.run(
    "INSERT INTO users (email, name, role, password_hash, password_salt, active, created_at, phone) VALUES (?, ?, 'owner', ?, ?, 1, ?, ?)",
    ["p@x.test", "P", hash, salt, Date.now(), "+971501234567"]);
  const routes = (await loadModules(ctx)).account.routes;
  const post = (path: string, body: unknown) =>
    routes[`POST ${path}`]({ method: "POST", path, query: {}, body, user: ANONYMOUS, headers: {} } as Req, {} as never, {});
  const refused = async (p: unknown) => { try { await p; return 0; } catch (e) { return (e as { status?: number }).status ?? -1; } };
  return { ctx, post, refused };
}

test("a password from before Better Auth signs in once, then lives in Better Auth", async () => {
  const { ctx, post, refused } = await setup();
  assert.equal(await refused(post("auth/sign-in", { email: "p@x.test", password: "wrong-one" })), 401);
  const out = await post("auth/sign-in", { email: "p@x.test", password: "correct-horse-1" }) as { token: string };
  assert.ok(out.token);
  assert.equal((await sessionFromToken(ctx, out.token))?.email, "p@x.test");
  const cred = await ctx.store.one("SELECT 1 AS x FROM account WHERE \"providerId\" = 'credential'");
  assert.ok(cred, "the password now exists as a Better Auth credential");
  const again = await post("auth/sign-in", { email: "p@x.test", password: "correct-horse-1" }) as { token: string };
  assert.ok(again.token);
  await revokeSessions(ctx, 1);
  assert.equal(await sessionFromToken(ctx, out.token), null, "signing out everywhere ends the session");
});

test("sign-in by one-time code: right code in, wrong code and unknown number out", async () => {
  const { ctx, post, refused } = await setup();
  const sent: string[] = [];
  const log = console.log; console.log = (m: string) => { sent.push(String(m)); };
  try {
    const unknown = await post("auth/otp/send", { phone: "+971509999999" }) as { sent: boolean };
    assert.equal(unknown.sent, true, "the answer never says whether the number is known");
    assert.equal(sent.length, 0, "and nothing is sent to it");
    await post("auth/otp/send", { phone: "+971 50 123 4567", channel: "whatsapp" });
  } finally { console.log = log; }
  assert.match(sent[0] ?? "", /\[otp\] whatsapp to \+971501234567: \d{6}/);
  const code = /: (\d{6})/.exec(sent[0])![1];
  assert.equal(await refused(post("auth/otp/verify", { phone: "+971501234567", code: code === "000000" ? "111111" : "000000" })), 401);
  const out = await post("auth/otp/verify", { phone: "+971501234567", code }) as { token: string };
  assert.equal((await sessionFromToken(ctx, out.token))?.email, "p@x.test");
});

test("a forgotten password is reset with a phone code, and the old one stops working", async () => {
  const { ctx, post, refused } = await setup();
  await post("auth/sign-in", { email: "p@x.test", password: "correct-horse-1" });
  const sent: string[] = [];
  const log = console.log; console.log = (m: string) => { sent.push(String(m)); };
  try { await post("auth/otp/send", { phone: "+971501234567" }); } finally { console.log = log; }
  const code = /: (\d{6})/.exec(sent[0])![1];
  assert.equal(await refused(post("auth/password/reset", { phone: "+971501234567", code, next: "short" })), 400, "too short");
  await post("auth/password/reset", { phone: "+971501234567", code, next: "a-brand-new-pass-9" });
  assert.equal(await refused(post("auth/sign-in", { email: "p@x.test", password: "correct-horse-1" })), 401);
  const out = await post("auth/sign-in", { email: "p@x.test", password: "a-brand-new-pass-9" }) as { token: string };
  assert.equal((await sessionFromToken(ctx, out.token))?.email, "p@x.test");
});
