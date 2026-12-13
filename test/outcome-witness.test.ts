import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeConflicts, analyzeProgram, compilePrompt, doctor } from "../src/index.ts";

const file = { path: "hidden.md", text: "If tests pass, merge.\nIf tests fail, never merge." };

function rules(text: string) {
  return compilePrompt({
    id: "private",
    kind: "instructions",
    source: { path: file.path, line: 1, column: 1 },
    text,
    holes: 0,
  }).nodes.filter((node) => node.kind === "directive");
}

test("asks whether success and failure can both hold without changing the policy", () => {
  const { groups, diagnostics } = analyzeProgram(rules(file.text));
  assert.deepEqual(
    groups[0].decisions.map((d) => d.status),
    ["gap", "clear", "clear", "conflict"],
  );
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["logic.uncertainOutcome"],
  );
  assert.deepEqual(analyzeConflicts(rules(file.text)).diagnostics, diagnostics);
  const report = doctor([file], { semantics: {} });
  assert.deepEqual(doctor([file]).diagnostics, report.diagnostics);
  assert.equal(report.diagnostics.length, 1);
  const [hit] = report.diagnostics;
  assert.equal(hit.code, "logic.uncertainOutcome");
  assert.deepEqual([hit.source.line, hit.related?.line], [1, 2]);
  assert.doesNotMatch(JSON.stringify(report), /hidden|tests|merge/);
});

test("prefers a later witness for the same pair, keeping distinct pairs separate", () => {
  const items = rules("If CI succeeds, merge. If CI fails, never merge. If CI fails, merge.");
  items[1].conditions[0].anyOf = 0;
  items[1].conditions.push({ atom: "urgent", positive: true, exception: false, anyOf: 0 });
  const result = analyzeProgram(items);
  assert.deepEqual(
    result.diagnostics.map((d) => d.code),
    ["logic.conflict", "logic.conflict"],
  );
  const [immediate, replaced] = result.diagnostics;
  assert.equal(immediate.code, "logic.conflict");
  assert.equal(replaced.code, "logic.conflict");
  assert.equal(immediate.witness?.scenario, 2);
  assert.deepEqual(replaced.witness, { group: 0, scenario: 5, values: [true, false, true] });
});

test("checks one subject at a time and leaves nonmatching states independent", () => {
  for (const [lhs, rhs, uncertain] of [
    ["the job passes", "the job fails", true],
    ["build fails", "build succeeds", true],
    ["tests fail", "tests succeed", true],
    ["not tests pass", "tests fail", false],
    ["build passes", "CI fails", false],
    ["build passes", "build exists", false],
    ["Lint passes", "lint fails", false],
  ] as const) {
    const { diagnostics } = analyzeProgram(
      rules("If " + lhs + ", publish. If " + rhs + ", never publish."),
    );
    assert.equal(diagnostics[0].code, uncertain ? "logic.uncertainOutcome" : "logic.conflict", lhs);
  }
});

test("does not mistake branch identities for subject outcomes", () => {
  const items = rules(file.text);
  items[0].conditions.push({ atom: "CI succeeds", positive: true, exception: false });
  items[1].branches = [{ source: { path: "CI fails", line: 1, column: 1 }, when: true }];
  assert.equal(analyzeProgram(items).diagnostics[0].code, "logic.uncertainOutcome");
  items[1].conditions[0].atom = "checks fail";
  assert.equal(analyzeProgram(items).diagnostics[0].code, "logic.conflict");
});
