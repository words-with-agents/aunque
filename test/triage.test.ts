import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileExceptions, doctor, scan, triagePrerequisites } from "../src/index.ts";

const path = "private.md";
const sentence = "Escalate the ticket only when the editor accepts this final response.";

function rows(text: string) {
  const sources = [{ path, text }];
  const { triage, ...rest } = doctor(sources, { triage: true });
  assert.deepEqual(rest, doctor(sources, { semantics: {} }));
  assert.ok(triage);
  assert.doesNotMatch(JSON.stringify(triage), /private|editor|ticket|draft/);
  return triage;
}

test("triage distinguishes likely roles without promoting a sentence to a rule", () => {
  for (const [text, kind] of [
    [sentence, "instruction"],
    ["You must send the reply only when the editor accepts the draft.", "instruction"],
    ["Only when the editor accepts the draft, send the reply.", "instruction"],
    ["The service runs only if the cache is warm.", "description"],
    ["Reports are available only when the manager accepts the request.", "description"],
    ["This rule does not apply when waived.", "exception"],
    ["Only when needed.", "uncertain"],
  ])
    assert.deepEqual(
      rows(text).map((row) => row.kind),
      [kind],
      text,
    );
  assert.equal(rows(sentence)[0].hasReview, false);
  assert.equal(doctor([{ path, text: sentence }]).triage, undefined);
});

test("a visible command can still depend on its preceding sentence", () => {
  const text = "Review the 🐱. Send it only when approved.";
  const [entry] = scan([{ path, text }]).entries;
  const compiled = compileExceptions(entry);
  const [reading] = triagePrerequisites(entry, compiled);
  assert.deepEqual(reading, { index: 1, kind: "instruction", related: 0 });
  assert.equal(compiled.nodes[reading.index].independent, false);
  assert.equal(compiled.nodes[reading.index].kind, "unresolved");
  assert.deepEqual(rows(text), [
    {
      kind: "instruction",
      source: { file: 1, line: 1, column: 16 },
      related: { file: 1, line: 1, column: 1 },
      hasReview: true,
    },
  ]);
});

test("an exception points to the rule that the compiler narrowed", () => {
  assert.deepEqual(rows("Never publish. This rule does not apply when waived."), [
    {
      kind: "exception",
      source: { file: 1, line: 1, column: 16 },
      related: { file: 1, line: 1, column: 1 },
      hasReview: false,
    },
  ]);
});

test("abstains on permissions, compound conditions and unfamiliar commands", () => {
  for (const text of [
    "You may send the report only when the editor accepts the article.",
    "The agent is allowed to send the report only when approved.",
    "Send the report only when the author agrees and the recipient confirms.",
    "Send the report only when (urgent & paid).",
    "Escalate reports only when the editor accepts the article.",
    "Frobnicate the ticket only when the editor accepts the article.",
  ])
    assert.deepEqual(
      rows(text).map((row) => row.kind),
      ["uncertain"],
      text,
    );
});

test("skips quoted, dynamic and modeled prerequisites and questions", () => {
  for (const text of [
    "> " + sentence,
    "## Examples\n" + sentence,
    "“" + sentence + "”",
    sentence + "\nPrint {{ data.value }}.",
    "Publish the draft only if approved.",
    "Send the report _only_ _if_ the editor accepts the final response.",
    "Should I send the report only when the editor approves?",
  ])
    assert.deepEqual(rows(text), [], text);
});

test("recognizes Markdown emphasis around prerequisite keywords", () => {
  for (const phrase of ["only **when**", "**only** when", "**only when**", "**only** **when**"]) {
    const text = `Send the report ${phrase} the editor accepts this final response.`;
    const readings = rows(text);
    assert.equal(readings.length, 1, text);
    assert.equal(readings[0].kind, "instruction", text);
    assert.deepEqual(readings[0].source, { file: 1, line: 1, column: 1 }, text);
  }
});

test("one citation survives duplicate includes", () => {
  const report = doctor(
    [
      {
        path: ".agents/prompts.md",
        text: "## main\n@./prompts/more.md#ref\n@./prompts/more.md#ref",
      },
      { path: ".agents/prompts/more.md", text: "## ref\r\n" + sentence },
    ],
    { triage: true },
  );
  assert.equal(report.coverage.unresolved, 3);
  assert.deepEqual(
    report.triage?.map((row) => row.source),
    [{ file: 2, line: 2, column: 1 }],
  );
});

test("the CLI accepts triage with or without the explicit semantics flag", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  for (const args of [["--triage"], ["--semantics", "--triage"]]) {
    const result = spawnSync(process.execPath, [cli, "doctor", ...args, "-"], {
      input: sentence,
      encoding: "utf8",
    });
    assert.equal(result.status, 0);
    assert.doesNotMatch(result.stdout + result.stderr, /editor|ticket/);
    const report = JSON.parse(result.stdout);
    assert.ok(report.semantics);
    assert.equal(report.triage[0].kind, "instruction");
  }
});

test("the CLI reports triage even when Lean cannot start", (t) => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "prompts-triage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "guide.md");
  const output = join(dir, "report.json");
  writeFileSync(file, `${sentence}\nPublish. Never publish.`);
  const fd = openSync(output, "w");
  try {
    const result = spawnSync(process.execPath, [cli, "doctor", "--triage", "--lean", file], {
      stdio: ["ignore", fd, "inherit"],
      env: { ...process.env, LEAN: join(dir, "missing-lean") },
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 2);
  } finally {
    closeSync(fd);
  }
  const report = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(report.triage[0].kind, "instruction");
  assert.equal(report.fidelity.pending, 2);
  assert.equal(report.logic.conflicts, 1);
  assert.equal(report.logic.lean, "unavailable");
});

test("an action word can modify the subject of a description", () => {
  for (const phrase of ["Build logs appear", "Review comments appear", "Open tickets appear"])
    assert.equal(rows(phrase + " only when the editor accepts the final response.")[0]?.kind, "uncertain", phrase);
});

test("recognizes imperative prerequisites left for triage", () => {
  const condition = " only when the editor accepts this final response.";
  for (const phrase of [
    "Build the package",
    "Review these comments",
    "Open a ticket",
    "Send it",
    "You must build logs",
  ])
    assert.equal(rows(phrase + condition)[0].kind, "instruction", phrase);
});

test("separates readings and review flags inside a single decoded expression", () => {
  const lines = [
    "Escalate the incident only when support confirms the outage.",
    "The queue runs only when a team confirms the outage.",
    "Send the report only when finance approves this final invoice.",
    "Send the message only when finance approves this final invoice.",
  ];
  for (const source of [
    { path: "private.ts", text: `generateText({prompt: ${JSON.stringify(lines)}.join("\\n")})` },
    {
      path: "private/SKILL.md",
      text: `---\nname: private\ndescription: >\n  ${lines.join("\n  ")}\n---\n`,
    },
  ]) {
    const { triage, ...rest } = doctor([source], { triage: true });
    assert.deepEqual(rest, doctor([source], { semantics: {} }));
    assert.equal(rest.diagnostics.filter((item) => item.code === "compiler.review").length, 1);
    assert.deepEqual(
      triage?.map((row) => [row.kind, row.hasReview]),
      [
        ["instruction", false],
        ["description", false],
        ["instruction", true],
        ["instruction", false],
      ],
      source.path,
    );
    assert.ok(triage);
    for (const row of triage) assert.deepEqual(row.source, triage[0].source);
    assert.doesNotMatch(JSON.stringify(triage), /private|finance|outage/);
  }
});
