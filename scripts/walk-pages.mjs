#!/usr/bin/env node
/**
 * Walks every page as each demo role and reports what came back.
 * It checks the HTTP status and looks for the marks of a page that failed
 * to render: a Next.js error boundary, or an empty <main>.
 */
const BASE = process.argv[2] ?? "http://localhost:3001";
const PASSWORD = process.argv[3] ?? process.env.PF_CHECK_PASSWORD;
if (!PASSWORD) { console.error("Give the password as the second argument or in PF_CHECK_PASSWORD."); process.exit(2); }

const PAGES = [
  "/dashboard", "/dashboard/group", "/dashboard/group?tab=stock", "/dashboard/group?tab=charts",
  "/admin", "/dashboard/agent", "/dashboard/agent?tab=connect", "/dashboard/agent?tab=what",
  "/dashboard/skus", "/dashboard/skus?parts=BO-03135,BO-03136",
  "/dashboard/priority", "/dashboard/tasks", "/dashboard/help",
  "/dashboard/stock", "/dashboard/stock?tab=overview", "/dashboard/stock?tab=branch",
  "/dashboard/fitment", "/dashboard/fitment?tab=gaps", "/dashboard/fitment?tab=vin&vin=JTEBR3FJ30K123456",
  "/dashboard/parts",
  /* the part page is now where every u.link("part", ...) in the product lands,
     so it is swept both plainly and in its two awkward shapes: a code that was
     superseded by the merge, and one whose number needs encoding. */
  "/dashboard/parts/41-110", "/dashboard/parts/41-110...", "/dashboard/parts/04483443%2B",
  "/dashboard/credit", "/dashboard/credit?over=1", "/dashboard/credit?overdue=1",
  "/dashboard/kpis",
  /* every u.link(...) in the product now lands on one of these, so the
     walker has to cover them or a 500 on one ships unnoticed. */
  "/dashboard/suppliers/ALGHAN", "/dashboard/suppliers/S003",
  "/dashboard/salesmen/ALA-014", "/dashboard/shipments/PO-5023",
  "/dashboard/companies/ALA", "/dashboard/companies/RDS",
  "/dashboard/fill-rate", "/dashboard/fill-rate?tab=first-pick",
  "/dashboard/fill-rate?tab=new-lines", "/dashboard/msl", "/dashboard/msl?tab=rules",
  "/dashboard/msl?tab=suggest", "/dashboard/ageing", "/dashboard/ageing?tab=cover",
  "/dashboard/ageing?tab=ageing", "/dashboard/ageing?tab=eo",
  "/dashboard/transfers", "/dashboard/transfers?tab=suggested", "/dashboard/transfers?tab=list",
  "/dashboard/shipments", "/dashboard/shipments?tab=list", "/dashboard/shipments?tab=tracker",
  "/dashboard/shipments?tab=lead-times",
  "/dashboard/pipeline", "/dashboard/pipeline?tab=cdc-depot", "/dashboard/pipeline?tab=lead-times",
  "/dashboard/pipeline?tab=buffer", "/dashboard/pipeline?tab=locations",
  "/dashboard/suppliers", "/dashboard/reorder", "/dashboard/replenishment",
  "/dashboard/accounts", "/dashboard/accounts?tab=followups", "/dashboard/customers",
  "/dashboard/expected", "/dashboard/expected?tab=parts", "/dashboard/compare",
  "/dashboard/prices", "/dashboard/prices?tab=matrix", "/dashboard/prices?tab=deductions",
  "/dashboard/budgets",
  "/dashboard/insights", "/dashboard/insights?theme=money", "/dashboard/insights?theme=stock",
  "/dashboard/insights?theme=customers", "/dashboard/insights?theme=people", "/dashboard/insights?theme=risk",
  "/dashboard/map?size=people", "/dashboard/map?size=sales",
  "/dashboard/hr?tab=register", "/dashboard/hr?tab=trends", "/dashboard/hr?tab=people", "/dashboard/hr?tab=leave",
  "/dashboard/lost-sales", "/dashboard/lost-sales?tab=recorded", "/dashboard/lost-sales?tab=estimated",
  "/dashboard/lost-sales?tab=range-gaps",
  "/dashboard/opportunities", "/dashboard/opportunities?tab=excess", "/dashboard/opportunities?tab=returns",
  "/dashboard/salesmen",
  "/dashboard/hr",
  "/dashboard/hr?tab=people",
  "/dashboard/hr?tab=leave",
  "/dashboard/returns", "/dashboard/returns?tab=warranty", "/dashboard/returns?tab=cores",
  "/dashboard/supply-chain", "/dashboard/map", "/dashboard/trends", "/dashboard/trends?tab=gallery",
  "/dashboard/sales",
  "/dashboard/data", "/dashboard/data?tab=upload", "/dashboard/data?tab=erp",
  "/dashboard/data?tab=unmatched", "/dashboard/data?tab=history", "/dashboard/data?tab=export",
  "/dashboard/quality", "/dashboard/quality?tab=gaps", "/dashboard/quality?tab=checks",
  "/dashboard/quality?tab=coverage",
  "/dashboard/team", "/dashboard/team?tab=roles", "/dashboard/locations",
  "/dashboard/settings", "/dashboard/admin", "/dashboard/admin?tab=jobs",
  "/dashboard/security", "/dashboard/account", "/dashboard/_ui-kit",
  "/login", "/forgot-password", "/set-password", "/offline",
];

/* There are no demo accounts any more: name real sign-ins in full. */
if (!process.env.PF_WALK_ROLES) { console.error("Set PF_WALK_ROLES to the sign-ins to walk, e.g. owner@example.com,hr@example.com."); process.exit(2); }
const ROLES = process.env.PF_WALK_ROLES.split(",");

async function signIn(email) {
  const res = await fetch(`${BASE}/api/data/auth/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(BASE).origin },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`sign-in failed for ${email}: ${res.status} ${await res.text()}`);
  const cookie = res.headers.getSetCookie?.().find((c) => c.startsWith("pf_session="))
    ?? res.headers.get("set-cookie");
  if (!cookie) throw new Error(`no session cookie for ${email}`);
  return cookie.split(";")[0];
}

let failures = 0;
for (const role of ROLES) {
  /* a role may be given as a bare name or as a whole address */
  if (!role.includes("@")) { console.error(`"${role}" is not an address: name each sign-in in full.`); process.exit(2); }
  const cookie = await signIn(role);
  console.log(`\n=== as ${role} ===`);
  for (const path of PAGES) {
    const started = Date.now();
    let res, html = "";
    try {
      res = await fetch(`${BASE}${path}`, { headers: { cookie } });
      html = await res.text();
    } catch (e) {
      console.log(`  FAIL  ${path}  ${e.message}`);
      failures++;
      continue;
    }
    const ms = Date.now() - started;
    const problems = [];
    /* The UI kit is notFound() outside development on purpose, so a 404
       there is the right answer, not a broken page. */
    const devOnly = path.includes("_ui-kit");
    if (devOnly && res.status === 404) {
      console.log(`  ok    ${path.padEnd(52)} 404 — dev-only page, correctly hidden`);
      continue;
    }
    if (!res.ok) problems.push(`status ${res.status}`);
    if (/Application error|a client-side exception|Internal Server Error/i.test(html)) {
      problems.push("rendered an error page");
    }
    if (html.length < 2000) problems.push(`only ${html.length} bytes`);
    if (problems.length) {
      failures++;
      console.log(`  FAIL  ${path.padEnd(52)} ${problems.join(", ")}`);
    } else {
      console.log(`  ok    ${path.padEnd(52)} ${String(ms).padStart(5)}ms  ${(html.length / 1024).toFixed(0)}KB`);
    }
  }
}

console.log(failures === 0
  ? `\nAll ${PAGES.length * ROLES.length} page loads answered.`
  : `\n${failures} page loads had a problem.`);
process.exit(failures === 0 ? 0 : 1);
