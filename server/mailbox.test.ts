/** Each person's mailbox: the signed webhook, filing, privacy, attachments and replies. Nothing leaves: stand-in fetch and sender. */
import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const { getCtx } = await import("./ctx.ts");
const { handle } = await import("./gateway.ts");
const { userToSession } = await import("./session.ts");
const { encrypt } = await import("./crypto.ts");
const { receive, sendFromMailbox, verifyWebhook } = await import("./mailbox.ts");
type Mail = import("./mailer.ts").Mail;

const ctx = await getCtx();
const OWNER = "owner@essaygroup.ae";
const DEV = "developer@sm-stratagem.com";
const SECRET = `whsec_${Buffer.from("a-test-signing-secret-32-bytes!!").toString("base64")}`;

async function as(email: string) {
  const row = await ctx.store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [email]);
  return userToSession(ctx, row!);
}
const call = async (email: string, method: string, path: string, body?: unknown, query: Record<string, string> = {}) =>
  handle({ method, path, query, body, user: await as(email), headers: {} });

function signed(body: string, at = Math.floor(Date.now() / 1000), id = "msg_1") {
  const sig = createHmac("sha256", Buffer.from(SECRET.slice(6), "base64")).update(`${id}.${at}.${body}`).digest("base64");
  return { "svix-id": id, "svix-timestamp": String(at), "svix-signature": `v1,bogus v1,${sig}` };
}

/** Resend, as far as receive() asks it. */
function resend(email: Record<string, unknown>) {
  const urls: string[] = [];
  const fetchImpl = async (url: string) => {
    urls.push(url);
    const json = url.includes("/attachments")
      ? { data: [{ filename: "invoice.pdf", content_type: "application/pdf", size: 5, download_url: "https://cdn.resend.app/x" }] }
      : email;
    const bytes = new TextEncoder().encode(url.startsWith("https://cdn.") ? "%PDF-" : JSON.stringify(json));
    return { ok: true, status: 200, text: async () => new TextDecoder().decode(bytes), arrayBuffer: async () => bytes.buffer as ArrayBuffer };
  };
  return { urls, fetchImpl };
}

test("the webhook signature: right one passes; wrong body, wrong secret and an old timestamp fail", () => {
  const body = '{"type":"email.received"}';
  assert.equal(verifyWebhook(SECRET, body, signed(body)), true);
  assert.equal(verifyWebhook(SECRET, body + " ", signed(body)), false);
  assert.equal(verifyWebhook(`whsec_${Buffer.from("another").toString("base64")}`, body, signed(body)), false);
  assert.equal(verifyWebhook(SECRET, body, signed(body, Math.floor(Date.now() / 1000) - 600)), false);
});

test("mail is filed in the addressee's mailbox only, once, with its file and a notification", async () => {
  const s = ctx.store;
  for (const [k, v] of Object.entries({
    "email.enabled": "1", "email.apiKey": encrypt("re_test"), "email.inboundSecret": encrypt(SECRET), "email.mailDomain": "mail.essay.test",
  })) await s.setSetting(k, v);
  s.invalidateSettings();

  /* Team & access gives the owner an address; the domain is added to a bare name */
  const ownerId = (await as(OWNER)).id;
  const devId = (await as(DEV)).id;
  const given = await call(DEV, "POST", "mail/boxes", { userId: ownerId, address: "owner" });
  assert.equal(given.status, 200, JSON.stringify(given.body));
  assert.equal((given.body as { address: string }).address, "owner@mail.essay.test");
  assert.equal((await call(DEV, "POST", "mail/boxes", { userId: devId, address: "owner" })).status, 409, "one address, one person");
  assert.equal((await call(DEV, "POST", "mail/boxes", { userId: devId, address: "dev@elsewhere.test" })).status, 400, "only the mail domain");
  assert.equal((await call(DEV, "POST", "mail/boxes", { userId: devId, address: "dev" })).status, 200);

  const event = JSON.stringify({ type: "email.received", data: { email_id: "em_1" } });
  const fake = resend({
    id: "em_1", from: "buyer@customer.test", to: ["Owner <OWNER@mail.essay.test>"], cc: [], subject: "Order 42",
    text: "Please send 4 filters.", html: "<p>Please send <b>4</b> filters.</p><script>alert(1)</script>",
    message_id: "<abc@customer.test>", headers: { from: "Ali Buyer <buyer@customer.test>" },
    authentication: { spf: "pass", dkim: "pass", dmarc: "pass" }, attachments: [{ id: "at_1" }],
  });
  assert.equal((await receive(ctx, event, { ...signed(event), "svix-signature": "v1,AAAA" }, fake.fetchImpl)).status, 401);
  const out = await receive(ctx, event, signed(event), fake.fetchImpl);
  assert.deepEqual(out, { status: 200, body: { filed: 1 } });
  assert.ok(fake.urls[0].endsWith("/emails/receiving/em_1?html_format=cid"));
  assert.deepEqual((await receive(ctx, event, signed(event), fake.fetchImpl)).body, { duplicate: true }, "Resend's retry is not filed twice");

  const list = await call(OWNER, "GET", "mail/list", undefined, { folder: "inbox" });
  const rows = (list.body as { rows: Array<{ id: number; subject: string; fromName: string; unread: boolean; files: number }> }).rows;
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], id: 0 }, { ...rows[0], id: 0, subject: "Order 42", fromName: "Ali Buyer", unread: true, files: 1 });
  const id = rows[0].id;
  const note = await s.one<{ title: string; link_ref: string }>("SELECT title, link_ref FROM notifications WHERE user_id = ? AND kind = 'mail'", [ownerId]);
  assert.deepEqual({ ...note }, { title: "New email from Ali Buyer", link_ref: `/dashboard/mail?id=${id}` });

  /* nor does an outside agent holding the owner's own key */
  const ownerRow = await s.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [OWNER]);
  const viaKey = await userToSession(ctx, ownerRow!, 'key "agent"');
  assert.equal((await handle({ method: "GET", path: "mail/list", query: {}, body: undefined, user: viaKey, headers: {} })).status, 403);

  /* nobody else reads it, the developer and the owner's manager included */
  assert.equal((await call(DEV, "GET", "mail/one", undefined, { id: String(id) })).status, 404);
  const one = await call(OWNER, "GET", "mail/one", undefined, { id: String(id) });
  const msg = one.body as { files: Array<{ id: number; kept: boolean }>; text: string };
  assert.equal(msg.text, "Please send 4 filters.");
  assert.equal((await call(DEV, "GET", "mail/attachment", undefined, { id: String(msg.files[0].id) })).status, 404);
  const file = await call(OWNER, "GET", "mail/attachment", undefined, { id: String(msg.files[0].id) });
  const raw = file.body as { raw: Uint8Array; headers: Record<string, string> };
  assert.equal(Buffer.from(raw.raw).toString(), "%PDF-");
  assert.match(raw.headers["content-disposition"], /^attachment; filename="invoice.pdf"/, "a download, never shown on the site");
  assert.equal(raw.headers["content-type"], "application/octet-stream");

  /* to nobody's address: kept for the administrator, not lost */
  const stray = JSON.stringify({ type: "email.received", data: { email_id: "em_2" } });
  await receive(ctx, stray, signed(stray, undefined, "msg_2"), resend({ id: "em_2", from: "x@y.test", to: ["sales@mail.essay.test"], subject: "Hi" }).fetchImpl);
  const boxes = await call(DEV, "GET", "mail/boxes");
  assert.equal((boxes.body as { unassigned: number }).unassigned, 1);
});

test("a reply goes from the person's own address, threads, and is kept in Sent; the audit log keeps no content", async () => {
  const s = ctx.store;
  const ownerId = (await as(OWNER)).id;
  const orig = await s.one<{ id: number }>("SELECT id FROM mail_messages WHERE provider_id = 'em_1'");
  const sent: Mail[] = [];
  await sendFromMailbox(ctx, ownerId, { to: ["buyer@customer.test"], subject: "Re: Order 42", text: "On its way.", replyTo: orig!.id },
    async (m) => { sent.push(m); return "re_out_1"; });
  assert.match(sent[0].from!, /<owner@mail\.essay\.test>$/);
  assert.deepEqual(sent[0].headers, { "In-Reply-To": "<abc@customer.test>", References: "<abc@customer.test>" });
  const box = await call(OWNER, "GET", "mail/list", undefined, { folder: "sent" });
  assert.equal((box.body as { rows: Array<{ subject: string }> }).rows[0].subject, "Re: Order 42");

  await assert.rejects(sendFromMailbox(ctx, ownerId, { to: ["not an address"], subject: "x", text: "y" }, async () => "z"), /does not look like/);

  /* through the route: the real sender, with fetch standing in for Resend */
  const real = globalThis.fetch;
  let posted: Record<string, unknown> | null = null;
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    posted = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: "re_out_2" }), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const r = await call(OWNER, "POST", "mail/send", { to: "buyer@customer.test", subject: "Price list", text: "Attached soon." });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  } finally { globalThis.fetch = real; }
  assert.deepEqual((posted as unknown as { to: string[] }).to, ["buyer@customer.test"]);
  const audit = await s.one<{ detail: string | null }>("SELECT detail FROM audit WHERE action = 'mail.send' ORDER BY id DESC LIMIT 1");
  assert.ok(audit, "the send is in the audit log");
  assert.ok(!(audit!.detail ?? "").includes("Price list") && !(audit!.detail ?? "").includes("buyer@"), audit!.detail ?? "");
});
