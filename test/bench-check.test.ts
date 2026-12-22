import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBaseline, type Baseline } from "../bench/check.ts";

const base: Baseline = {
  answered: 19,
  correct: 9,
  inversions: 5,
  droppedConditions: 2,
  flippedExceptions: 0,
  atomFalseMerges: 0,
  actionFalseMerges: 0,
  correctAbstentions: 88,
  nonRules: 88,
  coverageRead: 18,
  coverageRules: 177,
  conflictFalsePositives: 0,
  conflictsFound: 3,
};

test("equal counts pass without notes", () => {
  assert.deepEqual(compareBaseline(base, { ...base }), { regressions: [], improvements: [] });
});

for (const key of [
  "inversions",
  "droppedConditions",
  "flippedExceptions",
  "atomFalseMerges",
  "actionFalseMerges",
  "conflictFalsePositives",
] as const)
  test(`more ${key} fails`, () => {
    const { regressions } = compareBaseline(base, { ...base, [key]: base[key] + 1 });
    assert.equal(regressions.length, 1);
  });

test("a wrong answer fails and a corrected one passes", () => {
  assert.equal(compareBaseline(base, { ...base, correct: 8 }).regressions.length, 1);
  const better = compareBaseline(base, { ...base, correct: 10 });
  assert.deepEqual(better.regressions, []);
  assert.equal(better.improvements.length, 1);
});

test("fewer correct abstentions fails", () => {
  assert.equal(compareBaseline(base, { ...base, correctAbstentions: 87 }).regressions.length, 1);
});

test("lower coverage fails and higher passes", () => {
  assert.equal(compareBaseline(base, { ...base, coverageRead: 17 }).regressions.length, 1);
  const better = compareBaseline(base, { ...base, coverageRead: 19 });
  assert.deepEqual(better.regressions, []);
  assert.equal(better.improvements.length, 1);
});

test("fewer conflicts found fails and more passes", () => {
  assert.equal(compareBaseline(base, { ...base, conflictsFound: 2 }).regressions.length, 1);
  const better = compareBaseline(base, { ...base, conflictsFound: 4 });
  assert.deepEqual(better.regressions, []);
  assert.equal(better.improvements.length, 1);
});

test("fewer safety errors pass and are reported", () => {
  const better = compareBaseline(base, { ...base, inversions: 4 });
  assert.deepEqual(better.regressions, []);
  assert.equal(better.improvements.length, 1);
});
