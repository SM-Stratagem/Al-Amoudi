/** The render error hook (instrumentation.ts): real failures are logged; a request Next refused for its own malformed header is not. */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";

process.env.NEXT_RUNTIME = "nodejs";
const { onRequestError } = await import("../instrumentation.ts");
const { getCtx } = await import("./ctx.ts");
const ctx = await getCtx();

const count = async () => Number((await ctx.store.one<{ n: number }>("SELECT COUNT(*) AS n FROM errors WHERE source = 'render'"))?.n ?? 0);
const hit = (message: string, path = "/settings") => onRequestError(new Error(message),
  { path, method: "GET", headers: {} }, { routerKind: "App Router", routePath: "/_not-found", routeType: "render", renderSource: "react-server-components", revalidateReason: undefined });

test("a scanner's malformed router header is not a server failure; a real render error still is", async () => {
  const before = await count();
  await hit("The router state header was sent but could not be parsed.");
  await hit("Multiple router state headers were sent. This is not allowed.", "/api/auth");
  await hit("The router state header was too large.", "/app");
  assert.equal(await count(), before, "the caller's broken header is not logged");
  await hit("Cannot read properties of undefined (reading 'rows')", "/dashboard");
  assert.equal(await count(), before + 1, "a real failure is");
});
