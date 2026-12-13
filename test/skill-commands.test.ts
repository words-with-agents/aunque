import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { analyzeSkills } from "../src/skills.ts";

const path = "demo/SKILL.md";

test("a required command pair checks each script and ignores the arguments", () => {
  const text =
    "## Setup\r\n4. Run `node scripts/doctor.js --config hyperexecute.yaml` and `node scripts/validate-config.js hyperexecute.yaml`.";
  const inventory = ["demo/scripts/doctor.js"];
  const partial = analyzeSkills([{ path, text }], { inventory });
  assert.deepEqual(
    partial.references.map(({ kind, target, status, source }) => [kind, target, status, source]),
    [
      ["resource", "demo/scripts/doctor.js", "resolved", { path, line: 2, column: 14 }],
      ["resource", "demo/scripts/validate-config.js", "unchecked", { path, line: 2, column: 70 }],
    ],
  );
  assert.deepEqual(partial.diagnostics, []);
  const full = analyzeSkills([{ path, text }], { inventory, complete: true });
  assert.deepEqual(
    full.diagnostics.map(({ code, source }) => [code, source]),
    [["skill.missing", { path, line: 2, column: 70 }]],
  );
});

test("only the program is an input, even when arguments look like scripts", () => {
  const text = [
    "- Execute `python3 ./scripts/qa/check.py --config scripts/fixture.py`.",
    "- Run `bash scripts/test.sh scripts/arg.sh` and `sh scripts/setup.sh`.",
    "- Run `python scripts/verify.py --out=scripts/report.txt`.",
  ].join("\n");
  const { references } = analyzeSkills([{ path, text }]);
  assert.deepEqual(
    references.map((r) => r.target),
    [
      "demo/scripts/qa/check.py",
      "demo/scripts/test.sh",
      "demo/scripts/setup.sh",
      "demo/scripts/verify.py",
    ],
  );
  assert.equal(references[0].source.column, 20);
  assert.deepEqual(
    analyzeSkills([{ path: "AGENTS.md", text }], { complete: true }).diagnostics,
    [],
  );
});

test("command steps use sentence and nested list offsets", () => {
  const text = [
    "Check the environment. Run `node scripts/first.js`. Execute `python scripts/second.py`.",
    "",
    "1. Prepare:",
    "    - Run `node scripts/nested.js`.",
  ].join("\n");
  const { diagnostics } = analyzeSkills([{ path, text }], { complete: true });
  assert.deepEqual(
    diagnostics.map(({ code, source }) => [code, source]),
    [
      ["skill.missing", { path, line: 1, column: 34 }],
      ["skill.missing", { path, line: 1, column: 69 }],
      ["skill.missing", { path, line: 4, column: 17 }],
    ],
  );
});

test("extensionless scripts and comma-separated arguments are literal inputs", () => {
  const text =
    "Run `bash scripts/setup` and `node scripts/check.js --format=json,pretty scripts/a,scripts/b`.";
  const { references } = analyzeSkills([{ path, text }], { complete: true });
  assert.deepEqual(
    references.map(({ target, status, source }) => [target, status, source.column]),
    [
      ["demo/scripts/setup", "missing", 11],
      ["demo/scripts/check.js", "missing", 36],
    ],
  );
});

test("commands in examples, alternatives and conditional scopes stay out of the inventory", () => {
  const run = "Run `node scripts/render.mjs --help`";
  for (const text of [
    run + " or `node scripts/batch.mjs --help` for the authoritative CLI list.",
    run + "\nor `node scripts/batch.mjs`.",
    run + " if needed.",
    run + "\nonly when requested.",
    run + "\nbut only if it exists.",
    "Check the environment. " + run + " or `node scripts/batch.mjs`.",
    "Check the environment. " + run + " if needed.",
    "1. If enabled:\n    - " + run,
    "    " + run,
    "    - " + run,
    "If enabled:\n- " + run,
    "### 1A — Infrastructure Check (if available)\nRun `python3 scripts/check.py`.",
    "## Optional\n" + run,
    "Do not\n" + run,
    "You may\n" + run,
    "## Example\n" + run,
    "> " + run,
    "~~~\n" + run + "\n~~~",
  ]) {
    assert.deepEqual(analyzeSkills([{ path, text }], { complete: true }).references, [], text);
  }
});

for (const prefix of ["For example:\n- ", "If the file exists\n", "Do not ever\n"]) {
  test(`only the next paragraph requires a script after ${prefix.split("\n")[0]}`, () => {
    const text = prefix + "Run `node scripts/a.js`.\n\nRun `node scripts/b.js`.";
    const { references } = analyzeSkills([{ path, text }], { complete: true });
    assert.deepEqual(
      references.map(({ target, source }) => [target, source.line]),
      [["demo/scripts/b.js", 4]],
    );
  });
}

test("dynamic, compound and unsupported commands cannot produce partial dependencies", () => {
  for (const command of [
    "python -m scripts/mod.py",
    "node --inspect scripts/run.js",
    "echo scripts/test.sh",
    "node /scripts/app.js",
    "node scripts/../app.js",
    "node scripts/..",
    "node scripts/$app.js",
    "node scripts/app.js ${mode}",
    "bash scripts/a.sh && bash scripts/b.sh",
    "sh scripts/test.sh > scripts/out.txt",
    "node scripts/app.js --format={json,pretty}",
    "node scripts/a.js` and `node scripts/<mode>.js",
  ]) {
    const text = "Run `" + command + "`.";
    assert.deepEqual(analyzeSkills([{ path, text }], { complete: true }).references, [], text);
  }
});

test("a missing script fails the audit CLI without printing commands or arguments", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "commands-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "SKILL.md");
  writeFileSync(
    file,
    "---\nname: " +
      basename(dir) +
      "\ndescription: Check a script\n---\nRun `node scripts/private-canary.js --config private-value.yaml`.",
  );
  const result = spawnSync(process.execPath, ["src/cli.ts", "audit", "--complete", file], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /private-canary|private-value|--config/);
  assert.deepEqual(
    JSON.parse(result.stdout).diagnostics.map((d: { code: string }) => d.code),
    ["skill.missing"],
  );
});
