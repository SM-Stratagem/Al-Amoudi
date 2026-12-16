/**
 * §16.3 rule 4 — the guard test.
 *
 * It PARSES every module file and fails the build if any route handler lacks
 * a permission check, any write route lacks an audit action, or any module
 * reaches outside the engine. The source product has exactly this test and
 * calls it the single highest-value piece of its suite.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const modulesDir = join(here, "modules");

const files = readdirSync(modulesDir)
  .filter((f) => f.endsWith(".ts") && f !== "index.ts" && !f.endsWith(".test.ts"));

/** Routes that are deliberately open, with the reason. */
const OPEN_ROUTES: Record<string, string> = {
  "GET me": "It IS the permission answer; it cannot require one.",
  "GET branding": "The sign-in page needs the company's colours before anyone has signed in.",
  "POST auth/sign-in": "Nobody is signed in yet.",
  "POST auth/sign-out": "Ending your own session needs no permission.",
  "POST auth/set-password": "Nobody is signed in yet; the one-time link is the proof.",
  "POST auth/forgot": "Nobody is signed in yet; it sends a code to the account's own phone or app (or asks an administrator), and says the same whoever asks.",
  "POST auth/reset-with-code": "Nobody is signed in yet; the one-time code sent to the account's phone is the proof, with limited tries and the network throttle.",
  "POST account/phone/code": "Your own phone number, already proven by the session; refused when signed out.",
  "POST account/phone/confirm": "Your own phone number, already proven by the session; refused when signed out.",
  "GET auth/demo": "The sign-in page's demo shortcuts, before anyone has signed in. Empty unless the server holds PF_DEMO_PASSWORD and the setting is on.",
  "GET account/me": "Your own account, already proven by the session.",
  "POST account/password": "Your own password, checked against your current one.",
  "POST account/two-step": "Your own two-step set-up.",
  "POST account/sign-out-device": "Your own devices.",
  "GET lifecycle/setup": "Says whether first-owner setup is open, before anybody can sign in.",
  "POST lifecycle/setup": "Nobody can sign in yet; the server's PF_SETUP_TOKEN is the proof, and it works only while there is no active user, once.",
};

interface Route { key: string; body: string; method: string }

/** Pulls each "'METHOD path': async (...) => { ... }" out of a module. */
function routesIn(src: string): Route[] {
  const out: Route[] = [];
  const re = /["'`](GET|POST|PUT|PATCH|DELETE)\s+([^"'`]+)["'`]\s*:\s*async/g;
  let m: RegExpExecArray | null;
  const starts: Array<{ key: string; method: string; at: number }> = [];
  while ((m = re.exec(src)) !== null) {
    starts.push({ key: `${m[1]} ${m[2]}`, method: m[1], at: m.index });
  }
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i].at;
    const to = i + 1 < starts.length ? starts[i + 1].at : src.length;
    out.push({ key: starts[i].key, method: starts[i].method, body: src.slice(from, to) });
  }
  return out;
}

test("every route handler starts with a permission check", () => {
  const offenders: string[] = [];
  for (const file of files) {
    const src = readFileSync(join(modulesDir, file), "utf8");
    for (const r of routesIn(src)) {
      if (OPEN_ROUTES[r.key]) continue;
      const hasNeed = /\bu\.need(Any)?\s*\(\s*req\s*,/.test(r.body);
      if (!hasNeed) offenders.push(`${file}  ${r.key}`);
    }
  }
  assert.deepEqual(offenders, [], `routes with no permission check:\n  ${offenders.join("\n  ")}`);
});

test("every module that writes declares an audit action", () => {
  const offenders: string[] = [];
  for (const file of files) {
    const src = readFileSync(join(modulesDir, file), "utf8");
    const writes = routesIn(src).filter((r) => r.method !== "GET");
    if (writes.length === 0) continue;
    if (!/^\s*action:\s*["'`]/m.test(src)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `modules with writes but no audit action:\n  ${offenders.join("\n  ")}`);
});

test("no module imports from app/, components/ or lib/sx (the engine must run without Next.js)", () => {
  const offenders: string[] = [];
  const allowed = /^(node:|\.\.\/|\.\/|\.\.\/\.\.\/lib\/domain\/|\.\.\/\.\.\/lib\/sx\/constants)/;
  for (const file of files) {
    const src = readFileSync(join(modulesDir, file), "utf8");
    const re = /from\s+["']([^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const spec = m[1];
      if (/\/(app|components)\//.test(spec) || spec.includes("lib/sx/hooks") || spec.includes("lib/sx/api")
          || spec.includes("next/") || spec === "react") {
        offenders.push(`${file}  imports ${spec}`);
      }
      if (!allowed.test(spec) && !spec.startsWith("@")) {
        offenders.push(`${file}  imports ${spec} (outside the engine)`);
      }
    }
  }
  assert.deepEqual(offenders, [], `engine boundary breaches:\n  ${offenders.join("\n  ")}`);
});

test("every scoped query uses the scope helper rather than hand-rolled SQL", () => {
  /* A module that filters on location_code or customer_code in a WHERE must
     also call the scope helper somewhere, or it can leak across the scope. */
  const exempt = new Set(["glossary.ts", "config.ts", "connectors.ts", "kpi.ts", "notifications.ts",
    "account.ts", "audit.ts", "admin.ts", "supersession.ts", "rbac.ts", "tasks.ts", "datacentre.ts",
    "returns.ts", "tracker.ts", "shipments.ts", "quality.ts", "pricing.ts",
    "budgets.ts", "fitment.ts"]);
  const offenders: string[] = [];
  for (const file of files) {
    if (exempt.has(file)) continue;
    const src = readFileSync(join(modulesDir, file), "utf8");
    const touchesLocations = /location_code|customer_code/.test(src);
    const usesHelper = /u\.(locationScope|customerScope|regionScope|depotVisible|customerVisible)/.test(src);
    if (touchesLocations && !usesHelper) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `modules filtering by location or customer without the scope helper:\n  ${offenders.join("\n  ")}`);
});

test("no SQL uses a dialect-specific function the other engine lacks", () => {
  const banned = [
    [/\bstrftime\s*\(/, "strftime is SQLite only — use substr(date, 1, 7)"],
    [/\bIFNULL\s*\(/, "IFNULL is SQLite only — use COALESCE"],
    [/\bgroup_concat\s*\(/, "group_concat is SQLite only — aggregate in JS"],
    [/\bstring_agg\s*\(/, "string_agg is Postgres only — aggregate in JS"],
    [/\bdate_trunc\s*\(/, "date_trunc is Postgres only — use substr"],
    [/\bINSERT\s+OR\s+IGNORE\b/i, "INSERT OR IGNORE is SQLite only — use ON CONFLICT DO NOTHING"],
    [/\bINSERT\s+OR\s+REPLACE\b/i, "INSERT OR REPLACE is SQLite only — use ON CONFLICT DO UPDATE"],
  ] as const;
  const offenders: string[] = [];
  const all = [...files.map((f) => join(modulesDir, f)), join(here, "plan.ts"), join(here, "ctx.ts")];
  for (const path of all) {
    const src = readFileSync(path, "utf8");
    for (const [re, why] of banned) {
      if (re.test(src)) offenders.push(`${path.split("/").pop()}: ${why}`);
    }
  }
  assert.deepEqual(offenders, [], `portability breaches:\n  ${offenders.join("\n  ")}`);
});

test("no secret is ever logged or returned in plain text", () => {
  const offenders: string[] = [];
  for (const file of files) {
    const src = readFileSync(join(modulesDir, file), "utf8");
    if (/console\.log\([^)]*(?:secret|password|token|apiKey)/i.test(src)) {
      offenders.push(`${file} logs something that looks like a secret`);
    }
    if (/SELECT[^;]*\bpassword_hash\b[^;]*\breturn\b/is.test(src) && !file.includes("account")) {
      offenders.push(`${file} may return a password hash`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join("\n  "));
});

/* The portability guard above checks that the SQL parses on both backends.
   It says nothing about what comes BACK, and that is where the two differ:
   Postgres returns BIGINT and NUMERIC as strings to protect precision, so
   `leadDays + coverDays` yields "1430" instead of 44 while every status
   check still reads 200. This asserts the two hand the same JS types to the
   same code. It needs a real Postgres, so it runs only when one is given:

     PF_TEST_PG_URL=postgresql://... npm test

   A Neon branch works as-is. A plain Postgres needs Neon's websocket proxy
   in front of it, because that is what the driver speaks:

     docker run -d --name pg -e POSTGRES_PASSWORD=pf -e POSTGRES_USER=pf \
       -e POSTGRES_DB=pf -p 54329:5432 postgres:17-alpine
     docker run -d --name ws --link pg:pg -p 54330:80 \
       -e APPEND_PORT=pg:5432 -e ALLOW_ADDR_REGEX='.*' \
       ghcr.io/neondatabase/wsproxy:latest

   then set PF_PG_WS_PROXY=localhost:54330/v1 (server/db.ts points the
   driver at it, unencrypted) and use postgresql://pf:pf@pg:5432/pf. Any
   WebSocket-to-TCP bridge in front of a plain Postgres works the same.    */
test("both backends return numbers, not strings, for {{INT}} and {{NUM}}", async (t) => {
  const url = process.env.PF_TEST_PG_URL;
  if (!url) return t.skip("set PF_TEST_PG_URL to a scratch Postgres to run this");

  const { openStore, migrate } = await import("./db.ts");
  const ddl = `CREATE TABLE IF NOT EXISTS type_parity (
                 id {{PK}}, counted {{INT}}, measured {{NUM}})`;

  for (const opts of [{ url }, { file: ":memory:" }]) {
    const store = await openStore({ ...opts, fresh: true });
    await migrate(store, ddl);
    await store.run("DELETE FROM type_parity");
    await store.run("INSERT INTO type_parity (counted, measured) VALUES (?, ?)", [14, 2.5]);

    const row = await store.one<{ counted: unknown; measured: unknown; id: unknown }>(
      "SELECT id, counted, measured FROM type_parity",
    );
    const agg = await store.one<{ n: unknown; total: unknown }>(
      "SELECT COUNT(*) AS n, SUM(counted) AS total FROM type_parity",
    );
    const where = store.dialect;

    assert.equal(typeof row?.counted, "number", `${where}: {{INT}} column came back as a string`);
    assert.equal(typeof row?.measured, "number", `${where}: {{NUM}} column came back as a string`);
    assert.equal(typeof row?.id, "number", `${where}: {{PK}} came back as a string`);
    assert.equal(typeof agg?.n, "number", `${where}: COUNT(*) came back as a string`);
    assert.equal(typeof agg?.total, "number", `${where}: SUM() came back as a string`);

    /* the failure this is really about */
    assert.equal(Number(row?.counted) + 30, 44, `${where}: arithmetic on {{INT}} concatenated`);
    assert.equal((row?.counted as number) + 30, 44, `${where}: + on {{INT}} concatenated`);

    await store.exec("DROP TABLE type_parity");
    await store.close();
  }
});

/**
 * Only the sign-in route may grant a session cookie.
 *
 * The gateway route used to look at the SHAPE of a reply — "does it have a
 * field called token?" — and treat any match as a sign-in: it stripped the
 * field and wrote the value into the session cookie. That is fine while one
 * route returns a token. The moment another one did (making an API key), the
 * key vanished from the reply the owner was meant to copy, and the browser
 * was handed an API key as its session. This checks the fix stays.
 */
test("only the sign-in route may set a session cookie", () => {
  const routeFile = join(here, "..", "app", "api", "data", "[...path]", "route.ts");
  const src = readFileSync(routeFile, "utf8");

  const setsCookie = src.includes("cookies.set(SESSION_COOKIE");
  assert.ok(setsCookie, "the gateway route should still be the place a session cookie is set");

  /* The token must be read only when the path is the sign-in path. */
  assert.match(
    src,
    /path\.join\("\/"\)\s*===\s*"auth\/sign-in"[\s\S]{0,200}?\?\.token/,
    "the session token must be taken from the sign-in route by name, never from any reply that happens to carry a `token` field",
  );
});

/**
 * A key must never be stored as it was handed out.
 *
 * The whole security story of agent access is "we keep a one-way hash, so a
 * lost key is replaced rather than recovered". A refactor that wrote the raw
 * token into the row would keep every test green and quietly break it.
 */
test("an API key is stored hashed, never in the clear", () => {
  const src = readFileSync(join(modulesDir, "platform.ts"), "utf8");
  const insert = src.slice(src.indexOf("INSERT INTO api_keys"));
  assert.ok(insert.length > 0, "platform.ts should be the only place a key is written");
  assert.ok(
    /hashKey\(token\)/.test(insert.slice(0, 600)),
    "the row must be given hashKey(token), never the token itself",
  );
  assert.ok(
    !/token_hash[^)]*\btoken\b\s*[,)]/.test(insert.slice(0, 600)),
    "the raw token must not be bound to token_hash",
  );
});

/* schema.sql runs on every boot. An index it creates and later drops is
   created again on the next boot, over data the drop was meant to allow:
   ux_staged_idem stopped the server starting once a Wisdom line had been
   staged twice. Drop an index by deleting its CREATE, never by both. */
test("no index in schema.sql is both created and dropped", () => {
  const sql = readFileSync(join(here, "schema.sql"), "utf8").replace(/--.*$/gm, "");
  const created = new Set([...sql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+(\w+)/gi)].map((m) => m[1]));
  const dropped = [...sql.matchAll(/DROP\s+INDEX\s+IF\s+EXISTS\s+(\w+)/gi)].map((m) => m[1]);
  assert.deepEqual(dropped.filter((d) => created.has(d)), []);
});
