import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { analyzeClauses } from "../src/clauses.ts";
import { compilePrompt } from "../src/compiler.ts";
import { analyzeConflicts, conflictProof, sameActionKey } from "../src/conflicts.ts";
import { doctor } from "../src/doctor.ts";
import { analyzeProgram } from "../src/policy.ts";
import { reviewSources } from "../src/review.ts";

function read(text: string, scope = "guide", rank = 0) {
  return compilePrompt(
    {
      id: "guide",
      kind: "prompt",
      text,
      source: { path: "guide.md", line: 1, column: 1 },
      holes: 0,
    },
    { scope, rank },
  ).nodes;
}

const same = [["run the unit tests", "execute the test suite"]];
const rules = "Always run the unit tests before pushing.\nNever execute the test suite.";
const codes = (program: ReturnType<typeof analyzeProgram>) =>
  program.diagnostics.map((d) => d.code);

test("two phrasings of one action conflict only once a reviewer declares them the same", () => {
  const nodes = read(rules);
  assert.deepEqual(codes(analyzeProgram(nodes)), []);
  const program = analyzeProgram(nodes, { sameActions: same });
  assert.deepEqual(codes(program), ["logic.conflict"]);
  assert.match(program.diagnostics[0].message, /reviewed equivalence/);
  assert.equal(program.unmatchedActions, 0);
  assert.equal(program.groups.length, 1);
  assert.match(conflictProof(program.groups[0]), /theorem case_0 /);
});

test("identical wording keeps its message and omitting the option changes nothing", () => {
  const nodes = read("Run the unit tests.\nNever run the unit tests.");
  const plain = analyzeProgram(nodes);
  assert.doesNotMatch(plain.diagnostics[0].message, /reviewed/);
  assert.deepEqual(analyzeProgram(nodes, { sameActions: same }).diagnostics, plain.diagnostics);
  assert.deepEqual(analyzeProgram(nodes, {}), plain);
});

test("compatible norms stay quiet and different scopes stay separate", () => {
  const compatible = read("Run the unit tests.\nYou may execute the test suite.");
  assert.deepEqual(codes(analyzeProgram(compatible, { sameActions: same })), []);
  const nodes = [
    ...read("Run the unit tests.", "a"),
    ...read("Never execute the test suite.", "b"),
  ];
  assert.deepEqual(codes(analyzeProgram(nodes, { sameActions: same })), []);
});

test("overlapping lists join, and a text outside every list is unchanged", () => {
  const text = "Run the unit tests.\nNever execute the test suite.\nNever launch the checks.";
  const nodes = read(text);
  const lists = [
    ["run the unit tests", "execute the test suite"],
    ["execute the test suite", "launch the checks"],
  ];
  const program = analyzeProgram(nodes, { sameActions: lists });
  assert.equal(program.groups.length, 1);
  assert.equal(program.diagnostics.filter((d) => d.code === "logic.conflict").length, 2);
  assert.equal(analyzeProgram(nodes, { sameActions: [lists[0]] }).groups.length, 2);
});

test("a higher rank overrides across phrasings and an equal duplicate is flagged", () => {
  const clauses = analyzeClauses({
    id: "guide",
    text: "Run the unit tests.\nNever execute the test suite.",
    kind: "instructions",
    source: { path: "guide.md", line: 1, column: 1 },
    holes: 0,
  }).clauses;
  const options = { sameActions: [[clauses[0].action, clauses[1].action]] };
  assert.equal(analyzeConflicts(clauses, options).diagnostics[0].code, "logic.conflict");
  const ranked = analyzeConflicts(clauses, {
    ...options,
    rank: (c) => Number(c.norm === "mustNot"),
  });
  assert.deepEqual(ranked.diagnostics, []);
  assert.deepEqual(ranked.groups[0].decisions[0].suppressed, ["0"]);
  const twice = analyzeProgram(read("Run the unit tests.\nAlways execute the test suite."), {
    sameActions: same,
  });
  assert.deepEqual(codes(twice), ["logic.duplicate"]);
  assert.match(twice.diagnostics[0].message, /reviewed equivalence/);
});

test("a reviewed relation works between atoms of two phrasings", () => {
  const clauses = analyzeClauses({
    id: "guide",
    text: "If approved, publish the report.\nNever release the report unless ready.",
    kind: "instructions",
    source: { path: "guide.md", line: 1, column: 1 },
    holes: 0,
  }).clauses;
  const sameActions = [[clauses[0].action, clauses[1].action]];
  const relation = {
    approved: true,
    kind: "implies",
    left: { clause: 0, condition: 0, atom: "approved" },
    right: { clause: 1, condition: 0, atom: "ready" },
  } as const;
  assert.equal(analyzeConflicts(clauses, { sameActions }).diagnostics[0].code, "logic.conflict");
  const checked = analyzeConflicts(clauses, { sameActions, reviewedRelations: [relation] });
  assert.deepEqual(checked.diagnostics, []);
  assert.throws(() => analyzeConflicts(clauses, { reviewedRelations: [relation] }), TypeError);
});

test("an order cycle runs through two phrasings of one action", () => {
  const nodes = read(
    "Before pushing the branch, run the unit tests.\nBefore running the test suite, push the branch.",
  );
  assert.deepEqual(codes(analyzeProgram(nodes)), []);
  const program = analyzeProgram(nodes, {
    sameActions: [["run the unit tests", "run the test suite"]],
  });
  assert.deepEqual(codes(program), ["logic.cycle"]);
  assert.equal(program.cycles.length, 1);
  assert.match(program.diagnostics[0].message, /reviewed equivalence/);
});

test("a duplicate whose targets are worded differently says it rests on the review", () => {
  const text = (target: string) =>
    `Before running the unit tests, push the branch.\nBefore running the ${target}, push the branch.`;
  const sameActions = [["run the unit tests", "run the test suite"]];
  const reworded = read(text("test suite"));
  assert.deepEqual(codes(analyzeProgram(reworded)), []);
  const program = analyzeProgram(reworded, { sameActions });
  assert.deepEqual(codes(program), ["logic.duplicate"]);
  assert.match(program.diagnostics[0].message, /reviewed equivalence/);
  const exact = analyzeProgram(read(text("unit tests")), { sameActions });
  assert.deepEqual(codes(exact), ["logic.duplicate"]);
  assert.doesNotMatch(exact.diagnostics[0].message, /reviewed equivalence/);
});

test("a long chain of reviewed pairs joins without exhausting the stack", () => {
  const lists = Array.from({ length: 20_000 }, (_, i) => [`${i + 1}`, `${i}`]);
  const key = sameActionKey(lists);
  assert.equal(key("0"), key("20000"));
  assert.notEqual(key("0"), key("other"));
});

test("a ban on one phrasing blocks the order of another", () => {
  const order =
    "Before pushing the branch, run the unit tests.\nBefore running the unit tests, push the branch.";
  const ban = "Never run the test suite.";
  const nodes = [...read(order), ...read(ban, "guide", 1)];
  const sameActions = [["run the unit tests", "run the test suite"]];
  assert.equal(analyzeProgram(nodes, { sameActions }).cycles.length, 0);
  const identical = analyzeProgram([...read(order)], { sameActions });
  assert.equal(identical.cycles.length, 1);
  assert.doesNotMatch(identical.diagnostics[0].message, /reviewed equivalence/);
  assert.equal(analyzeProgram(nodes).cycles.length, 1);
});

test("malformed lists throw a TypeError", () => {
  const nodes = read(rules);
  for (const bad of [
    "run",
    ["run the unit tests"],
    [[]],
    [["a", "a"]],
    [["a", " "]],
    [["a", 1]],
    [[["a", "b"]]],
  ])
    assert.throws(
      () => analyzeProgram(nodes, { sameActions: bad as never }),
      TypeError,
      String(bad),
    );
});

test("doctor and the logic report count listed texts that match no action", () => {
  const files = [{ path: "guide.md", text: rules }];
  const plain = doctor(files);
  assert.equal("unmatchedActions" in plain.logic, false);
  const result = doctor(files, { sameActions: [[...same[0], "launch the checks"]] });
  assert.equal(result.logic.conflicts, 1);
  assert.equal(result.logic.unmatchedActions, 1);
  assert.match(result.diagnostics.find((d) => d.code === "logic.conflict")!.message, /reviewed/);
});

test("review rejects malformed lists before reading any source", async () => {
  await assert.rejects(
    reviewSources([{ path: "guide.md", text: rules }], {
      consent: true,
      sameActions: [["only one"]],
    } as never),
    TypeError,
  );
});

test("the CLI reads --same-actions for doctor and treats a bad file as invalid input", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "same-actions-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const guide = join(dir, "guide.md"),
    lists = join(dir, "same.json"),
    broken = join(dir, "broken.json");
  writeFileSync(guide, rules);
  writeFileSync(lists, JSON.stringify(same));
  writeFileSync(broken, "{");
  const run = (...args: string[]) => {
    const { status, stdout } = spawnSync(process.execPath, ["src/cli.ts", ...args], {
      encoding: "utf8",
    });
    return { status, report: JSON.parse(stdout) };
  };
  assert.equal(run("doctor", guide).report.logic.conflicts, 0);
  const checked = run("doctor", "--same-actions", lists, guide);
  assert.equal(checked.report.logic.conflicts, 1);
  assert.equal(checked.report.logic.unmatchedActions, 0);
  for (const file of [broken, join(dir, "missing.json")]) {
    const failed = run("doctor", "--same-actions", file, guide);
    assert.equal(failed.status, 2);
    assert.equal(failed.report.error.code, "input.invalid");
  }
  const review = run("review", "--reader", "claude", "--consent", "--same-actions", broken, guide);
  assert.equal(review.report.error.code, "input.invalid");
});
