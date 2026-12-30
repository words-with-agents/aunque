import assert from "node:assert/strict";
import test from "node:test";
import { locate, scan } from "../src/index.ts";

test("locates offsets in either order and picks up edits to a source", () => {
  const path = "AGENTS.md";
  const file = { path, text: "a\r\n🧭\n\n" };
  assert.deepEqual(locate(file, file.text.length), { path, line: 4, column: 1 });
  assert.deepEqual(locate(file, 5), { path, line: 2, column: 3 });
  assert.deepEqual(locate(file, 2), { path, line: 1, column: 3 });
  file.text = "abc\ndef";
  assert.deepEqual(locate(file, 5), { path, line: 2, column: 2 });
});

test("keeps the selection text and body separate, then runs analyzers", () => {
  const file = {
    path: "check/SKILL.md",
    text: "---\nname: check\ndescription: Check a report\n---\nRead the report.",
  };
  const result = scan(
    [file, { path: "AGENTS.md", text: "Start here." }],
    [
      {
        analyze({ entries }) {
          assert.equal(entries.length, 3);
        },
      },
    ],
  );
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(
    result.entries.map((e) => [e.text, e.source.line]),
    [
      ["Check a report", 3],
      ["Read the report.", 5],
      ["Start here.", 1],
    ],
  );
  assert.equal(
    scan([{ ...file, text: file.text.replace("Check a report", "") }]).diagnostics[0].code,
    "skill.header",
  );
});

test("one file holds named prompts, including fenced headings", () => {
  const path = ".agents/prompts.md";
  const text =
    "# Review\n## summary\nRead {{ data.name }}\n~~~md\n## example\n~~~\n## next\nRead more.";
  const result = scan([{ path, text }]);
  assert.deepEqual(
    result.entries.map((e) => [e.id, e.holes, e.source.line]),
    [
      [path + "#summary", 1, 3],
      [path + "#next", 0, 8],
    ],
  );
  assert.equal(
    scan([{ path, text: text.replace("## next", "## summary") }]).diagnostics[0].code,
    "prompt.id",
  );
});

test("marks prompts after hidden markup and searches each character once", (t) => {
  const path = ".agents/prompts.md";
  const hidden = (text: string) => {
    const searched = t.mock.method(String.prototype, "lastIndexOf");
    const { entries } = scan([{ path, text }]);
    const total = searched.mock.calls
      .filter((call) => call.arguments[0] === "<!--")
      .reduce((sum, call) => sum + String(call.this).length, 0);
    searched.mock.restore();
    assert.ok(total <= text.length, `searched ${total} of ${text.length} characters`);
    return entries.filter((e) => e.htmlBeforeStart).map((e) => e.id.split("#")[1]);
  };
  const fenced = "Run it.\n```html\n<div>\n<!--\n```\n";
  assert.deepEqual(hidden("## a\n" + fenced + "## b\n<!--\n## c\n-->\n## d\nRun."), ["c"]);
  assert.deepEqual(hidden("## a\n<!--\n```\n-->\n```\n## b\n" + fenced + "## c\nRun."), []);
  assert.deepEqual(hidden("## a\n<!--\n```\n<div>\n-->\n```\n## b\nRun."), ["b"]);
  assert.deepEqual(hidden("## a\r\n- ```\r\n  <b>\r\n## b\r\n<b>\r\n## c\r\nRun."), ["c"]);
  const sections = Array.from({ length: 200 }, (_, i) => `## p${i}\n${fenced}`).join("");
  assert.deepEqual(hidden(sections), []);
  assert.equal(hidden("<!--\n" + sections).length, 200);
});

test("classifies Windows-separated markdown paths like POSIX paths", () => {
  const posixFiles = [
    {
      path: "skills/check/SKILL.md",
      text: "---\nname: check\ndescription: Check a report\n---\nRead the report.",
    },
    {
      path: "sub/AGENTS.md",
      text: "# Guide\n## first\nRead input.\n## second\nWrite output.",
    },
    {
      path: ".agents/prompts.md",
      text: "## summary\nRead {{ data.name }}",
    },
    {
      path: ".agents/mcp.md",
      text: "# Catalog\n## read/x\nRead a record.",
    },
    {
      path: ".agents/glossary.md",
      text: "# Terms\n| Preferred | Avoid |\n| --- | --- |\n",
    },
  ];
  const winFiles = posixFiles.map((file) => ({ ...file, path: file.path.replaceAll("/", "\\") }));
  const posixResult = scan(posixFiles);
  const winResult = scan(winFiles);
  assert.deepEqual(
    winResult.entries.map((e) => [e.kind, e.id.replaceAll("\\", "/")]),
    posixResult.entries.map((e) => [e.kind, e.id]),
  );
  assert.deepEqual(
    winResult.diagnostics.map((d) => d.code),
    posixResult.diagnostics.map((d) => d.code),
  );
  assert.equal(
    scan([
      {
        path: "skills\\other\\SKILL.md",
        text: "---\nname: check\ndescription: Check a report\n---\nRead the report.",
      },
    ]).diagnostics[0]?.code,
    "skill.header",
  );
});
