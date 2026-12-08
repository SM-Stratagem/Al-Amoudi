import test from "node:test";
import assert from "node:assert/strict";
import { safeNext } from "./url.ts";

test("safeNext keeps a path on this site and refuses anything else", () => {
  for (const ok of ["/admin", "/dashboard/stock?tab=shelf", "/dashboard/parts#top"]) {
    assert.equal(safeNext(ok), ok, `${ok} is a path on this site`);
  }
  for (const bad of [
    "//evil.example",            // protocol-relative: the browser treats it as a host
    "/\\evil.example",           // some browsers normalise the backslash to a slash
    "https://evil.example",
    "http://evil.example",
    "javascript:alert(1)",
    "evil.example",
    "/admin\nSet-Cookie: x=1",   // a control character in a Location header
    "", null, undefined,
  ]) {
    assert.equal(safeNext(bad as string), "/dashboard", `${JSON.stringify(bad)} must not be followed`);
  }
});
