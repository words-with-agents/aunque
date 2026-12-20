import assert from "node:assert/strict";
import test from "node:test";
import { atomRules, normalizeAtom } from "../src/atoms.ts";
import { compilePrompt } from "../src/compiler.ts";
import { analyzeClauses } from "../src/clauses.ts";
import { analyzeProgram } from "../src/policy.ts";
import { analyzeSequences } from "../src/sequence-policy.ts";
import type { SequenceEvent } from "../src/sequences.ts";

const apply = (name: string, text: string) => atomRules.find((r) => r.name === name)!.apply(text);

const rules: Record<string, { same: [string, string][]; distinct: [string, string][] }> = {
  lowercase: {
    same: [["The Tests Fail", "the tests fail"]],
    distinct: [["tests fail", "tests pass"]],
  },
  punctuation: {
    same: [
      ["the user  asks", "the user asks"],
      ["the “tests” fail.", "the tests fail"],
      ["the `build` fails", "the build fails"],
    ],
    distinct: [["package.json changes", "package json changes"]],
  },
  contraction: {
    same: [
      ["the user isn't an admin", "the user is not an admin"],
      ["tests don't pass", "tests do not pass"],
      ["it hasn't run", "it has not run"],
    ],
    distinct: [
      ["the user isn't an admin", "the user is an admin"],
      ["tests don't pass", "tests pass"],
    ],
  },
  "leading-the": {
    same: [["the user asks", "user asks"]],
    distinct: [
      ["a test fails", "the test fails"],
      ["the user asks the agent", "user asks agent"],
    ],
  },
  "present-perfect": {
    same: [
      ["the user has asked", "the user asks"],
      ["users have asked", "users ask"],
      ["the plan has been approved", "the plan has been approved"],
      ["the owner has approved", "the owner approves"],
      ["the change has merged", "the change merges"],
      ["it has replied", "it has replied"],
    ],
    distinct: [
      ["the user asked", "the user asks"],
      ["the user has asked", "the user asked"],
      ["the user has been asked", "the user asks"],
      ["the user has failed", "the user fails"],
    ],
  },
};

for (const [name, { same, distinct }] of Object.entries(rules)) {
  test(`rule ${name}: rewrites equivalent wording and keeps different propositions apart`, () => {
    for (const [a, b] of same) assert.equal(apply(name, a), apply(name, b), `${a} / ${b}`);
    for (const [a, b] of distinct) assert.notEqual(apply(name, a), apply(name, b), `${a} / ${b}`);
  });
}

test("every rule has a test table", () => {
  assert.deepEqual(atomRules.map((r) => r.name).sort(), Object.keys(rules).sort());
});

test("the rewrite targets the expected spelling", () => {
  assert.equal(apply("present-perfect", "the user has asked"), "the user asks");
  assert.equal(apply("present-perfect", "they have approved it"), "they approve it");
  assert.equal(apply("present-perfect", "she has published"), "she publishes");
  assert.equal(apply("present-perfect", "he has stopped"), "he has stopped");
});

const same: [string, string][] = [
  ["the tests fail", "tests fail"],
  ["the tests fail", "Tests fail."],
  ["the user asks", "the user has asked"],
  ["the user isn't an admin", "user is not an admin"],
];
const distinct: [string, string][] = [
  ["tests fail", "tests pass"],
  ["the user is an admin", "the user is not an admin"],
  ["approved", "not approved"],
  ["before merging", "after merging"],
  ["the user asked", "the user asks"],
  ["a test fails", "the test fails"],
  ["tests fail", "tests failed"],
];

test("normalizeAtom merges the same proposition", () => {
  for (const [a, b] of same) assert.equal(normalizeAtom(a), normalizeAtom(b), `${a} / ${b}`);
});

test("normalizeAtom keeps different propositions apart", () => {
  for (const [a, b] of distinct) assert.notEqual(normalizeAtom(a), normalizeAtom(b), `${a} / ${b}`);
});

test("a condition keeps its text and gets a key only when it changes", () => {
  const entry = (text: string) => ({
    id: "guide",
    kind: "prompt" as const,
    text,
    source: { path: "guide.md", line: 1, column: 1 },
    holes: 0,
    branches: [],
  });
  const [plain] = analyzeClauses(entry("Publish the report if approved.")).clauses;
  assert.deepEqual(plain.conditions, [{ atom: "approved", positive: true, exception: false }]);
  const [keyed] = analyzeClauses(entry("Publish the report if the user has asked.")).clauses;
  assert.deepEqual(keyed.conditions, [
    { atom: "the user has asked", key: "user asks", positive: true, exception: false },
  ]);
});

function read(text: string) {
  return compilePrompt(
    {
      id: "guide",
      kind: "prompt",
      text,
      source: { path: "guide.md", line: 1, column: 1 },
      holes: 0,
      branches: [],
    },
    { scope: "guide", rank: 0 },
  ).nodes;
}

const codes = (text: string) =>
  analyzeProgram(read(text)).diagnostics.map(({ code }) => code);

test("policy sees repeated and impossible conditions that are worded differently", () => {
  assert.deepEqual(
    codes("- Publish the report if the user asks.\n- Publish the report if the user has asked."),
    ["logic.duplicate"],
  );
  assert.deepEqual(
    codes("If the user asks, publish the report unless the user has asked."),
    ["logic.impossible"],
  );
});

test("policy no longer reports a conflict between opposite guards on one proposition", () => {
  assert.deepEqual(
    codes("- Publish the report if the tests fail.\n- Never publish the report unless tests fail."),
    [],
  );
  assert.deepEqual(
    codes("- Publish the report if the user asks.\n- Never publish the report unless the user has asked."),
    [],
  );
});

test("policy keeps different propositions apart", () => {
  for (const text of [
    "- Publish the report if the user asks.\n- Never publish the report unless the user asked.",
    "- Publish the report if a test fails.\n- Never publish the report unless the test fails.",
    "- Publish the report if the tests fail.\n- Never publish the report unless tests pass.",
    "- Publish the report if the filename matches *.json.\n- Never publish the report unless the filename matches .json.",
  ])
    assert.ok(codes(text).includes("logic.conflict"), text);
});

const source = (line: number) => ({ path: "guide.md", line, column: 1 });
const event = {
  entryId: "guide",
  scope: "review",
  rank: 1,
  action: "load",
  object: "Ada",
  per: "pass",
  additive: false,
};
const limit = (conditions: SequenceEvent["conditions"]) =>
  ({ ...event, kind: "limit", identity: "named", maximum: 1, source: source(1), start: 0, end: 9, conditions }) satisfies SequenceEvent;
const request = (
  conditions: SequenceEvent["conditions"],
  line: number,
  additive: boolean,
) =>
  ({
    ...event,
    kind: "occurrences",
    counts: [{ id: "A", count: 1 }],
    source: source(line),
    start: line * 10,
    end: line * 10 + 9,
    additive,
    conditions,
  }) satisfies SequenceEvent;

test("sequence policy compares keys and reports the original text", () => {
  const asks = { atom: "the user asks", key: "user asks", positive: true, exception: false };
  const unless = { atom: "user asks", positive: false, exception: true };
  const { groups } = analyzeSequences([limit([]), request([asks], 2, false), request([unless], 3, true)]);
  assert.equal(groups[0].status, "compatible");
  assert.deepEqual(groups[0].atoms, ["the user asks"]);
  const plain = { atom: "the user asks", positive: true, exception: false };
  const [unkeyed] = analyzeSequences([limit([]), request([plain], 2, false), request([unless], 3, true)]).groups;
  assert.equal(unkeyed.status, "conditional_conflict");
});
