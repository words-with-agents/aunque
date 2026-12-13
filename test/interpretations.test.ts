import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyzeInterpretations,
  frequencyViolation,
  inspectInterpretations,
  interpretationStatus,
} from "../src/interpretations.ts";
import { readInstructionTables, type InstructionRow } from "../src/tables.ts";

const source = { path: "guide.md", line: 3, column: 1 };
const related = { path: "orders.md", line: 7, column: 1 };
const origin = { scope: "release", rank: 1, source, start: 0, end: 30 };
const advance = { ...origin, kind: "advance", condition: "all stages requested" } as const;
function row(...steps: string[]): InstructionRow {
  return {
    ...origin,
    source: related,
    kind: "order",
    modality: "usual",
    condition: "new draft",
    startsAt: 2,
    steps: steps.map((text, start) => ({ text, source: related, start, end: start + text.length })),
    cells: [],
    headers: [],
  };
}

test("a necessary condition grants nothing and the usual sequence may be advisory", () => {
  const [pair] = analyzeInterpretations([advance], [row("Edit", "3", "4")]);
  assert.equal(pair.kind, "phase");
  assert.deepEqual(pair.source, source);
  assert.deepEqual(pair.related, related);
  assert.deepEqual(pair.witness, { reading: 0, scenario: "blocked" });
  assert.deepEqual(
    pair.readings.map((r) => r.decisions.map((d) => d.effective)),
    [
      [["guard", "sequence"], ["sequence"]],
      [["guard"], []],
    ],
  );
  assert.equal(
    interpretationStatus(pair, { sequence: "binding", satisfied: null }),
    "undetermined",
  );
  assert.equal(
    interpretationStatus(pair, { sequence: "binding", satisfied: false }),
    "conditional_conflict",
  );
  assert.equal(interpretationStatus(pair, { sequence: "usual", satisfied: false }), "compatible");
  assert.equal(interpretationStatus(pair, { sequence: "binding", satisfied: true }), "compatible");
  assert.equal(interpretationStatus(pair, { sequence: "usual", satisfied: true }), "compatible");
});

const limit = {
  ...origin,
  kind: "limit",
  identity: "same",
  action: "open",
  object: "session",
  maximum: 1,
  per: "round",
} as const;
const repeat = {
  ...origin,
  kind: "repeat",
  source: related,
  actor: "Ada",
  before: "editing",
  condition: "a check is needed",
  after: "the final draft",
} as const;
const bindings = [{ scope: origin.scope, actor: "Ada", action: "open", object: "session" }];
const repeated = row("Ada on the outline", "edit", "Ada again");

test("separates the identity of an actor from the two individual actions", () => {
  const results = analyzeInterpretations([limit, repeat], [repeated], { bindings });
  assert.equal(results.length, 2);
  assert.equal(results[0].condition, repeat.condition);
  assert.equal(results[1].request, repeated.condition);
  for (const pair of results) {
    assert.equal(pair.actor, "Ada");
    assert.equal(interpretationStatus(pair), "undetermined");
    assert.equal(
      interpretationStatus(pair, { sequence: "binding", load: "fresh", pass: "same" }),
      "conditional_conflict",
    );
    assert.equal(interpretationStatus(pair, { load: "fresh", pass: "different" }), "compatible");
    assert.equal(interpretationStatus(pair, { load: "reuse", pass: "same" }), "compatible");
    assert.equal(interpretationStatus(pair, { load: "fresh", pass: "unknown" }), "undetermined");
    assert.equal(interpretationStatus(pair, { load: "unknown", pass: "same" }), "undetermined");
    assert.deepEqual(pair.witness, { reading: 0, scenario: "fresh.same" });
    assert.deepEqual(
      pair.readings[0].decisions.map((d) => d.effective),
      [["guard", "sequence"], ["sequence"], ["guard"], []],
    );
  }
  assert.equal(
    interpretationStatus(results[1], { sequence: "usual", load: "fresh", pass: "same" }),
    "compatible",
  );
});

test("does not join unrelated steps, identities, objects, scopes or skipped stages", () => {
  for (const opts of [
    {},
    ...[{ actor: "Bo" }, { scope: "other" }, { action: "close" }, { object: "page" }].map(
      (change) => ({ bindings: [{ ...bindings[0], ...change }] }),
    ),
  ])
    assert.deepEqual(analyzeInterpretations([limit, repeat], [repeated], opts), []);
  const rows = [
    row("Ada", "Bo again"),
    row("Ada", "ask Ada"),
    row("Ada again", "Ada"),
    row("4", "3"),
    { ...repeated, scope: "other" },
    { ...row("3"), kind: "action" as const },
  ];
  assert.deepEqual(
    analyzeInterpretations([advance, limit, { ...repeat, scope: "other" }], rows, { bindings }),
    [],
  );
});

test("a named actor cannot be reassigned to another actor by a binding", () => {
  const named = { ...limit, action: "load", identity: "named" as const, object: "Bo" };
  const opts = { bindings: [{ ...bindings[0], action: "load", object: "Bo" }] };
  assert.deepEqual(analyzeInterpretations([named, repeat], [repeated], opts), []);
  const [pair] = analyzeInterpretations([named, { ...repeat, actor: "Bo" }], []);
  assert.equal(interpretationStatus(pair), "undetermined");
});

test("a stronger requirement overrides the guard only where they overlap", () => {
  const [pair] = analyzeInterpretations([advance], [{ ...row("3"), rank: 2 }]);
  assert.equal(pair.witness, undefined);
  assert.deepEqual(
    pair.readings[0].decisions.map((d) => d.suppressed),
    [["guard"], []],
  );
  assert.deepEqual(pair.readings[1].decisions[0].effective, ["guard"]);
  assert.equal(interpretationStatus(pair), "compatible");
});

test("a trace violation requires two events for the same actor within the same boundary", () => {
  const event = { actor: "Ada", pass: "red" };
  assert.equal(frequencyViolation(limit, [event, event]), 1);
  assert.equal(
    frequencyViolation(limit, [event, { ...event, actor: "Bo" }, { ...event, pass: "blue" }]),
    undefined,
  );
  assert.throws(() => frequencyViolation(limit, [event, { ...event, pass: "" }]));
});

test("an explicit count exceeding a named limit is a conflict without hypothetical links", () => {
  const named = { ...limit, identity: "named", object: "Ada" } as const;
  const count = {
    ...origin,
    source: related,
    kind: "occurrences" as const,
    action: "open",
    object: "Ada",
    per: "round",
    counts: [{ id: "red", count: 2 }],
  };
  const split = {
    ...count,
    counts: [
      { id: "red", count: 1 },
      { id: "blue", count: 1 },
    ],
  };
  const result = analyzeInterpretations(
    [named, count, split, { ...count, per: "session" }, { ...count, object: "Bo" }],
    [],
  );
  assert.equal(result.length, 2);
  assert.equal(interpretationStatus(result[0]), "conflict");
  assert.deepEqual(result[0].excess, { pass: "red", occurrence: 2 });
  assert.equal(interpretationStatus(result[1]), "compatible");
  assert.equal(result[1].witness, undefined);
});

test("requires a reviewed link for actions other than loading a named actor", () => {
  const named = { ...limit, identity: "named" as const, action: "delete", object: "Ada" };
  assert.deepEqual(analyzeInterpretations([named, repeat], [repeated]), []);
  const link = { scope: named.scope, actor: "Ada", action: "delete", object: "Ada" };
  assert.equal(analyzeInterpretations([named, repeat], [repeated], { bindings: [link] }).length, 2);
});

test("abstains when a guard could govern a phase transition", () => {
  for (const guard of ["If approved", "When ready", "Unless paused", "Only when signed"])
    assert.deepEqual(analyzeInterpretations([advance], [row("Review", guard, "3")]), []);
  const local = row("Review if approved", "Edit when ready", "3");
  assert.equal(analyzeInterpretations([advance], [local]).length, 1);
});

test("does not infer an unconditional jump or repeat past a standalone guard", () => {
  const rows = readInstructionTables(
    {
      id: "orders",
      kind: "instructions",
      holes: 0,
      source: related,
      text: [
        "| Request | Starts at | Required order |",
        "| --- | --- | --- |",
        "| Release | 2 | Review, after all stages are requested, then 3 |",
        "| Review | 2 | Ada on the outline, if a second review is needed, then Ada again |",
      ].join("\n"),
    },
    { scope: origin.scope, rank: origin.rank },
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(analyzeInterpretations([advance, limit], rows, { bindings }), []);
  assert.deepEqual(inspectInterpretations([limit], rows).unbound, []);
});

test("keeps repetitions before, but not after, a standalone guard", () => {
  const sequence = row(
    "Ada on the outline",
    "Bea on the outline",
    "Ada again",
    "only if a second review is needed",
    "Bea again",
  );
  const inspected = inspectInterpretations([limit], [sequence], { bindings });
  assert.deepEqual(inspected.pairs.map((pair) => pair.actor), ["Ada"]);
  assert.deepEqual(inspected.unbound, []);
  assert.deepEqual(inspectInterpretations([limit], [sequence]).unbound, [{ source, related }]);
});
