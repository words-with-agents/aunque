import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { prompt, scan } from "../src/index.ts";
test("binds tags, ignores local lookalikes and never reads a substitution", () => {
  const text = [
    "import { prompt as p } from 'example'",
    'const instruction=p`Line one\nLine two ${doNotRun("private")}`',
    "function f(p) { return p`shadow` }",
    "const prompt=String.raw, a=prompt`noise`",
    'const unrelated={prompt:"select_account"}',
    'defineMcpTool({title:"Read",description:["One","Two"].join("\\n"),inputSchema:v.description("Label")})',
    "defineMcpPrompt({handler:()=>{return `Answer ${row.id}`}})",
    "generateText({prompt:fromNetwork()})",
  ].join("\n");
  const result = scan([{ path: "sample.ts", text }]);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(
    result.entries.map((e) => [e.text, e.holes]),
    [
      ["Line one\nLine two {{…}}", 1],
      ["Read", 0],
      ["One\nTwo", 0],
      ["Label", 0],
      ["Answer {{…}}", 1],
      ["{{…}}", 1],
    ],
  );
  assert.equal(prompt`Read ${2} things`, "Read 2 things");
});
test("workflow prompts keep expressions opaque and skip run steps", () => {
  const text =
    "jobs:\n  check:\n    steps:\n      - with:\n          prompt: Read ${{ inputs.private }}\n      - run: echo private";
  const { entries } = scan([{ path: "test.yml", text }]);
  assert.deepEqual(
    entries.map((e) => e.text),
    ["Read {{…}}"],
  );
});
test("a nested call in a hole cannot produce another catalog entry", () => {
  const text = 'generateText({prompt:`Read ${v.description("private")}`})';
  const { entries } = scan([{ path: "app.ts", text }]);
  assert.deepEqual(
    entries.map((e) => e.text),
    ["Read {{…}}"],
  );
});

test("keeps each conditional instruction without reading the guard or substitutions", () => {
  const text = `createMcpHandler({
  instructions: v.description("private guard")
    ? \`\${base} Write a draft.\`
    : (brief ? prompt\`Summarize.\` : base)
})`;
  const { entries, diagnostics } = scan([{ path: "server.ts", text }]);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    entries.map(({ text, holes, source, branches }) => [
      text,
      holes,
      source.line,
      branches?.map(({ when, source }) => [when, source.line]),
    ]),
    [
      ["{{…}} Write a draft.", 1, 3, [[true, 2]]],
      [
        "Summarize.",
        0,
        4,
        [
          [false, 2],
          [true, 4],
        ],
      ],
      [
        "{{…}}",
        1,
        4,
        [
          [false, 2],
          [false, 4],
        ],
      ],
    ],
  );
  assert.equal(new Set(entries.map((entry) => entry.id)).size, 3);
});

test("keeps the branch of a wrapped field and leaves ordinary entries unchanged", () => {
  const text =
    'v.description((short ? "Id" as const : "Item number") satisfies string); v.description("Name")';
  const { entries } = scan([{ path: "schema.ts", text }]);
  assert.deepEqual(
    entries.map(({ text, branches }) => [text, branches?.[0].when, branches?.[0].source.column]),
    [
      ["Id", true, 16],
      ["Item number", false, 16],
      ["Name", undefined, undefined],
    ],
  );
});

test("keeps conditional alternatives inside TypeScript assertions", () => {
  const text = `createMcpHandler({
  instructions: (<string>(draft ? <string>"Write a draft" : fallback))!
})`;
  const { entries, diagnostics } = scan([{ path: "server.ts", text }]);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    entries.map(({ text, holes, branches }) => [text, holes, branches?.map(({ when }) => when)]),
    [
      ["Write a draft", 0, [true]],
      ["{{…}}", 1, [false]],
    ],
  );
});

test("never looks up imports on disk or builds a program for other tags", (t) => {
  const imports = 'import a from "./a.js";\nimport { sql, prompt as p } from "pkg";\n';
  const lookups = t.mock.method(ts.sys, "directoryExists");
  // TypeScript asks for its own path once per program.
  const programs = t.mock.method(ts.sys, "getExecutingFilePath");
  const count = (path: string, text: string) => {
    const before = programs.mock.callCount();
    const { entries } = scan([{ path, text }]);
    return [entries.map((entry) => entry.text), programs.mock.callCount() - before];
  };
  assert.deepEqual(count("src/a.ts", imports + "p`Run it.`; sql`select 1`"), [["Run it."], 1]);
  assert.deepEqual(count("src/a.js", imports + "p`Run it.`; sql`select 1`"), [["Run it."], 1]);
  assert.deepEqual(count("src/a.ts", 'import { sql } from "pkg"; sql`select 1`'), [[], 0]);
  assert.equal(lookups.mock.callCount(), 0);
});

test("binds a prompt tag whose name is written with an escape", () => {
  const tag = "p\\u0072ompt";
  const { entries } = scan([
    { path: "a.ts", text: `import { ${tag} as p } from "pkg"; p\`Imported.\`` },
    { path: "b.ts", text: `${tag}\`Global.\`` },
  ]);
  assert.deepEqual(
    entries.map((entry) => entry.text),
    ["Imported.", "Global."],
  );
});
