import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeSequences, compileSequences, doctor, scan } from "../src/index.ts";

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
    assert.deepEqual(
      result.diagnostics.map(({ code }) => code),
      ["logic.conflict"],
      heading,
    );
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
  assert.deepEqual(
    result.diagnostics.map(({ code }) => code),
    ["logic.cycle"],
  );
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

test("checks explicit limits per pass only on request", () => {
  const text = "Load Private_marker at most once per pass.\nLoad Private_marker twice in pass A.";
  const files = [{ path, text }];
  const baseline = doctor(files);
  assert.ok(!("semantics" in baseline));
  const result = doctor(files, { semantics: {} });
  assert.deepEqual(result.coverage, baseline.coverage);
  assert.equal(result.semantics?.conflicts, 1);
  assert.equal(result.semantics?.conditional, 0);
  const conflict = result.diagnostics.find((d) => d.code === "semantic.frequencyConflict");
  assert.deepEqual(conflict?.source, { file: 1, line: 1, column: 1 });
  assert.deepEqual(conflict?.related, { file: 1, line: 2, column: 1 });
  assert.doesNotMatch(JSON.stringify(result), /private_marker/i);
  const split = text.replace("twice in pass A", "once in pass A and once in pass B");
  const compatible = doctor([{ path, text: split }], { semantics: {} });
  assert.equal(compatible.semantics?.pairs, 1);
  assert.equal(compatible.semantics?.conflicts, 0);
});

const guard = "Do not load the same reviewer twice per pass.";
const order = [
  "| Request | Starts at | Usual order |",
  "| --- | --- | --- |",
  "| New draft | 1 | Ada on the draft, edit, then Ada again; then 2 and 3 |",
].join("\n");

test("reports a missing identity link only for relevant evidence, never as a conflict", () => {
  for (const text of [
    guard,
    guard + "\n" + order.replace("Ada again", "Bo again"),
    guard + "\n" + order.replaceAll("Ada", "edit"),
    guard + "\nLoad Ada once in pass A and once in pass B.",
  ]) {
    const report = doctor([{ path, text }], { semantics: {} });
    assert.equal(report.semantics?.unpaired, 0);
  }
  const text = guard + "\n" + order;
  const result = run(["--semantics", "-"], text);
  assert.deepEqual(result.semantics, {
    passages: 1,
    rows: 1,
    pairs: 0,
    conflicts: 0,
    conditional: 0,
    unpaired: 1,
    unmodeled: 0,
  });
  const missing = result.diagnostics.find(
    (d: { code: string }) => d.code === "semantic.missingBinding",
  );
  assert.equal(missing.source.line, 1);
  assert.equal(missing.related.line, 4);
  assert.doesNotMatch(JSON.stringify(result), /\bAda\b|New draft/);
  assert.equal(run(["--semantics"], "", 2).error.code, "input.invalid");
});

test("distinguishes an advisory order, a fresh action and an unmet phase condition", () => {
  const scope = privateWord;
  const bindings = [{ scope, actor: "Ada", action: "load", object: "reviewer" }];
  const phase = "Advance to the next phase only when approved.";
  const files = [
    { path, text: guard + "\n" + phase },
    { path: "other.txt", text: order },
  ];
  assert.equal(doctor(files, { semantics: { bindings } }).semantics?.pairs, 0);
  let calls = 0;
  const report = doctor(files, {
    configure() {
      calls++;
      return { scope };
    },
    semantics: { bindings },
  });
  assert.equal(calls, 2);
  assert.equal(report.semantics?.conditional, 2);
  assert.equal(report.semantics?.conflicts, 0);
  assert.equal(report.semantics?.unpaired, 0);
  const warnings = report.diagnostics.filter((d) => d.code === "semantic.interpretationSensitive");
  assert.deepEqual(
    warnings.map((w) => w.source.line),
    [1, 2],
  );
  for (const warning of warnings) {
    assert.match(warning.message, /usual order/);
    assert.deepEqual(warning.related, { file: 2, line: 3, column: 1 });
  }
  assert.match(warnings[0].suggestion!, /reuses/);
  assert.match(warnings[1].suggestion!, /advancement/);
  assert.doesNotMatch(JSON.stringify(report), /private_marker|\bAda\b|New draft|approved/);
  const stronger = doctor(files, {
    configure: (entry) => ({ scope, rank: entry.id === path ? 1 : 0 }),
    semantics: { bindings },
  });
  assert.equal(stronger.semantics?.pairs, 2);
  assert.equal(stronger.semantics?.conditional, 0);
});

test("reads leading prerequisites only in semantic mode", () => {
  const files = [{ path, text: "Only if ready, send.\nOnly if ready, publish." }];
  assert.equal(doctor(files).coverage.unresolved, 2);
  const report = doctor(files, { semantics: {} });
  assert.equal(report.coverage.directive, 2);
  assert.equal(report.semantics?.unmodeled, 0);
  assert.deepEqual(report.diagnostics, []);
});

test("projects a compound prerequisite through an include and keeps its witness private", () => {
  const files = [
    { path: ".agents/prompts.md", text: "## main\n@./prompts/more.md#ref\nIf approved, publish." },
    { path: ".agents/prompts/more.md", text: "## ref\r\nPublish only if approved and signed." },
  ];
  const report = doctor(files, { semantics: {} });
  const conflicts = report.diagnostics.filter((d) => d.code === "logic.conflict");
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].source, { file: 2, line: 2, column: 1 });
  assert.deepEqual(conflicts[0].related, { file: 1, line: 3, column: 1 });
  assert.deepEqual(conflicts[0].witness?.values, [true, false]);
  assert.doesNotMatch(JSON.stringify(report), /approved|signed|publish|\.agents/i);
  files[1].text = files[1].text.replace("and", "or");
  assert.deepEqual(doctor(files, { semantics: {} }).diagnostics, []);
});

test("warns once per unresolved entry without any modeled instruction", () => {
  const text = "Only if ready and signed or waived, send.\nOnly if ready or signed and waived, publish.";
  const report = doctor(
    [
      { path, text },
      { path: "other.txt", text: guard },
    ],
    { semantics: {} },
  );
  assert.equal(report.semantics?.unmodeled, 1);
  const gaps = report.diagnostics.filter((d) => d.code === "semantic.unmodeled");
  assert.deepEqual(
    gaps.map((gap) => gap.source),
    [{ file: 1, line: 1, column: 1 }],
  );
});

test("skips semantic findings for entries with compiler-detected holes", () => {
  for (const text of [
    "Load Ada at most once per pass.\nLoad Ada twice in pass A.\nReview {{ data.item }}.",
    "Review {{ data.item }}.",
  ]) {
    const files = [{ path, text }];
    const report = doctor(files, { semantics: {} });
    assert.equal(report.coverage.holes, 1);
    assert.deepEqual(report.coverage, doctor(files).coverage);
    assert.deepEqual(report.semantics, {
      passages: 0,
      rows: 0,
      pairs: 0,
      conflicts: 0,
      conditional: 0,
      unpaired: 0,
      unmodeled: 0,
    });
    assert.ok(!report.diagnostics.some((finding) => finding.code.startsWith("semantic.")));
  }
});

test("projects both semantic citations through includes and decoded strings", () => {
  const limit = "Load Ada at most once per pass.";
  const excess = "Load Ada twice in pass A.";
  const report = doctor(
    [
      { path: ".agents/prompts.md", text: "## main\n@./prompts/more.md#ref\n" + excess },
      { path: ".agents/prompts/more.md", text: "## ref\r\n" + limit },
      { path: "x.ts", text: 'defineAgent({ instructions: "' + limit + "\\n" + excess + '" })' },
    ],
    { semantics: {} },
  );
  const hits = report.diagnostics.filter((d) => d.code === "semantic.frequencyConflict");
  assert.equal(hits.length, 2);
  const composed = hits.find((d) => d.source.file === 2);
  assert.deepEqual(composed?.source, { file: 2, line: 2, column: 1 });
  assert.deepEqual(composed?.related, { file: 1, line: 3, column: 1 });
  const decoded = hits.find((d) => d.source.file === 3);
  assert.deepEqual(decoded?.source, { file: 3, line: 1, column: 29 });
  assert.deepEqual(decoded?.source, decoded?.related);
});

test("distinguishes a missing identity link from an unspecified pass", () => {
  const bindings = [{ scope: path, actor: "Ada", action: "load", object: "reviewer" }];
  const counted = [{ path, text: guard + "\nLoad Ada twice in pass A." }];
  assert.equal(doctor(counted, { semantics: {} }).semantics?.unpaired, 1);
  assert.equal(doctor(counted, { semantics: { bindings } }).semantics?.conflicts, 1);
  const required = order.replace("Usual order", "Required order");
  const report = doctor([{ path, text: guard + "\n" + required }], { semantics: { bindings } });
  assert.equal(report.semantics?.conflicts, 0);
  const warning = report.diagnostics.find((d) => d.code === "semantic.interpretationSensitive");
  assert.doesNotMatch(warning!.message, /usual order/);
  assert.match(warning!.message, /fresh action in the same interval/);
});

test("never invents positions inside decoded skill descriptions", () => {
  for (const scalar of [
    '"Load Ada at most once per pass.\\nLoad Ada twice in pass A."',
    ">-\n  Load Ada at most once per pass.\n  Load Ada twice in pass A.",
  ]) {
    const text = "---\nname: review\ndescription: " + scalar + "\n---\n";
    const report = doctor([{ path: "review/SKILL.md", text }], { semantics: {} });
    assert.equal(report.entries, 2);
    const start = { file: 1, line: 3, column: 14 };
    for (const d of report.diagnostics.filter((d) => d.code.startsWith("semantic."))) {
      assert.deepEqual(d.source, start);
      if (d.related) assert.deepEqual(d.related, start);
    }
  }
});

const cap = "Load Ada at most once per pass.";
const once = "Load Ada once in pass A.";
const again = "Load Ada again in pass A.";
const exception = "This rule does not apply when waived.";

test("the CLI explains an extra action without serializing the actor or condition", () => {
  const text = [cap, once, "Load Ada again in pass A unless private_marker."].join("\n");
  const report = run(["--semantics", "-"], text);
  assert.equal(report.semantics.conflicts, 0);
  assert.equal(report.semantics.conditional, 1);
  const hit = report.diagnostics.find(
    (d: { code: string }) => d.code === "semantic.conditionalSequence",
  );
  assert.deepEqual([hit.source.line, hit.first.line, hit.related.line], [1, 2, 3]);
  assert.deepEqual(hit.witness, { group: 0, scenario: 0, values: [false] });
  assert.doesNotMatch(JSON.stringify(report), /Ada|pass A\b|private_marker/i);
  assert.ok(!("semantics" in run(["-"], text)));
});

test("projects the limit, the included first action and the repeated action separately", () => {
  const report = doctor(
    [
      {
        path: ".agents/prompts.md",
        text: "## main\n" + cap + "\n@./prompts/more.md#context\n" + again,
      },
      { path: ".agents/prompts/more.md", text: "## context\r\n" + once },
    ],
    { semantics: {} },
  );
  const hit = report.diagnostics.find((d) => d.code === "semantic.sequenceConflict");
  assert.deepEqual(hit?.source, { file: 1, line: 2, column: 1 });
  assert.deepEqual(hit?.first, { file: 2, line: 2, column: 1 });
  assert.deepEqual(hit?.related, { file: 1, line: 4, column: 1 });
  assert.doesNotMatch(JSON.stringify(report), /\.agents|Ada|pass A\b/);
});

test("applies standalone exceptions to each premise without a second unconditional warning", () => {
  const twice = "Load Ada twice in pass A.";
  for (const lines of [
    [cap, exception, twice],
    [cap, twice, exception],
    [cap, once, exception, again],
    [cap, once, again, exception],
  ]) {
    const report = doctor([{ path, text: lines.join("\n") }], { semantics: {} });
    assert.equal(report.semantics?.conflicts, 0);
    assert.equal(report.semantics?.conditional, 1);
    const warning = report.diagnostics.find((d) => d.code === "semantic.conditionalSequence");
    assert.deepEqual(warning?.witness?.values, [false]);
    assert.doesNotMatch(JSON.stringify(report), /Ada|waived|private_marker/);
  }
  const lines = [cap, once, exception, "If waived, load Ada again in pass A."];
  const report = doctor([{ path, text: lines.join("\n") }], { semantics: {} });
  assert.equal(report.semantics?.sequences, 1);
  assert.equal(report.semantics?.conditional, 0);
  assert.equal(report.semantics?.conflicts, 0);
});

test("a shared scope can supply a limit without joining actions in different entries", () => {
  const scope = "shared";
  const configure = () => ({ scope });
  const files = [
    { path, text: guard },
    { path: "other.txt", text: once + "\n" + again },
  ];
  const semantics = { bindings: [{ scope, actor: "Ada", action: "load", object: "reviewer" }] };
  assert.equal(doctor(files, { configure, semantics: {} }).semantics?.unpaired, 1);
  assert.equal(doctor(files, { configure, semantics }).semantics?.conflicts, 1);
  assert.equal(doctor(files, { semantics }).semantics?.conflicts, 0);
  const stronger = doctor(files, {
    configure: (entry) => ({ scope, rank: entry.id === path ? 1 : 0 }),
    semantics,
  });
  assert.equal(stronger.semantics?.conflicts, 0);
  files[0].text += "\n" + once;
  files[1].text = again;
  assert.equal(doctor(files, { configure, semantics }).semantics?.conflicts, 0);
});

test("counts a direct excess once and warns when the sequence exceeds its budget", () => {
  const lines = [cap, once, again, "Load Ada twice in pass A."];
  const result = doctor([{ path, text: lines.join("\n") }], { semantics: {} });
  assert.equal(result.semantics?.conflicts, 1);
  lines.push("{{dynamic}}");
  assert.equal(
    doctor([{ path, text: lines.join("\n") }], { semantics: {} }).semantics?.conflicts,
    0,
  );
  const text = [
    cap,
    once,
    ...Array.from({ length: 9 }, (_, i) => "If state" + i + ", load Ada again in pass A."),
  ].join("\n");
  const skipped = doctor([{ path, text }], { semantics: {} });
  assert.ok(skipped.diagnostics.some((d) => d.code === "semantic.sequenceLimit"));
  assert.equal(skipped.semantics?.conflicts, 0);
});

test("resolves a private sequence witness against the same local exception policy", () => {
  const files = [{ path: "review.md", text: [cap, exception, once, again].join("\n") }];
  const { diagnostics } = doctor(files, { semantics: {} });
  const hit = diagnostics.find((d) => d.code === "semantic.conditionalSequence");
  assert.ok(hit?.witness);
  const [entry] = scan(files).entries;
  const { groups } = analyzeSequences(compileSequences(entry));
  const { atoms, decisions } = groups[hit.witness.group];
  assert.deepEqual(atoms, ["waived"]);
  assert.deepEqual(hit.witness.values, [false]);
  assert.equal(decisions[hit.witness.scenario].status, "conflict");
  assert.deepEqual(decisions[1].effective, ["1"]);
});
