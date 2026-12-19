import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { leanCheck, leanComparison, type Policy } from "../src/index.ts";

const file = new URL("../lean/Theorems.lean", import.meta.url);
const theorems = readFileSync(file, "utf8");
const policy: Policy = {
  action: "a",
  scenarios: [{ id: "s", inScope: true }],
  rules: [{ id: "r", norm: "may", rank: 0, cases: ["s"] }],
};

test("the theorems are about the definitions Aunque generates", () => {
  const kernel = leanCheck(policy).split("\ndef rules")[0];
  const comparison = leanComparison(policy, policy);
  const retains = comparison.slice(
    comparison.indexOf("def outcomes"),
    comparison.indexOf("\ntheorem preserved"),
  );
  const start = theorems.indexOf(kernel);
  assert.notEqual(start, -1, "lean/Theorems.lean must contain the generated kernel verbatim");
  assert.ok(theorems.indexOf(retains) > start, "and the generated comparison after it");
});

test("Lean checks the theorems without sorry", { skip: !process.env.LEAN }, () => {
  const run = spawnSync(process.env.LEAN!, [file.pathname], { encoding: "utf8", timeout: 300000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout + run.stderr, /sorry|warning/);
});
