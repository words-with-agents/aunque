import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { doctor } from "../src/doctor.ts";

const privateWord = "private_marker";
const path = privateWord + ".txt";
const first = "Before publishing the private_marker, review the private_marker.";
const second = "Before reviewing the private_marker, publish the private_marker.";

function run(args: string[], input: string, status = 0) {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "doctor", ...args], { input, encoding: "utf8" });
  assert.doesNotMatch(result.stdout + result.stderr, /private_marker/);
  assert.equal(result.stderr, "");
  assert.equal(result.status, status);
  return JSON.parse(result.stdout);
}

test("reports both ends of a cycle in stdin without exposing the object", () => {
  const result = run(["-"], first + "\n" + second);
  assert.equal(result.coverage.directive, 2);
  const cycle = result.diagnostics.find((d: { code: string }) => d.code === "logic.cycle");
  assert.deepEqual([cycle.source.line, cycle.related.line].sort(), [1, 2]);
  assert.ok(cycle.suggestion);
  assert.deepEqual(run(["-"], first).diagnostics, []);
  assert.equal(run([path + "/missing.md"], "", 2).error.code, "input.invalid");
  assert.equal(run(["-", "-"], first, 2).error.code, "input.invalid");
});

test("visible ATX headings reset conditional scope even with comments or no title", () => {
  for (const heading of ["## General <!-- note -->", "## <!-- note -->", "## ", "##"]) {
    const text = ["## If ready", "- Save.", heading, "Review. Never review."].join("\r\n");
    const result = doctor([{ path: "guide.md", text }]);
    assert.equal(result.coverage.directive, 3, heading);
    assert.deepEqual(result.diagnostics.map(({ code }) => code), ["logic.conflict"], heading);
    assert.equal(result.diagnostics[0].source.line, 4, heading);
    assert.equal(result.diagnostics[0].related?.line, 4, heading);
  }
});

test("excluded headings do not change instruction scope or trigger review", () => {
  const text =
    "Before saving, review.\n<!--\n```\n## Before publishing\n-->\n" +
    "```\n## Before publishing\n```\nBefore reviewing, save.\n" +
    "## **Examples** <!-- note -->\n### Before publishing\nNever save.";
  const result = doctor([{ path, text }]);
  assert.equal(result.coverage.directive, 2);
  assert.deepEqual(result.diagnostics.map(({ code }) => code), ["logic.cycle"]);
});

test("maps expanded instructions and review suggestions to their original files", () => {
  const output = doctor([
    { path: ".agents/prompts.md", text: "## main\n@./prompts/more.md#ref\nNever publish." },
    {
      path: ".agents/prompts/more.md",
      text: "## ref\r\nReview the form.\r\nPublish.\r\nOnly if ready, send.",
    },
  ]);
  assert.equal(output.entries, 2);
  assert.equal(output.coverage.directive, 5);
  assert.equal(output.coverage.unresolved, 2);
  const conflict = output.diagnostics.find((d) => d.code === "logic.conflict");
  assert.deepEqual(conflict?.source, { file: 2, line: 3, column: 1 });
  assert.deepEqual(conflict?.related, { file: 1, line: 3, column: 1 });
  for (const d of output.diagnostics.filter((d) => d.code === "compiler.review"))
    assert.deepEqual(d.source, { file: 2, line: 4, column: 1 });
  assert.doesNotMatch(JSON.stringify(output), /\.agents|main|publish\./i);
});

test("rejects malformed authored batches once and still reads unrelated input", () => {
  const report = doctor([
    { path: ".agents/prompts.md", text: "## x\nPublish.\n## x\nNever publish." },
    { path, text: "Review the report." },
  ]);
  assert.deepEqual(
    report.diagnostics.map((d) => d.code),
    ["prompt.id"],
  );
  assert.equal(report.entries, 1);
  assert.equal(report.coverage.directive, 1);
});

test("runs extension rules on copies and binds their findings to node indices", () => {
  const files = [{ path, text: "Review the private_marker.\nNever review the private_marker." }];
  let directives = 0;
  const output = doctor(files, {
    rules: [
      (entry, compiled) => {
        directives += compiled.coverage.directive;
        entry.text = "";
        compiled.nodes[1].source.line = 2000;
        compiled.nodes.pop();
        return [1];
      },
    ],
  });
  assert.equal(directives, 2);
  const finding = output.diagnostics.find((d) => d.code === "doctor.rule");
  assert.deepEqual(finding?.source, { file: 1, line: 2, column: 1 });
  assert.equal(finding?.rule, 1);
  assert.ok(output.diagnostics.some((d) => d.code === "logic.conflict"));
  assert.doesNotMatch(JSON.stringify(output), /private_marker|2000/);
  for (const rule of [
    () => [99],
    () => {
      throw Error(privateWord);
    },
    () => [privateWord] as unknown as number[],
  ])
    assert.throws(() => doctor(files, { rules: [rule] }), { message: "Check the Doctor rule." });
});

test("keeps scopes distinct unless explicitly shared and honors rank and branches", () => {
  const files = [
    { path, text: "Publish." },
    { path: "other.txt", text: "Never publish." },
  ];
  assert.deepEqual(doctor(files).diagnostics, []);
  assert.equal(
    doctor(files, { configure: () => ({ scope: "shared" }) }).diagnostics[0].code,
    "logic.conflict",
  );
  assert.deepEqual(
    doctor(files, { configure: (entry) => ({ scope: "shared", rank: entry.id === path ? 1 : 0 }) })
      .diagnostics,
    [],
  );
  assert.deepEqual(
    doctor(
      [
        {
          path: "x.ts",
          text: 'defineAgent({ instructions: ready ? "Publish." : "Never publish." })',
        },
      ],
      { configure: () => ({ scope: "shared" }) },
    ).diagnostics,
    [],
  );
});

test("anchors decoded literals at their expression and counts dynamic input", () => {
  const output = doctor(
    [
      {
        path: "private_marker.ts",
        text: 'defineAgent({ instructions: "Publish.\\nNever publish.", system: value })',
      },
      { path, text: "The lab has one door." },
    ],
    { configure: () => ({ facts: ["The lab has one door."] }) },
  );
  assert.equal(output.coverage.holes, 1);
  assert.equal(output.coverage.fact, 1);
  const d = output.diagnostics.find((d) => d.code === "logic.conflict");
  assert.deepEqual(d?.source, { file: 1, line: 1, column: 29 });
  assert.deepEqual(d?.source, d?.related);
  assert.doesNotMatch(JSON.stringify(output), /private_marker|door/);
});

test("projects columns after variable-width typed slots and a nested include", () => {
  const title = "Review {{ data.count: number }}. Publish.";
  const output = doctor([
    {
      path: ".agents/prompts.md",
      text: "## a\n@#b\nNever publish.\n## b\n@./prompts/extra.md#start",
    },
    { path: ".agents/prompts/extra.md", text: "## start\n" + title },
  ]);
  const conflict = output.diagnostics.find((d) => d.code === "logic.conflict");
  assert.deepEqual(conflict?.source, { file: 2, line: 2, column: title.indexOf("Publish.") + 1 });
  assert.deepEqual(conflict?.related, { file: 1, line: 3, column: 1 });
  assert.equal(output.coverage.holes, 3);
});

test("rejects ambiguous file numbers and hides callback errors", () => {
  const file = { path, text: first };
  assert.throws(() => doctor([file, { ...file, path: "./" + path }]), {
    message: "Supply each file once.",
  });
  assert.throws(
    () =>
      doctor([file], {
        configure: () => {
          throw Error(privateWord);
        },
      }),
    { message: "Check the Doctor configuration." },
  );
});

test("counts only active authored bindings in both the rule hook and the report", () => {
  const text =
    "## demo\n~~~md\n{{ data.item }}\n~~~\nKeep `{{ data.example }}`.\nRead {{ data.title }}.";
  const observed: number[] = [];
  const report = doctor([{ path: ".agents/prompts.md", text }], {
    rules: [
      (_, compiled) => {
        observed.push(compiled.coverage.holes);
        return [];
      },
    ],
  });
  assert.deepEqual(observed, [1]);
  assert.equal(report.coverage.holes, 1);
});

test("projects a list restriction after another sentence to its own column", () => {
  const text = "Revisa. Por favor, no hagas lo siguiente\n- Publica.";
  const { diagnostics } = doctor([{ path, text: "# Guide\n\n" + text }]);
  assert.deepEqual(diagnostics.map((d) => d.source), [{ file: 1, line: 3, column: 9 }]);
  const included = doctor([
    { path: ".agents/prompts.md", text: "## main\n@./prompts/more.md#ref" },
    { path: ".agents/prompts/more.md", text: "## ref\r\n" + text },
  ]);
  assert.deepEqual(included.diagnostics.map((d) => d.source), [
    { file: 2, line: 2, column: 9 },
    { file: 2, line: 2, column: 9 },
  ]);
});
