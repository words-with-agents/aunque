import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  analyzeClauses,
  analyzeConflicts,
  analyzeProgram,
  checkPromptMerge,
  compilePrompt,
  conflictProof,
  leanCheck,
  leanComparison,
  type Policy,
} from "../src/index.ts";
import { findCycle } from "../src/cycle-search.ts";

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

test("the Lean search returns the cycle findCycle returns", { skip: !process.env.LEAN }, () => {
  let seed = 7;
  const random = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
  const graphs = Array.from({ length: 400 }, () =>
    Array.from({ length: random(9) }, () => ({ from: random(5), to: random(5) })),
  );
  const show = (steps: { from: number; to: number }[]) =>
    `[${steps.map((s) => `(${s.from}, ${s.to})`).join(", ")}]`;
  const expected = graphs.map((g) => {
    const cycle = findCycle(g);
    return cycle ? show(cycle) : "none";
  });
  const source = `${theorems}
#eval do
  for g in ([${graphs.map(show).join(", ")}] : List (List (Nat × Nat))) do
    IO.println (match Kernel.findCycle g with
      | some (some c) => toString c
      | some none => "none"
      | none => "fuel")
`;
  const path = join(mkdtempSync(join(tmpdir(), "aunque-cycle-")), "Search.lean");
  writeFileSync(path, source);
  const run = spawnSync(process.env.LEAN!, [path], { encoding: "utf8", timeout: 300000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.ok(expected.includes("none") && expected.some((e) => e !== "none"));
  assert.deepEqual(run.stdout.trim().split("\n"), expected);
});

test("analyzeConflicts groups clauses as poolKey_eq_iff describes", () => {
  const [template] = analyzeClauses({
    id: "guide",
    text: "Never publish the draft.",
    kind: "instructions",
    source: { path: "guide.md", line: 1, column: 1 },
    holes: 0,
  }).clauses;
  const names = ["a", "b", "s", 'a",false,"b', ""];
  let seed = 11;
  function pick<T>(xs: T[]) {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return xs[seed % xs.length];
  }
  for (let round = 0; round < 200; round++) {
    const scopes = new Map<object, string | undefined>();
    const clauses = Array.from({ length: 1 + (round % 7) }, () => {
      const clause = { ...template, entryId: pick(names), action: pick(["publish", "delete"]) };
      scopes.set(clause, pick([undefined, ...names]));
      return clause;
    });
    const same = (i: number, j: number) => {
      const [c, d] = [clauses[i], clauses[j]];
      const [s, t] = [scopes.get(c), scopes.get(d)];
      return c.action === d.action && s === t && (s !== undefined || c.entryId === d.entryId);
    };
    const expected: number[][] = [];
    clauses.forEach((_, i) => {
      const group = expected.find((g) => same(g[0], i));
      if (group) group.push(i);
      else expected.push([i]);
    });
    const { groups } = analyzeConflicts(clauses, { scope: (c) => scopes.get(c) });
    assert.deepEqual(
      groups.map((g) => g.indices),
      expected,
    );
  }
});

test("the key theorems model the key analyzeConflicts builds", () => {
  const source = readFileSync(new URL("../src/conflicts.ts", import.meta.url), "utf8");
  assert.match(
    source,
    /return JSON\.stringify\(\[scope === undefined, scope \?\? clause\.entryId, same\(clause\.action\)\]\);/,
  );
});

test("keyJson writes the text JSON.stringify writes", { skip: !process.env.LEAN }, () => {
  const units = [
    0x22, 0x5c, 0x08, 0x0c, 0x0a, 0x0d, 0x09, 0x00, 0x1f, 0x7f, 0x41, 0x2f, 0xe9, 0x2028, 0xd83d,
    0xde00, 0xd800, 0xdfff,
  ];
  let seed = 5;
  function pick() {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed;
  }
  const text = () =>
    String.fromCharCode(...Array.from({ length: pick() % 6 }, () => units[pick() % units.length]));
  const codes = (s: string) => [...s].map((c) => c.codePointAt(0)!);
  const show = (xs: number[]) => `[${xs.join(", ")}]`;
  const cases = Array.from({ length: 300 }, () => [pick() % 2 === 0, text(), text()] as const);
  for (const [, name, action] of cases) {
    assert.equal([...name].join(""), name);
    assert.equal([...action].join(""), action);
  }
  const lean = `${theorems}
#eval do
  for (b, s, t) in ([${cases.map(([b, s, t]) => `(${b}, ${show(codes(s))}, ${show(codes(t))})`).join(", ")}] : List (Bool × List Nat × List Nat)) do
    IO.println (Kernel.keyJson b s t)
`;
  const path = join(mkdtempSync(join(tmpdir(), "aunque-key-")), "Key.lean");
  writeFileSync(path, lean);
  const run = spawnSync(process.env.LEAN!, [path], { encoding: "utf8", timeout: 300000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(
    run.stdout.trim().split("\n"),
    cases.map((c) => show(codes(JSON.stringify(c)))),
  );
});
