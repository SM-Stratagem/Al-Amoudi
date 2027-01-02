/** The feature switches (lib/domain/features.ts): off is off at the server, in the jobs and in the menu, and takes nothing else with it. */
import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const { getCtx } = await import("./ctx.ts");
const { handle, allRoutes } = await import("./gateway.ts");
const { userToSession } = await import("./session.ts");
const { runJob, JOB_DEFS } = await import("./jobs.ts");
const { encrypt } = await import("./crypto.ts");
const { sendQueue, queueMail } = await import("./mailer.ts");
const { sendFromMailbox } = await import("./mailbox.ts");
const { FEATURES, featureSetting, pageOff, routeOff, routeOwners } = await import("../lib/domain/features.ts");
const { NAV, TAB_GROUPS, phoneBar, routesOf, sectionTabsFor, visibleNav } = await import("../lib/nav.ts");

const ctx = await getCtx();
const DEV = "developer@sm-stratagem.com";
const OWNER = "owner@essaygroup.ae";
async function as(email: string, via: string | null = null) {
  const row = await ctx.store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE email = ?", [email]);
  return userToSession(ctx, row!, via);
}
const call = async (email: string, method: string, path: string, body?: unknown, query: Record<string, string> = {}, via: string | null = null) =>
  handle({ method, path, query, body, user: await as(email, via), headers: {} });
const set = async (values: Record<string, string>) => {
  const r = await call(DEV, "PUT", "settings", { values });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};

/* Always there, whatever is switched off. */
const CORE_ROUTES = /^(account|admin|audit|auth|branding|companies\/list|connectors|data|export|glossary|hr\/people$|ingest|keys\/|agent\/manifest|lifecycle|locations|mail\/boxes|mailer|maintenance|me$|messaging|notifications|parts\/filters|pipeline\/locations|platform|priority|push|quality|rbac|sales\/by-store|search|settings|stock\/locations|accounts\/list|today)/;
const CORE_PAGES = ["/dashboard", "/dashboard/priority", "/dashboard/data", "/dashboard/quality", "/dashboard/team", "/dashboard/settings",
  "/dashboard/locations", "/dashboard/admin", "/dashboard/account", "/dashboard/security", "/dashboard/help"];

test("every route and every menu page belongs to a feature, or is named as always on", async () => {
  for (const { route } of await allRoutes()) {
    const path = route.split(" ")[1];
    assert.ok(routeOwners(path).length > 0 || CORE_ROUTES.test(path), `${route} belongs to no feature: add it to lib/domain/features.ts, or to CORE_ROUTES here`);
  }
  const pages = [...NAV.flatMap((s) => s.items).flatMap(routesOf), ...Object.values(TAB_GROUPS).flatMap((g) => g.tabs).map((t) => t.href)];
  const all = FEATURES.map((f) => f.key);
  for (const p of pages) assert.ok(pageOff(p, all) || CORE_PAGES.includes(p), `${p} belongs to no feature`);
});

test("the register names only routes, pages and jobs that exist", async () => {
  const paths = (await allRoutes()).map((r) => r.route.split(" ")[1]);
  for (const f of FEATURES) {
    for (const r of f.routes) assert.ok(paths.some((p) => (r.endsWith("/*") ? p.startsWith(r.slice(0, -1)) : p === r)), `${f.key}: ${r}`);
    for (const p of f.pages) assert.ok(existsSync(join(process.cwd(), "app", p)), `${f.key}: ${p}`);
    for (const j of f.jobs ?? []) assert.ok(JOB_DEFS.some((d) => d.key === j), `${f.key}: ${j}`);
  }
});

/* Read from the pages themselves: with one feature off, no other page may
   lose a route it reads, or switching off Prices would break Lost sales. */
test("switching one feature off takes nothing from another feature's pages", async () => {
  const paths = new Set((await allRoutes()).map((r) => r.route.split(" ")[1]));
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : [];
  });
  /* Shown inside a page that stands without it, and hidden or stepping aside when refused. */
  const COPES = new Set(["/dashboard/me people/me/clock", "/dashboard tasks", "/dashboard/priority tasks", "/dashboard/skus skus/lost-sales",
    ...["leave", "leave/cancel", "papers", "papers/cancel"].map((x) => `/dashboard/me people/me/${x}`)]);
  const broken: string[] = [];
  for (const file of walk(join(process.cwd(), "app", "dashboard"))) {
    const page = `/${file.slice(process.cwd().length + 5).replace(/\/[^/]+$/, "").replace(/\/\[.*$/, "")}`;
    const src = readFileSync(file, "utf8");
    const named = [...src.matchAll(/["'`]([a-z][a-z-]*(?:\/[a-z-]+)+)(?=["'`?$])/g),
      ...src.matchAll(/(?:useSx|sxGet)(?:<[^(]*>)?\(\s*"([a-z-]+)"/g), ...src.matchAll(/"(?:POST|PUT|DELETE)",\s*"([a-z-]+)"/g)];
    for (const m of named) {
      if (!paths.has(m[1])) continue;
      for (const f of FEATURES) {
        if (pageOff(page, [f.key]) || !routeOff(m[1], [f.key]) || COPES.has(`${page} ${m[1]}`)) continue;
        broken.push(`${page} reads ${m[1]}, which goes when ${f.label} is off`);
      }
    }
  }
  assert.deepEqual([...new Set(broken)], []);
});

test("off is refused for everybody, the job stops, the menu drops it, and on brings it back", async () => {
  assert.equal((await call(OWNER, "GET", "tasks/list")).status, 200);
  await set({ [featureSetting("tasks")]: "0" });

  for (const who of [OWNER, DEV]) {
    const r = await call(who, "GET", "tasks/list");
    assert.equal(r.status, 403);
    assert.equal((r.body as { code: string }).code, "feature-off");
    assert.match((r.body as { error: string }).error, /^"Tasks and KPIs" is switched off/);
  }
  assert.equal((await call(OWNER, "POST", "tasks", { title: "x" })).status, 403, "writes too");
  assert.equal((await call(OWNER, "GET", "today")).status, 200, "Today stays");
  const job = await runJob(ctx, "tasks.overdue");
  assert.equal(job.outcome, "ok");
  assert.match(job.detail, /switched off/);

  const me = (await call(OWNER, "GET", "me")).body as { permissions: string[]; featuresOff: string[] };
  assert.deepEqual(me.featuresOff, ["tasks"]);
  const reader = { permissions: me.permissions, off: me.featuresOff };
  assert.ok(!visibleNav(reader).flatMap((s) => s.items).some((i) => i.href === "/dashboard/tasks"));

  await set({ [featureSetting("tasks")]: "1" });
  assert.equal((await call(OWNER, "GET", "tasks/list")).status, 200);
  assert.doesNotMatch((await runJob(ctx, "tasks.overdue")).detail, /switched off/);
});

test("the menu: a group opens on its first page still on; a tab and a phone button go with their feature", () => {
  const permissions = ["dashboard.view", "sales.view", "stock.view", "tasks.work"];
  const off = ["customers"];
  const entry = visibleNav({ permissions, off }).flatMap((s) => s.items).find((i) => i.label === "Customers");
  assert.equal(entry?.href, "/dashboard/credit");
  assert.ok(!sectionTabsFor("/dashboard/credit", permissions, off)!.tabs.some((t) => t.href === "/dashboard/accounts"));
  assert.ok(!phoneBar({ permissions, off }).items.some((i) => i.label === "Customers"));
  assert.equal(pageOff("/dashboard/customers/C1001", off)?.key, "customers", "a page underneath goes too");
  assert.equal(pageOff("/dashboard/stock-value", ["stock"])?.key, "stock");
  assert.equal(pageOff("/dashboard", FEATURES.map((f) => f.key)), null);
});

test("only the platform's administrator switches features", async () => {
  const r = await call(OWNER, "PUT", "settings", { values: { [featureSetting("hr")]: "0" } });
  assert.equal(r.status, 403);
  assert.equal((await call(OWNER, "POST", "settings/reset", { key: featureSetting("hr") })).status, 403);
});

test("outside agents off stops every key at once, but not Wisdom's", async () => {
  const via = 'key "agent"';
  assert.equal((await call(DEV, "GET", "stock/locations", undefined, {}, via)).status, 200);
  await set({ [featureSetting("agents")]: "0" });
  const r = await call(DEV, "GET", "stock/locations", undefined, {}, via);
  assert.equal((r.body as { code?: string }).code, "feature-off");
  assert.notEqual(((await call(DEV, "GET", "ingest/contract", undefined, {}, via)).body as { code?: string }).code, "feature-off");
  assert.equal((await call(DEV, "GET", "stock/locations")).status, 200, "people are not agents");
  await set({ [featureSetting("agents")]: "1" });
});

test("email: a kind switched off is not sent even when queued, and the master switch stops people's mailboxes too", async () => {
  const s = ctx.store;
  const now = Date.now();
  await s.run("DELETE FROM email_outbox");
  await set({ "email.enabled": "1", "email.transport": "resend", "email.senderAddress": "app@mail.invalid", "email.digestEnabled": "0" });
  await s.setSetting("email.apiKey", encrypt("re_test"));
  await queueMail(s, { kind: "digest", to: "a@mail.invalid", subject: "Digest", text: "x" }, now);
  await queueMail(s, { kind: "order", to: "b@mail.invalid", subject: "Order", text: "x" }, now);
  const sent: string[] = [];
  const deliver = async (m: { subject: string }) => { sent.push(m.subject); return "1"; };
  await sendQueue(ctx, now, deliver);
  assert.deepEqual(sent, ["Order"]);
  await set({ "email.digestEnabled": "1" });
  await sendQueue(ctx, now, deliver);
  assert.deepEqual(sent, ["Order"], "not sent late when it is switched back on");
  await queueMail(s, { kind: "digest", to: "a@mail.invalid", subject: "Digest", text: "x" }, now);
  await sendQueue(ctx, now, deliver);
  assert.deepEqual(sent, ["Order", "Digest"]);
  /* held by the master switch for weeks, then switched on */
  await queueMail(s, { kind: "order", to: "s@mail.invalid", subject: "Old order", text: "x" }, now - 21 * 86_400_000);
  await sendQueue(ctx, now, deliver);
  assert.deepEqual(sent, ["Order", "Digest"]);

  const owner = await as(OWNER);
  await s.run("INSERT INTO mail_boxes (user_id, address, active, created_at) VALUES (?, 'o@mail.invalid', 1, ?)", [owner.id, now]);
  const mail = { to: ["c@mail.invalid"], subject: "Mine", text: "x" };
  await sendFromMailbox(ctx, owner.id, mail, deliver);
  await set({ "email.enabled": "0" });
  await assert.rejects(sendFromMailbox(ctx, owner.id, mail, deliver), /switched off/);
  assert.deepEqual(sent, ["Order", "Digest", "Mine"]);
});

test("an order is emailed to its supplier with no prices, and not when email is off, by a key, or out of reach", async () => {
  const s = ctx.store;
  const order = await s.one<{ ref: string; supplier_code: string }>(
    `SELECT s.ref, s.supplier_code FROM shipments s JOIN suppliers p ON p.code = s.supplier_code
      WHERE EXISTS (SELECT 1 FROM shipment_lines l WHERE l.shipment_ref = s.ref) ORDER BY s.id LIMIT 1`);
  const { ref } = order!;
  const contact = (contactEmail: string) => call(OWNER, "PUT", "suppliers/one", { code: order!.supplier_code, contactEmail });
  assert.equal((await contact("not an address")).status, 400);
  assert.equal((await contact("orders@supplier.invalid")).status, 200);
  await s.run("UPDATE shipment_lines SET unit_cost = 98765.43 WHERE shipment_ref = ?", [ref]);
  const email = (via: string | null = null) => call(OWNER, "POST", "shipments/email", { ref }, {}, via);

  assert.equal((await email()).status, 409, "email is off");
  await set({ "email.enabled": "1", "email.poCc": "buying@mail.invalid" });
  assert.equal((await email('key "agent"')).status, 403);
  await set({ "email.ordersEnabled": "0" });
  assert.equal((await email()).status, 409, "orders are off");
  await set({ "email.ordersEnabled": "1" });
  const r = await email();
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const rows = await s.query<{ to_addr: string; body_text: string; body_html: string }>(
    "SELECT to_addr, body_text, body_html FROM email_outbox WHERE subject LIKE ? ORDER BY id", [`%Purchase order ${ref}`]);
  assert.deepEqual(rows.map((x) => x.to_addr), ["orders@supplier.invalid", "buying@mail.invalid"]);
  assert.ok(rows.every((x) => !/98[,.]?765/.test(x.body_text + x.body_html)), "no price leaves");
  const one = (await call(OWNER, "GET", "shipments/one", undefined, { ref })).body as { email: { on: boolean; to: string; lastAt: number } };
  assert.equal(one.email.on, true);
  assert.ok(one.email.lastAt);

  const user = await as(OWNER);
  const elsewhere = { ...user, scope: { ...user.scope, companies: [], locations: [] } };
  assert.equal((await handle({ method: "POST", path: "shipments/email", query: {}, body: { ref }, user: elsewhere, headers: {} })).status, 404);
});

test("no way round a switch: downloads, search, the AI analyst, and asking HR for leave", async () => {
  const found = async () => ((await call(OWNER, "GET", "search", undefined, { q: "auto" })).body as { groups: Array<{ key: string }> }).groups.map((g) => g.key);
  assert.ok((await found()).includes("customers"));
  const off = ["customers", "ordering", "tasks", "hr", "shipments"];
  await set(Object.fromEntries(off.map((k) => [featureSetting(k), "0"])));

  for (const dataset of ["customers", "plan", "tasks", "shipments"]) {
    assert.equal((await call(OWNER, "GET", "export/csv", undefined, { dataset })).status, 403, dataset);
  }
  assert.equal((await call(OWNER, "GET", "export/csv", undefined, { dataset: "stock" })).status, 200);
  const all = (await call(OWNER, "GET", "export/all")).body as Record<string, unknown>;
  assert.ok(!("customers" in all) && "stock" in all);
  const tables = ((await call(OWNER, "GET", "data/export")).body as { datasets: string[] }).datasets;
  assert.ok(tables.includes("stock_lines") && !tables.some((t) => ["customers", "customer_sites", "plan_lines", "shipments", "shipment_lines"].includes(t)), tables.join());
  assert.equal((await call(OWNER, "GET", "data/export", undefined, { dataset: "customers" })).status, 403);
  const people = JSON.stringify((await call(OWNER, "GET", "hr/people")).body);
  assert.match(people, /"name"/);
  assert.doesNotMatch(people, /payBand|visaExpiresOn|leaveDays/, "names to pick from, nothing off the file");
  assert.ok(!(await found()).includes("customers"));

  const lists = ((await call(OWNER, "GET", "priority/lists")).body as { rows: Array<{ key: string }> }).rows.map((r) => r.key);
  assert.ok(lists.includes("branch_stockout") && !lists.some((k) => ["reorder_now", "late_shipments", "overdue_tasks"].includes(k)), lists.join());
  assert.equal((await call(OWNER, "GET", "priority/list", undefined, { list: "late_shipments" })).status, 403);

  const asked = await call(OWNER, "POST", "assistant/ask", { question: "Which shipments are late?" });
  assert.match(JSON.stringify(asked.body), /switched off/);
  assert.doesNotMatch(JSON.stringify(asked.body), /PO-5/);

  assert.equal(((await call(OWNER, "POST", "people/me/leave", {})).body as { code?: string }).code, "feature-off", "nobody could decide it");
  assert.doesNotMatch((await runJob(ctx, "people.leaveyear")).detail, /switched off/, "the leave year turns whatever is off");
  await set(Object.fromEntries(off.map((k) => [featureSetting(k), "1"])));
});

test("the activity log says a warning was given, never why", async () => {
  const e = await ctx.store.one<{ code: string }>("SELECT code FROM employees WHERE status = 'active' ORDER BY code LIMIT 1");
  assert.equal((await call(DEV, "POST", "hr/warning", { employeeCode: e!.code, kind: "verbal", reason: "SECRET-WHY", expected: "SECRET-WHAT" })).status, 200);
  const day = ctx.todayIso();
  for (const status of ["absent", "sick"]) {
    assert.equal((await call(DEV, "POST", "hr/attendance/mark", { employeeCode: e!.code, date: day, status, note: "SECRET-NOTE" })).status, 200);
  }
  const rows = await ctx.store.query<Record<string, unknown>>("SELECT * FROM audit ORDER BY id DESC LIMIT 8");
  assert.match(JSON.stringify(rows), /hr\/warning|verbal/);
  assert.doesNotMatch(JSON.stringify(rows), /SECRET/);
});
