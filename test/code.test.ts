import { test } from "node:test";
import assert from "node:assert/strict";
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
