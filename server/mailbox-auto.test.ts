/** Every sign-in gets its own mailbox address once the mail domain is set. */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";

const { getCtx } = await import("./ctx.ts");
const { handle } = await import("./gateway.ts");
const { userToSession } = await import("./session.ts");
const { localPart } = await import("./mailbox.ts");
const ctx = await getCtx();
const DEV = "developer@sm-stratagem.com";

async function asDev() {
  const row = await ctx.store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [DEV]);
  return userToSession(ctx, row!);
}
const call = async (method: string, path: string, body?: unknown) => handle({ method, path, query: {}, body, user: await asDev(), headers: {} });
const boxes = () => ctx.store.query<{ user_id: number; address: string }>("SELECT user_id, address FROM mail_boxes ORDER BY address");

test("addresses come from the username, else the name", () => {
  assert.equal(localPart({ username: "Ahmed.K", id: 1 }), "ahmed.k");
  assert.equal(localPart({ username: null, name: "Imran  Khan", id: 2 }), "imran.khan");
  assert.equal(localPart({ username: null, name: "محمد", email: "m.ali@x.test", id: 3 }), "m.ali");
  assert.equal(localPart({ id: 9 }), "user9");
});

test("saving the mail domain gives everyone a mailbox; a new sign-in gets one; a new domain moves them", async () => {
  const active = Number((await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE active = 1"))!.n);
  assert.equal((await boxes()).length, 0);

  const saved = await call("PUT", "settings", { values: { "email.mailDomain": "mail.essay.test" } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.match((saved.body as { message: string }).message, /people were given a mailbox/);
  let all = await boxes();
  assert.equal(all.length, active, "every active person has one");
  assert.ok(all.every((b) => b.address.endsWith("@mail.essay.test")));
  assert.equal(new Set(all.map((b) => b.address)).size, all.length, "no address twice");

  /* a new sign-in gets one, and a taken address gets a number */
  await ctx.store.run("UPDATE mail_boxes SET address = 'zed.person@mail.essay.test' WHERE user_id = ?", [all[0].user_id]);
  const made = await call("POST", "rbac/people", { name: "Zed Person", username: "zed.person", role: "employee", password: "a-temporary-pass-1" });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((made.body as { mailbox: string }).mailbox, "zed.person2@mail.essay.test");
  assert.match((made.body as { message: string }).message, /Their mailbox is zed\.person2@mail\.essay\.test\./);

  /* a switched-off mailbox is not handed back by a later save */
  const someone = all[1];
  await ctx.store.run("UPDATE mail_boxes SET active = 0 WHERE user_id = ?", [someone.user_id]);

  const moved = await call("PUT", "settings", { values: { "email.mailDomain": "essay.test" } });
  assert.match((moved.body as { message: string }).message, /moved to the new domain/);
  const after = await boxes();
  assert.ok(after.every((b) => b.address.endsWith("@essay.test")), after.map((b) => b.address).join(", "));
  assert.equal(Number((await ctx.store.one<{ active: number }>("SELECT active FROM mail_boxes WHERE user_id = ?", [someone.user_id]))!.active), 0);
});
