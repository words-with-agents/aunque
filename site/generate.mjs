// Run with Node 24 from the repository root to refresh the offline examples.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { analyzeProgram, compilePrompt, conflictProof, cycleProof, doctor } from "../src/index.ts";

const rail = {
  kind: "conflict",
  file: "disruptions.md",
  labels: ["Last train cancelled", "Refund accepted"],
  exception: "unless the passenger accepted a refund",
};
const travel = `# Missed connections
Check the ticket for onward connections.
If the last train is cancelled, send a hotel voucher.
Include the booking reference in the email.

# Refunds
If the passenger accepted a refund, never send a hotel voucher.`;
const release = `Before reviewing the package, build the package.
Before publishing the package, review the package.
Before building the package, publish the package.`;
const election = `If the recount is pending, never send a push alert.
Never send a push alert if the recount is pending.`;

// Connect the two Boolean inputs on the page to the compiler's case numbers.
function overlapProof(fixed, decisions) {
  const cases = decisions.map(
    ({ status }, i) =>
      `example : conflict ${Boolean(i & 1)} ${Boolean(i & 2)} = ${status === "conflict"} := by decide`,
  );
  return `
def conflict (A B : Bool) : Bool :=
  let i := A.toNat + 2 * B.toNat
  (review rules i true).1 == 2

theorem overlap (A B : Bool) :
    conflict A B = ${fixed ? "false" : "(A && B)"} := by
  cases A <;> cases B <;> decide

${cases.join("\n")}
`;
}

function analyze(path, text, expected) {
  const { nodes, coverage } = compilePrompt({
    id: path,
    kind: "prompt",
    source: { path, line: 1, column: 1 },
    text,
    holes: 0,
  });
  assert.equal(coverage.unresolved, 0);
  const { diagnostics } = doctor([{ path, text }]);
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    expected,
  );
  return { rules: nodes.filter((node) => node.kind === "directive"), ...analyzeProgram(nodes) };
}

function conflict(text, fixed) {
  const { rules, groups } = analyze(rail.file, text, fixed ? [] : ["logic.conflict"]);
  assert.equal(rules.length, 4);
  const group = groups.find((g) => g.indices.length === 2);
  const pair = group.indices.map((i) => rules[i]);
  assert.equal(pair[0].norm, "must");
  assert.equal(pair[1].norm, "mustNot");
  assert.deepEqual(
    group.atoms.map(({ clause, condition }) => rules[clause].conditions[condition].atom),
    pair.map((r) => r.conditions[0].atom),
  );
  const [a, b] = pair.map((r) => r.conditions[0].atom);
  assert.deepEqual(
    pair.map((r) => r.conditions.map(({ atom, positive }) => [atom, positive])),
    [
      fixed
        ? [
            [a, true],
            [b, false],
          ]
        : [[a, true]],
      [[b, true]],
    ],
  );
  assert.deepEqual(
    group.decisions.map((d) => d.status),
    ["gap", "clear", "clear", fixed ? "clear" : "conflict"],
  );
  return {
    text,
    lines: pair.map((r) => r.source.line),
    action: pair[0].action,
    cases: group.decisions.map(({ status, effective }) => ({
      status,
      lines: effective.map((id) => rules[id].source.line),
    })),
    proof: conflictProof(group) + overlapProof(fixed, group.decisions),
  };
}

function order(text, fixed) {
  const { rules, cycles } = analyze("release.md", text, fixed ? [] : ["logic.cycle"]);
  const steps = ["build the package", "review the package", "publish the package"];
  assert.equal(rules.length, fixed ? 2 : 3);
  rules.forEach(({ action, temporal, norm }, i) => {
    assert.equal(norm, "must");
    assert.equal(action, steps[i]);
    assert.equal(temporal.relation, "before");
    assert.equal(temporal.action, steps[(i + 1) % steps.length]);
  });
  const proof = fixed
    ? `theorem feasible : ∃ build review publish : Nat,
    build < review ∧ review < publish :=
  ⟨0, 1, 2, by decide⟩
`
    : cycleProof(cycles[0]);
  return { text, proof, lines: rules.map((r) => r.source.line) };
}

function duplicate(text, fixed) {
  const { rules, groups } = analyze("election.md", text, fixed ? [] : ["logic.duplicate"]);
  assert.equal(rules.length, fixed ? 1 : 2);
  for (const rule of rules) {
    assert.equal(rule.action, "send a push alert");
    assert.equal(rule.norm, "mustNot");
    assert.deepEqual(
      rule.conditions.map((c) => [c.atom, c.positive]),
      [["the recount is pending", true]],
    );
  }
  const proof =
    conflictProof(groups[0]) +
    `
def forbids (pending : Bool) : Bool :=
  rules.any fun r => r.norm == 1 && r.cases.contains pending.toNat

theorem alertPolicy (pending : Bool) :
    forbids pending = pending := by
  cases pending <;> decide
`;
  return { text, proof, tokens: encode(text).length, lines: rules.map((r) => r.source.line) };
}

const original = conflict(travel, false);
const corrected = travel.replace(
  original.action + ".",
  original.action + " " + rail.exception + ".",
);
const examples = [
  { ...rail, original, fixed: conflict(corrected, true) },
  {
    kind: "cycle",
    file: "release.md",
    original: order(release, false),
    fixed: order(release.slice(0, release.lastIndexOf("\n")), true),
  },
  {
    kind: "duplicate",
    file: "election.md",
    original: duplicate(election, false),
    fixed: duplicate(election.split("\n")[0], true),
  },
];
const output = examples.map((example) => "  " + JSON.stringify(example)).join(",\n");
writeFileSync(
  new URL("traces.js", import.meta.url),
  `// Generated by node site/generate.mjs\nwindow.traces = [\n${output}\n];\n`,
);
