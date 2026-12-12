# Words With Agents · Prompts

Find the text an agent reads and check it against the tool it describes. This is a private Node 24 project. The package name is provisional.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
node dist/cli.js .agents/mcp.md tools.json .agents/glossary.md
```

Pass explicit files. The CLI writes counts to stdout and diagnostics with file, line and column to stderr. Exit status is 1 for invalid input or contract errors and 2 for missing or unreadable files. Vocabulary and unresolved reference warnings leave the status unchanged. File paths are visible. The CLI never prints entry text.

## Write one file for a server

Save a `tools/list` response as JSON and describe the server in `.agents/mcp.md`. The top heading matches `initialize.serverInfo.name` when available. Use a single capture if it has no server name.

```md
# Library

## read

Read one item.

### Inputs

- `id` The item number.
```

The check compares headings and field names, including nested field labels. Document every top-level property, even optional ones. Types, validation and defaults stay in the schema. Pass the capture to check for drift. With only Markdown, the scanner checks structure. It never follows external references.

## Keep related prompts together

Use a level two heading per prompt in `.agents/prompts.md`. A section can contain fenced examples and Markdown template slots.

```md
## summarize
List the changes in {{ data.title }}.

## review
Describe one failure the test would catch.
```

```ts
import { scan, prompt } from '@words-with-agents/prompts'

const { entries } = scan([{ path: '.agents/prompts.md', text: markdown }])
const summary = entries.find(e => e.id === '.agents/prompts.md#summarize')
const inline = prompt`Review the change in ${file}.`
```

Use ViteHub's `renderMarkdownTemplate(summary.text, { data })` with explicit values when rendering Markdown. The inline runtime tag uses normal string interpolation and does no escaping. Keep untrusted values separate from instructions.

## Inspect existing sources

When a prompt expression uses a ternary, the scanner records each alternative separately.
For `instructions: draft ? "Write a draft" : "Publish"`, both entries point to their own
literal. Each has a `branches` array with the condition's location and the boolean
`when` that selects it, ordered from outermost to innermost. The scanner never evaluates
the condition. Treat these entries as alternatives when checking for contradictions.
An imported value still appears as a hole.

- The scanner reads skill front matter and body separately. It splits AGENTS.md at level two headings. Other Markdown files count as instructions. Include a single project glossary to check vocabulary across the batch.
- JS and TS support named `prompt` imports and aliases, unbound tags, calls to common agent and MCP builders, `v.description`, `.describe` and direct prompt handler returns. It recognizes literal joins inside these contexts. The scanner replaces dynamic values with `{{…}}` and records a hole count. It never runs project code. Builder and method names are syntactic hints and can match unrelated APIs. Imported constants, computed keys, spreads and shell commands need review.
- Workflow YAML supports `jobs.*.steps[].with.prompt`. JSON files are treated as saved MCP captures. Source positions for transformed strings point to the owning expression or scalar. Code offsets and JSON array indexes can move after an edit.
- The API returns **raw authored text** in memory. Treat the catalog as private. Pass only files you intended to analyze. A literal can contain sensitive data. This scanner cannot tell whether a value was sent at runtime.

## Add a check

Pass plugins as the second argument to `scan`. Each `extract` runs once per input. The `analyze` hooks run after extraction and built-in checks. Only load trusted plugins.

```ts
import { scan, report } from '@words-with-agents/prompts'

const result = scan(files, [{
  analyze(catalog) {
    for (const entry of catalog.entries) {
      if (entry.holes) report(catalog, entry.source, 'review.dynamic', 'Review the runtime inputs.', 'warning')
    }
  }
}])
```

A Vite plugin can call this from `buildStart`, register the file paths with `this.addWatchFile` and forward diagnostics to `this.warn` or `this.error`. Keep source text out of the browser bundle.
