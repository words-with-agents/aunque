import { test } from "node:test";
import assert from "node:assert/strict";
import { comparePolicies, score } from "../src/score.ts";
const units = [
  { id: "condition", kind: "fact", kept: true },
  { id: "permission", kind: "instruction", kept: true },
] as const;
const examples = [
  { id: "allowed", expected: ["may"], observed: ["may"] },
  { id: "other", expected: [], observed: [] },
];
test("a shorter instruction cannot earn density by dropping a condition or strengthening a permission", () => {
  assert.equal(score(20, units, []).fidelity, null);
  assert.equal(score(20, [], examples).per100, null);
  assert.deepEqual(score(20, units, examples).per100, { facts: 5, instructions: 5 });
  const changed = score(10, units, [{ ...examples[0], observed: ["must"] }, examples[1]]);
  assert.equal(changed.fidelity, 50);
  assert.equal(changed.per100, null);
  assert.deepEqual(changed.failed, ["allowed"]);
  const lost = score(10, [{ ...units[0], kept: false }, units[1]], examples);
  assert.equal(lost.per100, null);
  assert.deepEqual(lost.lost, ["condition"]);
  assert.throws(() => score(10, [...units, ...units], examples));
  assert.throws(() => score(0, units, examples));
});
test("the same rule id with a changed modality fails the policy comparison", () => {
  const p = {
    action: "omit",
    scenarios: [{ id: "review", inScope: true }],
    rules: [{ id: "text", cases: ["review"], rank: 1, norm: "may" }],
  } as const;
  const q = { ...p, rules: [{ ...p.rules[0], norm: "must" }] } as const;
  assert.deepEqual(score(20, units, comparePolicies(p, q)).failed, ["review"]);
  assert.equal(score(20, units, comparePolicies(p, p)).fidelity, 100);
  assert.throws(() => comparePolicies(p, { ...q, scenarios: [{ id: "review", inScope: false }] }));
  assert.throws(() => comparePolicies({ ...p, rules: [] }, q));
});
