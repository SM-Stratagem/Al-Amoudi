#!/usr/bin/env node
/** Hits every data route through the Next.js gateway as each role and
 *  reports status, size and whether a figure came back at all. */
const BASE = process.argv[2] ?? "http://localhost:3001";
const PASSWORD = process.argv[3] ?? process.env.PF_CHECK_PASSWORD;
if (!PASSWORD) { console.error("Give the password as the second argument or in PF_CHECK_PASSWORD."); process.exit(2); }

const ROUTES = [
  "me", "today", "today/panels", "today/freshness", "today/prefs",
  "priority/lists", "priority/list?list=reorder_now&limit=5",
  "tasks/list?limit=5", "tasks/recurring", "tasks/people", "kpi/mine", "kpi/overview",
  "glossary", "notifications",
  "insights/board", "insights/board?theme=money", "insights/board?theme=risk",
  "owner/board", "skus/lists", "skus/track?parts=BO-03135,BO-03136",
  "hr/trends", "hr/person?code=E0002",
  "stock/search?limit=5", "stock/overview", "stock/locations",
  "parts/list?limit=5", "parts/filters", "parts/classes/preview",
  "fill-rate/overview", "fill-rate/first-pick", "fill-rate/new-lines",
  "fitment/makes", "fitment/gaps?limit=5",
  "msl/rules", "msl/below?limit=5",
  "ageing/overview", "ageing/cover?limit=5", "ageing/buckets?limit=5", "ageing/eo?limit=5",
  "transfers/list", "transfers/suggested?limit=5",
  "shipments/list?limit=5", "tracker/orders", "tracker/lead-times",
  "pipeline/modes", "pipeline/cdc-depot?limit=5", "pipeline/group-lead-times",
  "pipeline/buffer?limit=5", "pipeline/locations",
  "suppliers/list?limit=5",
  "reorder/suppliers", "reorder/sheet?limit=5", "replenishment/review",
  "accounts/list?limit=5", "customers/scorecard?limit=5", "crm/followups",
  "expected/customers?limit=5", "expected/parts?limit=5",
  "compare", "prices/list?limit=5", "prices/matrix", "prices/deductions",
  "budgets/list",
  "lost-sales/summary", "lost-sales/recorded?limit=5", "lost-sales/estimated?limit=5",
  "lost-sales/range-gaps?limit=5", "lost-sales/reasons",
  "opportunities/summary", "opportunities/depot-excess?limit=5", "opportunities/returns-reduction?limit=5",
  "returns/overview", "returns/cores",
  "trends/options", "trends/explore", "trends/gallery", "sales/summary",
  "map/points", "supersession/loops",
  "companies/list", "companies/overview",
  "salesmen/daily", "salesmen/month",
  "hr/overview", "hr/people?limit=5", "hr/leave", "hr/attendance",
  "data/feeds", "data/unmatched", "data/history", "data/erp", "export/datasets",
  "quality/score", "quality/checks", "quality/gaps", "quality/coverage",
  "locations/list", "settings?group=stock", "settings/history", "branding",
  "admin/status", "admin/errors", "admin/ai-usage",
  "audit/log?limit=5", "audit/locked", "audit/health",
  "account/me", "connectors/list", "connectors/one?key=erp",
  "assistant/starters", "insights?page=/dashboard",
  "keys/list", "agent/manifest", "platform/routes", "platform/overview", "platform/roles",
  "rbac/people", "rbac/roles", "rbac/permissions",
  "credit/overview", "credit/list",
  "scheme/person",
  "companies/one?code=ALA", "parts/one?partNo=41-110",
];

async function signIn(email) {
  const res = await fetch(`${BASE}/api/data/auth/sign-in`, {
    method: "POST", headers: { "content-type": "application/json", origin: new URL(BASE).origin },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`sign-in failed for ${email}: ${res.status}`);
  const cookie = (res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")])
    .filter(Boolean).find((c) => c.startsWith("pf_session="));
  return cookie.split(";")[0];
}

/* There are no demo accounts any more: name real sign-ins, whole
   addresses, and give their password as an argument or PF_CHECK_PASSWORD. */
if (!process.env.PF_API_ROLES) { console.error("Set PF_API_ROLES to the sign-ins to check, e.g. owner@example.com,hr@example.com."); process.exit(2); }
const roles = process.env.PF_API_ROLES.split(",");
let failures = 0, refusals = 0, ok = 0;

for (const role of roles) {
  /* a role may be given as a bare name or as a whole address */
  if (!role.includes("@")) { console.error(`"${role}" is not an address: name each sign-in in full.`); process.exit(2); }
  const cookie = await signIn(role);
  console.log(`\n=== as ${role} ===`);
  for (const route of ROUTES) {
    const t = Date.now();
    let res, text;
    try {
      res = await fetch(`${BASE}/api/data/${route}`, { headers: { cookie }, signal: AbortSignal.timeout(60_000) });
      text = await res.text();
    } catch (e) {
      failures++;
      console.log(`  FAIL  ${route.padEnd(46)} ${Date.now() - t}ms ${e.name === "TimeoutError" ? "TIMED OUT" : e.message}`);
      continue;
    }
    const ms = Date.now() - t;
    if (res.status === 403) { refusals++; console.log(`  403   ${route.padEnd(46)} refused (correct for this role)`); continue; }
    if (!res.ok) { failures++; console.log(`  FAIL  ${route.padEnd(46)} ${res.status} ${text.slice(0, 110)}`); continue; }
    let body;
    try { body = JSON.parse(text); } catch { failures++; console.log(`  FAIL  ${route} not JSON`); continue; }
    const rows = Array.isArray(body?.rows) ? body.rows.length : null;
    ok++;
    console.log(`  ok    ${route.padEnd(46)} ${String(ms).padStart(5)}ms ${(text.length / 1024).toFixed(1).padStart(6)}KB${rows !== null ? `  ${rows} rows` : ""}`);
  }
}
console.log(`\n${ok} answered, ${refusals} correctly refused, ${failures} failed.`);
process.exit(failures === 0 ? 0 : 1);
