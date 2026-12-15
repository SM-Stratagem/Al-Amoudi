/** The empty-state rule: "all clear" only once data has arrived, "try a
 *  shorter search" only after a search, and "no data yet" otherwise. */
import test from "node:test";
import assert from "node:assert/strict";
import { resolveEmpty } from "./empty.ts";

const clear = { reason: "clear" as const, title: "Nobody is over their limit" };

test("no data beats every message a page gives, good news included", () => {
  assert.equal(resolveEmpty(clear, false, false).reason, "nodata");
  assert.equal(resolveEmpty({ title: "No part matches" }, true, false).reason, "nodata");
  assert.equal(resolveEmpty(clear, false, false).title, undefined);
});

test("all clear needs proof that data arrived", () => {
  assert.equal(resolveEmpty(clear, false, undefined).reason, "nodata");
  assert.deepEqual(resolveEmpty(clear, false, true), { reason: "clear", title: clear.title, description: undefined, action: undefined });
});

test("a shorter search is suggested only when a search or filter is on", () => {
  assert.equal(resolveEmpty({ title: "No part matches" }, true, true).reason, "filtered");
  assert.equal(resolveEmpty(undefined, true).reason, "filtered");
  const plain = resolveEmpty({ title: "No part matches" }, false, true);
  assert.equal(plain.reason, undefined);
  assert.equal(plain.description, undefined);
});

test("a table that says nothing reads as no data yet", () => {
  assert.equal(resolveEmpty(undefined).reason, "nodata");
  assert.equal(resolveEmpty({}).reason, "nodata");
});
