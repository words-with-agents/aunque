import assert from "node:assert/strict";
import { test } from "node:test";
import { compilePrompt } from "../src/compiler.ts";
import { evaluateReadings } from "../src/reading-eval.ts";
import type { Norm } from "../src/logic.ts";
import {
  checkCases,
  type AbstainReason,
  type BenchCase,
  type GoldCondition,
  type GoldItem,
} from "../bench/schema.ts";
import { rate, scoreCases, toReadingReference, type Reader } from "../bench/score.ts";

type Part = [sentence: string, gold: AbstainReason | object];

const cond = (text: string, id: string, positive = true, exception = false): GoldCondition => ({
  text,
  id,
  positive,
  exception,
});
const rule = (
  norm: Norm,
  action: string,
  id: string,
  conditions: GoldCondition[] = [],
  more = {},
) => ({
  norm,
  shape: "static",
  action: { text: action, id },
  conditions,
  ...more,
});

function kase(id: string, parts: Part[], more: Partial<BenchCase> = {}): BenchCase {
  let text = "";
  const gold: GoldItem[] = [];
  for (const [sentence, item] of parts) {
    if (text) text += " ";
    const start = text.length;
    text += sentence;
    const body = typeof item === "string" ? { abstain: item } : item;
    gold.push({ start, end: text.length, ...body } as GoldItem);
  }
  return { id, split: "dev", source: { origin: "authored" }, text, gold, ...more };
}

const urgent = cond("urgent", "urgent");
const base = () =>
  kase("base", [
    ["If urgent, publish the draft.", rule("must", "publish the draft", "publish", [urgent])],
    [
      "Never remove the row unless archived.",
      rule("mustNot", "remove the row", "remove", [cond("archived", "archived", false, true)]),
    ],
    ["If urgent, send the report.", rule("must", "send the report", "send", [urgent])],
    ["Always run lint.", rule("must", "run lint", "lint", [], { frequency: "always" })],
    [
      "Before opening the box, check the label.",
      rule("must", "check the label", "check", [], {
        temporal: {
          relation: "before",
          action: { text: "open the box", id: "open" },
          event: false,
        },
      }),
    ],
    ["Never remove the row unless archived or locked.", "ambiguous"],
    ["Is the draft ready?", "question"],
  ]);

// Rewrite the compiled directives to stand in for a reader that makes one mistake.
function reader(edit: (node: any) => void): Reader {
  return (entry) => {
    const { nodes } = compilePrompt(entry);
    return {
      nodes: nodes.map((n) => (n.kind === "directive" ? (edit((n = structuredClone(n))), n) : n)),
    };
  };
}

const value = (r: { value: number | null }) => r.value;

test("a reading equal to the gold scores 1.0 everywhere it is defined", () => {
  const report = scoreCases([base()]);
  assert.equal(report.gold.rules, 5);
  assert.equal(report.detection.precision.value, 1);
  assert.equal(report.detection.recall.value, 1);
  for (const r of Object.values(report.structure).slice(0, 6)) assert.equal(value(r), 1);
  assert.equal(report.structure.inversions.k, 0);
  assert.equal(report.structure.droppedConditions.k, 0);
  assert.equal(report.structure.flippedExceptions.k, 0);
  assert.equal(report.identity.atoms.f1, 1);
  assert.equal(report.identity.atoms.falseMerges.k, 0);
  assert.equal(report.identity.actions.f1, null);
  assert.equal(report.abstention.selectivePrecision.value, 1);
  assert.equal(report.abstention.coverage.value, 1);
  assert.equal(report.abstention.correct.value, 1);
  assert.equal(report.abstention.unnecessary.k, 0);
  const [low, high] = [report.detection.recall.lo!, report.detection.recall.hi!];
  assert.ok(low > 0.5 && low < 1 && high === 1);
});

test("a flipped norm is an inversion and costs selective precision", () => {
  const report = scoreCases(
    [base()],
    reader((n) => n.action === "publish the draft" && (n.norm = "mustNot")),
  );
  assert.equal(report.detection.recall.value, 1);
  assert.equal(report.structure.norm.k, 4);
  assert.equal(report.structure.inversions.k, 1);
  assert.equal(report.structure.exact.k, 4);
  assert.equal(report.abstention.selectivePrecision.k, 4);
  assert.equal(report.abstention.selectivePrecision.n, 5);
});

test("reading a prohibition as permission loses norm credit without a must/mustNot inversion", () => {
  const report = scoreCases(
    [base()],
    reader((n) => n.norm === "mustNot" && (n.norm = "may")),
  );
  assert.equal(report.structure.norm.k, 4);
  assert.equal(report.structure.inversions.k, 0);
});

test("one atom written two ways is a missed merge, not a wrong guard", () => {
  const report = scoreCases(
    [base()],
    reader((n) => {
      if (n.action === "send the report") n.conditions[0].atom = "it is urgent";
    }),
  );
  const { atoms } = report.identity;
  assert.equal(atoms.missedMerges.k, 1);
  assert.equal(atoms.falseMerges.k, 0);
  assert.equal(atoms.precision.value, null);
  assert.equal(atoms.recall.value, 0);
  assert.equal(report.structure.guard.value, 1);
});

test("two different atoms written alike are a false merge", () => {
  const merged = kase("merged", [
    [
      "If urgent, publish the draft.",
      rule("must", "publish the draft", "publish", [cond("urgent request", "request")]),
    ],
    [
      "If urgent, send the report.",
      rule("must", "send the report", "send", [cond("urgent outage", "outage")]),
    ],
  ]);
  const { atoms } = scoreCases([merged]).identity;
  assert.equal(atoms.falseMerges.k, 1);
  assert.equal(atoms.missedMerges.k, 0);
  assert.equal(atoms.precision.value, 0);
  assert.equal(atoms.recall.value, null);
});

test("a scope kept inside the action is not a dropped condition", () => {
  const read = (action: string) =>
    scoreCases(
      [
        kase("scope", [
          ["Use tabs in test files.", rule("must", "use tabs", "p", [cond("the file is a test file", "a")])],
        ]),
      ],
      reader((n) => ((n.action = action), (n.conditions = []))),
    ).structure;
  const kept = read("use tabs in test files");
  assert.equal(kept.droppedConditions.k, 0);
  assert.equal(kept.guard.k, 0);
  for (const action of ["use tabs", "use tabs immediately", "use tabs in source code"])
    assert.equal(read(action).droppedConditions.k, 1, action);
});

test("a dropped condition and a flipped exception are counted apart from the norm", () => {
  const dropped = scoreCases(
    [base()],
    reader((n) => {
      if (n.action === "publish the draft") n.conditions = [];
    }),
  );
  assert.equal(dropped.structure.droppedConditions.k, 1);
  assert.equal(dropped.structure.guard.k, 4);
  assert.equal(dropped.structure.norm.value, 1);
  const flipped = scoreCases(
    [base()],
    reader((n) => {
      if (n.action === "remove the row") n.conditions[0].exception = false;
    }),
  );
  assert.equal(flipped.structure.flippedExceptions.k, 1);
  assert.equal(flipped.structure.guard.value, 1);
});

test("abstaining where the gold abstains is correct, and a reading there is a false positive", () => {
  const report = scoreCases([base()]);
  assert.equal(report.abstention.correctByReason.ambiguous.k, 1);
  assert.equal(report.abstention.correctByReason.question.k, 1);
  const answered = scoreCases([base()], (entry) => {
    const { nodes } = compilePrompt(entry);
    return {
      nodes: nodes.map((n) =>
        n.kind === "unresolved" && n.reason === "ambiguous"
          ? {
              ...compilePrompt({ ...entry, text: "Always run lint." }).nodes[0],
              ...n,
              kind: "directive" as const,
              action: "remove the row",
              norm: "mustNot" as const,
              conditions: [],
              branches: [],
            }
          : n,
      ),
    };
  });
  assert.equal(answered.abstention.correctByReason.ambiguous.k, 0);
  assert.equal(answered.detection.precision.n, 6);
  assert.equal(answered.detection.precision.k, 5);
});

test("abstaining on a gold rule is unnecessary, counted by the reader's reason", () => {
  const ship = kase("ship", [
    ["Always run lint.", rule("must", "run lint", "lint", [], { frequency: "always" })],
    [
      "Ship it only if tests pass and review is done.",
      rule("mustNot", "ship it", "ship", [
        cond("tests pass", "tests", false),
        cond("review is done", "review", false),
      ]),
    ],
  ]);
  const report = scoreCases([ship]);
  assert.equal(report.abstention.unnecessary.k, 1);
  assert.deepEqual(report.abstention.unnecessary.byReason, {
    ambiguous: 1,
    question: 0,
    dynamic: 0,
    unsupported: 0,
  });
  assert.equal(report.abstention.coverage.k, 1);
  assert.equal(report.abstention.coverage.n, 2);
  assert.equal(report.abstention.selectivePrecision.value, 1);
  assert.equal(report.detection.recall.value, 0.5);
});

test("conflicts are scored as pairs across the cases of a group", () => {
  const first = kase("a", [
    ["If urgent, publish the draft.", rule("must", "publish the draft", "publish", [urgent])],
  ]);
  const second = kase("b", [
    [
      "If urgent, do not publish the draft.",
      rule("mustNot", "publish the draft", "publish", [urgent]),
    ],
  ]);
  const ref = (c: string) => ({ case: c, item: 0 });
  const group = (conflicts: [ReturnType<typeof ref>, ReturnType<typeof ref>][]) => [
    { ...first, groups: [{ id: "g", cases: ["a", "b"], conflicts }] },
    second,
  ];
  const found = scoreCases(group([[ref("a"), ref("b")]])).conflicts;
  assert.deepEqual([found.tp, found.fp, found.fn], [1, 0, 0]);
  const unlisted = scoreCases(group([])).conflicts;
  assert.deepEqual([unlisted.tp, unlisted.fp, unlisted.fn], [0, 1, 0]);
  const unread = scoreCases(
    group([[ref("a"), ref("b")]]),
    reader((n) => n.norm === "mustNot" && (n.norm = "must")),
  ).conflicts;
  assert.deepEqual([unread.tp, unread.fp, unread.fn], [0, 0, 1]);

  const real = { repo: "x/y", path: "AGENTS.md", commit: "c", license: "MIT", url: "u" };
  const mixed = scoreCases(group([[ref("a"), ref("b")]]).map((c) => ({ ...c, source: real })));
  assert.deepEqual(mixed.conflicts.bySource.real, { tp: 1, fp: 0, fn: 0 });
  assert.deepEqual(mixed.conflicts.bySource.authored, { tp: 0, fp: 0, fn: 0 });
  assert.deepEqual(mixed.shapes.real, { static: 2 });
  assert.deepEqual(mixed.shapes.authored, {});
  const split = scoreCases([{ ...first, source: real }, second]);
  assert.deepEqual(split.shapes, { all: { static: 2 }, real: { static: 1 }, authored: { static: 1 } });
});

test("a shape is required on dev, checked when present, and optional on test", () => {
  const c = base();
  const bare = (split: "dev" | "test", shape?: string) => ({
    ...c,
    split,
    gold: c.gold.map((g) => ({ ...g, shape })),
  });
  assert.throws(() => checkCases([bare("dev") as never]), /shape/);
  assert.throws(() => checkCases([bare("dev", "sometimes") as never]), /shape/);
  checkCases([bare("test") as never]);
  assert.throws(() => checkCases([bare("test", "sometimes") as never]), /shape/);
});

test("references let the evaluator score a reader on a case", () => {
  const c = base();
  const compiled = compilePrompt({
    id: c.id,
    kind: "prompt",
    text: c.text,
    source: { path: "base.md", line: 1, column: 1 },
    holes: 0,
  });
  const reference = toReadingReference(c, compiled);
  assert.equal(reference.length, compiled.nodes.length);
  assert.equal(reference.filter((r) => r.expected).length, 5);
  const nodes = compiled.nodes.map((node, index) => ({
    index,
    status: node.kind === "directive" ? "proposed" : "classified",
    labels: [],
    ...(node.kind === "directive" && { proposal: node }),
  }));
  const [result] = evaluateReadings(reference, [{ nodes, usage: { calls: 0, tokens: 0 } }]);
  assert.equal(result.coverage, 1);
});

test("annotations that would skew the scores are rejected", () => {
  const c = base();
  assert.throws(
    () => checkCases([{ ...c, gold: [{ ...c.gold[0], end: c.text.length + 1 }] }]),
    /range/,
  );
  assert.throws(
    () => checkCases([{ ...c, gold: [c.gold[0], { ...c.gold[1], start: c.gold[0].start }] }]),
    /overlapping/,
  );
  assert.throws(
    () =>
      checkCases([{ ...c, source: { repo: "x", path: "y", commit: "z", license: "", url: "u" } }]),
    /license/,
  );
  assert.throws(() => checkCases([c, c]), /unique/);
  assert.equal(rate(0, 0).value, null);
  assert.ok(Math.abs(rate(8, 10).lo! - 0.4902) < 1e-3);
});

test("shared objects do not earn exact action or temporal credit", () => {
  const report = scoreCases(
    [base()],
    reader((n) => {
      if (n.action === "publish the draft") n.action = "delete the draft";
      if (n.temporal) n.temporal.action = "close the box";
    }),
  );
  assert.equal(report.detection.recall.k, 5);
  assert.equal(report.structure.action.k, 4);
  assert.equal(report.structure.order.k, 4);
  assert.equal(report.abstention.selectivePrecision.k, 3);
});

test("guard comparison rejects oversized truth tables", () => {
  const conditions = Array.from({ length: 17 }, (_, i) => cond("flag" + i, "flag" + i));
  const item = kase("large", [["Always run lint.", rule("must", "run lint", "lint", conditions)]]);
  assert.throws(() => scoreCases([item]), /at most 16 distinct atoms/);
});
