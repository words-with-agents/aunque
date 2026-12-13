import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import type { ClauseCondition } from "../src/clauses.ts";
import { compilePrompt } from "../src/compiler.ts";
import { analyzeConflicts } from "../src/conflicts.ts";
import { leanCheck } from "../src/lean.ts";
import { analyzeProgram, cycleProof } from "../src/policy.ts";

function rule(text: string, conditions: ClauseCondition[] = [], rank = 0) {
  const { nodes } = compilePrompt(
    {
      id: "private",
      kind: "prompt",
      text,
      holes: 0,
      source: { path: "plan.md", line: 1, column: 1 },
    },
    { rank },
  );
  const [node] = nodes;
  assert.equal(node.kind, "directive");
  return { ...node, conditions };
}

function atom(name: string, anyOf?: number, positive = true, exception = false) {
  return { atom: name, positive, exception, anyOf };
}

test("requires every group and each standalone condition, with one witness per pair", () => {
  const conditions = [
    atom("ready", 0),
    atom("blocked", 3, false),
    atom("signed", 0),
    atom("waived", undefined, false, true),
    atom("urgent", 3),
  ];
  const {
    groups: [group],
    diagnostics,
  } = analyzeConflicts([rule("Publish.", conditions), rule("Never publish.")]);
  assert.equal(group.policy.rules.length, 2);
  assert.equal(group.decisions.length, 32);
  for (const [i, decision] of group.decisions.entries()) {
    const active = (i & 1 || i & 4) && (!(i & 2) || i & 16) && !(i & 8);
    assert.equal(decision.status, active ? "conflict" : "clear", String(i));
  }
  assert.equal(diagnostics.length, 1);
  assert.deepEqual(diagnostics[0].witness?.values, [true, false, false, false, false]);
});

test("reusing group zero across rules keeps authority local to the overlap", () => {
  const inputs = [
    rule("Publish.", [atom("ready", 0), atom("signed", 0)]),
    rule("Never publish.", [atom("ready", 0, false), atom("signed", 0, false)], 1),
  ];
  const [group] = analyzeProgram(inputs).groups;
  assert.deepEqual(
    group.decisions.map((d) => d.effective),
    [["1"], ["1"], ["1"], ["0"]],
  );
  assert.deepEqual(
    group.decisions.map((d) => d.suppressed),
    [[], ["0"], ["0"], []],
  );
  assert.equal(analyzeConflicts(inputs, { maxAtoms: 1 }).diagnostics[0].code, "logic.limit");
});

const order = rule("Before saving, review.", [atom("ready", 0), atom("signed", 0)]);
const reverse = rule("Before reviewing, save.");
const block = rule("Never save.", [atom("ready", 0), atom("paused", 0)], 1);

test("an order cycle needs one true alternative and no active override", () => {
  const [cycle] = analyzeProgram([order, reverse, block]).cycles;
  assert.deepEqual(cycle.values, [false, true, false]);
  assert.deepEqual(
    analyzeProgram([order, reverse, { ...block, conditions: order.conditions }]).cycles,
    [],
  );
});

test(
  "Lean checks both alternative guards, including the blocker",
  { skip: !process.env.LEAN },
  () => {
    const [cycle] = analyzeProgram([order, reverse, block]).cycles;
    const [group] = analyzeProgram([order, rule("Never review.")]).groups;
    const clear = { status: "clear" as const, effective: ["1"] };
    const conflict = { status: "conflict" as const, effective: ["0", "1"] };
    const policy = leanCheck(group.policy, [clear, conflict, conflict, conflict]);
    for (const [values, expected] of [
      [cycle.values, 0],
      [[false, false, false], 1],
      [[true, true, false], 1],
    ] as const) {
      const input = policy + cycleProof({ ...cycle, values: [...values] });
      assert.doesNotMatch(input, /private|ready|signed|paused/);
      const result = spawnSync(process.env.LEAN!, ["--stdin"], {
        input,
        encoding: "utf8",
        timeout: 120000,
      });
      assert.equal(result.status, expected, result.stdout + result.stderr);
      if (expected) assert.match(result.stdout, /decide/);
    }
  },
);
