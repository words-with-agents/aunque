import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeClauses } from "../src/clauses.ts";
import { analyzeConflicts, conflictProof, type ReviewedRelation } from "../src/conflicts.ts";

function read(text: string, id = "guide") {
  return analyzeClauses({
    id,
    text,
    kind: "instructions",
    source: { path: "guide.md", line: 2, column: 1 },
    holes: 0,
  }).clauses;
}

test("reports both locations and a single satisfying assignment per conflicting pair", () => {
  const text =
    "If approved, publish the report.\nDo not publish the report unless ready.\nPublish the report when signed.";
  const { groups, diagnostics } = analyzeConflicts(read(text));
  assert.equal(groups.length, 1);
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["logic.conflict", "logic.conflict"],
  );
  assert.deepEqual(diagnostics[0].witness, { group: 0, scenario: 1, values: [true, false, false] });
  assert.equal(diagnostics[0].source.line, 2);
  assert.equal(diagnostics[0].related?.line, 3);
  assert.equal(groups[0].decisions[1].status, "conflict");
  assert.deepEqual(groups[0].atoms, [
    { clause: 0, condition: 0 },
    { clause: 1, condition: 0 },
    { clause: 2, condition: 0 },
  ]);
  assert.doesNotMatch(
    JSON.stringify({ groups, diagnostics }),
    /approved|signed|report|ready|publish/,
  );
});

test("keeps mutually exclusive Spanish instructions and unrelated actions separate", () => {
  const text =
    "Si hay aprobación, publica el informe. Si no hay aprobación, no publiques el informe. No publiques el código.";
  const { groups, diagnostics } = analyzeConflicts(read(text));
  assert.deepEqual(diagnostics, []);
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups[0].decisions.map((d) => d.effective),
    [["1"], ["0"]],
  );
  assert.deepEqual(groups[1].indices, [2]);
});

test("sharing scope is explicit and authority applies only to the overlapping cases", () => {
  const inputs = [
    ...read("You may publish.", "base"),
    ...read("If blocked, never publish.", "review"),
    ...read("Never publish.", "independent"),
  ];
  const scope = ({ entryId }: { entryId: string }) =>
    entryId === "independent" ? undefined : "independent";
  assert.deepEqual(analyzeConflicts(inputs).diagnostics, []);
  assert.deepEqual(
    analyzeConflicts(inputs, { scope }).diagnostics.map((d) => d.code),
    ["logic.conflict"],
  );
  const { diagnostics, groups } = analyzeConflicts(inputs, {
    scope,
    rank: (c) => (c.entryId === "review" ? 2 : 1),
  });
  assert.equal(groups.length, 2);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    groups[0].decisions.map((d) => [d.effective, d.suppressed]),
    [
      [["0"], []],
      [["1"], ["0"]],
    ],
  );
  assert.throws(() => analyzeConflicts(inputs, { rank: () => -1 }), TypeError);
});

test("unreachable guards and repeated instructions get separate explanations", () => {
  const { diagnostics } = analyzeConflicts(
    read(
      "If approved, publish unless approved. Publish if ready. If ready, publish. Publish if approved.",
    ),
  );
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["logic.impossible", "logic.duplicate"],
  );
  assert.equal(diagnostics[0].related, undefined);
  assert.ok(diagnostics[1].related);
  assert.notEqual(diagnostics[1].source.column, diagnostics[1].related.column);
});

test("reports a skipped group rather than using a partial sample", () => {
  const inputs = read("Never publish. Publish if ready. Verify.");
  const { groups, diagnostics } = analyzeConflicts(inputs, { maxAtoms: 0 });
  assert.deepEqual(
    groups.map((g) => g.indices),
    [[2]],
  );
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["logic.limit"],
  );
  assert.throws(() => analyzeConflicts(inputs, { maxAtoms: 9 }), RangeError);
  const large = read(Array.from({ length: 40 }, (_, i) => "Publish if flag" + i + ".").join(" "));
  assert.equal(analyzeConflicts(large).diagnostics[0].code, "logic.limit");
  assert.equal(analyzeConflicts(Array(300).fill(inputs[0])).diagnostics[0].code, "logic.limit");
});

test(
  "Lean verifies the witness and rejects a reversed condition at the original scenario",
  { skip: !process.env.LEAN },
  (t) => {
    const first = "If ready, publish the report.";
    const reference = analyzeConflicts(read(first + " Never publish the report.")).groups[0];
    const reversed = analyzeConflicts(
      read("If not ready, publish the report. Never publish the report."),
    ).groups[0];
    const dir = mkdtempSync(join(tmpdir(), "clause-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "Witness.lean");
    const check = (proof: string) => {
      assert.doesNotMatch(proof, /ready|publish|report|guide/);
      writeFileSync(file, proof);
      return spawnSync(process.env.LEAN!, [file], { encoding: "utf8", timeout: 120000 });
    };
    assert.deepEqual(
      reference.decisions.map((d) => d.status),
      ["clear", "conflict"],
    );
    const good = check(conflictProof(reference));
    assert.equal(good.status, 0, good.stdout + good.stderr);
    const proof = conflictProof({ ...reversed, decisions: reference.decisions });
    const bad = check(proof);
    const witnessLine =
      proof.split("\n").findIndex((line) => line.startsWith("theorem case_1 ")) + 1;
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stdout, new RegExp(":" + witnessLine + ":[0-9]+: error"));
  },
);

const left = { clause: 0, condition: 0, atom: "approved" };
const right = { clause: 1, condition: 0, atom: "ready" };
const relation: ReviewedRelation = { left, right, approved: true, kind: "implies" };

test("a reviewed implication constrains atoms even when the second guard is negative", () => {
  const clauses = read("If approved, publish. Never publish unless ready.");
  const baseline = analyzeConflicts(clauses);
  assert.equal(baseline.diagnostics[0].witness?.scenario, 1);
  for (const [review, status] of [
    [relation, ["clear", "outside", "gap", "clear"]],
    [{ ...relation, left: right, right: left }, ["clear", "conflict", "outside", "clear"]],
    [{ ...relation, kind: "equivalent" }, ["clear", "outside", "outside", "clear"]],
    [{ ...relation, kind: "excludes" }, ["clear", "conflict", "gap", "outside"]],
  ] as const) {
    const {
      groups: [group],
      diagnostics,
    } = analyzeConflicts(clauses, { reviewedRelations: [review] });
    assert.deepEqual(
      group.decisions.map((d) => d.status),
      status,
    );
    assert.deepEqual(group.atoms, baseline.groups[0].atoms);
    assert.deepEqual(diagnostics, status[1] === "conflict" ? baseline.diagnostics : []);
    assert.doesNotMatch(JSON.stringify(group) + conflictProof(group), /approved|ready|publish/);
  }
  assert.deepEqual(analyzeConflicts(clauses), baseline);
});

test("reviews apply to one action and scope with stable scenario indexes and rank", () => {
  const text = "If approved, publish. Never publish unless ready.";
  const clauses = [
    ...read(text),
    ...read(text, "other"),
    ...read(text.replaceAll("publish", "send")),
  ];
  const options = { reviewedRelations: [relation] };
  const { diagnostics } = analyzeConflicts(clauses, options);
  assert.deepEqual(
    diagnostics.map((d) => d.witness?.group),
    [1, 2],
  );
  const ranked = analyzeConflicts(clauses, { ...options, rank: (c) => Number(c.norm === "must") });
  assert.deepEqual(ranked.groups[0].decisions[1].effective, []);
  assert.deepEqual(ranked.groups[1].decisions[1].suppressed, ["3"]);
  assert.deepEqual(ranked.diagnostics, []);
  assert.equal(
    analyzeConflicts(clauses, { ...options, maxAtoms: 1 }).diagnostics[0].code,
    "logic.limit",
  );
});

test("conjoined reviews can create duplicates or leave only the all-false assignment", () => {
  const clauses = read("If approved, publish. If ready, publish.");
  const same = { ...relation, kind: "equivalent" } as const;
  const duplicate = analyzeConflicts(clauses, { reviewedRelations: [same] });
  assert.deepEqual(
    duplicate.diagnostics.map((d) => d.code),
    ["logic.duplicate"],
  );
  const { groups, diagnostics } = analyzeConflicts(clauses, {
    reviewedRelations: [same, { ...relation, kind: "excludes" }],
  });
  assert.deepEqual(
    groups[0].decisions.map((d) => d.status),
    ["gap", "outside", "outside", "outside"],
  );
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["logic.impossible", "logic.impossible"],
  );
});

test("rejects stale citations, unreviewed assumptions and links across unrelated groups", () => {
  const clauses = [
    ...read("If approved, publish. Never publish unless ready. Send if ready."),
    ...read("Publish if ready.", "other"),
  ];
  for (const change of [
    { approved: false },
    { kind: "possibly" },
    { right: left },
    { left: { ...left, atom: "signed" } },
    { left: { ...left, condition: 1 } },
    { right: { ...right, clause: 2 } },
    { right: { ...right, clause: 3 } },
  ]) {
    const review = { ...relation, ...change } as ReviewedRelation;
    assert.throws(() => analyzeConflicts(clauses, { reviewedRelations: [review] }), TypeError);
  }
});

test(
  "Lean checks guards, reviewed scope and exhaustiveness independently of the case table",
  { skip: !process.env.LEAN },
  () => {
    const clauses = read("If approved, publish. Never publish unless ready.");
    const [group] = analyzeConflicts(clauses, { reviewedRelations: [relation] }).groups;
    const check = (source: string, expected: number) => {
      const result = spawnSync(process.env.LEAN!, ["--stdin"], {
        input: source,
        encoding: "utf8",
        timeout: 30000,
      });
      assert.equal(result.status, expected, result.stdout + result.stderr);
      if (expected) assert.match(result.stdout, /decide.*false/s);
    };
    const proof = conflictProof(group);
    assert.match(proof, /theorem exhaustive/);
    check(proof, 0);
    check(proof.replace("row_2, row_3]", "row_2]"), 1);
    const inverted = structuredClone(group);
    inverted.guards[0][0][0][1] = false;
    check(conflictProof(inverted), 1);
    check(conflictProof({ ...group, domain: [] }), 1);
    const stale = structuredClone(group);
    stale.policy.rules[0].cases = [];
    check(conflictProof(stale), 1);
    const [command] = read("Publish.");
    command.conditions = Array.from({ length: 8 }, (_, i) => ({
      atom: "flag" + i,
      positive: i !== 0,
      exception: false,
      anyOf: 0,
    }));
    const [largest] = analyzeConflicts([command]).groups;
    check(conflictProof(largest), 0);
    const [empty] = analyzeConflicts(read("Publish. Never publish.")).groups;
    check(conflictProof(empty), 0);
  },
);
