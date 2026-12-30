import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempDisposableSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compileExceptions, compilePrompts, doctor, scan, scopeContext } from "../src/index.ts";

const sentence = "Escalate the ticket only when the editor accepts the final response.";
const path = "private.md";

function read(prefix: string) {
  const entry = {
    text: prefix + sentence,
    id: "local",
    kind: "prompt",
    source: { path, line: 4, column: 7 },
    holes: 0,
  };
  const compiled = compileExceptions(entry);
  const target = compiled.nodes.find((node) => node.start === prefix.length)!;
  return scopeContext(entry, compiled, target);
}

test("a list introduction can govern across a blank line", () => {
  const prefix = "## If approved\nDraft steps:\n\n- ";
  assert.deepEqual(read(prefix)?.map(({ text }) => text), ["If approved", "Draft steps:", "-"]);
  assert.deepEqual(
    doctor([{ path, text: prefix + sentence }], { context: true }).triage?.[0].context?.map(
      ({ source }) => source.line,
    ),
    [1, 2, 4],
  );
});

test("a list introduction stops governing when its list ends", () => {
  const prefix = "## If approved\n- Review the draft.\n  Draft steps:\n  - Open the draft.\n\n";
  const release = prefix + "  Release steps:\n  - ";
  const expected = ["If approved", "-", "Release steps:", "-"];
  assert.deepEqual(
    read(release)?.map(({ text }) => text),
    expected,
  );
  assert.deepEqual(
    read(release + "Check the release.\n  - ")?.map(({ text }) => text),
    expected,
  );
  assert.deepEqual(
    read(prefix + "  ")?.map(({ text }) => text),
    ["If approved", "-"],
  );
  assert.deepEqual(
    doctor([{ path, text: release + sentence }], { context: true }).triage?.[0].context?.map(
      ({ source }) => source.line,
    ),
    [1, 2, 6, 7],
  );
});

test("cites the inherited condition and just the selected list marker", () => {
  const prefix = "## If approved\n- Private sibling.\n- ";
  const context = read(prefix);
  assert.ok(context);
  assert.deepEqual(
    context.map((item) => [item.kind, item.text, item.condition?.atom]),
    [
      ["heading", "If approved", "approved"],
      ["list", "-", undefined],
    ],
  );
  assert.deepEqual(
    context.map((item) => item.source),
    [
      { path, line: 4, column: 10 },
      { path, line: 6, column: 1 },
    ],
  );
  for (const { start, end, text } of context) assert.equal(prefix.slice(start, end), text);
  const files = [{ path, text: prefix + sentence }];
  const report = doctor(files, { context: true });
  assert.deepEqual(report.triage?.[0].context, [
    { kind: "heading", source: { file: 1, line: 1, column: 4 }, modeled: true },
    { kind: "list", source: { file: 1, line: 3, column: 1 }, modeled: true },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /private|approved|editor|sibling/i);
});

test("nested list conditions keep their polarity and stop at sibling boundaries", () => {
  const prefix = "## If approved\r\n- Unless blocked:\r\n  1. ";
  const items = read(prefix);
  assert.ok(items);
  assert.deepEqual(
    items.map((c) => [c.kind, c.text, c.source.line, c.source.column]),
    [
      ["heading", "If approved", 4, 10],
      ["list", "-", 5, 1],
      ["lead", "Unless blocked:", 5, 3],
      ["list", "1.", 6, 3],
    ],
  );
  assert.deepEqual(items[2].condition, { atom: "blocked", positive: false, exception: true });
  for (const { start, end, text } of items) assert.equal(prefix.slice(start, end), text);
  assert.deepEqual(
    read(prefix + "Skip the draft.\r\n- ")?.map((c) => c.text),
    ["If approved", "-"],
  );
  assert.deepEqual(
    read(prefix + "Skip the draft.\r\n## Notes\r\n")?.map((c) => c.text),
    ["Notes"],
  );
});

test("a list continuation cites the marker without quoting the preceding instruction", () => {
  const prefix = "## If approved\n- Review the draft.\n  ";
  const items = read(prefix);
  assert.ok(items);
  assert.deepEqual(
    items.map(({ kind, text, source }) => [kind, text, source.line, source.column]),
    [
      ["heading", "If approved", 4, 10],
      ["list", "-", 5, 1],
    ],
  );
  const report = doctor([{ path: "-", text: prefix + sentence }], { context: true });
  assert.deepEqual(report.triage?.[0].context, [
    { kind: "heading", source: { file: 1, line: 1, column: 4 }, modeled: true },
    { kind: "list", source: { file: 1, line: 2, column: 1 }, modeled: true },
  ]);
});

test("only the list introduction is cited, even after a surrogate pair", () => {
  const items = read("Review the 🐱. If verified:\n- ");
  assert.ok(items);
  assert.deepEqual(
    items.map((c) => c.text),
    ["If verified:", "-"],
  );
  assert.equal(items[0].start, 15);
  assert.equal(items[0].source.column, 22);
  assert.equal(items[0].condition?.atom, "verified");
  assert.deepEqual(
    read("Private sentence. Steps:\n1) ")?.map((c) => c.text),
    ["Steps:", "1)"],
  );
});

test("later list introductions are cited without the instruction that opened their scope", () => {
  const frontmatter = "---\nname: test\ndescription: Test\n---\n";
  for (const [prefix, expected] of [
    [
      "Review the draft.\nSteps:\n- ",
      [["heading", 5, 4], ["lead", 7, 1], ["list", 8, 1]],
    ],
    [
      "- Review the draft.\n  Steps:\n  - ",
      [["heading", 5, 4], ["list", 6, 1], ["lead", 7, 3], ["list", 8, 3]],
    ],
    [
      "- Review the draft.\n  If verified:\n  - ",
      [["heading", 5, 4], ["list", 6, 1], ["lead", 7, 3], ["list", 8, 3]],
    ],
  ] as const) {
    const file = { path: "SKILL.md", text: frontmatter + "## If approved\n" + prefix + sentence };
    const [row] = doctor([file], { context: true }).triage!;
    assert.deepEqual(
      row.context?.map(({ kind, source }) => [kind, source.line, source.column]),
      expected,
    );
    const entry = scan([file]).entries.find(({ id }) => id.endsWith("#body"))!;
    const compiled = compileExceptions(entry);
    const target = compiled.nodes.find(({ start }) => start === entry.text.indexOf(sentence))!;
    const context = scopeContext(entry, compiled, target);
    const lead = context?.find(({ kind }) => kind === "lead");
    assert.ok(lead);
    assert.equal(lead.text, prefix.includes("verified") ? "If verified:" : "Steps:");
    assert.equal(lead.condition?.atom, prefix.includes("verified") ? "verified" : undefined);
  }
});

test("unchanged authored sections cite their original source, not a composed chain", () => {
  const file = { path: ".agents/prompts.md", text: "## review\n### If approved\n- " + sentence };
  const [row] = doctor([file], { context: true }).triage!;
  assert.deepEqual(row.context, [
    { kind: "heading", source: { file: 1, line: 2, column: 5 }, modeled: true },
    { kind: "list", source: { file: 1, line: 3, column: 1 }, modeled: true },
  ]);
  const [entry] = compilePrompts([file]).prompts;
  const compiled = compileExceptions(entry);
  const target = compiled.nodes.find(({ start }) => start === entry.text.indexOf(sentence))!;
  assert.deepEqual(
    scopeContext(entry, compiled, target)?.map(({ text, start, end, source }) => [
      text, entry.text.slice(start, end), source.path, source.line, source.column,
    ]),
    [
      ["If approved", "If approved", file.path, 2, 5],
      ["-", "-", file.path, 3, 1],
    ],
  );
  const composed = { ...file, text: "## review\n### If approved\n@./prompts/steps.md#steps\n" };
  const fragment = { path: ".agents/prompts/steps.md", text: "## steps\n- " + sentence };
  const [expanded] = compilePrompts([composed, fragment]).prompts;
  const expandedCompiled = compileExceptions(expanded);
  const expandedNode = expandedCompiled.nodes.find(
    ({ start }) => start === expanded.text.indexOf(sentence),
  )!;
  assert.equal(scopeContext(expanded, expandedCompiled, expandedNode), undefined);
  assert.equal(doctor([composed, fragment], { context: true }).triage?.[0].context, null);
});

test("decoded scan entries cannot supply physical source positions", () => {
  const text = `generateText({prompt: ${JSON.stringify("## If approved\n- " + sentence)}})`;
  const file = { path: "review.ts", text };
  const [entry] = scan([file]).entries;
  const compiled = compileExceptions(entry);
  const target = compiled.nodes.find(({ start }) => start === entry.text.indexOf(sentence))!;
  assert.ok(target);
  assert.equal(scopeContext(entry, compiled, target), undefined);
  assert.equal(doctor([file], { context: true }).triage?.[0].context, null);
});

test("a heading with an unmodeled guard differs from an ordinary heading", () => {
  const items = read("# Notes\n## If approved or signed\n- ");
  assert.deepEqual(
    items?.map((c) => [c.guarded, c.condition]),
    [
      [false, undefined],
      [true, undefined],
      [false, undefined],
    ],
  );
  assert.deepEqual(read(""), []);
});

test("masked and incomplete scopes cannot supply evidence", () => {
  for (const prefix of [
    "## If `verified`\n",
    "## {{status}}\n",
    "## Notes. Hidden sentence.\n",
    "## Notes. Example: hidden sentence.\n",
    "- A private sentence.\n  - ",
    "If approved\n-----------\n- ",
  ])
    assert.equal(read(prefix), undefined, prefix);
  const text = `generateText({prompt: ${JSON.stringify(["## If approved", sentence])}.join("\\n")})`;
  assert.equal(doctor([{ path: "private.ts", text }], { context: true }).triage?.[0].context, null);
});

test("the context flag adds anonymous positions to the existing triage rows", () => {
  const text = "# Notes\n## If approved\n- " + sentence;
  const files = [{ path: "-", text }];
  const plain = doctor(files, { triage: true });
  const report = doctor(files, { context: true });
  assert.deepEqual(
    { ...report, triage: report.triage?.map(({ context: _context, ...row }) => row) },
    plain,
  );
  assert.deepEqual(
    report.triage?.[0].context?.map((c) => c.modeled),
    [false, true, true],
  );
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const temp = mkdtempDisposableSync(join(tmpdir(), "prompts-context-"));
  try {
    const file = join(temp.path, "prompt.md");
    const output = join(temp.path, "report.json");
    writeFileSync(file, text);
    const stdin = openSync(file, "r");
    const stdout = openSync(output, "w");
    try {
      const result = spawnSync(process.execPath, [cli, "doctor", "--context", "-"], {
        stdio: [stdin, stdout, "inherit"],
        timeout: 10_000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), JSON.parse(JSON.stringify(report)));
    } finally {
      closeSync(stdout);
      closeSync(stdin);
    }
  } finally {
    temp.remove();
  }
});

test("citations require the same enclosing scopes and selected sentence", () => {
  const text = "## If approved\n- " + sentence;
  const entry = { text, kind: "prompt", holes: 0, id: "p", source: { path, line: 1, column: 1 } };
  const compiled = compileExceptions(entry);
  const target = compiled.nodes.find((node) => node.start === text.indexOf(sentence))!;
  for (const changed of [text.replace("approved", "rejected"), text.replace("ticket", "folder")])
    assert.equal(scopeContext({ ...entry, text: changed }, compiled, target), undefined);
});

test("split instruction sections cannot certify an outer heading", () => {
  const text = "# If approved\n## When ready\n- " + sentence;
  const files = [{ path: "AGENTS.md", text }];
  const [row] = doctor(files, { context: true }).triage!;
  assert.equal(row.context, null);
  const root = doctor([{ path: "AGENTS.md", text: "## When ready\n- " + sentence }], {
    context: true,
  });
  assert.equal(root.triage?.[0].context?.length, 2);
});

test("reading every node parses the entry once and still sees later edits", () => {
  const text = "## If approved\n- " + Array(20).fill(sentence).join("\n- ");
  let parses = 0;
  const entry = {
    text,
    id: "p",
    kind: "prompt",
    holes: 0,
    source: { path, line: 1, column: 1 },
    // The row parser reads this field once per pass over the entry.
    get enclosingProhibition() {
      parses++;
      return undefined;
    },
  };
  const compiled = compileExceptions(entry);
  const rules = compiled.nodes.filter((node) => node.kind === "unresolved");
  assert.equal(rules.length, 20);
  parses = 0;
  const contexts = rules.map((node) => scopeContext(entry, compiled, node));
  assert.equal(parses, 1);
  for (const context of contexts)
    assert.deepEqual(context?.map((item) => item.text), ["If approved", "-"]);

  contexts[0]![0].condition!.atom = "edited";
  assert.equal(scopeContext(entry, compiled, rules[0])?.[0].condition?.atom, "approved");

  entry.text = text.replace("approved", "rejected");
  assert.equal(scopeContext(entry, compiled, rules[0]), undefined);
  entry.text = text;
  entry.source.line = 2;
  assert.equal(scopeContext(entry, compiled, rules[0]), undefined);
  entry.source.line = 1;
  assert.equal(scopeContext(entry, compiled, rules[0])?.length, 2);

  const [heading] = compiled.scopes;
  compiled.scopes[0] = { ...heading, text: "## If rejected" };
  assert.equal(scopeContext(entry, compiled, rules[0]), undefined);
  compiled.scopes[0] = heading;
  assert.equal(scopeContext(entry, compiled, rules[0])?.length, 2);
  compiled.relations = compiled.relations.filter((relation) => relation.from !== rules[0].id);
  assert.equal(scopeContext(entry, compiled, rules[0]), undefined);
});
