import test from "node:test";
import assert from "node:assert/strict";
import { KPI_DEFS, ROLE_KPIS, ROLES, STATUS } from "./constants.ts";

test("every KPI key is unique and every role's standard set names a real one", () => {
  const keys = KPI_DEFS.map((d) => d.key);
  assert.equal(new Set(keys).size, keys.length, "two KPIs share a key");
  for (const [role, set] of Object.entries(ROLE_KPIS)) {
    for (const key of set) {
      assert.ok(keys.includes(key), `${role} is given "${key}", which is not a KPI`);
    }
    assert.equal(new Set(set).size, set.length, `${role} is given the same KPI twice`);
  }
});

test("a figure that is only to be read is never given a target or a direction", () => {
  for (const d of KPI_DEFS.filter((x) => x.better === "neither")) {
    assert.equal(d.target, null, `${d.key} is "neither", so a target would say one end of it is good`);
    assert.ok(d.help, `${d.key} is "neither" and must say why, or the screen prints "Better when neither."`);
  }
});

test("the reward scheme's four measures are defined, and the gate is not one of them", () => {
  for (const key of ["sales_target_achieved", "rolling_3m_margin", "cost_of_sales", "purchases_made"]) {
    assert.ok(KPI_DEFS.some((d) => d.key === key), `${key} is missing from KPI_DEFS`);
  }
  /* A gate stored as a number gets averaged, and the average of a gate means
     nothing. It belongs with the statuses, as a word. */
  assert.ok(!KPI_DEFS.some((d) => d.key.includes("gate") || d.key.includes("discipline")),
    "the discipline gate must not be a KPI");
  assert.deepEqual(Object.keys(STATUS.gate), ["pass", "fail"]);
  assert.deepEqual(Object.keys(STATUS.reward_month), ["eligible", "review"]);
});

test("the margin measure draws no line the figures do not support", () => {
  const m = KPI_DEFS.find((d) => d.key === "rolling_3m_margin");
  /* Eligible months run 15.64–23.39%, review months 15.51–20.46%. They
     overlap, so any threshold here would be invented. */
  assert.equal(m?.target, null);
});

test("HR carries none of the scheme's money measures", () => {
  const roles = new Set(ROLES.map((r) => r.key as string));
  for (const key of Object.keys(ROLE_KPIS)) {
    if (!roles.has(key)) continue;          // older role keys, matched by nobody
    const given = ROLE_KPIS[key];
    if (key === "hr") {
      assert.deepEqual(given ?? [], [], "an HR administrator has no business in the margin");
    }
  }
  assert.equal(ROLE_KPIS.hr, undefined);
});
