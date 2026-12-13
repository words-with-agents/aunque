import assert from "node:assert/strict";
import test from "node:test";
import { analyzeSequences } from "../src/sequence-policy.ts";
import type { SequenceEvent } from "../src/sequences.ts";

const source = (line: number) => ({ path: "guide.md", line, column: 1 });
const base = {
  entryId: "guide",
  scope: "review",
  rank: 1,
  action: "load",
  object: "Ada",
  per: "pass",
  conditions: [],
  additive: false,
};
const limit = {
  ...base,
  kind: "limit",
  identity: "named",
  maximum: 1,
  source: source(1),
  start: 0,
  end: 9,
} satisfies SequenceEvent;
const first = {
  ...base,
  kind: "occurrences",
  counts: [{ id: "A", count: 1 }],
  source: source(2),
  start: 10,
  end: 19,
} satisfies SequenceEvent;
const again = { ...first, additive: true, source: source(3), start: 20, end: 29 };
const approved = { atom: "approved", positive: true, exception: false };
const unless = { ...approved, positive: false, exception: true };

test("ties the second action to a prior request and one interval, even when the limit comes last", () => {
  const { groups } = analyzeSequences([again, first, { ...limit, start: 30, end: 39 }]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].status, "conflict");
  assert.deepEqual(groups[0].witness, {
    source: source(1),
    first: source(2),
    related: source(3),
    values: [],
    scenario: 0,
  });
  assert.deepEqual(groups[0].decisions[0].effective, ["0", "1"]);
});

test("keeps all three guards in one assignment and exposes an exception witness", () => {
  const critical = { ...approved, atom: "critical" };
  const draft = { ...approved, atom: "draft" };
  const [group] = analyzeSequences([
    { ...limit, conditions: [critical] },
    { ...first, conditions: [draft] },
    { ...again, conditions: [unless] },
  ]).groups;
  assert.equal(group.status, "conditional_conflict");
  assert.deepEqual(group.atoms, ["critical", "draft", "approved"]);
  assert.deepEqual(group.witness?.values, [true, true, false]);
  assert.deepEqual(
    group.decisions.map((d) => d.status),
    ["gap", "clear", "clear", "conflict", "gap", "clear", "gap", "clear"],
  );
  const [exclusive] = analyzeSequences([
    limit,
    { ...first, conditions: [approved] },
    { ...again, conditions: [unless] },
  ]).groups;
  assert.equal(exclusive.status, "compatible");
  assert.equal(exclusive.witness, undefined);
});

test("takes a second action only from an explicit repeat of the same event", () => {
  for (const change of [
    { scope: "other" },
    { entryId: "other" },
    { action: "read" },
    { per: "session" },
    { object: "Bo" },
    { counts: [{ id: "B", count: 1 }] },
    { start: 5, end: 9 },
    { additive: false },
  ])
    assert.deepEqual(analyzeSequences([limit, first, { ...again, ...change }]).groups, []);
  assert.deepEqual(analyzeSequences([limit, again, { ...again, start: 30, end: 39 }]).groups, []);
  const [group] = analyzeSequences([
    { ...limit, entryId: "other" },
    { ...first, counts: [...first.counts, { id: "B", count: 1 }] },
    { ...again, counts: [{ id: "B", count: 1 }] },
  ]).groups;
  assert.equal(group.status, "conflict");
});

test("uses a reviewed actor link only for the matching role, action and scope", () => {
  const role = { ...limit, identity: "same" as const, object: "reviewer" };
  const input = [role, first, again];
  const link = { scope: "review", object: "reviewer", action: "load", actor: "Ada" };
  const { groups } = analyzeSequences(input, { bindings: [link] });
  assert.equal(groups[0].status, "conflict");
  for (const change of [
    { scope: "other" },
    { object: "editor" },
    { action: "open" },
    { actor: "Bo" },
  ]) {
    const { groups, unbound } = analyzeSequences(input, { bindings: [{ ...link, ...change }] });
    assert.deepEqual(groups, []);
    assert.deepEqual(unbound, [{ source: source(1), related: source(3) }]);
  }
});

test("combines complementary branches and preserves a source for each witness", () => {
  const [group] = analyzeSequences([
    limit,
    first,
    { ...again, conditions: [approved] },
    { ...again, conditions: [unless], start: 30, end: 39, source: source(4) },
  ]).groups;
  assert.equal(group.status, "conflict");
  assert.deepEqual(group.witness?.values, [false]);
  assert.deepEqual(group.witness?.related, source(4));
  assert.deepEqual(
    group.decisions.map((d) => d.effective),
    [
      ["0", "2"],
      ["0", "1"],
    ],
  );
  assert.deepEqual(group.evidence[1], { source: source(3), first: source(2) });
});

test("requires both contributors to support the asserted authority", () => {
  for (const [a, b] of [
    [0, 1],
    [1, 0],
    [2, 2],
  ]) {
    const [group] = analyzeSequences([limit, { ...first, rank: a }, { ...again, rank: b }]).groups;
    assert.equal(group.status, "compatible");
    assert.deepEqual(group.decisions[0].suppressed, a === 2 ? ["0"] : ["1"]);
  }
  const [group] = analyzeSequences([
    limit,
    first,
    again,
    { ...limit, rank: 2, conditions: [approved] },
  ]).groups;
  assert.equal(group.status, "conditional_conflict");
  assert.deepEqual(group.witness?.values, [false]);
  assert.deepEqual(group.decisions[1].suppressed, ["2"]);
});

test("subsumes a direct pair only when evaluating a joint policy", () => {
  const twice = { ...first, counts: [{ id: "A", count: 2 }] };
  assert.deepEqual(analyzeSequences([limit, twice]).groups, []);
  const mixed = analyzeSequences([limit, twice, first, again]);
  assert.deepEqual(mixed.subsumed, [{ source: source(1), related: source(2) }]);
  assert.equal(mixed.groups[0].status, "conflict");
  const stronger = { ...limit, rank: 2, conditions: [approved] };
  const partial = analyzeSequences([limit, twice, stronger]);
  assert.deepEqual(partial.subsumed, mixed.subsumed);
  assert.equal(partial.groups[0].status, "conditional_conflict");
  assert.deepEqual(partial.groups[0].witness?.values, [false]);
  const [direct] = analyzeSequences([limit, { ...twice, conditions: [approved] }]).groups;
  assert.equal(direct.status, "conditional_conflict");
  assert.equal(direct.witness?.first, undefined);
  assert.deepEqual(direct.witness?.values, [true]);
  const [cap] = analyzeSequences([{ ...limit, conditions: [unless] }, twice]).groups;
  assert.deepEqual(cap.witness?.values, [false]);
});

test("reports the cap location when the condition or composition budget is exhausted", () => {
  const conditions = Array.from({ length: 9 }, (_, i) => ({ ...approved, atom: String(i) }));
  for (const events of [
    [limit, first, { ...again, conditions }],
    [limit, ...Array(17).fill(first), ...Array(17).fill(again)],
    [limit, ...Array(257).fill(first), again],
  ]) {
    const { limited, groups } = analyzeSequences(events);
    assert.deepEqual(limited, [source(1)]);
    assert.deepEqual(groups, []);
  }
});

test("keeps a second interval's direct excess and reports each missing identity once", () => {
  const split = { ...first, counts: [...first.counts, { id: "B", count: 2 }] };
  const events = [limit, split, again];
  const result = analyzeSequences(events);
  assert.equal(result.groups[0].status, "conflict");
  assert.deepEqual(result.subsumed, []);
  const role = { ...limit, identity: "same" as const, object: "reviewer" };
  assert.deepEqual(analyzeSequences([role, split, again]).unbound, []);
  assert.deepEqual(
    analyzeSequences([role, first, again, { ...split, counts: [{ id: "A", count: 2 }] }]).unbound,
    [],
  );
});

test("replaces a direct pair only after both excessive intervals have a policy", () => {
  const twice = {
    ...first,
    counts: [
      { id: "A", count: 2 },
      { id: "B", count: 2 },
    ],
  };
  const partial = analyzeSequences([limit, twice, first, again]);
  assert.deepEqual(partial.subsumed, []);
  const both = analyzeSequences([limit, twice, { ...limit, conditions: [approved], rank: 2 }]);
  assert.equal(both.groups.length, 2);
  assert.deepEqual(both.subsumed, [{ source: limit.source, related: twice.source }]);
});

test("keeps alternatives local to each premise of a repeated action", () => {
  const alternative = (atom: string) => ({ ...approved, atom, anyOf: 0 });
  const [group] = analyzeSequences([
    limit,
    { ...first, conditions: [alternative("ready"), alternative("signed")] },
    { ...again, conditions: [alternative("urgent"), alternative("approved")] },
  ]).groups;
  assert.deepEqual(group.atoms, ["ready", "signed", "urgent", "approved"]);
  assert.deepEqual(group.witness?.values, [true, false, true, false]);
  assert.deepEqual(
    group.decisions.flatMap((d, i) => (d.status === "conflict" ? [i] : [])),
    [5, 6, 7, 9, 10, 11, 13, 14, 15],
  );
});
