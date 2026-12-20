import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { evaluate, type Policy, type Rule, type Norm } from "../src/logic.ts";
import { leanCheck, leanComparison } from "../src/lean.ts";
import { diffPolicies } from "../src/score.ts";

const scope = ["summary", "detail", "review", "other"];
const rule = (id: string, norm: Norm, cases: string[], rank = 1): Rule => ({
  id,
  norm,
  cases,
  rank,
});
const policy: Policy = {
  action: "omit references",
  scenarios: scope.map((id) => ({ id, inScope: id !== "other" })),
  rules: [
    rule("guide", "may", ["summary", "review"]),
    rule("detail", "mustNot", ["detail"]),
    rule("review", "mustNot", ["review"], 2),
  ],
};
const expected = [
  { status: "clear", effective: ["guide"] },
  { status: "clear", effective: ["detail"] },
  { status: "clear", effective: ["review"] },
  { status: "outside", effective: [] },
] as const;
const mutations = [
  [0, { cases: ["summary", "detail", "review"] }, 1, "conflict"],
  [1, { cases: [] }, 1, "gap"],
  [1, { cases: ["detail", "other"] }, 3, "leak"],
  [2, { rank: 1 }, 2, "conflict"],
] as const;
function mutate(index: number, change: Partial<Rule>) {
  return { ...policy, rules: policy.rules.map((r, i) => (i === index ? { ...r, ...change } : r)) };
}
test("exceptions apply only where a higher-ranked rule conflicts", () => {
  const decisions = evaluate(policy);
  assert.deepEqual(
    decisions.map(({ status, effective }) => ({ status, effective })),
    expected,
  );
  assert.deepEqual(decisions[2].suppressed, ["guide"]);
  for (const [index, change, at, status] of mutations)
    assert.equal(evaluate(mutate(index, change))[at].status, status);
  assert.deepEqual(evaluate(mutate(2, { rank: 1 }))[2].conflicts, [["guide", "review"]]);
  assert.throws(() => evaluate(mutate(0, { cases: ["typo"] })));
  assert.throws(() => evaluate({ ...policy, scenarios: [] }));
});
test("repeated cases apply each rule once in declaration order", () => {
  const cases = ["review", "summary", "review"];
  const decisions = evaluate({
    ...policy,
    rules: [
      rule("guide", "may", cases),
      rule("review", "mustNot", cases),
      rule("draft", "may", cases, 0),
    ],
  });
  assert.deepEqual(decisions[2], {
    scenario: "review",
    status: "conflict",
    effective: ["guide", "review"],
    suppressed: ["draft"],
    conflicts: [["guide", "review"]],
  });
});
test("permission and exemption can coexist, duty and exemption cannot", () => {
  const exempt = rule("exception", "needNot", ["summary"]);
  const check = (norm: Norm) =>
    evaluate({ ...policy, rules: [rule("base", norm, ["summary"]), exempt] })[0];
  assert.equal(check("may").status, "clear");
  assert.equal(check("must").status, "conflict");
  assert.equal(check("mustNot").status, "clear");
});
test("absent, empty and false differ in a conditional input contract", () => {
  const rows = [undefined, false, true].flatMap((split) =>
    [undefined, 0, 1].map((size) => ({ split, size })),
  );
  const scenarios = rows.map((_, i) => ({ id: String(i), inScope: true }));
  const truth = [true, true, true, true, true, true, false, false, true];
  function errors(valid: (split: boolean | undefined, size: number | undefined) => boolean) {
    const cases = rows.flatMap(({ split, size }, i) => (valid(split, size) ? [String(i)] : []));
    const results = evaluate({
      action: "call",
      scenarios,
      rules: [rule("accepted", "may", cases)],
    });
    return results.filter((r, i) => (r.status === "clear") !== truth[i]).length;
  }
  assert.equal(
    errors((s, n) => !s || n === 1),
    0,
  );
  assert.equal(
    errors((s, n) => s === false || n === 1),
    2,
  );
  assert.equal(
    errors((s, n) => s === undefined || n !== undefined),
    2,
  );
  assert.equal(
    errors((s, n) => !s || n !== undefined),
    1,
  );
});
test("Lean output contains no authored identifiers", () => {
  assert.doesNotMatch(
    leanCheck({
      ...policy,
      action: "private\n#eval",
      scenarios: [...policy.scenarios, { id: "private", inScope: false }],
    }),
    /private|#eval/,
  );
});
function leanRunner(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "compare-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "Check.lean");
  return (source: string) => {
    writeFileSync(file, source);
    return spawnSync(process.env.LEAN!, [file], { encoding: "utf8", timeout: 180000 });
  };
}

test(
  "Lean verifies the answer key and rejects each changed rule at its witness",
  { skip: !process.env.LEAN },
  (t) => {
    const run = leanRunner(t);
    const good = run(leanCheck(policy, expected));
    assert.equal(good.status, 0, good.stdout + good.stderr);
    for (const [index, change, at] of mutations) {
      const changed = mutate(index, change);
      const output = run(leanCheck(changed, expected));
      assert.equal(output.status, 1, output.stdout + output.stderr);
      const line =
        leanCheck(changed, expected)
          .split("\n")
          .findIndex((s) => s.startsWith("theorem case_" + at + " ")) + 1;
      assert.match(output.stdout, new RegExp(":" + line + ":[0-9]+: error"), output.stdout);
    }
  },
);

const publishing: Policy = {
  action: "publish the report",
  scenarios: ["draft.pending", "draft.approved", "review.pending", "review.approved"].map((id) => ({
    id,
    inScope: id.startsWith("review."),
  })),
  rules: [
    rule("default", "mustNot", ["review.pending", "review.approved"]),
    rule("editor", "may", ["review.approved"], 2),
  ],
};
const shortened = { ...publishing, rules: publishing.rules.slice(0, 1) };
const merged = {
  ...publishing,
  scenarios: publishing.scenarios.toReversed(),
  rules: [
    { ...publishing.rules[1], id: "permit" },
    { ...publishing.rules[0], id: "ban" },
    { ...publishing.rules[1], id: "repeat" },
  ],
};

test("a missing exception both loses a permission and adds a ban", () => {
  const change = diffPolicies(publishing, shortened);
  assert.deepEqual(change.witnesses, [
    { id: "review.approved", lost: ["may"], added: ["mustNot"] },
  ]);
  assert.equal(change.preserved, false);
  assert.equal(change.noAdditions, false);
  assert.equal(change.matched, 3);
  assert.equal(change.total, 4);
  assert.deepEqual(change.inScope, { matched: 1, total: 2 });
  const same = diffPolicies(publishing, merged);
  assert.deepEqual(same.witnesses, []);
  assert.ok(same.preserved && same.noAdditions);
});

const extended = { ...policy, rules: [...policy.rules, rule("also", "needNot", ["summary"])] };

test("a compatible addition changes only one direction", () => {
  const added = diffPolicies(policy, extended);
  assert.deepEqual(added.witnesses, [{ id: "summary", lost: [], added: ["needNot"] }]);
  assert.ok(added.preserved && !added.noAdditions);
  const removed = diffPolicies(extended, policy);
  assert.ok(!removed.preserved && removed.noAdditions);
});

test("status changes include ties, gaps, and leaks even outside the in-scope totals", () => {
  const tie = mutate(2, { rank: 1 });
  assert.deepEqual(diffPolicies(policy, tie).witnesses, [
    { id: "review", lost: ["clear"], added: ["conflict", "may"] },
  ]);
  assert.deepEqual(diffPolicies(policy, mutate(1, { cases: [] })).witnesses, [
    { id: "detail", lost: ["clear", "mustNot"], added: ["gap"] },
  ]);
  const leak = diffPolicies(policy, mutate(1, { cases: ["detail", "other"] }));
  assert.deepEqual(leak.witnesses, [
    { id: "other", lost: ["outside"], added: ["leak", "mustNot"] },
  ]);
  assert.deepEqual(leak.inScope, { matched: 3, total: 3 });
  assert.equal(leak.matched, 3);
  assert.throws(() => diffPolicies(tie, policy));
  assert.throws(() => leanComparison(policy, { ...policy, action: "publish" }));
  assert.throws(() => diffPolicies(policy, { ...policy, scenarios: policy.scenarios.slice(0, 3) }));
  const outside = { ...policy, rules: [], scenarios: [{ id: "other", inScope: false }] };
  assert.throws(() => diffPolicies(outside, outside));
});

test(
  "Lean checks both inclusions and rejects a false claim of preservation",
  { skip: !process.env.LEAN },
  (t) => {
    const run = leanRunner(t);
    const bad = leanComparison(publishing, shortened);
    const cases = [leanComparison(publishing, merged), leanComparison(policy, extended), bad];
    const source = cases
      .map(
        (proof, i) =>
          `namespace P${i}\n${proof}\n#print axioms preserved\n#print axioms noAdditions\nend P${i}`,
      )
      .join("\n");
    assert.doesNotMatch(source, /publish|approved|editor/);
    const good = run(source);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.equal(good.stdout.match(/does not depend on any axioms/g)?.length, 6);
    const falseClaim = bad.replace(
      "retains original revision = false",
      "retains original revision = true",
    );
    const rejected = run(falseClaim);
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    const line = falseClaim.split("\n").findIndex((s) => s.startsWith("theorem preserved ")) + 1;
    assert.match(rejected.stdout, new RegExp(":" + line + ":[0-9]+: error"), rejected.stdout);
  },
);
