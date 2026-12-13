---
title: Catalog and authoring
description: Scan files with custom plugins, compile authored Markdown prompts versus policy trees, render typed inputs, and load with Vite.
navigation:
  title: Scan and compose
  order: 6
  group: TypeScript
---

These examples use the private package from a [built checkout](/docs/prompts/cli). A [source](/docs/prompts/sources) supplies the path and text. A `Catalog` holds the entries and diagnostics found across all sources.

## Scan with plugins

`scan(files, plugins)` calls each plugin’s `extract(file, catalog)` after the built-in extractor for that file. Once every file has been read, the scanner checks package manager pins, MCP captures, and glossary terms. It then calls `analyze(catalog)` on each plugin. Use `report` to add a diagnostic. Load only trusted plugins. For inline templates in TypeScript code, the `prompt` tag interpolates values directly without escaping, so keep untrusted input separate from instructions.

```ts
import { prompt, report, scan } from "@words-with-agents/prompts";

const note = prompt`Review ${"release.md"}.`;
const result = scan(
  [{ path: "worker.ts", text: "const p = prompt`Check ${target}.`" }],
  [
    {
      analyze(catalog) {
        for (const entry of catalog.entries) {
          if (entry.holes)
            report(catalog, entry.source, "review.dynamic", "Check runtime input.", "warning");
        }
      },
    },
  ],
);

console.log(
  note,
  result.diagnostics.map((d) => d.code),
);
// "Review release.md." ["review.dynamic"]
```

## compilePrompts versus compilePrompt

The plural form composes templates. The singular form interprets instructions.

| Function                        | Input                                                  | Output                                                                  |
| ------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `compilePrompts(files)`         | `.agents/prompts.md` and `.agents/prompts/*.md`        | Expanded `prompts`, `diagnostics`, and generated `PromptInputs` `types` |
| `compilePrompt(entry, options)` | One `Entry` plus optional `scope`, `rank`, and `facts` | Scoped `nodes`, `scopes`, `relations`, `diagnostics`, and `coverage`    |

In authored prompt files, standalone `@#section` or `@./prompts/checks.md#section` lines include another section from the same call, up to 32 nested levels. A slot such as `{{ data.title }}` expects a string. Use `{{ data.count: number }}` or `{{ data.ready: boolean }}` for other scalar types. The names `constructor` and `prototype` are reserved. Any diagnostic invalidates the batch and clears `prompts` and `types`.

## Render typed inputs

`renderPrompt(authored, data, render)` checks that every declared own property on `data` matches its scalar type and rejects non-finite numbers before invoking `render`. Only declared fields reach the renderer. Type checks cannot tell whether a string contains a new instruction. Keep untrusted text separate.

```ts
import { compilePrompts, renderPrompt } from "@words-with-agents/prompts";

const batch = compilePrompts([
  {
    path: ".agents/prompts.md",
    text: "## review\nCheck {{ data.title }}.\n@#limit\n\n## limit\nList {{ data.count: number }} risks.\n",
  },
]);

const review = batch.prompts.find((p) => p.id === ".agents/prompts.md#review")!;
const rendered = await renderPrompt(
  review,
  { title: "PR 12", count: 2 },
  async (template, { data }) =>
    template.replace(/\{\{\s*data\.(\w+)\s*\}\}/g, (_, k) => String(data[k])),
);

console.log(review.inputs, rendered.trim());
// { title: "string", count: "number" } "Check PR 12.\nList 2 risks."
```

The included `limit` section contributes `count` to the input type for `review`. The generated `batch.types` string contains this declaration.

```ts
export interface PromptInputs {
  ".agents/prompts.md#review": { title: string; count: number };
  ".agents/prompts.md#limit": { count: number };
}
```

With `@vite-hub/markdown-template@0.0.4`, adapt the callback with `(template, { data }) => renderMarkdownTemplate(template, { data: { data } })`. The extra level makes `data.title` resolve inside the template.

## Load prompts on the server with Vite

`promptPlugin({ files, doctor })` exposes `{ prompts, mcp, report }` through the server-only module `virtual:agent-prompts`. List explicit regular files under `.agents/` with no symbolic links. Loading runs `doctor`, throws on error diagnostics, watches listed files for recompilation, rejects client imports, and returns HTTP 404 for direct dev requests to listed files.

```ts
import { promptPlugin } from "@words-with-agents/prompts";

const plugin = promptPlugin({
  files: [".agents/prompts.md", ".agents/mcp.md", ".agents/tools.json"],
});

console.log(plugin.name, plugin.enforce);
// "words-with-agents:prompts" "pre"
```

Next, read [Analysis](/docs/prompts/analysis) to configure `doctor` scopes, custom rules, and formal policy checks.
