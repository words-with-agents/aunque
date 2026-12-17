---
title: Sources and entries
description: Look up how `scan` maps file paths to catalog entries, one-based source locations, dynamic holes, and ternary branches.
navigation:
  title: Sources and entries
  order: 11
  group: Reference
---

Import the TypeScript API from `"aunque"`. A **Source** is an in-memory file with `path` and `text` strings. Its `path` selects an extractor and `text` supplies input. Built-in extractors never open files or resolve imports.

The `scan` function reads Markdown, JavaScript and TypeScript, workflow YAML, and saved MCP responses into a **Catalog** of `entries` and `diagnostics`. Each **Entry** has `id`, `kind`, `text`, a **location** in `source` (path plus one-based `line` and `column`), `holes`, and optional `branches`.

```ts [example.mts]
import { scan } from "aunque";

const { entries } = scan([
  {
    path: "agent.ts",
    text: `defineAgent({
      instructions: draft ? \`Draft for \${topic}.\` : "Publish the final report.",
    })`,
  },
]);

console.log(entries.map((e) => ({ holes: e.holes, when: e.branches?.[0]?.when, text: e.text })));
```

```sh
node example.mts
```

```text [Output]
[
  { holes: 1, when: true, text: 'Draft for {{…}}.' },
  { holes: 0, when: false, text: 'Publish the final report.' }
]
```

## Path lookup

| Path pattern | Extracted entries |
| --- | --- |
| `.agents/prompts.md`, `.agents/prompts/*.md` | One `prompt` entry per `## ` heading ([Compose prompts](/docs/catalog)) |
| `.agents/mcp.md` | One `mcp-doc` entry per `## ` tool heading and per backtick-named input bullet under `### Inputs` ([Check MCP docs](/docs/tools)) |
| `.agents/glossary.md` | Vocabulary rules checked across all entries in the batch |
| `AGENTS.md` | One `instructions` entry per `## ` section and any preamble |
| `SKILL.md` | Valid files yield separate `skill` entries for YAML front matter description and body |
| Other `.md` files | One `instructions` entry for the body |
| `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.mjs`, `.cjs` | `prompt` tags, literal `title`, `description`, `instructions`, `prompt`, and `system` properties on recognized agent/MCP builders, first argument of `.describe` and `v.description` (`field`), and inline `defineMcpPrompt` returns (`response`) |
| `.yml`, `.yaml` | Strings at `jobs.*.steps[].with.prompt` |
| `.json` | Saved MCP `tools/list` response except `package.json` outside `.agents` |
| `.txt`, extensionless | Skipped by built-in `scan` extractors. Treated as one prompt by `doctor` and `audit`. |

## IDs, holes, and branches

Each `Entry.id` joins path and local key with `#`, such as `.agents/prompts.md#review`. Code IDs like `agent.ts#instructions@42` use the expression offset, so earlier edits can change them.

Template substitutions, workflow `${{ ... }}` expressions, and imported `instructions` values become `{{…}}` placeholders and each adds one hole. Literal string arrays joined with a literal separator have zero holes. Computed keys such as `[key]` can prevent extraction.

A ternary emits one entry per arm without evaluating the condition. Each records a **branch** list (`branches`) outermost to innermost with condition `source` and boolean `when`. Above, the true arm yields `Draft for {{…}}.` (one hole) and the false arm yields `Publish the final report.` (none). Opposing arms at one path, line, and column cannot apply together in `analyzeProgram`, while separate `draft` occurrences stay independent.

Keep the catalog private because it holds supplied text in memory. See [Add a check](https://github.com/words-with-agents/evenif/blob/main/docs/reference.md#add-a-check) for plugins and [Vite server loading](https://github.com/words-with-agents/evenif/blob/main/docs/reference.md#load-prompts-and-tool-descriptions-on-the-server-with-vite) for server bundling.
