/** The real cases from Al Amoudi's catalogue, and the ones that must not match. */
import test from "node:test";
import assert from "node:assert/strict";

import { bareCode, strayMarks, sameCode, indexByBareCode, matchPartCode } from "./partcode.ts";

test("punctuation comes off, letters and digits stay", () => {
  assert.equal(bareCode("41-110."), "41110");
  assert.equal(bareCode("20765678-T"), "20765678T");
  assert.equal(bareCode("140 271 0080"), "1402710080");
  assert.equal(bareCode("hose-asm"), "HOSEASM");
  assert.equal(bareCode("..."), "");
});

test("the four spellings of 41-110 are one part", () => {
  for (const spelling of ["41-110.", "41-110*", "41-110...", "41110", "41 110"]) {
    assert.ok(sameCode("41-110", spelling), `${spelling} should be 41-110`);
  }
});

test("the merged codes from the catalogue are the same part", () => {
  assert.ok(sameCode("20765678T", "20765678-T"));   // both HOSE ASM HTR
  assert.ok(sameCode("1947405*8", "19474058"));     // both the thermostat
  assert.ok(sameCode("04483443", "04483443+"));     // both GASKET TIMING
  assert.ok(sameCode("140 271 0080", "1402710080"));
});

test("codes that are genuinely different parts do not match", () => {
  assert.equal(sameCode("41-110", "41-111"), false);
  assert.equal(sameCode("20765678T", "20765678"), false);   // the T is part of the number
  assert.equal(sameCode("19474058", "19474059"), false);
  assert.equal(sameCode("41-110", "411100"), false);
  assert.equal(sameCode("...", "***"), false);              // neither is a part number
  assert.equal(sameCode("", ""), false);
});

test("stray marks count the keystrokes that are not the number", () => {
  assert.equal(strayMarks("41110"), 0);
  assert.equal(strayMarks("41-110"), 1);
  assert.equal(strayMarks("41-110..."), 4);
});

test("the cleanest live code is the one an import is filed against", () => {
  const index = indexByBareCode([
    { partNo: "41-110..." }, { partNo: "41-110" }, { partNo: "41-110*" },
  ]);
  assert.equal(matchPartCode("41-110.", index)?.partNo, "41-110");
});

test("a superseded code hands on to the one that replaced it", () => {
  const index = indexByBareCode([
    { partNo: "41-110.", status: "superseded", supersededBy: "41-110" },
    { partNo: "41-110", status: "active", supersededBy: null },
  ]);
  assert.equal(matchPartCode("41-110,,", index)?.partNo, "41-110");

  /* every spelling lost the merge: follow the one that won anyway */
  const goneIndex = indexByBareCode([
    { partNo: "41-110.", status: "superseded", supersededBy: "41-110" },
  ]);
  assert.equal(matchPartCode("41-110...", goneIndex)?.partNo, "41-110");
});

test("a code we do not hold, or the catalogue's own spelling, is no decision", () => {
  const index = indexByBareCode([{ partNo: "41-110" }]);
  assert.equal(matchPartCode("99-999", index), null);   // genuinely new
  assert.equal(matchPartCode("41-110", index), null);   // already the right code
  assert.equal(matchPartCode("...", index), null);      // not a part number
});

test("the index does not depend on the order the catalogue comes back in", () => {
  const codes = [{ partNo: "41-110*" }, { partNo: "41-110" }, { partNo: "41110" }];
  const a = indexByBareCode(codes);
  const b = indexByBareCode([...codes].reverse());
  assert.equal(a.get("41110"), b.get("41110"));
  assert.equal(a.get("41110"), "41110");   // fewest stray marks wins
});

test("a supersession hop can land on a different number entirely", () => {
  /* The code the file was written against reads 41110; the one it hands on
     to does not. Anything that explains the match to a person must say so
     rather than claim the two read alike — server/modules/datacentre.ts
     branches on exactly this. */
  const index = indexByBareCode([
    { partNo: "41-110", status: "superseded", supersededBy: "99-000" },
    { partNo: "99-000", status: "current", supersededBy: null },
  ]);
  const hit = matchPartCode("41-110.", index);
  assert.equal(hit?.partNo, "99-000");
  assert.equal(hit?.bare, "41110");
  assert.notEqual(bareCode(hit!.partNo), hit!.bare);
});
