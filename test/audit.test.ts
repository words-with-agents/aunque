import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const secret = "private-canary";
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function run(args: string[], input = "", status = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
    ...(input ? { input } : {}),
  });
  assert.doesNotMatch(result.stdout + result.stderr, /private-canary/i);
  assert.equal(result.status, status);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

test("finds conflicting instructions in stdin without quoting them", () => {
  const output = run(
    ["audit", "-"],
    "Always publish the private-canary.\nNever publish the private-canary.",
  );
  assert.equal(output.clauses, 2);
  assert.equal(output.diagnostics[0].code, "logic.conflict");
  assert.equal(output.diagnostics[0].source.file, 1);
  assert.deepEqual(output.diagnostics[0].related, { file: 1, line: 2, column: 1 });
  assert.ok(output.diagnostics[0].witness);
});

test("compares conditions by their normalized key", () => {
  const output = run(
    ["audit", "-"],
    "Publish the report if the user asks.\nPublish the report if the user has asked.",
  );
  assert.deepEqual(output.diagnostics.map((d: { code: string }) => d.code), ["logic.duplicate"]);
});

test("anchors conflict locations for decoded strings to their source entry", (t) => {
  const dir = mkdtempSync(join(tmpdir(), secret));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "source.ts");
  writeFileSync(
    path,
    "const report = prompt`Always publish the private-canary.\\nNever publish the private-canary.`;",
  );
  const [diagnostic] = run(["audit", path]).diagnostics;
  assert.equal(diagnostic.code, "logic.conflict");
  assert.deepEqual(diagnostic.source, { file: 1, line: 1, column: 22 });
  assert.deepEqual(diagnostic.related, diagnostic.source);
});

test("handles a JSONL conversation and rejects incomplete or malformed rows privately", () => {
  const turn = JSON.stringify({ thread: secret, role: "user", text: "Do that." });
  const agent = JSON.stringify({ thread: secret, role: "assistant", text: "Review it." });
  const report = run(["turns"], agent + "\n" + turn + "\n");
  assert.equal(report.skipped, 1);
  assert.equal(report.diagnostics[0].turn, 2);
  assert.equal(run(["turns"], turn + "\n" + secret, 2).error.code, "turn.invalid");
  assert.equal(run(["turns"], JSON.stringify({ text: secret }), 2).error.line, 1);
  assert.equal(run(["turns"]).analyzed, 0);
  assert.equal(run(["turns"], turn + "\r\n").analyzed, 1);
  assert.equal(run(["turns"], turn + "\n\n", 2).error.line, 2);
  assert.equal(run(["turns"], turn + "\u00a0", 2).error.line, 1);
});

test("preserves the original scan and reads only the explicit manifest path", (t) => {
  const dir = mkdtempSync(join(tmpdir(), secret));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skill = join(dir, "SKILL.md");
  const inventory = join(dir, "files.txt");
  const ref = secret + ".md";
  writeFileSync(
    skill,
    "---\nname: " +
      dir.split(/[\\/]/).at(-1) +
      "\ndescription: Check a report\n---\nRead [rules](" +
      ref +
      ").",
  );
  writeFileSync(inventory, join(dir, ref) + "\n");
  assert.deepEqual(run([skill]), { entries: 2, partial: 0, diagnostics: 0 });
  assert.equal(run(["audit", skill]).references.unchecked, 1);
  assert.equal(run(["audit", "--complete", skill], "", 1).diagnostics[0].code, "skill.missing");
  const complete = run(["audit", "--complete", "--inventory", inventory, skill]);
  assert.equal(complete.references.resolved, 1);
  assert.equal(complete.skills[0].unmeasured, 1);
  assert.equal(run(["audit", join(dir, ref)], "", 2).error.code, "input.invalid");
});

test("compares two versions with optional tokens and strips private rule ids", (t) => {
  const dir = mkdtempSync(join(tmpdir(), secret));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = join(dir, secret + ".md"),
    after = join(dir, "next.md");
  writeFileSync(before, "You may omit the notes.");
  writeFileSync(after, "You must omit the notes.");
  const output = run(["compare", before, after, "--tokens", "8"], "", 1);
  assert.equal(output.score.fidelity, 0);
  assert.equal(output.score.per100, null);
  assert.equal(output.diagnostics[0].code, "revision.strengthened");
  assert.equal(output.diagnostics[0].source.file, 2);
  assert.equal(output.diagnostics[0].related.file, 1);
  assert.equal(run(["compare", before, "-"], "You must omit the notes.", 1).score, null);
  for (const args of [
    ["compare", before, after, "--tokens", secret],
    ["compare", "-", "-"],
    ["audit", "--unknown", secret],
    ["audit", "--inventory", secret],
  ])
    assert.equal(run(args, "", 2).error.code, "input.invalid");
});

test("keeps instructions in different files separate and accounts for abstentions", async () => {
  const { audit } = await import("../src/audit.ts");
  const report = audit([
    { path: secret + ".md", text: "Publish the report." },
    { path: "other.txt", text: "Never publish the report. Can you publish it?" },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /private-canary|publish|other\.txt/i);
  assert.equal(report.diagnostics.length, 0);
  assert.equal(report.clauses, 2);
  assert.equal(report.abstentions.question, 1);
  assert.deepEqual(
    report.byFile.map((row) => [row.file, row.clauses, row.abstentions]),
    [
      [1, 1, 0],
      [2, 1, 1],
    ],
  );
});

test("prioritizes missed constraints while preserving total counts and anonymous coordinates", async () => {
  const { audit } = await import("../src/audit.ts");
  const text = "## Notes\r\n" + "- Review 🧪 before publishing.\r\n".repeat(25);
  const line = "- **Never** publish the private-canary before review.";
  const report = audit([
    { path: secret + ".md", text },
    { path: "AGENTS.md", text: "## Rules\n" + line },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /private-canary|\.md|publish|🧪/i);
  assert.equal(report.review.items.length, 20);
  assert.equal(report.review.total, 27);
  assert.equal(report.review.counts.timing, 26);
  assert.equal(report.review.counts.constraint, 1);
  const [first, second] = report.review.items;
  assert.equal(first.kind, "constraint");
  assert.deepEqual(first.source, { file: 2, line: 2, column: line.indexOf("Never") + 1 });
  assert.deepEqual(second.source, {
    file: 1,
    line: 2,
    column: text.split("\n")[1].indexOf("before") + 1,
  });
  assert.equal(report.review.items.at(-1)?.source.line, 20);
  assert.deepEqual(report.diagnostics, []);
});

test("queues only unresolved directives from prose, with no private input in CLI output", () => {
  const report = run(
    ["audit", "-"],
    [
      "Review is due by Friday.",
      "When can I publish?",
      "Maybe publish before review.",
      "Use this, for example, before review.",
      "If it passes and is approved, review and publish the private-canary.",
      "~~~",
      "Never publish before review.",
      "~~~",
    ].join("\n"),
  );
  assert.deepEqual(
    report.review.items.map((item: { kind: string }) => item.kind),
    ["guard", "compound"],
  );
  assert.deepEqual(report.review.items[0].source, { file: 1, line: 5, column: 1 });
  assert.equal(
    report.review.items[1].source.column,
    "If it passes and is approved, review and publish".lastIndexOf("and") + 1,
  );
});

test("does not claim source coordinates for decoded code or metadata", async () => {
  const { audit } = await import("../src/audit.ts");
  const report = audit([
    { path: "example.ts", text: 'defineAgent({ instructions: "Never publish before review." });' },
    {
      path: "SKILL.md",
      text: "---\nname: example\ndescription: 'Never publish before review.'\n---\nReview the notes before publishing.\n",
    },
  ]);
  assert.equal(report.entries, 3);
  assert.deepEqual(
    report.review.items.map((i) => i.source),
    [{ file: 2, line: 5, column: 18 }],
  );
});
