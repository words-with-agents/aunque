---
title: Compose and render a prompt
description: Expand authored Markdown prompt includes, validate typed scalar slots, and print generated TypeScript input declarations.
navigation:
  title: Compose prompts
  order: 5
  group: TypeScript
---

Compose reusable Markdown prompts with typed inputs using `compilePrompts(files)` and `renderPrompt(authored, data, render)`. Requires `aunque` on Node.js 24+ ([quick start](/docs)) and [Source](/docs/sources) inputs.

An **authored prompt** is a `## ` section under `.agents/prompts.md` or `.agents/prompts/*.md`. An **include** expands another section in the same call. A **slot** (`{{ data.<name> }}`) declares a scalar input. A **renderer** is the async callback that interpolates validated fields.

## Compose and render

| Function | Input | Output |
| --- | --- | --- |
| `compilePrompts(files)` | `.agents/prompts.md`, `.agents/prompts/*.md` | Expanded `prompts`, `diagnostics`, `PromptInputs` `types` |
| `compilePrompt(entry, options)` | One `Entry`, optional `scope`, `rank`, `facts` | Scoped `nodes`, `scopes`, `relations`, `diagnostics`, `coverage` |

```ts [example.mts]
import { compilePrompts, renderPrompt } from "aunque";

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
```

```sh
node example.mts
```

```text [Output]
[Object: null prototype] { title: 'string', count: 'number' } Check PR 12.
List 2 risks.
```

Including `@#limit` adds `count: number` to `review` and renders `Check PR 12.` followed by `List 2 risks.`. This inline callback only replaces slots and does not parse general Markdown.

## Includes, slots, and validation

- Use standalone `@#section` for a section in the same file, or a relative path such as `@./prompts/checks.md#section` for another supplied prompt file in the same project. Expansion supports at most `32` nested sections including the root.
- Declare `{{ data.title }}` for strings (default), `{{ data.count: number }}` for numbers, or `{{ data.ready: boolean }}` for booleans. `constructor` and `prototype` are reserved.
- Any diagnostic invalidates the batch and returns `prompts: []` and `types: ""`.
- `renderPrompt` requires an own property of the declared scalar type for every slot, rejects non-finite numbers before calling `render`, and passes only declared own fields as `render(template, { data })`. Scalar checks cannot detect instructions embedded in a string, so keep templates trusted.

## Print generated declarations

Print `batch.types` to see the exact `PromptInputs` declaration, which uses quoted keys and omits semicolons after prompt rows.

```ts [example.mts]
import { compilePrompts, renderPrompt } from "aunque";

const batch = compilePrompts([
  {
    path: ".agents/prompts.md",
    text: "## review\nCheck {{ data.title }}.\n@#limit\n\n## limit\nList {{ data.count: number }} risks.\n",
  },
]);

console.log(batch.types)
```

```sh
node example.mts
```

```text [Output]
export interface PromptInputs {
  ".agents/prompts.md#review": { "title": string; "count": number }
  ".agents/prompts.md#limit": { "count": number }
}
```

With `@vite-hub/markdown-template@0.0.4` installed, pass `(template, { data }) => renderMarkdownTemplate(template, { data: { data } })` as `render` to `renderPrompt` so `{{ data.title }}` resolves. See [author prompts](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#author-prompts-in-markdown) for the full setup.

## Next

- [Check rules across files](/docs/analysis), configure `doctor` scopes and custom rules
- [Author prompts reference](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#author-prompts-in-markdown), set up the pinned renderer and batch limits
- [Custom plugins](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#add-a-check), add `scan` extractors and analyzers
- [Vite server loading](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#load-prompts-and-tool-descriptions-on-the-server-with-vite), serve prompts via `virtual:agent-prompts`
