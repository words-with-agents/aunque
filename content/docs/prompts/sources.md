---
title: Sources and entries
description: Learn how the scanner turns Markdown, TypeScript, YAML, and MCP captures into typed catalog entries with holes and branches.
navigation:
  title: Sources
  order: 2
  group: Concepts
---

A `Source` is one file in memory. Its `path` selects an extractor and its `text` supplies the content. The built-in extractors in `scan` never open files or run your application. They return `Entry` records with an `id`, a `kind`, extracted `text`, a one-based `source` location, a `holes` count, and an optional `branches` list.

## How paths map to entries

File names and extensions decide how a source is split.

| Path pattern                                                 | Extracted entries                                                                                                |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `.agents/prompts.md` and `.agents/prompts/*.md`              | One `prompt` entry per level-two heading                                                                         |
| `.agents/mcp.md`                                             | One `mcp-doc` entry per tool heading and each bulleted input                                                     |
| `.agents/glossary.md`                                        | Vocabulary rules checked across the batch                                                                        |
| `AGENTS.md`                                                  | One `instructions` entry per level-two section, plus any preamble                                                |
| `SKILL.md`                                                   | Separate `skill` entries for front matter description and body                                                   |
| Other `.md` files                                            | One `instructions` entry for the body                                                                            |
| `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.mjs`, `.cjs` | `prompt` tags, agent and MCP builder fields, `.describe`, `v.description`, and `defineMcpPrompt` handler returns |
| `.yml` and `.yaml`                                           | Workflow steps under `jobs.*.steps[].with.prompt`                                                                |
| `.json`                                                      | Saved MCP `tools/list` captures, except `package.json` outside `.agents`                                         |

An `Entry.id` joins the file path and a local key with `#`, such as `.agents/prompts.md#review` or `agent.ts#instructions@42`. Here `42` is an offset in the source. Editing earlier lines can change that ID.

Plain text is a special case. `doctor` and `audit` treat a `.txt` file or an extensionless path as one prompt. The built-in `scan` extractors skip those files.

## Holes and branches

Because project code never runs, dynamic expressions inside templates, builders, or workflow `${{ ... }}` expressions are replaced with `{{…}}` and counted in `holes`. Literal array joins with a literal separator resolve inline with zero holes, while an imported value used as `instructions` contributes one hole. A computed property name such as `[key]` can cause the scanner to skip the field altogether.

When a prompt expression uses a ternary operator, the scanner emits one entry per arm. Each entry carries a `branches` array ordered from outermost to innermost condition, where each item records the condition `source` and the boolean `when` that selects that arm. Downstream checks treat opposite arms of the same condition as mutually exclusive.

```ts
import { scan } from "@words-with-agents/prompts";

const { entries } = scan([
  {
    path: "agent.ts",
    text: `defineAgent({
      instructions: draft ? \`Draft for \${topic}.\` : "Publish the final report.",
    })`,
  },
]);

console.log(entries.map((e) => ({ holes: e.holes, when: e.branches?.[0]?.when, text: e.text })));
// [
//   { holes: 1, when: true, text: "Draft for {{…}}." },
//   { holes: 0, when: false, text: "Publish the final report." },
// ]
```

The two entries above describe alternatives in the same expression. A rule in the draft branch cannot clash with one in the other branch. Two separate occurrences of the name `draft` have different source locations, so the analyzer cannot infer that they share a value.

Catalog entries hold raw authored text in memory. Treat the catalog as private data, and pass only files you intend to inspect. To wire custom extractors or build pipelines, see [Catalog](/docs/prompts/catalog).
