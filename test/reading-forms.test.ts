import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { analyzeSkills } from "../src/skills.ts";

const path = "course/SKILL.md";

test("reading steps keep their raw columns through emphasis, lists and sentence boundaries", () => {
  const lines = [
    "1. **Read `references/a.md`** before any audit or review.",
    "2. **Load `references/b.md`, `references/c.md`, and `references/d.md`.**",
    "3. If needed, use 🗂️. Refer to `assets/map.png`. Read `references/e.md` and `references/f.md`.",
    "**See:** `references/g.md` for details.",
    "**See** `references/h.md`.",
    "**Reference**: See `references/i.md`.",
    "**Reference:** See `references/j.md` (Setup section) and `references/k.md` (Workflow 2).",
  ];
  const file = { path, text: lines.join("\r\n") };
  const expected = lines.flatMap((line, i) =>
    Array.from(line.matchAll(/`([^`]+)`/g), (m) => ({
      kind: "resource",
      target: "course/" + m[1],
      source: { path, line: i + 1, column: m.index + 2 },
      status: "unchecked",
    })),
  );
  assert.deepEqual(analyzeSkills([file]).references, expected);
  const inventory = expected.slice(1).map((r) => r.target);
  const result = analyzeSkills([file], { inventory, complete: true });
  assert.deepEqual(
    result.references,
    expected.map((r, i) => ({ ...r, status: i ? "resolved" : "missing" })),
  );
  assert.deepEqual(
    result.diagnostics.map((d) => [d.code, d.source]),
    [["skill.missing", expected[0].source]],
  );
});

test("alternatives, guarded lists and quoted instructions do not require local files", () => {
  for (const text of [
    "Read `references/a.md` or `references/b.md`.",
    "Read `references/a.md` or skip this step.",
    "Read `references/a.md` (Setup) or `references/b.md` (Review).",
    "Load `references/a.md`, `references/b.md`, or `references/c.md`.",
    "**See:** `references/a.md` if available.",
    "Refer to `references/a.md` and `references/b.md` from the other skill.",
    "## Optional\n- **Read `references/a.md`**.",
    "If approved:\n- Refer to `references/a.md`.",
    "Do not\n**read** `references/a.md`.",
    "Load `assets/a.svg` and `assets/b.svg`\nonly when requested.",
    "Read `references/a.md`?",
    "For example, stop. Read `references/a.md`.",
    "## Data (if available)\nRead `references/a.md`.",
    "You may\nread `references/a.md`.",
    "Example: Stop. Read `references/a.md`.",
    "Say “Stop. Read `references/a.md`. Now wait.”",
    "Use ``Stop. Read `references/a.md`. Now wait.``",
    "Create `assets/a.svg`. Write `assets/b.svg`.",
    "Copy `assets/a.svg` to `assets/b.svg`.",
    "# Guide. Read `references/a.md`.",
  ]) {
    assert.deepEqual(analyzeSkills([{ path, text }], { complete: true }).references, [], text);
  }
});

test("examples, wrapped restrictions and optional labels end before the next paragraph", () => {
  for (const step of [
    "For example:\n- Refer to `references/a.md`.\n- Read `references/b.md`.",
    "**Examples:**\n\n1. Read `references/a.md`.",
    "If the file exists\nRefer to `references/a.md`.",
    "Do not ever\nRefer to `references/a.md`.",
    "**Step 2 (optional) — Export**: confirm first. See `references/a.md`.",
    "**Optional step**: ask first. See `references/a.md`.",
    "- **Optional step:** ask first.\n  See `references/a.md`.",
  ]) {
    const text = step + "\n\nRead `references/required.md` to pick or customize a style.";
    const result = analyzeSkills([{ path, text }], { complete: true });
    assert.deepEqual(
      result.references.map((r) => r.target),
      ["course/references/required.md"],
      step,
    );
  }
});

test("descriptive headings and list introductions do not guard required reads", () => {
  for (const text of [
    "## Decide when to update the report\nRead `references/report.md` to choose a schedule.",
    "Decide if the report needs updating:\n- Read `references/report.md`.",
    "## Distinguish optional inputs from required ones\nRead `references/report.md`.",
  ]) {
    const result = analyzeSkills([{ path, text }], { complete: true });
    assert.deepEqual(result.diagnostics.map((d) => d.code), ["skill.missing"], text);
  }
});

test("wrapped guards do not suppress independent sentences on the continuation line", () => {
  for (const text of [
    "If needed, review the setup\nwith a teammate. Read `references/required.md`.",
    "Do not\nrun the setup script. Read `references/required.md`.",
    "Do not\nread `references/skipped.md`; **Read** `references/required.md`.",
  ]) {
    const result = analyzeSkills([{ path, text }], { complete: true });
    assert.deepEqual(result.references.map((r) => r.target), ["course/references/required.md"], text);
  }
});

test("only alternatives attached to the file list suppress a required read", () => {
  for (const text of [
    "Read `references/a.md` to choose `fast` or `slow`.",
    "Read `references/a.md` to select `assets/one.png` or `assets/two.png`.",
  ]) {
    const result = analyzeSkills([{ path, text }], { complete: true });
    assert.deepEqual(result.references.map((r) => r.target), ["course/references/a.md"], text);
  }
  for (const text of [
    "Read `references/a.md` **or** `references/b.md`.",
    "Read `references/a.md`, **`references/b.md`** (Setup), *or* `references/c.md`.",
    "Read `references/a.md`\n**or** skip this step.",
  ]) {
    assert.deepEqual(analyzeSkills([{ path, text }], { complete: true }).references, [], text);
  }
});

test("emphasized file operands preserve each path's column", () => {
  const text = "**Read** **`references/a.md`** and **`references/b.md`**.";
  const { references } = analyzeSkills([{ path, text }], { complete: true });
  assert.deepEqual(
    references.map((r) => [r.target, r.source.column]),
    ["references/a.md", "references/b.md"].map((target) => ["course/" + target, text.indexOf(target) + 1]),
  );
});

test("example scope stops at a separate list of the same depth", () => {
  const text = "For example:\n- Read `references/example.md`.\n\n1. Read `references/required.md`.";
  const { references } = analyzeSkills([{ path, text }], { complete: true });
  assert.deepEqual(references.map((r) => r.target), ["course/references/required.md"]);
});

test("audit points at the missing second input without disclosing either path", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "readings-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "SKILL.md");
  const inventory = join(dir, "inventory.txt");
  const step = "Read `references/first.md` and `references/private-canary.md`.";
  writeFileSync(file, "---\nname: " + basename(dir) + "\ndescription: Read docs\n---\n" + step);
  writeFileSync(inventory, join(dir, "references/first.md"));
  const result = spawnSync(
    process.execPath,
    ["src/cli.ts", "audit", "--inventory", inventory, "--complete", file],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /first\.md|private-canary/);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.references, { resolved: 1, missing: 1 });
  assert.deepEqual(
    report.diagnostics.map((d: { source: object }) => d.source),
    [{ file: 1, line: 5, column: step.indexOf("references/private") + 1 }],
  );
});
