import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTyped } from "./format.ts";

test("a number box reads thousands as thousands and a decimal comma as a decimal", () => {
  for (const [typed, n] of [["50,000", 50000], ["1,000,000", 1000000], ["1,250.75", 1250.75], ["1,5", 1.5], ["0,125", 0.125],
    ["1 500", 1500], ["1.5", 1.5], ["1.", 1], ["-3", -3], ["", null], ["-", undefined], ["12k", undefined]] as const) {
    assert.equal(parseTyped(typed), n, typed);
  }
});
