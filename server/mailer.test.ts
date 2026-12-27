/** Email: the queue, its retries, the digest and the scorecard. Nothing leaves: a stand-in sender. */
import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCtx } from "./ctx.ts";
import { encrypt } from "./crypto.ts";
import { queueMail, sendQueue, type Mail } from "./mailer.ts";
import { runJob } from "./jobs.ts";

test("email: queued once, sent, retried on the backoff, then given up", async () => {
  const ctx = await buildCtx();
  const { store } = ctx;
  const now = Date.now();
  const set = async (values: Record<string, string>) => {
    for (const [k, v] of Object.entries(values)) {
      await store.run("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [k, v, now]);
    }
    store.invalidateSettings();
  };
  const sent: Mail[] = [];
  const ok = async (m: Mail) => { sent.push(m); return "id-1"; };

  assert.equal(await queueMail(store, { kind: "t", dedupe: "t:1", to: "a@mail.invalid", subject: "One", text: "x" }, now), true);
  assert.equal(await queueMail(store, { kind: "t", dedupe: "t:1", to: "a@mail.invalid", subject: "One again", text: "x" }, now), false, "a dedupe key queues once");
  assert.equal(await queueMail(store, { kind: "t", to: "not an address", subject: "Bad", text: "x" }, now), false);

  assert.match(await sendQueue(ctx, now, ok), /Email is off/);
  assert.equal(sent.length, 0, "nothing goes while email is off");

  await set({ "email.enabled": "1", "email.transport": "resend", "email.senderAddress": "app@mail.invalid" });
  await assert.rejects(sendQueue(ctx, now, ok), /Resend API key/, "on but not set up is a failure the health job reports");

  await set({ "email.apiKey": encrypt("re_test"), "email.maxTries": "2", "email.backoffMinutes": "5" });
  assert.match(await sendQueue(ctx, now, ok), /1 email sent/);
  assert.deepEqual(sent.map((m) => m.subject), ["One"]);

  await queueMail(store, { kind: "t", dedupe: "t:2", to: "b@mail.invalid", subject: "Two", text: "x" }, now);
  const boom = async () => { throw new Error("mailbox full"); };
  assert.match(await sendQueue(ctx, now, boom), /1 to retry/);
  const row = async () => store.one<{ tries: number; next_at: number; failed_at: number | null; error: string }>(
    "SELECT tries, next_at, failed_at, error FROM email_outbox WHERE dedupe = 't:2'");
  assert.equal(Number((await row())?.next_at), now + 5 * 60_000, "the next try waits the backoff");
  assert.match(await sendQueue(ctx, now + 60_000, boom), /Nothing due/, "not before the backoff");
  assert.match(await sendQueue(ctx, now + 5 * 60_000, boom), /1 given up/);
  assert.equal((await row())?.error, "mailbox full");
  assert.ok((await row())?.failed_at, "after the last try it is given up, not tried for ever");
});

test("the digest lists each person's open tasks once a day; the scorecard tells a customer last month", async () => {
  const ctx = await buildCtx();
  const { store } = ctx;
  const now = Date.now();
  const today = ctx.todayIso();
  for (const [k, v] of Object.entries({
    "email.enabled": "1", "email.transport": "resend", "email.senderAddress": "app@mail.invalid",
    "email.apiKey": encrypt("re_test"), "email.digestHour": "00:00",
    "outreach.scorecardEnabled": "1", "outreach.scorecardDay": "1",
  })) {
    await store.run("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [k, v, now]);
  }
  store.invalidateSettings();

  const pat = (await store.run("INSERT INTO users (email, name, role, active, created_at) VALUES ('pat@mail.invalid', 'Pat', 'ops', 1, ?)", [now])).lastId!;
  await store.run("INSERT INTO tasks (title, status, due_on, assignee, created_at) VALUES ('Count the brake pads <now>', 'todo', ?, ?, ?)", [ctx.u.addDays(today, -1), pat, now]);
  await store.run("INSERT INTO tasks (title, status, due_on, assignee, created_at) VALUES ('Already done', 'done', ?, ?, ?)", [today, pat, now]);

  assert.equal((await runJob(ctx, "digest.check")).outcome, "ok");
  const d = await store.one<{ subject: string; body_text: string; body_html: string }>(
    "SELECT subject, body_text, body_html FROM email_outbox WHERE to_addr = 'pat@mail.invalid' AND kind = 'digest'");
  assert.equal(d?.subject, "Your day: 1 open task, 1 overdue");
  assert.match(d?.body_text ?? "", /Count the brake pads <now> \(due .*, overdue\)/);
  assert.doesNotMatch(d?.body_text ?? "", /Already done/);
  assert.match(d?.body_html ?? "", /&lt;now&gt;/, "a task title is escaped in the HTML part");
  assert.match((await runJob(ctx, "digest.check")).detail, /Already sent today/);

  /* Last month, as the job works it out. */
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const month = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  await store.run("INSERT INTO customers (code, name, type, status) VALUES ('MAIL-C1', 'Garage Mail', 'garage', 'active')");
  await store.run("INSERT INTO contacts (customer_code, name, email, is_primary) VALUES ('MAIL-C1', 'Rana', 'rana@mail.invalid', 1)");
  const part = (await store.one<{ part_no: string; location_code: string }>(
    "SELECT part_no, location_code FROM stock_lines LIMIT 1"))!;
  await store.run(
    `INSERT INTO movements (date, month, part_no, location_code, kind, qty, value, cost_value, customer_code, source)
     VALUES (?, ?, ?, ?, 'sale', -2, 300, 200, 'MAIL-C1', 'erp')`, [`${month}-10`, month, part.part_no, part.location_code]);
  assert.equal((await runJob(ctx, "scorecard")).outcome, "ok");
  const sc = await store.one<{ subject: string; body_text: string }>(
    "SELECT subject, body_text FROM email_outbox WHERE to_addr = 'rana@mail.invalid'");
  assert.match(sc?.subject ?? "", /^Your purchases in /);
  assert.match(sc?.body_text ?? "", /Dear Rana,[\s\S]*Garage Mail bought AED 300 from us: 1 line across 1 part/);
  assert.match((await runJob(ctx, "scorecard")).detail, /already sent/);
});
