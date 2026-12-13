import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempDisposableSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compileExceptions, doctor, scopeContext } from "../src/index.ts";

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
