import test from "node:test";
import assert from "node:assert/strict";
import { approveDirective, proposeDirective, type DirectiveProposal } from "../src/assist.ts";
import { readProposal } from "../src/protocol.ts";

const invalid = { message: "Invalid directive proposal." };
const approval = { approved: true as const };
const entry = (text: string) => ({
  id: "skill",
  kind: "prompt" as const,
  text,
  holes: 0,
  source: { path: "skill.md", line: 1, column: 1 },
});
const must = (action: string, conditions: object[] = []) => ({ norm: "must", action, conditions });
const mustNot = (action: string, conditions: object[] = []) => ({
  norm: "mustNot",
  action,
  conditions,
});
const when = (atom: string) => ({ atom, positive: true, exception: false });
const unless = (atom: string) => ({ atom, positive: false, exception: true });
const read = (reply: unknown, text: string, labels: string[] = ["instruction"]) =>
  readProposal(JSON.stringify(reply), text, labels);

async function propose(reply: unknown, text: string, labels: string[] = ["instruction"]) {
  const raw = readProposal(JSON.stringify(reply), text, labels);
  assert.ok(raw);
  return proposeDirective(entry(text), {
    start: 0,
    text,
    consent: true,
    provide: async () => raw,
  });
}

test("quotes a list of objects with its commas as one action", async () => {
  const text = "Update the README, the changelog and the docs.";
  const proposal = await propose(must("Update the README, the changelog and the docs"), text);
  assert.equal(proposal.action, "update the README, the changelog and the docs");
  assert.equal(proposal.rest, undefined);
  assert.equal(approveDirective(proposal, entry(text), approval).action, proposal.action);
});

test("quotes a condition with commas and alternatives as one atom", async () => {
  const text = "Publish the release unless the tests, the lint or the types fail.";
  const proposal = await propose(
    {
      norm: "must",
      action: "Publish the release",
      conditions: [{ atom: "the tests, the lint or the types fail", positive: false, exception: true }],
    },
    text,
    ["instruction", "exception"],
  );
  assert.deepEqual(proposal.conditions, [
    { atom: "the tests, the lint or the types fail", positive: false, exception: true },
  ]);
});

test("rejects a list item that starts a second command or a clause", () => {
  for (const [text, action] of [
    ["Run the tests, commit the result.", "Run the tests, commit the result"],
    ["Run the tests, fix the lint errors.", "Run the tests, fix the lint errors"],
    ["Run the tests and fix the lint errors.", "Run the tests and fix the lint errors"],
    ["Update the README, which is stale.", "Update the README, which is stale"],
    ["Update the README, to be safe.", "Update the README, to be safe"],
    ["Update the README, then the docs.", "Update the README, then the docs"],
    ["Update the README, the docs and.", "Update the README, the docs and"],
    ["Update the README, open a pull request.", "Update the README, open a pull request"],
    ["Update the README, carefully rebase the branch.", "Update the README, carefully rebase the branch"],
    ["Run the tests, the build requires approval.", "Run the tests, the build requires approval"],
    ["Run the tests, the build needs approval.", "Run the tests, the build needs approval"],
    ["Run the tests and the build failed.", "Run the tests and the build failed"],
    ["Run the tests and the build must pass.", "Run the tests and the build must pass"],
  ])
    assert.throws(() => read(must(action), text), invalid, text);
});

test("a condition never swallows a command beside it", () => {
  for (const [text, action, condition, label] of [
    ["If CI fails, run the tests, push the branch.", "push the branch", when("CI fails, run the tests"), "condition"],
    ["If CI fails, open an issue, push the branch.", "push the branch", when("CI fails, open an issue"), "condition"],
    ["Publish the release unless CI fails, and notify the team.", "Publish the release", unless("CI fails, and notify the team"), "exception"],
  ] as const)
    assert.throws(() => read(must(action, [condition]), text, ["instruction", label]), invalid, text);
});

test("rejects a leading condition when a later part has its own modal", () => {
  const text = "If CI fails, do not push the branch, and do not merge the pull request.";
  const conditions = [when("CI fails")];
  assert.throws(
    () =>
      read(
        [mustNot("push the branch", conditions), mustNot("merge the pull request", conditions)],
        text,
        ["prohibition", "condition"],
      ),
    invalid,
  );
});

test("reads three commands as three directives with their own quotes", async () => {
  const text = "Run the tests, fix the lint errors and update the docs.";
  const proposal = await propose(
    [must("Run the tests"), must("fix the lint errors"), must("update the docs")],
    text,
  );
  assert.equal(proposal.action, "run the tests");
  assert.deepEqual(proposal.rest?.map((p) => p.action), ["fix the lint errors", "update the docs"]);
  assert.equal(proposal.rest?.[0].text, text);
});

test("a leading condition and a shared must reach every part", async () => {
  const text = "If CI fails, you must run the tests, fix the lint errors and update the docs.";
  const conditions = [when("CI fails")];
  const labels = ["instruction", "condition"];
  const proposal = await propose(
    [must("run the tests", conditions), must("fix the lint errors", conditions), must("update the docs", conditions)],
    text,
    labels,
  );
  const parts = [proposal, ...(proposal.rest ?? [])];
  assert.deepEqual(parts.map((p) => p.action), ["run the tests", "fix the lint errors", "update the docs"]);
  for (const part of parts) assert.deepEqual(part.conditions, conditions);
  // A reply that attaches the condition to one part only does not say how far it reaches.
  assert.throws(
    () => read([must("run the tests", conditions), must("fix the lint errors")], text.replace("you must ", ""), labels),
    invalid,
  );
});

test("each part is approved on its own", async () => {
  const text = "Run the tests, fix the lint errors and update the docs.";
  const reply = [must("Run the tests"), must("fix the lint errors"), must("update the docs")];
  const input = entry(text);
  const proposal = await propose(reply, text);
  const [second, third] = proposal.rest as DirectiveProposal[];
  const rule = approveDirective(second, input, approval);
  assert.equal(rule.action, "fix the lint errors");
  assert.throws(() => approveDirective(second, input, approval), /Approval/);
  assert.notEqual(rule.id, approveDirective(third, input, approval).id);
  assert.equal(approveDirective(proposal, input, approval).action, "run the tests");
  assert.throws(() => approveDirective(proposal, input, approval), /Approval/);
  const again = await propose(reply, text);
  const changed = entry(text + " ");
  assert.throws(() => approveDirective(again, changed, approval), /Approval/);
  assert.throws(() => approveDirective(again.rest![0], changed, approval), /Approval/);
});

test("rejects a compound whose modal, negation or condition may reach only part of it", () => {
  const labels = ["instruction", "condition"];
  for (const [text, reply, wanted] of [
    ["Never push and merge.", [mustNot("push"), mustNot("merge")], ["prohibition"]],
    ["Do not push the branch and merge it.", [mustNot("push the branch"), mustNot("merge it")], ["prohibition"]],
    ["Do not push the branch and merge the pull request.", [mustNot("push the branch"), must("merge the pull request")], ["prohibition"]],
    ["You may run the tests and fix the lint errors.", [{ ...must("run the tests"), norm: "may" }, { ...must("fix the lint errors"), norm: "may" }], ["permission"]],
    ["Run the tests, fix the lint errors and update the docs unless CI is red.", [must("Run the tests", [unless("CI is red")]), must("fix the lint errors", [unless("CI is red")])], ["instruction", "exception"]],
    ["Run the tests, fix the lint errors and update the docs if CI fails.", [must("Run the tests", [when("CI fails")]), must("fix the lint errors", [when("CI fails")])], labels],
    ["Run the tests, then fix the lint errors and update the docs.", [must("Run the tests"), must("fix the lint errors")], ["instruction"]],
    ["Run the tests, fix the lint errors or update the docs.", [must("Run the tests"), must("fix the lint errors")], ["instruction"]],
    ["Run the tests, fix the lint errors and update the docs.", [must("Run the tests"), must("Run the tests")], ["instruction"]],
    ["Run the tests, fix the lint errors and update the docs.", [must("fix the lint errors"), must("Run the tests")], ["instruction"]],
    ["Run the tests, fix the lint errors and update the docs.", [must("Run the tests")], ["instruction"]],
    ["Run the tests, fix the lint errors and update the docs.", [must("Run the tests"), must("fix the lint errors"), must("update the docs"), must("Run the tests"), must("Run the tests")], ["instruction"]],
    ["Only if reviewed, send the draft and file the report.", [mustNot("send the draft", [{ atom: "reviewed", positive: false, exception: false }]), mustNot("file the report", [{ atom: "reviewed", positive: false, exception: false }])], ["prohibition", "condition"]],
  ] as const)
    assert.throws(() => read(reply, text, [...wanted]), invalid, text);
});

test("accepts a prohibition per part only when each part carries its own modal", async () => {
  const text = "Do not push the branch, and do not merge the pull request.";
  const proposal = await propose(
    [mustNot("push the branch"), mustNot("merge the pull request")],
    text,
    ["prohibition"],
  );
  assert.deepEqual(
    [proposal, ...(proposal.rest ?? [])].map((p) => [p.norm, p.action]),
    [["mustNot", "push the branch"], ["mustNot", "merge the pull request"]],
  );
});

test("controls: the same sentences pass when each part says its own modal", () => {
  const may = (action: string) => ({ ...must(action), norm: "may" });
  for (const [text, reply, wanted] of [
    ["You may run the tests, and you may fix the lint errors.", [may("run the tests"), may("fix the lint errors")], ["permission"]],
    ["Never push, and never merge.", [mustNot("push"), mustNot("merge")], ["prohibition"]],
    ["Run the tests, fix the lint errors and update the docs.", [must("Run the tests"), must("fix the lint errors"), must("update the docs")], ["instruction"]],
  ] as const)
    assert.ok(read(reply, text, [...wanted]), text);
});
