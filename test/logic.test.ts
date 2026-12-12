import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { evaluate, type Policy, type Rule, type Norm } from "../src/logic.ts";
import { leanCheck } from "../src/lean.ts";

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
test(
  "Lean verifies the answer key and rejects each changed rule at its witness",
  { skip: !process.env.LEAN },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), "proof-"));
    t.after(() => rmSync(dir, { recursive: true }));
    const file = join(dir, "Check.lean");
    const run = (p: Policy) => {
      writeFileSync(file, leanCheck(p, expected));
      return spawnSync(process.env.LEAN!, [file], { encoding: "utf8", timeout: 180000 });
    };
    const good = run(policy);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    for (const [index, change, at] of mutations) {
      const changed = mutate(index, change);
      const output = run(changed);
      assert.equal(output.status, 1, output.stdout + output.stderr);
      const line =
        leanCheck(changed, expected)
          .split("\n")
          .findIndex((s) => s.startsWith("theorem case_" + at + " ")) + 1;
      assert.match(output.stdout, new RegExp(":" + line + ":[0-9]+: error"), output.stdout);
    }
  },
);
