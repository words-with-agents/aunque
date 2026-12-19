import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  analyzeProgram,
  approveDirective,
  compilePrompt,
  coordinateSkill,
  evaluateReadings,
  leanCheck,
  type Decision,
  type ReadingReference,
} from "../src/index.ts";

const entry = {
  id: "draft",
  kind: "skill",
  text: `Publish the draft only when this draft is approved.
If urgent, publish the draft.
A draft is a work in progress.`,
  source: { path: "SKILL.md", line: 1, column: 1 },
  holes: 0,
};

const reference: ReadingReference[] = [
  {
    index: 0,
    expected: {
      action: "publish the draft",
      norm: "mustNot",
      conditions: [{ atom: "this draft is approved", positive: false, exception: false }],
    },
  },
  { index: 1, expected: null }, // Already compiled locally.
  { index: 2, expected: null }, // Description.
];

function run(batchSize: 1 | 4) {
  return coordinateSkill(entry, {
    consent: true,
    batchSize,
    models: {
      plan: "planner",
      classify: "small",
      escalate: "reader",
      propose: "formalizer",
      challenge: "reviewer",
    },
    maxCalls: 10,
    maxTokens: 50000,
    maxOutputTokens: 512,
    countTokens: (text) => Buffer.byteLength(text),
    async provide(task) {
      if (task.stage === "plan") return JSON.stringify({ checks: ["conditions"], tools: [] });
      if (task.stage === "classify") {
        assert.ok(Array.isArray(task.items));
        return JSON.stringify(
          task.items.map(({ id, text }) => ({
            id,
            labels: id === 0 ? ["prohibition", "condition"] : ["fact"],
            evidence: text,
          })),
        );
      }
      assert.ok(task.stage === "propose" || task.stage === "challenge");
      assert.equal(task.text, "Publish the draft only when this draft is approved.");
      return JSON.stringify({
        norm: "mustNot",
        action: "Publish the draft",
        conditions: [{ atom: "this draft is approved", positive: false, exception: false }],
      });
    },
  });
}

test("grouping the fact and the restriction saves a call without dropping the restriction", async () => {
  const [single, batch] = evaluateReadings(reference, [await run(1), await run(4)]);
  for (const result of [single, batch]) {
    assert.equal(result.coverage, 1);
    assert.equal(result.falsePositives, 0);
    assert.equal(result.tokensPerFaithful, result.tokens);
  }
  assert.equal(batch.calls, 4);
  assert.equal(single.calls, 5);
  assert.ok(batch.tokens < single.tokens);
});

// Scenarios vary approved first, then urgent. Approval alone never requires publication.
const outcomes: Pick<Decision, "status" | "effective">[] = [
  { status: "clear", effective: ["0"] },
  { status: "gap", effective: [] },
  { status: "conflict", effective: ["0", "1"] },
  { status: "clear", effective: ["1"] },
];

test("only the approved reading exposes the urgent, unapproved draft", async (t) => {
  const { nodes } = compilePrompt(entry);
  const reading = await run(4);
  const { proposal } = reading.nodes[0];
  assert.ok(proposal);
  assert.deepEqual(analyzeProgram(nodes).diagnostics, []);
  assert.equal(evaluateReadings(reference, [reading])[0].faithful, 1);
  nodes[0] = approveDirective(proposal, entry, { approved: true });
  const { diagnostics, groups } = analyzeProgram(nodes);
  assert.equal(diagnostics.length, 1);
  const [finding] = diagnostics;
  assert.equal(finding.code, "logic.conflict");
  assert.deepEqual(finding.witness?.values, [false, true]);
  const [{ policy, decisions }] = groups;
  assert.deepEqual(
    decisions.map(({ status, effective }) => ({ status, effective })),
    outcomes,
  );

  await t.test("Lean rejects the changed verdict at case 2", { skip: !process.env.LEAN }, () => {
    function check(input: string) {
      assert.doesNotMatch(input, /draft|approved|urgent|publish/);
      return spawnSync(process.env.LEAN!, ["--stdin"], {
        input,
        encoding: "utf8",
        timeout: 120000,
      });
    }
    const good = check(leanCheck(policy, outcomes));
    assert.equal(good.status, 0, good.stdout + good.stderr);
    const changed = structuredClone(outcomes);
    changed[2].status = "clear";
    const bad = check(leanCheck(policy, changed));
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /review rules 2 true = \(0, \[0, 1\]\)\s+is false/);
  });
});
