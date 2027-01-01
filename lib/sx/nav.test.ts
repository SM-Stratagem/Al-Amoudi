/* Lives in lib/sx so `npm test` finds it: the test glob is not recursive. */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  NAV, TAB_GROUPS, HELP_PERMS, activeHref, allowed, phoneBar, sectionTabsFor, visibleNav, type NavLink,
} from "../nav.ts";
import { ROLE_PERMISSIONS, ROLE_REVOKED } from "./constants.ts";
import { firstName, greeting } from "./greeting.ts";

const perms = (role: string) => [...(ROLE_PERMISSIONS[role] ?? [])];
const reader = (role: string, employeeLinked = false) => ({ permissions: perms(role), employeeLinked });
const pageFile = (href: string) => join(process.cwd(), "app", href.replace(/^\//, ""), "page.tsx");

/* Every address the menu, a tab or the phone bar can send somebody to. */
const everyLink = (): NavLink[] => [
  ...NAV.flatMap((s) => s.items),
  ...Object.values(TAB_GROUPS).flatMap((g) => g.tabs),
];

test("every menu entry and every tab opens a page that exists", () => {
  for (const l of everyLink()) assert.ok(existsSync(pageFile(l.href)), `${l.label} → ${l.href} has no page`);
  for (const role of Object.keys(ROLE_PERMISSIONS)) {
    for (const i of phoneBar(reader(role, true)).items) assert.ok(existsSync(pageFile(i.href)), `${role} phone bar → ${i.href}`);
  }
});

/* A link the menu offers must not open on "You don't have access". The page
   names what it needs in RequirePermission; read it from the file. */
function pageNeeds(href: string): { perm?: string; anyOf?: string[] } {
  const src = readFileSync(pageFile(href), "utf8");
  const any = src.match(/<RequirePermission anyOf=\{(\[[^\]]*\]|HELP_PERMS)\}/);
  if (any) {
    if (any[1] === "HELP_PERMS") return { anyOf: HELP_PERMS };
    return { anyOf: [...any[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) };
  }
  const one = src.match(/<RequirePermission perm="([^"]+)"/);
  return one ? { perm: one[1] } : {};
}

test("nobody is offered a menu entry or tab that the page then refuses them", () => {
  for (const role of Object.keys(ROLE_PERMISSIONS)) {
    const set = new Set<string>(perms(role));
    const links: NavLink[] = [
      ...visibleNav(reader(role, true)).flatMap((s) => s.items),
      ...Object.keys(TAB_GROUPS).flatMap((g) => TAB_GROUPS[g].tabs.filter((t) => allowed(t, set))),
    ];
    for (const l of links) {
      const need = pageNeeds(l.href);
      const ok = need.anyOf ? need.anyOf.some((p) => set.has(p)) : need.perm ? set.has(need.perm) : true;
      assert.ok(ok, `${role} is offered ${l.href}, which needs ${JSON.stringify(need)}`);
    }
  }
});

test("the owner's menu is five sections, with Admin closed", () => {
  const sections = visibleNav(reader("owner"));
  assert.deepEqual(sections.map((s) => s.label), ["Home", "Sales", "Stock", "People", "Admin"]);
  assert.equal(sections.find((s) => s.key === "admin")?.defaultOpen, false);
  const outsideAdmin = sections.filter((s) => s.key !== "admin").flatMap((s) => s.items);
  /* My workplace is left out: this owner is not linked to an employee. */
  assert.deepEqual(outsideAdmin.map((i) => i.label),
    ["Today", "Tasks", "Mail", "Training", "Sales", "Customers", "Lost sales", "Stock", "Ordering", "Shipments", "Parts", "Suppliers",
     "People", "Reward scheme"]);
  /* 22: Training (every person's videos) is the one entry added on purpose since the menu was cut down. */
  assert.ok(sections.flatMap((s) => s.items).length <= 22);
});

test("no route was dropped: every page the old menu had is in the menu, a tab, or linked from one", () => {
  const reachable = new Set(everyLink().map((l) => l.href));
  for (const s of NAV) for (const i of s.items) for (const a of i.also ?? []) reachable.add(a);
  for (const old of [
    "/dashboard/group", "/dashboard/priority", "/dashboard/insights", "/dashboard/supply-chain", "/dashboard/map",
    "/dashboard/opportunities", "/dashboard/budgets", "/dashboard/pipeline", "/dashboard/returns", "/dashboard/quality",
  ]) assert.ok(reachable.has(old), `${old} is reachable from nowhere`);
});

test("HR is given People and nothing about sales or stock", () => {
  assert.ok(!perms("hr").includes("dashboard.view"));
  const items = visibleNav(reader("hr")).flatMap((s) => s.items).map((i) => i.href);
  assert.ok(items.includes("/dashboard/hr"));
  for (const no of ["/dashboard", "/dashboard/sales", "/dashboard/stock", "/dashboard/data", "/dashboard/accounts"]) {
    assert.ok(!items.includes(no), `hr's menu has ${no}`);
  }
  assert.deepEqual(sectionTabsFor("/dashboard/hr", perms("hr"))?.tabs.map((t) => t.label),
    ["Overview", "Requests", "Check-ins", "Store networks"]);
});

test("a removal from a built-in role is not still in its definition", () => {
  for (const [role, list] of Object.entries(ROLE_REVOKED)) {
    for (const p of list) assert.ok(!perms(role).includes(p), `${role} is revoked ${p} but still given it`);
  }
});

test("the menu entry for a page's group is marked on its tabs and its detail pages", () => {
  const sections = visibleNav(reader("owner"));
  const cases: Array<[string, string]> = [
    ["/dashboard", "/dashboard"],
    ["/dashboard/group", "/dashboard"],
    ["/dashboard/insights", "/dashboard"],
    ["/dashboard/trends", "/dashboard/sales"],
    ["/dashboard/salesmen/ALA-014", "/dashboard/sales"],
    ["/dashboard/companies/ALA", "/dashboard/sales"],
    ["/dashboard/customers/C1001", "/dashboard/accounts"],
    ["/dashboard/credit", "/dashboard/accounts"],
    ["/dashboard/parts/41-110", "/dashboard/parts"],
    ["/dashboard/fitment", "/dashboard/parts"],
    ["/dashboard/shipments/PO-5023", "/dashboard/shipments"],
    ["/dashboard/suppliers/ALGHAN", "/dashboard/suppliers"],
    ["/dashboard/map", "/dashboard/stock"],
    ["/dashboard/budgets", "/dashboard/reorder"],
    ["/dashboard/people/requests", "/dashboard/hr"],
    ["/dashboard/quality", "/dashboard/data"],
    ["/dashboard/opportunities", "/dashboard/lost-sales"],
  ];
  for (const [path, entry] of cases) assert.equal(activeHref(path, sections), entry, path);
});

test("tabs show on the group's own pages only, and only what the reader may open", () => {
  const owner = perms("owner");
  const sales = sectionTabsFor("/dashboard/compare", owner);
  assert.equal(sales?.active, "/dashboard/compare");
  assert.deepEqual(sales?.tabs.map((t) => t.label), ["Summary", "Trends", "Margin", "Gaps", "By salesman", "Compare"]);
  assert.equal(sectionTabsFor("/dashboard/parts/41-110", owner), null, "a detail page is not a tab");
  assert.equal(sectionTabsFor("/dashboard/tasks", owner), null);
  assert.equal(sectionTabsFor("/dashboard/hr", perms("employee")), null);
});

test("each kind of day gets its own phone bar", () => {
  const labels = (role: string, linked = false) => phoneBar(reader(role, linked)).items.map((i) => i.label);
  assert.deepEqual(labels("owner"), ["Today", "Sales", "Stock", "Customers"]);
  assert.equal(phoneBar(reader("owner")).more, true);
  assert.deepEqual(labels("hr"), ["People", "Requests", "Check-ins"]);
  assert.deepEqual(labels("hr", true), ["People", "Requests", "Check-ins", "Me"]);
  assert.deepEqual(labels("employee", true), ["My day", "Tasks", "Mail", "Training", "Account"]);
  assert.equal(phoneBar(reader("employee", true)).more, false);
});

test("staff and HR can open the glossary", () => {
  for (const role of Object.keys(ROLE_PERMISSIONS)) {
    assert.ok(HELP_PERMS.some((p) => perms(role).includes(p)), `${role} cannot open the glossary`);
  }
});

test("the greeting uses a given name, never the start of a job title", () => {
  assert.equal(firstName("Vikram Haddad"), "Vikram");
  assert.equal(firstName("Group Owner"), null);
  assert.equal(firstName("HR Administrator"), null);
  assert.equal(firstName("Operations — Al Amoudi"), null);
  assert.equal(firstName(""), null);
  assert.equal(greeting("Group Owner", 9), "Good morning");
  assert.equal(greeting("Vikram Haddad", 14), "Good afternoon, Vikram");
  assert.equal(greeting(null, 20), "Good evening");
});

/* components/dashboard/Icon.tsx imports nav icons by name, not the whole
   lucide set; a name missing there renders as a plain circle. */
test("every icon the menu names is imported by the Icon component", () => {
  const src = readFileSync(join(process.cwd(), "components", "dashboard", "Icon.tsx"), "utf8");
  const map = src.slice(src.indexOf("const ICONS"), src.indexOf("};", src.indexOf("const ICONS")));
  const roles = Object.keys(ROLE_PERMISSIONS);
  const names = new Set([
    ...NAV.flatMap((s) => s.items).map((i) => i.icon),
    ...roles.flatMap((r) => phoneBar(reader(r, true)).items.map((i) => i.icon)),
  ]);
  for (const n of names) assert.match(map, new RegExp(`\\b${n}\\b`), `nav icon "${n}" is not in Icon.tsx`);
});
