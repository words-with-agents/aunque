import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { compilePrompts, renderPrompt } from "../src/author.ts";

const directory = process.env.PROMPT_RENDERER_DIR;
assert.ok(directory, "Install the pinned renderer and set PROMPT_RENDERER_DIR.");
const parent = pathToFileURL(resolve(directory, "package.json"));
const { renderMarkdownTemplate } = await import(
  import.meta.resolve("@vite-hub/markdown-template", parent)
);
const path = ".agents/prompts.md";

test("the documented renderer preserves quoted fenced examples and renders indented prose", async () => {
  const { prompts, diagnostics } = compilePrompts([
    {
      path,
      text: "## review\n> ~~~md\n> {{ data.literal: number }}\n> ~~~\n\nRead\n    {{ data.title2 }}.",
    },
  ]);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual({ ...prompts[0].inputs }, { title2: "string" });
  const result = await renderPrompt(prompts[0], { title2: "Changes" }, (template, { data }) =>
    renderMarkdownTemplate(template, { data: { data } }),
  );
  assert.match(result, /\{\{ data\.literal: number \}\}/);
  assert.match(result, /Changes\./);
});
