import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { audit } from "../src/audit.ts";
import { analyzeSkills } from "../src/skills.ts";

const skill = {
  path: "deck/SKILL.md",
  text:
    "---\r\nname: deck\r\ndescription: Make slides\r\n---\r\n" +
    "2. Read `references/private-canary.md` before choosing a style.\r\n" +
    "3. Run `scripts/render.py` with that style.",
};

test("a skill can read a missing input and run a present script on the next line", () => {
  const inventory = ["deck/scripts/render.py"];
  const partial = analyzeSkills([skill], { inventory });
  assert.deepEqual(partial.diagnostics, []);
  assert.deepEqual(
    partial.references.map((r) => [r.kind, r.target, r.status]),
    [
      ["resource", "deck/references/private-canary.md", "unchecked"],
      ["resource", "deck/scripts/render.py", "resolved"],
    ],
  );
  const report = audit([skill], { inventory, complete: true });
  assert.deepEqual(report.references, { missing: 1, resolved: 1 });
  assert.equal(report.skills[0].unmeasured, 1);
  assert.deepEqual(
    report.diagnostics.map((d) => [d.code, d.source]),
    [["skill.missing", { file: 1, line: 5, column: 10 }]],
  );
  assert.doesNotMatch(JSON.stringify(report), /private-canary|render\.py/);
});

test("reading different sections measures one file without suggesting a redundant link", () => {
  const file = {
    ...skill,
    text: "Read `references/chart.md` for example 1.\nSee `references/chart.md` for example 2.",
  };
  const doc = { path: "deck/references/chart.md", text: "Line charts and bar charts" };
  const result = analyzeSkills([file, doc], { complete: true });
  assert.equal(result.references.length, 2);
  assert.equal(result.skills[0].referenceBytes, Buffer.byteLength(doc.text));
  assert.deepEqual(result.diagnostics, []);
});

test("outputs, other roots, conditional inputs and examples are not dependencies", () => {
  const text = [
    "Create `references/output.png`.",
    "Read `references/optional.md` if it exists.",
    "Read `references/rules.md` from the other skill.",
    "Read `references/<theme>.md`.",
    "Run `scripts/test_${mode}.py`.",
    "Read `.config/project.json`.",
    "Read `scripts/../result.md`.",
    "Read `/tmp/data.md`.",
    "> Read `references/quote.md`.",
    "<!--",
    "Read `references/hidden.md`.",
    "-->",
    "- ~~~",
    "  Run `scripts/demo.sh`.",
    "  ~~~",
    "## Examples",
    "Read `references/example.md`.",
  ].join("\n");
  const result = analyzeSkills([{ ...skill, text }], { complete: true });
  assert.deepEqual(result.references, []);
  assert.deepEqual(result.diagnostics, []);
});

test("guards, optional sections and wrapped restrictions also apply to resource steps", () => {
  for (const text of [
    "If the style file exists:\n- Read `references/style.md`.",
    "Read `references/style.md`\nonly if available.",
    "## Optional\nRead `references/style.md`.",
    "Optional:\n- Read `references/style.md`.",
    "Do not\nrun `scripts/test.py`.",
  ]) {
    const report = analyzeSkills([{ ...skill, text }], { complete: true });
    assert.deepEqual(report.references, [], text);
    assert.deepEqual(report.diagnostics, [], text);
  }
  for (const prefix of ["## Optional\n### Setup\nRead", "Optional:\n- Read"]) {
    const text =
      prefix + " `references/a.md`.\n## Required\nRead `references/b.md`. Do not skip it.";
    const result = analyzeSkills([{ ...skill, text }], { complete: true });
    assert.deepEqual(
      result.references.map((r) => r.target),
      ["deck/references/b.md"],
    );
  }
});

test("resource guards belong to the matched instruction, including wrapped restrictions", () => {
  const text = [
    "Read `references/required.md`. When done, continue.",
    "Read `references/temporal.md` only after the user opts in.",
    "Read `references/wrapped.md`",
    "but only if it exists.",
    "Read `references/continued.md` for formatting.",
    "If needed, ask the user for clarification.",
  ].join("\n");
  const result = analyzeSkills([{ ...skill, text }], { complete: true });
  assert.deepEqual(result.references.map((ref) => ref.target), [
    "deck/references/required.md",
    "deck/references/continued.md",
  ]);
});

test("nested list prose retains source columns without scanning indented code", () => {
  const text = [
    "1. Prepare",
    "   1. Configure",
    "      1. Read `references/style.md`.",
    "      2. [Setup](docs/setup.md)",
    "",
    "             Read `references/example.md`.",
    "             [Example](docs/example.md)",
  ].join("\n");
  const result = analyzeSkills([{ ...skill, text }], { complete: true });
  assert.deepEqual(result.references.map((ref) => [ref.target, ref.source.line, ref.source.column]), [
    ["deck/references/style.md", 3, 16],
    ["deck/docs/setup.md", 4, 18],
  ]);
  for (const path of ["AGENTS.md", "CLAUDE.md"]) {
    const report = audit([{ path, text }], { complete: true });
    assert.deepEqual(report.diagnostics.map(({ code, source }) => [code, source]), [
      ["guide.missing", { file: 1, line: 4, column: 18 }],
    ]);
  }
});

test("comments hide only their own text and preserve reference columns", () => {
  const text = [
    "Read `references/style.md`. <!-- if it exists -->",
    "[Setup](docs/setup.md) <!-- [Hidden](docs/hidden.md)",
    "[Still hidden](docs/still-hidden.md) --> [Next](next.md)",
    "<!-- hidden --> [Last](last.md)",
  ].join("\n");
  const result = analyzeSkills([{ ...skill, text }], { complete: true });
  assert.deepEqual(result.references.map((ref) => [ref.target, ref.source.line, ref.source.column]), [
    ["deck/references/style.md", 1, 7],
    ["deck/docs/setup.md", 2, 9],
    ["deck/next.md", 3, 49],
    ["deck/last.md", 4, 24],
  ]);
  for (const path of ["AGENTS.md", "CLAUDE.md"]) {
    const report = audit([{ path, text }], { complete: true });
    assert.deepEqual(report.diagnostics.map(({ code, source }) => [code, source]), [
      ["guide.missing", { file: 1, line: 2, column: 9 }],
      ["guide.missing", { file: 1, line: 3, column: 49 }],
      ["guide.missing", { file: 1, line: 4, column: 24 }],
    ]);
  }
});

test("guide links use the guide directory and stay separate from skill measurements", () => {
  const guide = {
    path: "app/AGENTS.md",
    text: "# Start\r\n- Install: [`setup`](docs/private-canary.mdx) and [config](../config.md#intro).",
  };
  assert.deepEqual(audit([guide]).diagnostics, []);
  const report = audit([guide], { inventory: ["config.md"], complete: true });
  assert.deepEqual(
    report.diagnostics.map((d) => [d.code, d.source]),
    [["guide.missing", { file: 1, line: 2, column: 22 }]],
  );
  assert.deepEqual(report.skills, []);
  assert.deepEqual(report.references, {});
  assert.doesNotMatch(JSON.stringify(report), /private-canary/);
});

test("multiline comment endings preserve example list ownership and link columns", () => {
  const text = [
    "- ## Examples",
    "  A sample <!-- internal note",
    "  --> - [Illustration](missing.md)",
    "- ## Required",
    "  A step <!-- internal note",
    "  --> - [Setup](setup.md)",
  ].join("\n");
  for (const [path, code] of [
    ["AGENTS.md", "guide.missing"],
    ["CLAUDE.md", "guide.missing"],
    [skill.path, "skill.missing"],
  ]) {
    const header = path === skill.path ? "---\nname: deck\ndescription: Make slides\n---\n" : "";
    const report = audit([{ path, text: header + text }], { complete: true });
    assert.deepEqual(report.diagnostics.map(({ code, source }) => [code, source]), [
      [code, { file: 1, line: header ? 10 : 6, column: 17 }],
    ]);
  }
});

test("a guide reached from a skill only reports each broken link once", () => {
  const result = analyzeSkills(
    [
      { ...skill, text: "[Guide](../AGENTS.md)" },
      { path: "AGENTS.md", text: "[Read](absent.md)" },
    ],
    { complete: true },
  );
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.skills.length, 1);
});

test("the audit CLI reports a missing guide link without printing the target", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guides-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "CLAUDE.md");
  writeFileSync(
    file,
    "[Read](private-canary.md) [External](https://example.test/) [Intro](#intro)",
  );
  const result = spawnSync(process.execPath, ["src/cli.ts", "audit", "--complete", file], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /private-canary/);
  assert.deepEqual(
    JSON.parse(result.stdout).diagnostics.map((d: { code: string }) => d.code),
    ["guide.missing"],
  );
});
