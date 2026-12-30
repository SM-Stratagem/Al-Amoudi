import test from "node:test";
import assert from "node:assert/strict";
import { safeHref } from "./links.ts";

test("safeHref: a path or a query on this page is a link; anything off the site is not", () => {
  for (const ok of ["/dashboard/parts", "?tab=list&ref=SH-1", "?id=4"]) assert.equal(safeHref(ok), ok, ok);
  for (const no of ["https://evil.test", "//evil.test", "javascript:alert(1)", "/\\evil.test", "?x=\\y", ""]) {
    assert.equal(safeHref(no), undefined, no);
  }
});
