/**
 * Does a company boundary hold on the deployed site?
 *
 *   node scripts/check-scope.mjs [base-url] [password]
 *
 * engine.test.ts proves this against the engine. This proves it against what
 * is actually running, which is where it mattered: five reads shipped to
 * production handing an Al-Amoudi-only account Road Stars', Mazaya's, MARS's
 * and Sabkha's records.
 *
 * It signs in as a person held to one company, calls every read they are
 * allowed, and looks for a location belonging to a company they cannot see.
 * Prose is skipped — a task titled "Check why RDS-BR has not reported" is a
 * sentence somebody typed, not another company's stock.
 */
const BASE = process.argv[2] ?? process.env.PF_BASE ?? "http://localhost:3000";
const PASSWORD = process.argv[3] ?? process.env.PF_DEMO_PASSWORD;
const UNRESTRICTED = process.env.PF_SCOPE_OWNER ?? "owner@essaygroup.ae";
const HELD = process.env.PF_SCOPE_USER ?? "ops2@essaygroup.ae";

/** Reads where another company's code belongs in the record, and why. */
const COUNTERPARTY_READS = {
  "transfers/list": "a transfer has two ends; the other end is the record",
  "transfers/suggested": "the same, for a move not made yet",
};

const PROSE_KEYS = new Set([
  "title", "note", "notes", "description", "reason", "message", "detail", "details",
  "label", "name", "summary", "body", "text", "help", "attribution", "sentence",
  "likelyCause", "sourceLabel", "headline", "caption", "hint", "error", "query",
  "hubStockReason",
]);

async function signIn(email) {
  const res = await fetch(`${BASE}/api/data/auth/sign-in`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`sign-in failed for ${email}: ${res.status}`);
  return (res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")])
    .filter(Boolean).find((c) => c.startsWith("pf_session=")).split(";")[0];
}
const get = async (route, cookie) => fetch(`${BASE}/api/data/${route}`, { headers: { cookie } });

function foreign(value, codes, key = "", found = new Set()) {
  if (typeof value === "string") {
    if (!PROSE_KEYS.has(key) && codes.has(value)) found.add(`${value} (${codes.get(value)})`);
  } else if (Array.isArray(value)) {
    for (const v of value) foreign(v, codes, key, found);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) foreign(v, codes, k, found);
  }
  return found;
}

const wide = await signIn(UNRESTRICTED);
const held = await signIn(HELD);

const me = await (await get("me", held)).json();
const mine = new Set(me.scope?.companies ?? me.user?.scope?.companies ?? []);
if (mine.size === 0) {
  console.error(`${HELD} is not held to a company, so this check would prove nothing.`);
  process.exit(1);
}
const locations = (await (await get("locations/list", wide)).json()).rows;
const notMine = new Map(locations
  .filter((l) => !mine.has(l.companyCode))
  .map((l) => [l.code, l.companyCode]));
if (notMine.size === 0) {
  console.error("Every location belongs to that company, so this check would prove nothing.");
  process.exit(1);
}

const routes = (await (await get("platform/routes", wide)).json()).rows
  .filter((r) => r.method === "GET" && !r.path.includes(":"));

console.log(`${HELD} is held to ${[...mine].join(", ")}; checking ${routes.length} reads against ${BASE}\n`);
let crossed = 0, refused = 0, read = 0;
for (const r of routes) {
  const res = await get(r.path, held);
  if (!res.ok) { refused++; continue; }
  let body;
  try { body = await res.json(); } catch { continue; }
  read++;
  if (COUNTERPARTY_READS[r.path]) continue;
  const hits = foreign(body, notMine);
  if (hits.size) {
    crossed++;
    console.log(`  CROSSES  ${r.path}\n             ${[...hits].sort().join(", ")}`);
  }
}
console.log(`\n${read} reads answered, ${refused} correctly refused, ${crossed} crossed the company boundary.`);
process.exit(crossed === 0 ? 0 : 1);
