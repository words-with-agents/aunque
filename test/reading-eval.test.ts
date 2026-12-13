import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateReadings } from "../src/reading-eval.ts";

// "Publish the draft only when approved." and "A draft is a work in progress."
const rule = {
  action: "publish the draft",
  norm: "mustNot",
  conditions: [{ atom: "approved", positive: false, exception: false }],
} as const;
const reference = [
  { index: 0, expected: rule },
  { index: 1, expected: null },
];
const proposed = {
  index: 0,
  status: "proposed",
  labels: ["prohibition", "condition"],
  proposal: rule,
};
const fact = { index: 1, status: "classified", labels: ["fact"] };
const run = { nodes: [fact, proposed], usage: { calls: 4, tokens: 80 } };

test("scores each run against the same indexed rules without disclosing text", () => {
  const [full, cheap] = evaluateReadings(reference, [
    run,
    {
      nodes: [fact, { index: 0, status: "abstained", labels: ["uncertain"] }],
      usage: { calls: 2, tokens: 20 },
    },
  ]);
  assert.equal(full.coverage, 1);
  assert.equal(full.tokensPerFaithful, 80);
  assert.doesNotMatch(JSON.stringify(full), /draft|approved/);
  assert.equal(cheap.coverage, 0);
  assert.equal(cheap.omissions, 1);
  assert.equal(cheap.abstentions, 1);
  assert.equal(cheap.tokensPerFaithful, null);
});

test("distinguishes an inversion from changing an exemption or dropping a restriction", () => {
  const [inverted, exempt, dropped, flipped, exception, action] = evaluateReadings(
    reference,
    [
      { ...rule, norm: "must" as const },
      { ...rule, norm: "needNot" as const },
      { ...rule, conditions: [] },
      { ...rule, conditions: [{ ...rule.conditions[0], positive: true }] },
      { ...rule, conditions: [{ ...rule.conditions[0], exception: true }] },
      { ...rule, action: "publish the report" },
    ].map((proposal) => ({ ...run, nodes: [fact, { ...proposed, proposal }] })),
  );
  assert.equal(inverted.inversions, 1);
  assert.equal(exempt.inversions, 0);
  assert.equal(exempt.changedNorms, 1);
  assert.equal(action.changedActions, 1);
  for (const change of [dropped, flipped, exception]) assert.equal(change.changedConditions, 1);
  for (const change of [inverted, exempt, dropped, flipped, exception, action]) {
    assert.equal(change.coverage, 0);
    assert.equal(change.tokensPerFaithful, null);
  }
});

test("accepts reordered guards but keeps duplicate counts and exceptions", () => {
  const urgent = { atom: "urgent", positive: true, exception: false };
  const expected = { ...rule, conditions: [urgent, ...rule.conditions] };
  const [same, duplicate] = evaluateReadings(
    [{ index: 0, expected }],
    [
      [...rule.conditions, urgent],
      [urgent, urgent],
    ].map((conditions) => ({
      ...run,
      nodes: [{ ...proposed, proposal: { ...rule, conditions } }],
    })),
  );
  assert.equal(same.faithful, 1);
  assert.equal(duplicate.faithful, 0);
});

test("withholds cost for a fabricated instruction, an incomplete result or no expected rules", () => {
  const [added] = evaluateReadings(reference, [
    { ...run, nodes: [proposed, { ...proposed, index: 1 }] },
  ]);
  assert.equal(added.falsePositives, 1);
  assert.equal(added.tokensPerFaithful, null);
  const [partial] = evaluateReadings(
    [
      { index: 0, expected: rule },
      { index: 1, expected: rule },
    ],
    [
      {
        nodes: [proposed, { index: 1, status: "budget", labels: [] }],
        usage: { calls: 1, tokens: 12 },
      },
    ],
  );
  assert.equal(partial.coverage, 0.5);
  assert.equal(partial.omissions, 1);
  assert.equal(partial.abstentions, 0);
  assert.equal(partial.tokensPerFaithful, null);
  const [none] = evaluateReadings([{ index: 1, expected: null }], [{ ...run, nodes: [fact] }]);
  assert.equal(none.coverage, null);
  assert.equal(none.tokensPerFaithful, null);
});

test("cannot earn a lower cost by skipping all negative cases", () => {
  for (const status of ["budget", "failed", "abstained", "blocked", "disputed", "pending"]) {
    const [skipped] = evaluateReadings(reference, [
      { nodes: [proposed, { ...fact, status, labels: [] }], usage: { calls: 1, tokens: 10 } },
    ]);
    assert.equal(skipped.coverage, 1);
    assert.equal(skipped.incomplete, 1);
    assert.equal(skipped.tokensPerFaithful, null);
  }
});

test("rejects duplicate, invalid or missing indices and inconsistent usage or proposals", () => {
  for (const index of [0, -1, 0.5, NaN]) {
    assert.throws(() => evaluateReadings([reference[0], { index, expected: null }], [run]));
  }
  for (const nodes of [
    [proposed],
    [fact, fact],
    [proposed, { ...fact, index: 2 }],
    [fact, { ...proposed, status: "failed" }],
    [proposed, { ...fact, status: "proposed" }],
  ]) {
    assert.throws(() => evaluateReadings(reference, [{ ...run, nodes }]));
  }
  for (const usage of [
    { calls: -1, tokens: 1 },
    { calls: 1, tokens: NaN },
  ]) {
    assert.throws(() => evaluateReadings(reference, [{ ...run, usage }]));
  }
});
