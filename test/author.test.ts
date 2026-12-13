import assert from "node:assert/strict";
import test from "node:test";
import { compilePrompts, renderPrompt } from "../src/author.ts";

const path = ".agents/prompts.md";
const more = ".agents/prompts/checks.md";
const input = [
  { path, text: "## review\nRead {{ data.title }}.\n@./prompts/checks.md#limit\nStop." },
  { path: more, text: "## limit\nGive {{ data.count: number }} examples." },
];

test("composes explicit entries with source locations and ViteHub scalar bindings", () => {
  const { prompts, diagnostics } = compilePrompts(input);
  assert.deepEqual(diagnostics, []);
  const [review] = prompts;
  assert.equal(review.id, path + "#review");
  assert.equal(review.text, "Read {{ data.title }}.\nGive {{ data.count }} examples.\nStop.");
  assert.deepEqual({ ...review.inputs }, { title: "string", count: "number" });
  assert.equal(review.holes, 2);
  assert.equal(
    review.origins.find((o) => o.start === review.text.indexOf("Give"))?.source.path,
    more,
  );
  assert.equal(review.origins.find((o) => o.start === review.text.indexOf("Stop"))?.source.line, 4);
});

test("follows references relative to the owning file, including local headings", () => {
  const { prompts, diagnostics } = compilePrompts([
    { path: more, text: "## reply\r\n@#intro\r\nAnswer.\r\n## intro\r\n@../prompts.md#start" },
    { path, text: "## start\r\nStart here." },
    { path: "other.md", text: "## start\nUnrelated." },
  ]);
  assert.deepEqual(diagnostics, []);
  assert.equal(prompts[0].text, "Start here.\r\nAnswer.\r\n");
  assert.deepEqual(prompts[0].origins[0].source, { path, line: 2, column: 1 });
  assert.equal(prompts.length, 3);
});

test("tracks literal and slot starts across skipped lines and many bindings", () => {
  const body = "🦋\n\nKeep {{ data.first }}.\n~~~\ncode\n~~~\n{{ data.last }}";
  const { prompts } = compilePrompts([{ path, text: "## example\n" + body }]);
  assert.deepEqual(
    prompts[0].origins.map(({ source }) => [source.line, source.column]),
    [
      [2, 1],
      [4, 6],
      [4, 22],
      [8, 1],
    ],
  );
  assert.equal(
    compilePrompts([{ path: "x#y/" + path, text: "## ok\nRun." }]).diagnostics[0].code,
    "prompt.path",
  );
});

test("keeps fenced examples and inline code literal", () => {
  const body =
    "~~~md\n## pretend\n@#missing\n{{ data.count: number }}\n~~~\nKeep `{{ data.example }}`.";
  const { prompts, diagnostics } = compilePrompts([{ path, text: "## example\n" + body }]);
  assert.deepEqual(diagnostics, []);
  assert.equal(prompts[0].text, body);
  assert.equal(prompts[0].holes, 0);
});

test("distinguishes container code blocks from indented paragraph continuations", () => {
  const body = [
    "    {{ data.indented: number }}",
    "",
    "> ~~~md",
    "> {{ data.quote: number }}",
    "> ~~~",
    "",
    "- ```md",
    "  {{ data.list: boolean }}",
    "  ```",
    "",
    "Read",
    "    {{ data.title: string }}.",
  ];
  for (const newline of ["\n", "\r\n"]) {
    const text = body.join(newline);
    const { prompts, diagnostics } = compilePrompts([{ path, text: "## example" + newline + text }]);
    assert.deepEqual(diagnostics, []);
    assert.deepEqual({ ...prompts[0].inputs }, { title: "string" });
    assert.equal(prompts[0].text, text.replace("title: string", "title"));
    assert.deepEqual(prompts[0].origins[1].source, { path, line: 13, column: 5 });
  }
});

test("does not consume headings after a blockquote's unclosed fence", () => {
  const { prompts, diagnostics } = compilePrompts([
    { path, text: "## example\n> ~~~md\n> {{ data.literal: number }}\n## next\nRead." },
  ]);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(prompts.map(({ id, holes }) => [id, holes]), [
    [path + "#example", 0],
    [path + "#next", 0],
  ]);
});

test("resolves split prompt filenames containing spaces", () => {
  const { prompts, diagnostics } = compilePrompts([
    { path, text: "## review\n@./prompts/my checks.md#limit" },
    { path: ".agents/prompts/my checks.md", text: "## limit\nStop." },
  ]);
  assert.deepEqual(diagnostics, []);
  assert.equal(prompts[0].text, "Stop.");
});

test("fails the entire library on missing, conflicting or recursive definitions", () => {
  for (const [body, code] of [
    ["@#missing", "prompt.missing"],
    ["@./prompts/example.md", "prompt.reference"],
    ["@../outside/.agents/prompts.md#allowed", "prompt.reference"],
    ["@#other\n## other\n@#review", "prompt.cycle"],
    ["Keep.\n## review\nRead.", "prompt.id"],
    ["{{ data.n: number }}\n@#extra\n## extra\n{{ data.n: boolean }}", "prompt.type"],
    ["{{ data.title: bigint }}", "prompt.slot"],
    ["{{ data.title", "prompt.slot"],
    ["{{ data.constructor }}", "prompt.slot"],
    ["{{ data.__proto__ }}", "prompt.slot"],
    ["{{ data._title }}", "prompt.slot"],
    ["{{ data.title_ }}", "prompt.slot"],
    ["{{ data.first__name }}", "prompt.slot"],
    ["{{ data.sensitive() }}", "prompt.slot"],
  ]) {
    const { diagnostics, prompts, types } = compilePrompts([
      { path, text: "## review\n" + body },
      { path: "outside/.agents/prompts.md", text: "## allowed\nSkip." },
    ]);
    assert.equal(diagnostics[0]?.code, code);
    assert.deepEqual(prompts, []);
    assert.equal(types, "");
    assert.doesNotMatch(JSON.stringify(diagnostics), /sensitive/);
  }
  assert.equal(
    compilePrompts([input[0], { path: "./.agents/prompts.md", text: "## duplicate\nStop." }])
      .diagnostics[0].code,
    "prompt.duplicate",
  );
});

test("bounds depth and repeated expansion even with no cycles", () => {
  for (const refs of [1, 2]) {
    const n = refs === 1 ? 35 : 18;
    const text = Array.from(
      { length: n },
      (_, i) =>
        "## section" +
        i +
        "\n" +
        (i === n - 1 ? "Run." : ("@#section" + (i + 1) + "\n").repeat(refs)),
    ).join("\n");
    assert.equal(compilePrompts([{ path, text }]).diagnostics[0]?.code, "prompt.limit");
  }
  assert.equal(
    compilePrompts([{ path, text: "## review\n" + "x".repeat(4 * 1024 * 1024 + 1) }]).diagnostics[0]
      ?.code,
    "prompt.limit",
  );
});

test("passes only validated scalars to the renderer without executing input code", async () => {
  const { prompts } = compilePrompts(input);
  let called = 0;
  const title = "{{ data.secret }}";
  const render = async (template: string, { data }: { data: Record<string, unknown> }) => {
    called++;
    assert.deepEqual({ ...data }, { title, count: 0 });
    return template;
  };
  assert.equal(
    await renderPrompt(prompts[0], { title, count: 0, secret: "private" }, render),
    prompts[0].text,
  );
  for (const count of [NaN, Infinity, "3", false, undefined, {}])
    assert.throws(() => renderPrompt(prompts[0], { title, count }, render), TypeError);
  const own = {
    get title() {
      throw Error("Getter executed");
    },
    count: 1,
  };
  assert.throws(() => renderPrompt(prompts[0], own, render), TypeError);
  assert.throws(
    () => renderPrompt(prompts[0], Object.create({ title, count: 1 }), render),
    TypeError,
  );
  assert.equal(called, 1);
});

test("emits type declarations as data, even when headings contain TypeScript syntax", async () => {
  const ts = (await import("typescript")).default;
  const heading = 'x": any; } export const injected = 1; //';
  const { types } = compilePrompts([
    { path, text: "## " + heading + "\n{{ data.ready: boolean }}" },
  ]);
  const source = ts.createSourceFile("prompts.ts", types, ts.ScriptTarget.Latest);
  assert.equal(source.statements.length, 1);
  const first = source.statements[0];
  assert.ok(ts.isInterfaceDeclaration(first));
  assert.equal(first.members.length, 1);
  assert.equal(first.members[0].name?.getText(source), JSON.stringify(path + "#" + heading));
  assert.match(types, /"ready": boolean/);
});
