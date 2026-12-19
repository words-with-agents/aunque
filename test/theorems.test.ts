import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  analyzeProgram,
  checkPromptMerge,
  compilePrompt,
  conflictProof,
  leanCheck,
  leanComparison,
  type Policy,
} from "../src/index.ts";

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

test("the merge theorems use the policies checkPromptMerge builds", () => {
  const fact = "The report is a PDF.";
  const entry = {
    source: { path: "report.md", line: 1, column: 1 },
    id: "report",
    kind: "prompt",
    holes: 0,
    text: `${fact}\nYou must not publish the report.\nIf the editor approves, you may publish the report.`,
  };
  const options = {
    scope: "review",
    authority: "owner",
    rank: 1,
    facts: [fact],
    exceptions: [
      { action: "publish the report", when: "the editor approves", authority: "editor", rank: 2 },
    ],
    tokenizer: "length",
    countTokens: (s: string) => s.length,
  };
  const lines = (replacement?: string) => {
    const merge = checkPromptMerge(entry, options, replacement)!;
    const source = leanComparison(merge.reference, merge.candidate);
    return Object.fromEntries(
      source.split("\n").flatMap((l) => {
        const m = /^def (domain|original|revision) : .* := (.*)$/.exec(l);
        return m ? [[m[1], m[2]]] : [];
      }),
    );
  };
  // mergeDomain, and banWithException 1 2 with its two rewrites in lean/Theorems.lean.
  const ban = "⟨0, 1, 1, fun i => [2,3].contains i⟩";
  const original = `[${ban}, ⟨1, 2, 2, fun i => [3].contains i⟩]`;
  assert.deepEqual(lines(), {
    domain: "[(0, false), (1, false), (2, true), (3, true)]",
    original,
    revision: original,
  });
  assert.equal(
    lines("Do not publish the report unless the editor approves.").revision,
    "[⟨0, 1, 1, fun i => [2].contains i⟩]",
  );
  assert.equal(lines("Do not publish the report.").revision, `[${ban}]`);
});

test("the search theorem numbers scenarios as conflictProof does", () => {
  const compiled = compilePrompt({
    id: "release",
    kind: "instructions",
    holes: 0,
    source: { path: "release.md", line: 1, column: 1 },
    text: "If approved, publish the draft.\nNever publish the draft unless ready.\nIf urgent, do not publish the draft.",
  });
  const group = analyzeProgram(compiled.nodes).groups[0];
  // `bits` in lean/Theorems.lean.
  const bits = (n: number, i: number): boolean[] =>
    n ? [i % 2 === 1, ...bits(n - 1, Math.floor(i / 2))] : [];
  const n = group.atoms.length;
  const rows = conflictProof(group)
    .split("\n")
    .filter((l) => l.startsWith("def row_"));
  assert.equal(n, 3);
  assert.deepEqual(
    rows,
    Array.from({ length: 2 ** n }, (_, i) => `def row_${i} : List Bool := [${bits(n, i)}]`),
  );
});

test("Lean checks the theorems without sorry", { skip: !process.env.LEAN }, () => {
  const run = spawnSync(process.env.LEAN!, [file.pathname], { encoding: "utf8", timeout: 300000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout + run.stderr, /sorry|warning/);
});
