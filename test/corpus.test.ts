import assert from "node:assert/strict";
import { test } from "node:test";
import { compilePrompt } from "../src/compiler.ts";
import { samples, type Reading } from "./fixtures/directives.ts";
import { fixture, grade, measure } from "./fixtures/evaluate.ts";

test("reports separate English and Spanish counts against fixed answers", (t) => {
  assert.equal(new Set(samples.map(([, text]) => text)).size, 60);
  for (const lang of ["en", "es"]) {
    const results = measure(
      samples.filter(([language]) => language === lang),
      compilePrompt,
    );
    t.diagnostic(JSON.stringify({ lang, ...results }));
    assert.equal(results.positive, 20);
    assert.equal(results.negative, 10);
    assert.equal(results.exact + results.wrong + results.review + results.miss, results.positive);
    assert.equal(results.clear + results.falseAlarm + results.falsePositive, results.negative);
    assert.equal(results.falsePositive, 0);
    assert.equal(results.wrong, 0);
    assert.ok(results.exact >= 15, "recognize at least three quarters of this synthetic set");
  }
});

test("changes in force, guards, order and extra actions cannot earn credit", () => {
  const entry = fixture("If approved, publish the agenda.");
  const answer = compilePrompt(entry);
  const actual = answer.nodes.find((node) => node.kind === "directive");
  assert.ok(actual);
  const expected: Reading[] = [
    { norm: "must", action: "publish the agenda", guard: ["approved", true, false] },
  ];
  const check = (nodes: typeof answer.nodes) => grade(expected, { nodes, diagnostics: [] });
  assert.equal(check([actual]), "exact");
  assert.equal(check([{ ...actual, norm: "may" }]), "wrong");
  assert.equal(check([{ ...actual, conditions: [] }]), "wrong");
  assert.equal(
    check([{ ...actual, conditions: [{ ...actual.conditions[0], positive: false }] }]),
    "wrong",
  );
  assert.equal(
    check([{ ...actual, conditions: [{ ...actual.conditions[0], exception: true }] }]),
    "wrong",
  );
  assert.equal(check([actual, actual]), "wrong");
  assert.equal(check([]), "miss");
  assert.equal(grade([], answer), "falsePositive");
  const review = {
    nodes: [],
    diagnostics: [
      {
        code: "compiler.review",
        source: entry.source,
        severity: "warning" as const,
        message: "Check the condition.",
      },
    ],
  };
  assert.equal(grade(expected, review), "review");
  assert.equal(grade([], review), "falseAlarm");
  const instruction = {
    ...actual,
    conditions: [],
    temporal: { relation: "after" as const, action: "review the draft", event: false },
  };
  assert.equal(
    grade([{ norm: "must", action: actual.action, time: ["before", "review the draft", false] }], {
      nodes: [instruction],
      diagnostics: [],
    }),
    "wrong",
  );
});
