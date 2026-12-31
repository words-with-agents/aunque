# Aunque reference

CLI and TypeScript API lookup for `aunque` on Node.js 24 or later. Exported types live in [`src/index.ts`](../src/index.ts).

## Topic index

| Area | Sections |
| --- | --- |
| Scan, MCP, Vite | [Base](#base-scan), [MCP](#write-one-file-for-a-server), [Prompts](#keep-related-prompts-together), [Sources](#inspect-existing-sources), [Plugins](#add-a-check), [Authoring](#author-prompts-in-markdown), [Vite](#load-prompts-and-tool-descriptions-on-the-server-with-vite), [Diagnostics](#scan-diagnostics) |
| Policies, audit | [Policies](#find-a-contradiction), [Scoring](#compare-two-versions), [Skills](#audit-a-skill-collection), [Clauses](#read-instructions-as-candidate-rules), [Turns](#review-a-conversation), [Conflicts](#find-a-case-where-two-instructions-disagree), [Revisions](#compare-two-prompt-entries), [Audit](#run-a-private-audit), [Helpers](#parser-and-review-helpers) |
| Compiler, Doctor | [Compiler](#compile-a-prompt), [Domains](#check-rules-for-each-item), [Order](#check-whether-the-steps-can-run-in-order), [Doctor](#run-doctor) |
| Assisted reading | [Proposal](#ask-for-a-reading-of-one-unresolved-passage), [Skill reading](#classify-a-skill-before-proposing-rules), [Coordination](#coordinate-several-readers), [Browser Lean](#verify-a-witness-in-a-browser) |
| Edits, merges | [Seven ways](#review-the-seven-ways-and-test-a-shorter-edit), [Merges](#check-a-proposed-merge) |

## Shared conventions

- **Coordinates.** Locations (`path`, `line`, `column`) use one-based `line` and `column`, and slices (`start`, `end`) are zero-based half-open UTF-16 offsets (`end` exclusive).
- **Privacy.** In-memory APIs expose raw `Entry.text`, actions, conditions, paths, offsets and replacements, so keep catalogs, trees, readings, caches and SSR exports private. Private CLI commands (`doctor`, `audit`, `turns`, `compare`) emit one anonymous JSON object using one-based input numbers instead of paths, text or thread IDs, even on errors.
- **Static limits.** Ordinary checks run locally without project code, models or Lean. Generated Lean 4 files contain only numeric indices, Booleans and fixed definitions, without user text or identifiers.
- **Examples.** Use `npx aunque` after install or `node dist/cli.js` in a built checkout. Run `node --test test/...` commands from a repository checkout, and install `@vite-hub/markdown-template@0.0.4` or `gpt-tokenizer@3.4.0` separately for examples that import them. Stubs use `text.length` for interfaces only. No live model, native Lean, browser, remote server or human approval was tested.

## Base scan

```sh
npx aunque .agents/mcp.md tools.json .agents/glossary.md
```

Stdout prints JSON counts (`entries`, `partial`, `diagnostics`), and stderr prints `path:line:column` diagnostics without text. Warnings alone (such as glossary hits, unresolved schema references, or tool and package-manager warnings) exit `0`, errors exit `1` unless reads fail, and missing arguments or unreadable files exit `2`.

## Write one file for a server

Pass an MCP `tools/list` JSON capture and `.agents/mcp.md` with `#` server, `##` tool and `### Inputs` `` - `field` `` items.

```md [.agents/mcp.md]
# Library

## read

Read one item.

### Inputs

- `id` The item number.
```

| Check | Contract |
| --- | --- |
| Matching | Match `#` to `initialize.serverInfo.name`, or pass one capture for an unnamed server. Markdown alone checks structure without drift, while both check unknown or missing tools and fields. |
| Properties | Document every top-level `inputSchema.properties` key including optional ones. Nested labels are checked when present. Types, validation and defaults stay in the schema since Markdown checks names. Unresolved or external `$ref` warns `mcp.reference` without fetching. |
| Instructions | Include `initialize.instructions` with `tools` to check backticked calls and task-list actions. Filtered captures can warn `mcp.unavailableTool`, while `nextCursor` skips availability checks. |
| Defaults | Numeric or Boolean defaults contradicting top-level schema `default` warn `mcp.defaultMismatch` in input descriptions and indented `Args:` entries. Handler omitted-argument defaults are invisible, so record verified ones in a separate capture copy. |

## Keep related prompts together

Define prompts under unique `##` headings in `.agents/prompts.md` or `.agents/prompts/*.md` (fenced examples and template slots allowed). The `prompt` tag converts values via `String` without escaping.

```ts [example.mts]
const markdown = "## summarize\nList the changes in {{ data.title }}.\n\n## review\nDescribe one failure the test would catch.\n"
const file = "release.md"

import { scan, prompt } from 'aunque'

const { entries } = scan([{ path: '.agents/prompts.md', text: markdown }])
const summary = entries.find(e => e.id === '.agents/prompts.md#summarize')
const inline = prompt`Review the change in ${file}.`

console.log(JSON.stringify({ entries, summary, inline }, null, 2))
```

Keep untrusted input outside instructions since type checks cannot prevent prompt injection.

## Inspect existing sources

Pass only intended files. Transformed strings can point at their owning expression or scalar, and offsets or JSON indices shift on edit.

| Source | Extraction rules |
| --- | --- |
| Markdown | Skills split front matter and body. `AGENTS.md` splits on `##`. Other Markdown counts as instructions. One glossary checks vocabulary across the batch. |
| JS and TS | Named `prompt` imports, aliases, unbound `prompt` tags, `defineMcpTool`, `defineMcpPrompt`, `createMcpHandler`, `defineAgent`, `generateText`, `streamText`, `v.description`, `.describe`, literal `.join(...)` and `defineMcpPrompt` handler returns. Dynamic values become `{{…}}` (`holes`). Ternaries emit outer-to-inner `branches` (`source`, `when`) without evaluating conditions. Matching names can give false positives, and constants, computed keys, spreads and shell commands need review. |
| YAML, JSON | Workflow YAML reads `jobs.*.steps[].with.prompt`. JSON parses as MCP captures except `package.json` outside `.agents`. |

## Add a check

Call `scan(files, plugins)` to run `extract(file, catalog)` per file after built-in extraction, then package manager, MCP and glossary checks before `analyze(catalog)`. Load only trusted plugins since hooks see raw text.

| Helper | Signature | Effect |
| --- | --- | --- |
| `locate` | `locate(file, offset)` | Zero-based offset to one-based `Location`. |
| `add` | `add(catalog, file, kind, key, text, offset, holes = 0, branches = [])` | Appends an entry (`holes` `0`, `branches` `[]`). |
| `report` | `report(catalog, source, code, message, severity = "error")` | Adds a diagnostic (`"error"` default, `"warning"` for warnings). |

```ts [example.mts]
import { prompt, report, scan } from "aunque";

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
```

Interpolating `"release.md"` gives `Review release.md.`, and the analyzer warns `review.dynamic` for the entry with holes.

```text [Output]
Review release.md. [ 'review.dynamic' ]
```

## Author prompts in Markdown

Pass all prompt files to `compilePrompts(files)` together since it reads only supplied sources without evaluating expressions. Keep `#` out of paths.

Use `@#section` locally and `@./prompts/file.md#section` across supplied project files. Expansion caps depth at `32`, visited parts at `65,536` and total size at `4,194,304` UTF-16 units (`prompt.limit`). Bindings default to `string` and accept `number` or `boolean`, using ASCII letters and digits starting with a letter after `data.` (`constructor` and `prototype` reserved). Fenced, indented and single-line inline code stay literal, while indented paragraph continuations may bind.

Any diagnostic empties `prompts` and `types`. Save `result.types` as `.d.ts` for `PromptInputs[".agents/prompts.md#review"]`. Each `origins` entry maps a pre-render UTF-16 span to its source start. Calling `renderPrompt(prompt, data, render)` validates declared own scalars (rejecting non-finite numbers) and passes `{ data: values }` to a trusted renderer (`@vite-hub/markdown-template@0.0.4`).

```md [.agents/prompts.md]
## review
Read {{ data.title }}.
@#limit

## limit
Give {{ data.count: number }} examples.
```

```ts [example.mts]
import { readFile } from "node:fs/promises"
import { compilePrompts, renderPrompt } from "aunque"
import { renderMarkdownTemplate } from "@vite-hub/markdown-template"

const path = ".agents/prompts.md"
const result = compilePrompts([{ path, text: await readFile(path, "utf8") }])
if (result.diagnostics.length) throw Error(result.diagnostics[0].code)
const review = result.prompts.find(p => p.id === path + "#review")!
const markdown = await renderPrompt(review, { title: "Changes", count: 3 },
  (template, { data }) => renderMarkdownTemplate(template, { data: { data } }))

console.log(JSON.stringify({ markdown, types: result.types, inputs: review.inputs }, null, 2))
```

```text [Output]
{
  "markdown": "Read Changes.\nGive 3 examples.",
  "types": "export interface PromptInputs {\n  \".agents/prompts.md#review\": { \"title\": string; \"count\": number }\n  \".agents/prompts.md#limit\": { \"count\": number }\n}\n",
  "inputs": {
    "title": "string",
    "count": "number"
  }
}
```

Unresolved includes empty `prompts` and `types`.

```ts [example.mts]
import { compilePrompts } from "aunque"

console.log(JSON.stringify(compilePrompts([{ path: ".agents/prompts.md", text: "## review\n@#missing\n" }]), null, 2))
```

```text [Output]
{
  "prompts": [],
  "diagnostics": [
    {
      "code": "prompt.missing",
      "source": {
        "path": ".agents/prompts.md",
        "line": 2,
        "column": 1
      },
      "message": "Supply the referenced prompt.",
      "severity": "error"
    }
  ],
  "types": ""
}
```

## Load prompts and tool descriptions on the server with Vite

Register `promptPlugin({ files, doctor })` (`name: "words-with-agents:prompts"`, `enforce: "pre"`). It exposes `prompts`, `mcp` and `report` from `virtual:agent-prompts` only in Vite's server environment, not directly in Node.

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `files` | `readonly string[]` | required | Distinct `.agents/` regular files (no symlinks): `prompts.md`, `prompts/*.md`, `mcp.md`, `glossary.md` or `*.json` captures (ASCII letters, digits, `_`, `.`, `-`). Include referenced files. |
| `doctor` | `DoctorOptions` | `undefined` | Runs on load. Errors throw `Prompt check failed (<code>) at input <file>, line <line>.` while warnings stay in `report`. |

The `mcp` export exposes tool `description` and `inputs` from `.agents/mcp.md`, while captures validate names without embedding JSON. Listed files trigger server module invalidation on change. Client imports of the virtual module or listed files fail, and dev requests return HTTP `404`. Unlisted files, other apps and static servers keep their rules, so keep inputs outside public folders.

Install `vite` and `@vite-hub/markdown-template@0.0.4`, place these beside `.agents/prompts.md` and `.agents/mcp.md`, and run `node example.mts`.

```md [.agents/prompts/checks.md]
## check
Review the report.
```

```json [.agents/tools.json]
{
  "initialize": {
    "serverInfo": {
      "name": "Library"
    }
  },
  "tools": [
    {
      "name": "read",
      "description": "Read one item.",
      "inputSchema": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "description": "Item identifier."
          }
        }
      }
    }
  ]
}
```

```md [.agents/glossary.md]
# Glossary
```

```ts [vite.config.mts]
import { defineConfig } from "vite"
import { promptPlugin } from "aunque"

export default defineConfig({
  plugins: [promptPlugin({
    files: [
      ".agents/prompts.md",
      ".agents/prompts/checks.md",
      ".agents/mcp.md",
      ".agents/tools.json",
      ".agents/glossary.md",
    ],
  })],
})
```

```js [server.mjs]
import { prompts, mcp, report } from "virtual:agent-prompts"
import { renderPrompt } from "aunque"
import { renderMarkdownTemplate } from "@vite-hub/markdown-template"

const review = prompts.find(p => p.id === ".agents/prompts.md#review")
const tool = mcp.read
const diagnostics = report.diagnostics
const markdown = await renderPrompt(review, { title: "Changes", count: 3 },
  (template, { data }) => renderMarkdownTemplate(template, { data: { data } }))

console.log(JSON.stringify({ tool, diagnostics, markdown }, null, 2))
```

```ts [example.mts]
import { build } from "vite"
import { writeFile } from "node:fs/promises"
import config from "./vite.config.mts"
const result = await build({
  ...config, configFile: false, logLevel: "silent",
  ssr: { external: ["aunque", "@vite-hub/markdown-template"] },
  build: { ssr: "server.mjs", write: false, minify: false },
})
await writeFile("server-output.mjs", result.output[0].code)
await import("./server-output.mjs")
```

Server output:

```text
{
  "tool": {
    "description": "\nRead one item.",
    "inputs": {
      "id": "The item number."
    }
  },
  "diagnostics": [],
  "markdown": "Read Changes.\nGive 3 examples."
}
```

## Scan diagnostics

### Source and glossary

| Code | Message |
| --- | --- |
| `code.syntax` | `Cannot parse this source.` |
| `workflow.syntax` | `Cannot parse this workflow.` |
| `skill.header` | `Expected YAML front matter.` |
| `skill.header` | `Check the skill name, folder and description.` |
| `glossary.invalid` | `Check the project glossary.` |

### Authored prompts

| Code | Message |
| --- | --- |
| `prompt.reference` | `Reference this project's prompt files.` |
| `prompt.reference` | `Supply the prompt heading after #.` |
| `prompt.slot` | `Use a scalar binding name with ASCII letters and digits, starting with a letter.` |
| `prompt.path` | `Reserve # for the prompt heading.` |
| `prompt.duplicate` | `Pass a prompt file only once.` |
| `prompt.limit` | `Reduce expanded prompt size.` |
| `prompt.limit` | `Shorten the reference chain.` |
| `prompt.limit` | `Reduce repeated fragments.` |
| `prompt.missing` | `Supply the referenced prompt.` |
| `prompt.cycle` | `Break the reference cycle.` |
| `prompt.type` | `Use one type per input in a composed prompt.` |
| `prompt.empty` | `Provide a prompt body.` |
| `prompt.id` | `Use a unique prompt heading.` |
| `prompt.heading` | `Add a level two heading for each prompt.` |

### MCP

| Code | Message |
| --- | --- |
| `mcp.capture` | `Expected a saved MCP tools/list response.` |
| `mcp.capture` | `Invalid JSON.` |
| `mcp.defaultMismatch` | `The documented default differs from the input schema. Check which value applies.` |
| `mcp.duplicate` | `Duplicate tool name.` |
| `mcp.duplicate` | `Duplicate tool heading.` |
| `mcp.duplicate` | `Duplicate input.` |
| `mcp.reference` | `Cannot resolve this schema reference locally.` |
| `mcp.unavailableTool` | `Check the instruction against the tools visible in this capture.` |
| `mcp.empty` | `Provide a description.` |
| `mcp.document` | `Expected a server heading and tool sections.` |
| `mcp.server` | `Expected one matching MCP capture.` |
| `mcp.unknownTool` | `No matching tool in the capture.` |
| `mcp.unknownInput` | `No matching input in the schema.` |
| `mcp.missingInput` | `Document this input in the tool section.` |
| `mcp.missingTool` | `Add a section for this tool.` |

## Find a contradiction

Call `evaluate(policy)` on one `action` and nonempty distinct `scenarios` with explicit `inScope` Booleans. Rules need unique `id`, known `cases`, a `norm` (one of `norms`: `must`, `mustNot`, `may`, `needNot`) and nonnegative safe integer `rank` (optional `source` for witnesses).

Higher rank overrides conflicting lower rank in shared cases, while equal ranks conflict. A `gap` is an in-scope scenario without effective rules, so silence grants neither permission nor exemption. A `clear` decision covers compatible in-scope rules and says nothing about unlisted cases.

```ts [example.mts]
import { evaluate, leanCheck } from 'aunque'

const policy = {
  action: 'omit references',
  scenarios: [
    { id: 'summary', inScope: true },
    { id: 'detail', inScope: true },
    { id: 'translation', inScope: false }
  ],
  rules: [
    { id: 'guide', norm: 'may', rank: 1, cases: ['summary', 'detail'] },
    { id: 'detail', norm: 'mustNot', rank: 1, cases: ['detail'] }
  ]
} as const

const decisions = evaluate(policy)
const proof = leanCheck(policy)

console.log(JSON.stringify({ decisions, proof }, null, 2))
```

Here `guide` and `detail` conflict in `detail` until `detail` leaves `guide.cases`. Compare witnesses and let a person decide intent. Calling `leanCheck(policy, expected?)` emits Lean 4 checks for status and effective indices against TypeScript or `{ status, effective }[]` in scenario order. Save as `.lean`, or set `LEAN` (Lean `4.35.0` recommended) for `pnpm test` checks and negative controls. For every policy, [`lean/Theorems.lean`](../lean/Theorems.lean) proves that each status means its definition, that rule order changes no status or effective set, and that `retains` is a preorder. It also proves that a rule changes only the scenarios it applies to, and that an accepted merge keeps every effective permission while `unless` and plain-ban rewrites lose it. For order steps, it proves that the steps can all run once in order exactly when no action follows itself, and that the cycle search always finishes and reports a cycle exactly when one exists, and that each reported cycle is a nonempty chain of steps that ends where it starts. The conflict search visits every assignment for any number of conditions, clauses share a pool exactly when they have the same action and the same shared scope, or no shared scope and the same entry, the `JSON.stringify` text of a pool key never collides for any strings, checking each pool alone gives the same result as checking all files together, pooled files suppress but never revive a rule, and a required count fits under a cap exactly when it is at most the cap.

## Compare two versions

Call `score(tokens, units, examples)` with model token count, reviewed annotations and cases. Mark changed or dropped units `kept: false` for `lost`. Density `per100` reports kept units per 100 tokens only with at least one unit, zero losses and `100`% fidelity.

```ts [example.mts]
import { score } from 'aunque'

const result = score(12, [
  { id: 'U1', kind: 'instruction', kept: false }
], [
  { id: 'summary', expected: ['omit:may'], observed: ['omit:must'] }
])

console.log(JSON.stringify(result, null, 2))
```

Changing `omit:may` to `omit:must` fails `summary` and leaves `per100` null.

```text [Output]
{
  "tokens": 12,
  "facts": 0,
  "instructions": 0,
  "fidelity": 0,
  "failed": [
    "summary"
  ],
  "lost": [
    "U1"
  ],
  "per100": null
}
```

Keep cases and annotations fixed across versions (covering conditions, authority and exceptions), hold out cases and mutate a rule to test the key. Pass `comparePolicies(original, revision)` to `score` to compare effective modalities and statuses regardless of rule ID. It needs the same `action`, scenario IDs and `inScope` flags, and every original scenario must be `clear` or `outside` (no gaps, leaks or conflicts), otherwise it throws `TypeError`. Calling `diffPolicies(original, revision)` also needs at least one in-scope scenario (`matched` and `total` include excluded scenarios, `inScope` counts active ones). Calling `leanComparison(original, revision)` emits Lean checks for Boolean `preserved` and `noAdditions` (both `true` for equivalence, Lean confirms `false`).

### Count unique facts and instructions

Call `readPromptMeaning(entry, { scope, authority, rank, facts, exceptions })` for one sentence or controlled pair per nonblank line. Higher-ranked conditional rules link to a default ban on that action. It expands “Do not X by default, but you may if Y.” citing that sentence for both rules, while repeats keep all quotes and offsets.

Call `comparePromptMeaning(before, after, { tokenizer, countTokens, caseIds, examples })` as in [`test/meaning.test.ts`](../test/meaning.test.ts) (`gpt-tokenizer@3.4.0`, `o200k_base`). Coverage counts read lines, and matching cases can give `100`% fidelity despite lost facts. Density counts unique facts and instructions per 100 tokens and per 100 code points, staying `null` on missing cases, changed units, reordered steps, failed cases, diagnostics, holes or unsupported lines.

| Function | Precondition | Error |
| --- | --- | --- |
| `score` | Positive safe integer `tokens` | `RangeError`: `Expected a positive token count.` |
| `score` | Unique annotation and case IDs | `TypeError`: `Give every annotation and case a unique id.` |
| `readPromptMeaning` | Nonblank `scope`, `authority`, nonnegative safe integer `rank` | `TypeError`: `Declare scope, authority and nonnegative ranks.` |
| `readPromptMeaning` | Unique nonblank `(action, when)` with `rank >= options.rank` | `TypeError`: `Declare one exception per action and guard with sufficient rank.` |
| `comparePromptMeaning` | Nonblank `tokenizer` | `TypeError`: `Name the tokenizer.` |
| `comparePromptMeaning` | Nonnegative safe integer count (`> 0` for nonempty text) | `RangeError`: `Invalid token count.` |
| `comparePromptMeaning` | Distinct nonblank `caseIds` | `TypeError`: `Declare distinct case ids.` |

```js [example.mjs]
import { readPromptMeaning, comparePromptMeaning } from "aunque"
import { encode } from "gpt-tokenizer/encoding/o200k_base"

const entry = {
  id: "report", kind: "prompt", holes: 0,
  source: { path: "report.txt", line: 1, column: 1 },
  text: "The report is a PDF.\nYou must not publish the report.\nIf the editor approves, you may publish the report.",
}
const options = {
  facts: ["The report is a PDF."],
  scope: "review", authority: "policy", rank: 1,
  exceptions: [{ action: "publish the report", when: "the editor approves", authority: "editor", rank: 2 }],
  tokenizer: "gpt-tokenizer@3.4.0/o200k_base", countTokens: text => encode(text).length,
}
const before = readPromptMeaning(entry, options)
const after = readPromptMeaning({
  ...entry,
  text: "The report is a PDF.\nDo not publish the report by default, but you may if the editor approves.",
}, options)
const comparison = comparePromptMeaning(before, after, {
  tokenizer: options.tokenizer,
  countTokens: options.countTokens,
  caseIds: ["pending", "approved"],
  examples: [
    { id: "pending", expected: ["mustNot"], observed: ["mustNot"] },
    { id: "approved", expected: ["may"], observed: ["may"] },
  ],
})
console.log(JSON.stringify({ before, after, comparison }, null, 2))
```

## Audit a skill collection

Call `analyzeSkills(sources, options?)` with distinct paths relative to one root (`TypeError`: `Expected distinct source paths.`). It never follows symlinks, opens targets or fetches URLs.

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `inventory` | `readonly string[]` | `undefined` | Extra local paths combined with `sources` (include linked directories). |
| `complete` | `boolean` | `false` | Turns absent local targets from `unchecked` into errors only when `true`. |

```ts [example.mts]
import { analyzeSkills } from "aunque"

const result = analyzeSkills(
  [{ path: "review/SKILL.md", text: "Read [rules](references/rules.md)." }],
  { inventory: ["review/references/rules.md"], complete: true }
)

console.log(JSON.stringify(result, null, 2))
```

The `references` array records inline links, `$skill` calls (parent-folder names, unknown skipped, cues at line starts, `use`, `usa`) and direct resource steps with locations and statuses. External URLs, same-page anchors, fenced code, comments, quotes and `Example` or `Ejemplo` sections are skipped. Inline code is skipped outside direct `SKILL.md` steps, while reference links, multiline syntax and implicit examples can escape. Direct steps handle multiple paths with distinct columns, bold `See` or `Reference` labels, and skip alternatives and conditional or optional wording.

The `skills` array separates `SKILL.md` UTF-8 bytes from reachable reference bytes, counting each file once per root even in cycles (`unmeasured` counts missing contents). Reachability estimates potential reading, not required steps or tokens. Treat `skill.cycle`, `skill.ambiguous`, `skill.repeated` and `skill.repeatedLine` as suggestions. The `repetitions` array pairs a line with its first cross-skill copy once its normalized prose reaches `80` characters, skipping headings and pipe tables and stripping list markers, inline code and link targets for the length check. The comparison key strips list markers, normalizes whitespace, and keeps inline identifiers and link targets. Redact paths before sharing.

## Read instructions as candidate rules

Call `analyzeClauses(entry, { prohibited = false })` for `{ clauses, abstentions }`.

```ts [example.mts]
import { analyzeClauses, scan } from "aunque"

const { entries } = scan([{
  path: "review.md",
  text: "If approved, publish the report. Never publish the report unless approved.",
}])
const { clauses, abstentions } = analyzeClauses(entries[0])

console.log(JSON.stringify({ clauses, abstentions }, null, 2))
```

Approval and “unless approved” produce opposite guards on `publish the report`. Conditions hold `atom`, required Boolean `positive` and `exception`, needing all ungrouped conditions plus one alternative per `anyOf` group. A condition whose wording normalizes differently also holds `key`: lowercase, no quotes, no leading “the”, `isn't` as `is not`, and “has asked” as “asks” for a few verbs. Audit and policy compare `key ?? atom`, so “the user asks” and “the user has asked” are one condition, while `atom` stays the displayed text.

The English parser normalizes verbs and whitespace while keeping object and condition case, skips marked examples, quotes and code, and abstains on ambiguous clauses, questions and unresolved slots. Leading guards govern two commands joined by `and` with separate spans. Shared objects, trailing exceptions, uncertain negation and conditional list headers can block both readings. “Never forget to publish” requires publication, “Never publish without approval” forbids unapproved publication, and “You can publish” may mean ability and needs review. Clause IDs use UTF-16 offsets and transformed locations are approximate. Keep the output of `proseLines(entry)` private, and review candidates for authority, pronouns, paraphrases and scope.

## Review a conversation

Pass chronological trusted human records (interleaved threads allowed) to `analyzeTurns(records)`. It reads English cues only. Spanish turns still count as analyzed, but Spanish cues produce no signals, review items or diagnostics.

```ts [example.mts]
import { analyzeTurns } from "aunque"

const report = analyzeTurns([
  { thread: "A", role: "user", text: "You may publish the report." },
  { thread: "B", role: "user", text: "Do the same." },
  { thread: "A", role: "user", text: "Actually, do not publish the report." },
])

console.log(JSON.stringify(report, null, 2))
```

Only nonblank `user` turns with a nonblank `thread` ID count. When present, `createdBy` must be `user` and `creationSource` must be `web` or `mobile` (role labels never authenticate senders).

Reports analyzed and skipped counts and distinct threads, returning the first matching cue per kind per turn (`request`, `idea`, `correction`, `constraint`, `condition`, `permission`, `order`, `verification`, `reference`). Questions and tentative ideas need not grant permission. Corrections emit `turn.revision` citing the preceding analyzed human turn even for older targets. The `turn.permission` warning compares latest comparable clauses per thread by normalized action and sorted `(atom, positive, exception)` triples. Turn numbers start at `1` including skipped rows. Reports emit lines, UTF-16 columns, advice and categories without text, thread IDs, actions or attachments, keeping independent call history without deciding authorization.

## Find a case where two instructions disagree

Call `analyzeConflicts(clauses, options?)` to group clauses by exact action and scope.

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `scope` | `(clause) => string \| undefined` | entry ID | Combines entries intended to apply together. |
| `rank` | `(clause) => number` | `0` | Authority (exceptions change applicability, not rank). |
| `reviewedRelations` | `readonly ReviewedRelation[]` | `undefined` | Applies human-approved atom relations. |
| `sameActions` | `readonly (readonly string[])[]` | `undefined` | Compares action texts a person reviewed as one action. |
| `duplicateKey` | `(clause) => string \| string[] \| undefined` | `undefined` | Refines repeated-rule comparisons. |
| `conditionText` | `(clause, condition) => string \| undefined` | `undefined` | Recovers unencoded wording for opposing-outcome checks. |
| `maxAtoms` | `number` | `8` | Lowers independent atoms per group. |

```ts [example.mts]
import { analyzeClauses, analyzeConflicts, conflictProof } from "aunque"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "If approved, publish the report.\nNever publish the report unless ready.",
}

const clauses = analyzeClauses(entry).clauses
const { groups, diagnostics } = analyzeConflicts(clauses)
for (const diagnostic of diagnostics) {
  if (!diagnostic.witness) continue
  const { group, values } = diagnostic.witness
  const proof = conflictProof(groups[group])
}

console.log(JSON.stringify({ groups, diagnostics, proof: conflictProof(groups[0]) }, null, 2))
```

Each conflicting pair gets one witness citing both locations and `values` in atom order (atoms cite zero-based `clause` and `condition` indices). Preserve input order because group indices are local.

Witnesses avoid simultaneous success and failure for one subject (`pass` or `succeed` vs `fail`, including singular forms, for matching one-word subjects with optional `the`). When every witness requires both, `logic.uncertainOutcome` flags separate attempts while keeping all assignments including pending (both false). Impossible guards emit `logic.impossible`, repeats emit `logic.duplicate`, and exceeding `maxAtoms` (`8`) or `scenarioCount * ruleCount ** 2 > 65536` skips the whole group with `logic.limit` and no verdict. Calling `conflictProof(group)` emits Lean checks for predicates, domain constraints, applicability, priorities, statuses and every Boolean assignment including excluded rows.

### Review a relation between conditions

Set `approved: true` on each `reviewedRelations` item with exact `clause`, `condition` and `atom` at both endpoints.

```ts [example.mts]
import { analyzeClauses, analyzeConflicts } from "aunque"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "If approved, publish the report.\nNever publish the report unless ready.",
}
const clauses = analyzeClauses(entry).clauses

const checked = analyzeConflicts(clauses, {
  reviewedRelations: [{
    approved: true,
    kind: "implies",
    left: { clause: 0, condition: 0, atom: "approved" },
    right: { clause: 1, condition: 0, atom: "ready" },
  }],
})

console.log(JSON.stringify(checked, null, 2))
```

Use `implies`, `equivalent` (mutual implication) or `excludes` (forbids both true). All relations hold together, so `equivalent` with `excludes` forces both atoms false and can make guards impossible. Excluded scenarios keep their indices with status `outside`. Only `analyzeConflicts` accepts reviewed relations, so pass explicit `scope` and `rank` for plain untimed `DirectiveNode` inputs, and recheck citations after edits.

### Compare actions reviewed as the same

Rules group by exact action text, so `Run the unit tests.` and `Never execute the test suite.` are never compared. List the action texts a person reviewed as one action in `sameActions`, exactly as the compiler reports them. Lists that share a text join, a text in no list is unchanged and scopes stay separate. `doctor`, `analyzeProgram` and `reviewSources` take the same option, so order cycles and their blockers use it too.

```sh
echo '[["run the unit tests","execute the test suite"]]' > same.json
printf '%s\n' 'Always run the unit tests before pushing.' 'Never execute the test suite.' | npx aunque doctor --same-actions same.json -
```

```json [Output]
{"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":1,"pairs":1,"crossFilePairs":0,"scenarios":1,"conflicts":1,"uncertain":0,"cycles":0,"skipped":0,"unmatchedActions":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[{"code":"logic.conflict","severity":"warning","message":"Check two incompatible instructions under the same conditions. The actions are worded differently and compared by a reviewed equivalence.","source":{"file":1,"line":1,"column":1},"related":{"file":1,"line":2,"column":1},"witness":{"group":0,"scenario":0,"values":[]},"suggestion":"Specify when each instruction applies or identify the higher authority."}]}
```

Findings between two wordings say they rest on the review. Listing a text is the approval. It never infers a merge, and a malformed list throws `TypeError`. `logic.unmatchedActions` counts listed texts that match no action, which usually means an edit changed the wording. Sequence limits and `interpretations` bindings read other action texts and ignore the option.

### Suggest actions that mean the same

Nobody writes `sameActions` by hand for hundreds of actions. Pass `suggestActions: true` to `reviewSources`, or `--suggest-actions` to `aunque review`, and a model proposes the lists for you to approve.

```sh
printf '%s\n' 'Always run the unit tests.' 'Never execute the unit tests.' 'Always deploy the app.' 'Never deploy the app to production.' |
  npx aunque review --reader claude --consent --suggest-actions --max-calls 4 -
```

```json [Output]
{"suggestedActions":[["run the unit tests","execute the unit tests"]]}
```

The output is one more field of the review report, in the shape of a `sameActions` file. Save it unchanged, review it and pass it back. Suggestions never change the diagnostics of the same run. The command prints action text because you asked for it, unlike the rest of the report.

After the readings, two blind calls look at the distinct actions of each scope that has at least two rules. They get integer ids and return lists of ids. A pair is kept only when both calls put it together, and a reply with an unknown id, a repeated id, a list of one or a list across scopes is rejected whole. The prompt asks for the same verb, object and qualifiers, so “deploy the app” and “deploy the app to production” stay apart. Lists the supplied `sameActions` already cover are left out.

The two calls come on top of the reading calls and share `--max-calls`, whose default of `2` only reads one batch of 12 lines. Raise it, for example to `4` for one batch. If the budget ends or a reply is rejected, `suggestedActions` is `[]`, the trace shows the stage and the command exits `2`. All distinct actions go in one request, so a very large program asks the model for a long answer. Actions in a scope with one rule, and rules the readings did not agree on, are never compared.

## Compare two prompt entries

Call `compareRevisions(before, after, options?)` to compare extracted rules and approved facts.

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `tokens` | `number` | `undefined` | Revision token count (omit for `score: null`). |
| `facts` | `readonly string[]` | `undefined` | Exact reviewed standalone sentences otherwise unsupported. |

```ts [example.mts]
import { compareRevisions } from "aunque"

const before = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "The catalog contains twelve entries.\nIf the editor approves, you may publish the report.",
}
const after = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "The catalog contains twelve entries.\nIf the editor approves, you must publish the report.",
}

const result = compareRevisions(before, after, {
  tokens: 24,
  facts: ["The catalog contains twelve entries."],
})

console.log(JSON.stringify(result, null, 2))
```

Additions and changes point `source` at the revision, removals at the original, and `related` cites the earlier repeat or version (underlying clause and abstention spans use one-based columns with an exclusive `endColumn`). Matching pairs exact normalized instructions, unique action and guard pairs, then one remaining pair (`revision.ambiguous` on ties, repeats counted once). Reordering numbered steps or dropping numbering drops the score, while unordered checks may move.

Timing, restriction and condition cues in unmatched prose give suggestions without guessing pairs. Unmatched recognized units are errors, or warnings when their object appears in uncertain prose in the other version. Abstentions, uncovered content (including examples and code), holes or ambiguous pairs leave `score` null. Every pair, addition or removal votes toward fidelity, while any changed, lost or added unit blocks density even though fidelity covers extracted units only.

## Run a private audit

```sh
npx aunque audit skills/*/SKILL.md
npx aunque audit --inventory paths.txt --complete skills/*/SKILL.md
npx aunque audit - < instruction.txt
npx aunque turns < conversation.jsonl
npx aunque compare --tokens 38 original.md revision.md
```

Warnings exit `0`, report errors exit `1`, and bad arguments, unreadable sources or malformed JSONL exit `2`.

| Command | In-memory API | Scope and input rules |
| --- | --- | --- |
| `aunque audit` | `audit(sources, { inventory, complete })` | Catalog, clause, reference and conflict checks per entry scope. Counts entries, clauses and abstentions per file (zero entries give no coverage) and points transformed text at the entry. Use `--inventory paths.txt --complete` only for exhaustive relative lists (checks `AGENTS.md` and `CLAUDE.md` links as `guide.missing`, not skills). |
| `aunque turns` | `auditConversation(jsonl)` | Chronological JSONL with nonblank string `thread` and string `role` and `text` (`InvalidTurn` on bad rows). |
| `aunque compare` | `auditRevision(before, after, { tokens, facts })` | Two prompt bodies with actual second-body `--tokens`. Adds the `checkRewrite` warnings `revision.missing` and `revision.force`. |

Start resource steps with `read`, `open`, `load`, `see`, `refer to`, `run` or `execute` and backtick literal `references/`, `scripts/` or `assets/` paths (templates skipped). `run` or `execute` steps also check backticked `node`, `python`, `python3`, `sh` and `bash` commands with a literal `scripts/` or `./scripts/` path, including extensionless scripts. Plain arguments do not add dependencies, and alternatives, quoted arguments, variables and shell operators are skipped without running commands.

File and turn audits expose a `review` queue for unclassified verbatim directives (`total` and `counts` cover all cues, `items` caps at `20` prioritized by restrictions, conditions, timing and joined commands). One sentence can emit several cues, skipping transformed strings, questions and unresolved slots.

## Parser and review helpers

Full types live in [`src/index.ts`](../src/index.ts).

| Export | Kind | Purpose |
| --- | --- | --- |
| `norms` | const | Tuple `must`, `mustNot`, `may`, `needNot`. |
| `checkRewrite(before, after)` | fn | Lists passages a rewrite may have lost or made stricter, with text. |
| `compactPrompt(source, options)` | fn | Asks a reader for a shorter version and returns it with those warnings. |
| `InvalidTurn` | class | Error with one-based `line` for bad JSONL turns. |
| `restriction` | const | English restriction, connector or qualifier pattern. |
| `quantified` | const | English per-item quantifier pattern. |
| `conditionalSeparator` | const | Leading `then` pattern. |
| `unsupportedScope` | const | Prerequisite or quantified scope pattern. |
| `isActionVerb(word)` | fn | Recognizes English action verbs. |
| `startsWithGuard(text)` | fn | Detects leading guard cues. |
| `headerCondition(title)` | fn | Parses heading or lead into `ClauseCondition`. |
| `parseAssistedAction(text, explicit)` | fn | Parses explicit or bare assisted action. |
| `parsePrerequisite(sentence)` | fn | Parses a trailing `only if` prerequisite. |
| `checkedListItem(line)` | fn | Detects checked Markdown task items. |
| `isExample(text)` | fn | Detects example marker prefixes. |
| `proseSentences(line)` | gen | Yields sentence slices with offsets and boundaries. |
| `proseGuard(row, sentences?)` | fn | Inspects heading, lead or guard ownership. |
| `proseRows(entry, contextual?, options?)` | gen | Yields rows (`inlineComments`, `setextHeadings`, `includeTables`, `excludeExampleBlocks`). |
| `proseLines(entry)` | gen | Yields non-heading prose lines with offsets and locations. |
| `prohibitedContinuation(row, next)` | fn | Detects indented conditional continuation under a ban. |
| `directiveCue(text)` | fn | Detects directive cues or action verbs. |
| `reviewCues(text)` | fn | Extracts `constraint`, `guard`, `timing`, `compound` cues. |
| `reviewQueue<T>()` | fn | Collects prioritized review cues (max `20`). |
| `canonicalProposalAction(words, explicit)` | fn | Canonicalizes proposed action phrases. |

## Compile a prompt

Call `compilePrompt(entry, options)` for `{ nodes, scopes, relations, diagnostics, coverage }`. Optional `scope` defaults to `entry.id` (separate from textual ancestry), `rank` defaults to `0` (retaining `branches`), and `options.facts` lists exact reviewed fact sentences.

```ts [example.mts]
import { compilePrompt } from "aunque"

const entry = {
  id: "guide",
  kind: "instructions",
  text: `## If approved
### If paid
- Before publishing, review the file.`,
  holes: 0,
  source: { path: "guide.md", line: 12, column: 1 },
}
const result = compilePrompt(entry, { scope: "release", rank: 2 })
const rule = result.nodes.find(node => node.kind === "directive")
const guards = result.relations.filter(r => r.from === rule?.id && r.kind === "inherits")

console.log(JSON.stringify({ rule, guards, coverage: result.coverage }, null, 2))
```

The directive inherits `approved` then `paid` outermost inward, requiring review before publication only when both hold. Its `inherits` links point to the heading scopes `guide#scope@3` (line `12`) and `guide#scope@19` (line `13`), `guardSource` cites line `13`, and both headings count in `coverage.excluded` (`2`) while governing the directive.

```text
    "conditions": [
      {
        "atom": "approved",
        "positive": true,
        "exception": false
      },
      {
        "atom": "paid",
        "positive": true,
        "exception": false
      }
    ],
```

```text
  "coverage": {
    "directive": 1,
    "fact": 0,
    "excluded": 2,
    "unresolved": 0,
    "holes": 0
  }
```

Follow `parent` links through `result.scopes` (headings, lists, paragraphs). Coverage counts `directive`, `fact`, `unresolved`, `excluded` and `holes` separately, and masked tree text, IDs and conditions can still reveal source text.

| Relation | Target `to` from node `from` |
| --- | --- |
| `inherits` | Enclosing scope supplying an inherited guard. |
| `continues` | Preceding node across a wrapped line break. |
| `candidate` | Possible object in the previous paragraph. |
| `refers` | Possible preceding referent (uncertain). |
| `follows` | Preceding node in text order (not action order). |

An action line absorbs a following restriction or object fragment with `endColumn` on line two, keeping “without approval” after “Never publish”. Review second actions, split negation and split necessary conditions. Completed sentences before lists keep their scope, while force-changing introductions need review.

“Publish the draft only if approved” prohibits unapproved publication with no duty on approval. Adding “If urgent, publish the draft” conflicts when urgent and unapproved. Locally, known independent imperatives with trailing `only if` compile as one proposition.

“Confirm the report before saving it” binds both actions with limited English agreement evidence. Competing objects, mismatched pronouns or trailing exceptions stay unresolved. Across a blank line, a pronoun creates a review candidate without enabling isolated proposals. Inspect unresolved spans even on success since uncertain references and unreadable guards can hide instructions. Directives keep at most one temporal link, only recognized verbs become action references, and `event: true` targets stay outside the action graph.

### Check the compiler against fixed readings

```sh
node --test test/corpus.test.ts
```

Tests `30` synthetic English rows in [`test/fixtures/directives.ts`](../test/fixtures/directives.ts) (`20` positive, `10` negative). Each passage grades once requiring ordered directives with matching action, force, guard polarity, exceptions, temporal relation, target and `event`. Unmatched positives score `review` if warned else `miss`, and negatives score `falseAlarm` if warned else `clear`. Passing needs `15` or more exact matches and zero wrong or invented directives. Handpicked regressions cannot measure prompt accuracy.

## Check rules for each item

Ordinary compilation leaves quantified rules like `For each task, ...` outside directives. Call `analyzeEach(entry, { domain, items }, options)` with optional `scope` and `rank`. Use `For each` or `For every` plus one single-word `domain` and a comma/instruction or colon/list (other domains and general instructions stay excluded). Pass up to `64` items with distinct nonempty IDs and exact Boolean `facts`, leaving unknown facts and branches symbolic.

```ts [example.mts]
import { analyzeEach } from "aunque"

const results = analyzeEach({
  id: "guide", kind: "instructions", holes: 0,
  source: { path: "guide.md", line: 1, column: 1 },
  text: "For each task, save the report unless blocked.\nFor each task, never save the report.",
}, {
  domain: "task",
  items: [
    { id: "a", facts: { "blocked": true } },
    { id: "b", facts: { "blocked": false } },
  ],
})

console.log(JSON.stringify(results, null, 2))
```

Each item returns `{ id, nodes, analysis, unresolved }` (`analysis` from `analyzeProgram`), and only unblocked item `b` conflicts.

## Check whether the steps can run in order

Call `analyzeProgram(nodes)` to check untimed commands and commanded actions in mandatory strict orders without requiring the referenced action.

```ts [example.mts]
import { analyzeProgram, compilePrompt, cycleProof } from "aunque"

const { nodes } = compilePrompt({
  id: "review", kind: "prompt", holes: 0,
  source: { path: "guide.md", line: 1, column: 1 },
  text: "Before publishing the report, review the report. Before reviewing the report, publish the report.",
})
const { cycles, diagnostics } = analyzeProgram(nodes)
if (cycles.length) {
  const proof = cycleProof(cycles[0])
}

console.log(JSON.stringify({ cycles, diagnostics, proof: cycles.length ? cycleProof(cycles[0]) : null }, null, 2))
```

Higher applicable ranks reverse orders, ban endpoints or exempt commanded actions. Exceeding `8` atoms or `65,536` (`scenarioCount * ruleCount ** 2`) skips the order check with `logic.limit` and no cycle verdict. Cycle steps cite input `node` indices and anonymous `from` and `to` action numbers. Witness `values` follow `atoms` (conditions then branches), and conflict groups map clause indices through `indices`. Calling `cycleProof(cycle)` generates Lean checks for active steps, guards, blockers and strict time impossibility. TypeScript chooses readings, ranks and blockers, so proofs alone never establish intent.

## Run Doctor

```sh
npx aunque doctor <files...>
```

Pass each source once (optional `-` once for stdin). Doctor runs locally, emitting `coverage`, `fidelity` (`fidelity.pending` counts compiled directives awaiting independent review, separate from edit fidelity), `logic` and anonymous diagnostics. Authored fragments count per inclusion plus definition, while invalid batches emit diagnostics only. Included passages map by one-based input number, and unmapped decoded strings cite the expression. Pronoun and split-instruction `compiler.review` warnings cite `source` and `related` with suggestions without editing files. Trusted `configure` and `rules` hooks receive copies for metrics, with synchronous `rules` returning zero-based node indices for one-based `doctor.rule` warnings. A throwing hook, or `rules` returning a non-array or invalid index, stops Doctor with `TypeError`.

### Check the reading and the proof separately

```sh
printf '%s\n' 'Publish the report only if approved.' 'If urgent, publish the report.' | npx aunque doctor --lean -
```

Without Lean installed, Doctor prints the report (`lean: "unavailable"`, four scenarios, one conflict, `fidelity.pending: 2`) and exits `2`.

```json [Output]
{"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":1,"pairs":1,"crossFilePairs":0,"scenarios":4,"conflicts":1,"uncertain":0,"cycles":0,"skipped":0,"lean":"unavailable"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[{"code":"logic.conflict","severity":"warning","message":"Check two incompatible instructions under the same conditions.","source":{"file":1,"line":1,"column":1},"related":{"file":1,"line":2,"column":1},"witness":{"group":0,"scenario":2,"values":[false,true]},"suggestion":"Specify when each instruction applies or identify the higher authority."}]}
```

The `logic` summary counts `groups`, `pairs` (unordered same-action, same-scope pairs), `crossFilePairs` (across files), `scenarios`, `conflicts`, `uncertain`, `cycles` and `skipped`. Zero pairs sets `logic.warning` to `No pair of rules was checked for conflicts.`. Passing `--lean` (API: `doctor(files, { lean: executable })`) runs trusted `LEAN` or `lean` on `PATH` over emitted groups and cycles (including single-rule groups), independent of sequence or interpretation diagnostics.

| `logic.lean` | Condition |
| --- | --- |
| `empty`, `notRun` | No proofs exist, or Lean was omitted. |
| `verified` | Exit `0` within `60` s and one permitted axiom report per theorem (`propext` only). Coexists with skipped analyses. |
| `failed`, `unavailable` | Nonzero status, or missing, timed-out or incomplete run (CLI exits `2` after printing the report). |

Call `reviewPrompt(entry, request, options?)` with `consent: true` and options from [Coordinate several readers](#coordinate-several-readers). Stub returns one English ban with unset `LEAN`.

```ts [example.mts]
import { reviewPrompt } from "aunque"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "Publish the report only if approved.",
}
const reader = {
  models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
  maxCalls: 4, maxTokens: 20000, maxOutputTokens: 512,
  countTokens: (text: string) => text.length,
  provide: async () => JSON.stringify({ action: "publish the report", norm: "mustNot", conditions: [{ atom: "approved", positive: false, exception: false }] }),
}

const { coverage, fidelity, logic } = await reviewPrompt(entry, {
  ...reader, consent: true, arbitrate: true, lean: process.env.LEAN,
})

console.log(JSON.stringify({ coverage, fidelity, logic }, null, 2))
```

Each `compileExceptions` directive and context go to `challenge` without the compiler answer, keeping source language for action, modality and ordered conditions (`anyOf`, exceptions, timing, frequency). Forward `task.responseSchema` with instructions and input (replies validate locally, one outer fence allowed). Two readings agree when no assignment of their conditions separates them, so `unless approved` and `only if approved` match, while a flipped polarity gives `disputed`. Neither changes rules. Setting `arbitrate: true` runs a distinct `propose` model within budget while keeping disputes visible even if arbitration agrees. Zero-based `fidelity.results` tracks `abstained`, `failed` and `budget`, while `differences` lists index, stage and changed fields without quotes. Agreement hides shared errors, so review unresolved text via `coordinateSkill`.

Up to ten readings run at once, so `provide` must accept overlapping calls. The first goes alone, overlap grows with each reply, and after a provider error the rest go one at a time. Retry rate limits inside `provide`, since a failed call is not repeated.

### Compare guides from the same project

```md [AGENTS.md]
If approved, deploy the release.
```

```md [CONTRIBUTING.md]
Never deploy the release.
```

```json [package.json]
{"packageManager":"pnpm@12.28.0"}
```

```sh
git ls-files > paths.txt
npx aunque doctor AGENTS.md CONTRIBUTING.md package.json
```

Default scopes keep both guides separate (`conflicts: 0`).

```json [Output]
{"files":3,"entries":2,"fidelity":{"pending":2},"logic":{"groups":2,"pairs":0,"crossFilePairs":0,"warning":"No pair of rules was checked for conflicts.","scenarios":3,"conflicts":0,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[]}
```

Adding `--project` (API: `project: true`) shares one scope per directory across `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md` for one audience, while explicit scopes win and other entries stay separate.

```sh
npx aunque doctor --project AGENTS.md CONTRIBUTING.md package.json
```

```json [Output]
{"files":3,"entries":2,"fidelity":{"pending":2},"logic":{"groups":1,"pairs":1,"crossFilePairs":1,"scenarios":2,"conflicts":1,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[{"code":"logic.conflict","severity":"warning","message":"Check two incompatible instructions under the same conditions.","source":{"file":1,"line":1,"column":1},"related":{"file":2,"line":1,"column":1},"witness":{"group":0,"scenario":1,"values":[true]},"suggestion":"Specify when each instruction applies or identify the higher authority."}]}
```

Pass `--complete --inventory paths.txt` from `git ls-files > paths.txt` only when Git tracks all relevant files including generated scripts. Doctor checks literal script calls in inline code and shell blocks (resolving simple `cd` from the guide folder) and warns `guide.missingScript` when absent. A sibling `package.json` checks exact `packageManager` pins for npm, pnpm, Yarn and Bun (no ranges or prereleases) as `guide.packageManager` with `related` on the manifest. Standalone “Development requires pnpm v11” checks major versions only for pnpm, npm and Yarn.

Call `reviewGuides(files, options)` with `consent: true` and at least two distinct files. Optional `lines` picks valid lines (`RangeError`: `Select lines in each file.`) in source order (`RangeError`: `Select lines in source order.`), or omit for whole files. Stub returns one scope candidate.

```ts [example.mts]
import { reviewGuides } from "aunque"

const agents = "\n".repeat(36) + "Update every release.\nRead the guide."
const contributing = "\n".repeat(65) + "Do not update unrelated releases."
const reader = {
  models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
  maxCalls: 4, maxTokens: 20000, maxOutputTokens: 512,
  countTokens: (text: string) => text.length,
  provide: async () => JSON.stringify([{ kind: "scope", source: 1, related: 3 }]),
}

const review = await reviewGuides([
  { path: "AGENTS.md", text: agents, lines: [37, 38] },
  { path: "CONTRIBUTING.md", text: contributing, lines: [66] },
], { ...reader, consent: true })

console.log(JSON.stringify(review, null, 2))
```

One `challenge` call gets numbered passages without paths, and candidates need valid one-based lines across two files. Check `status` for failures, abstentions and budget limits, and verify applicability manually since candidates stay outside Lean proofs.

### Check a prerequisite

Passing `--semantics` (API: `semantics: {}`) runs `compileExceptions`. Both negative conjunctive prerequisite terms share `anyOf: 0`, while inherited guards and exceptions govern the rule. Slice wording via `entry.text.slice(rule.start + condition.start, rule.start + condition.end)` (may span a following exception). Read `conditions` on exceptions since `condition` holds the first term only. Linked exceptions emit `semantic.exception`, while ambiguous ones leave targets unresolved with `semantic.unboundException`. Extra readings cover short English `if`, `when`, `unless`, `only if` and `only when` states with consistent `and` or `or`. Mixed connectors, uncertain negation and explicit permissions with prerequisites need review, and entries with holes or branches skip checks.

### Triage unresolved prerequisites

Passing `--triage` (API: `triage: true`) enables semantic mode and labels unresolved prerequisites `instruction`, `description`, `exception` or `uncertain` without creating rules (questions, examples, holes, branches and modeled prerequisites stay out). Anonymous rows keep reading order, optional `related` and `hasReview` for `compiler.review`. Locally, `triagePrerequisites(entry, compileExceptions(entry))` gives zero-based `index` and optional `related` indices (check `independent` before isolated proposals).

### Inspect a compound prerequisite

Call `decomposePrerequisite(entry, compiled.nodes[row.index].start)` on a triage row (pass original `{ path, text }` third without provenance).

```ts [example.mts]
import { scan, decomposePrerequisite, triagePrerequisites, compileExceptions } from "aunque"

const [entry] = scan([{ path: "review.md", text: "Publish it only when (tests pass or checks pass) and the draft is ready unless waived." }]).entries
const compiled = compileExceptions(entry)
const triage = triagePrerequisites(entry, compiled)

console.log(JSON.stringify({ parts: decomposePrerequisite(entry, compiled.nodes[triage[0].index].start), triage }, null, 2))
```

Parts hold `kind`, literal `text` and UTF-16 `start` and `end`, joining to the exact sentence (`separator` marks the comma or colon after leading prerequisites). Nonmatching starts, standalone exceptions, wrapped fragments or unverified literal sources return `undefined`. Check `issues` for mixed connectors, missing operands, unbalanced parentheses, multiple markers or exceptions and `ambiguous-boundary`. Markup or masked code can give one `opaque` part, and empty issues never verify referent, scope or meaning.

### Trace inherited conditions

Passing `--context` (API: `context: true`) enables triage and adds anonymous `kind`, `source` and `modeled` ancestor citations.

```sh
printf '%s\n' '## If approved' '- Escalate the ticket only when the editor accepts the final response.' | npx aunque doctor --context -
```

```json [Output]
{"semantics":{"passages":0,"rows":0,"pairs":0,"conflicts":0,"conditional":0,"unpaired":0,"unmodeled":1},"triage":[{"kind":"instruction","source":{"file":1,"line":2,"column":3},"hasReview":false,"context":[{"kind":"heading","source":{"file":1,"line":1,"column":4},"modeled":true},{"kind":"list","source":{"file":1,"line":2,"column":1},"modeled":true}]}],"files":1,"entries":1,"fidelity":{"pending":0},"logic":{"groups":0,"pairs":0,"crossFilePairs":0,"warning":"No pair of rules was checked for conflicts.","scenarios":0,"conflicts":0,"uncertain":0,"cycles":0,"skipped":0,"lean":"empty"},"coverage":{"directive":0,"fact":0,"excluded":1,"unresolved":1,"holes":0},"diagnostics":[{"code":"semantic.unmodeled","severity":"warning","message":"This entry has unresolved text and no modeled instructions.","source":{"file":1,"line":2,"column":3},"suggestion":"Review the entry before treating a clean conflict count as evidence."}]}
```

List markers and supported conditions set `modeled: true`, topic headings stay `modeled: false`, empty `context` means no ancestors or markers, and `null` means an unverifiable chain (decoded strings or detached sections). Locally, `scopeContext(entry, compiled, node)` returns headings, markers and leads outermost inward with `text`, `source` and offsets (`guarded: true` without `condition` needs interpretation, incomplete chains return `undefined`).

```ts [example.mts]
import { compilePrompt, scopeContext } from "aunque"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "## If approved\n- Escalate the ticket only when the editor accepts the final response.",
}
const compiled = compilePrompt(entry)
console.log(JSON.stringify(compiled.nodes.map(node => scopeContext(entry, compiled, node)), null, 2))
```

### Check a limit against a sequence

Only matching `again` requests add to a prior explicit load in the same entry with matching actor, verb, interval unit and name (shared scopes can supply another entry's limit, while separate passes or duplicate single requests add no excess).

Both `semantic.sequenceConflict` (every modeled case) and `semantic.conditionalSequence` (some cases) cite limit in `source`, excess in `related` and optional earlier request in `first`, with anonymous zero-based `group`, `scenario` and `values` in `atoms` order. Recreate groups via `analyzeSequences(compileSequences(entry))` with matching entries, order, options and bindings.

```ts [example.mts]
import { doctor, scan, compileSequences, analyzeSequences } from "aunque"

const files = [{ path: "review.md", text: `Load Ada at most once per pass.
This rule does not apply when waived.
Load Ada once in pass A.
Load Ada again in pass A.` }]
const report = doctor(files, { semantics: {} })
const hit = report.diagnostics.find(d => d.code === "semantic.conditionalSequence")
const [entry] = scan(files).entries
const { groups } = analyzeSequences(compileSequences(entry))
if (hit?.witness) {
  const { group, scenario, values } = hit.witness
  const { atoms, decisions } = groups[group]
  console.log(atoms, values, decisions[scenario].status, decisions[1].status)
}
```

A true `waived` exception removes the limit without granting permission, and exceeding `8` atoms or work limits emits `semantic.sequenceLimit` (unknown result).

```text [Output]
[ 'waived' ] [ false ] conflict clear
```

Pass reviewed `bindings` (`{ scope, actor, action, object }`) under `semantics` to surface `semantic.interpretationSensitive` without explicit conflict.

```ts [example.mts]
import { doctor } from "aunque"

const text = `Do not load the same reviewer twice per pass.

| Request | Starts at | Usual order |
| --- | --- | --- |
| New draft | 1 | Ada on the draft, edit, then Ada again |`

const report = doctor([{ path: "review.txt", text }], {
  semantics: {
    bindings: [{ scope: "review.txt", actor: "Ada", action: "load", object: "reviewer" }],
  },
})

console.log(JSON.stringify(report, null, 2))
```

Usual order creates no duty, binding repeats exceed limits only on fresh loads in the same pass, and required phase advances conflict with a prerequisite only while unsatisfied. Optional `semantics` counts `passages`, `rows`, `pairs`, `conflicts`, `conditional`, `unpaired`, optional `sequences` and `unmodeled` (unresolved text without directive, passage, table row or sequence event).

| Local API | Purpose |
| --- | --- |
| `analyzeInterpretations(passages, rows, options?)` | Pairs `compilePassages(entry)` and `readInstructionTables(entry)`. |
| `inspectInterpretations(passages, rows, { bindings })` | Returns `pairs` and `unbound` missing identity links. |
| `interpretationStatus(pair, { sequence, satisfied, load, pass })` | Evaluates supplied assumptions, leaving omitted ones open. |
| `frequencyViolation(limit, trace)` | First violating index or `undefined` (`TypeError`: `Identify each actor and pass.`). |
| `leanCheck(pair.readings[0].policy)` | Generates finite Lean source under declared assumptions. |

## Ask for a reading of one unresolved passage

Call `proposeDirective(entry, { start, text, consent: true, provide }, options?)` with trusted `provide(text)` on one independent unresolved instruction (`4096` UTF-16 units each way). Inherited guards, suspected references, split instructions, questions, holes and `before`, `after` or `until` markers block selection (proposals have no ordering). Stub callback only (literal `approved: true`).

```ts [example.mts]
import { proposeDirective, approveDirective, analyzeProgram, conflictProof } from "aunque"

const entry = {
  id: "review", kind: "prompt", holes: 0,
  source: { path: "review.md", line: 1, column: 1 },
  text: "Only if reviewed, send the draft."
}
const proposal = await proposeDirective(entry, {
  start: 0, text: entry.text, consent: true,
  provide: async text => JSON.stringify({
    norm: "mustNot", action: [18, 32],
    conditions: [{ atom: [8, 16], positive: false, exception: false }]
  })
})
// Show the proposal alongside the full entry. Stop unless a person approves.
const rule = approveDirective(proposal, entry, { approved: true })
const { groups } = analyzeProgram([rule])
const proof = conflictProof(groups[0])

console.log(JSON.stringify({ proposal, rule, proof }, null, 2))
```

Replies need JSON with exact `norm`, `action` and up to `8` conjunctive `conditions` (`atom`, `positive`, `exception`). `proposeDirective` requires nonoverlapping zero-based half-open UTF-16 `[start, end]` spans for `action` and each `atom`, while literal quotes in `readSkill`, `coordinateSkill` and `coordinatePrerequisite` pass the same checks. Negative guards need `positive: false`, exceptions must be explicit, and gaps must explain force, punctuation, connectors or polarity. Limited `For` phrases and recognized `while` states pass (opaque `For each task` cannot verify per-task coverage). Validated leading guards may precede `then`, and known verbs canonicalize.

Quotes may keep commas and `and` or `or` inside an `action` or `atom` ("update the README, the changelog and the docs"). A list item may not start a command or clause. A reply may also be a list of `2` to `4` directives in text order, each quoting its own action and linked by `,`, `and` or `, and`. All parts carry identical conditions placed before the first action. With a condition, a later part cannot have its own modal. A later part without its own modal inherits one only from a `must`, so `Never push and merge` or a trailing `unless` is rejected. `proposeDirective` returns the first part with the others in `rest`, and each approves separately.

Call `approveDirective(proposal, entry, { approved: true }, options?)` once per part after review on an original directive or agreed prerequisite proposal with unchanged entry and options. Callers own consent, provider access, disabled tools, timeouts and approval since valid spans never prove intent.

## Classify a skill before proposing rules

Call `readSkill(entry, options, compileOptions?)` to send the full entry (including examples and code) for planning. Plans pick fixed checks without sending paths, IDs, authority or branch metadata separately. Raw JSON replies (`4096` UTF-16 cap) reject duplicate keys, unknown fields, incomplete quotes and inconsistent modalities.

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `consent` | `true` | required | Authorizes sending full entry text. |
| `mode` | `"unresolved" \| "all"` | `"unresolved"` | `"all"` also labels directives and facts, skipping excluded spans. |
| `maxCalls` | `number` | `64` | Counts planning and failures (zero or empty selection makes no calls). |
| `provide` | `(task) => Promise<string>` | required | Returns raw JSON (tools disabled, caller timeouts). |

Stub callback and reviewer only:

```ts [example.mts]
import { approveDirective, readSkill } from "aunque"

const entry = {
  id: "example",
  kind: "skill",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "Only if reviewed, send the draft.",
}
const reviewerApproves = async (_entry: unknown, _node: unknown) => true
async function askForRawJSON({ user }: { system: string, user: string }) {
  const { stage, text } = JSON.parse(user)
  if (stage === "plan") return JSON.stringify({ checks: ["scope"] })
  if (stage === "classify") return JSON.stringify({ labels: ["prohibition", "condition"], evidence: text })
  return JSON.stringify({ norm: "mustNot", action: "send the draft", conditions: [{ atom: "reviewed", positive: false, exception: false }] })
}

const result = await readSkill(entry, {
  consent: true,
  mode: "all",
  maxCalls: 64,
  async provide({ instructions, stage, text, context, checks }) {
    return askForRawJSON({
      system: instructions,
      user: JSON.stringify({ stage, text, context, checks }),
    })
  },
})

console.log(result.report)
for (const node of result.nodes) {
  if (node.proposal && await reviewerApproves(entry, node)) {
    const rule = approveDirective(node.proposal, entry, { approved: true })
  }
}
```

Classification sends the span plus up to `2048` UTF-16 units of context (`512` for ancestors) before proposals, which need independent unresolved candidates and separate approval. Later same-line sentences, wrapped restrictions, dependent list items and explicit permission prerequisites keep their labels without producing proposals (`ineligible`, `abstained` or `failed`). Keep `nodes` and `checks` private and read `report` for anonymous counts matching `compilePrompt` indices.

| Status | Meaning |
| --- | --- |
| `excluded`, `resolved` | Skipped by compiler or `mode`. |
| `classified`, `ineligible` | Labels recorded, or proposal blocked locally. |
| `proposed`, `abstained` | Candidate awaiting approval, or uncertainty/`null`. |
| `failed`, `budget`, `blocked` | Call or validation failure (earlier labels kept), budget skip, or failed plan. |

Offline protocol tests (independent of provider quality):

```sh
node --test test/readings.test.ts test/protocol.test.ts
```

## Coordinate several readers

Call `coordinateSkill(entry, request, options?)` to run caller-owned adapters. `reviewPrompt`, `reviewGuides`, `coordinateScope`, `coordinatePrerequisite` and `coordinateReference` share `ReadingRuntimeOptions`.

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `consent` | `true` | required | Authorizes sending selected text. |
| `models` | `Record<ReadingStage, string>` | required | Nonblank IDs for `plan`, `classify`, `escalate`, `propose`, `challenge` (`TypeError`: `Expected a reading identifier.`). |
| `maxCalls`, `maxTokens` | `number` | required | Nonnegative safe integers (`RangeError`: `Invalid reading budget.`). |
| `maxOutputTokens` | `number \| Record<ReadingStage, number>` | required | Positive safe integer overall or per stage (`RangeError`: `Invalid reading budget.`). |
| `countTokens` | `(text, model) => number` | required | Request counter with overhead. |
| `countOutputTokens` | `(text, model) => number` | `countTokens` | Raw reply counter (passing a dedicated counter enables preflight unless `outputAccounting` is `"reported"`). |
| `outputAccounting` | `"raw" \| "reported"` | `undefined` | `"raw"` enables preflight via `countOutputTokens` or `countTokens`. |
| `provide` | `(task, limits) => Promise<string \| { text, usage }>` | required | Raw JSON or `{ text, usage: { input, output } }` (reported wins). Fresh data-only chats enforcing limits. |
| `sequential` | `true` | `undefined` | Declares that `provide` serves one call at a time. Otherwise `reviewPrompt` and `reviewSources` overlap up to ten. |
| `cache` | `{ project, permissions, schema, store }` | `undefined` | Private `Map` with nonblank IDs (`TypeError`: `Expected a reading identifier.`). |
| `batchSize` | `number` | `4` | `coordinateSkill`: `1`–`4` (`RangeError`: `Classify one to four fragments per batch.`). |
| `reserveTokens` | `number` | `0` | `coordinateSkill`: nonnegative safe integer (`RangeError`: `Expected a nonnegative token reserve.`). |

Stub binds every client to one callback:

```ts [example.mts]
import { coordinateSkill } from "aunque"

const entry = {
  id: "example",
  kind: "skill",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "Publish the draft only when this draft is approved.",
}
const counters = Object.fromEntries(["planner", "small", "specialist", "formalizer", "reviewer"].map(id => [id, (text: string) => text.length]))
const local = {
  async complete(payload: string, _limits?: unknown) {
    const task = JSON.parse(payload)
    if (task.stage === "plan") return JSON.stringify({ checks: ["conditions"], tools: [] })
    if (task.stage === "classify" || task.stage === "escalate")
      return JSON.stringify(task.items.map(({ id, text }: { id: number, text: string }) => ({ id, labels: ["prohibition", "condition"], evidence: text })))
    return JSON.stringify({ norm: "mustNot", action: "Publish the draft", conditions: [{ atom: "this draft is approved", positive: false, exception: false }] })
  },
}
const primary = local
const reviewer = local

const result = await coordinateSkill(entry, {
  consent: true,
  models: {
    plan: "planner",
    classify: "small",
    escalate: "specialist",
    propose: "formalizer",
    challenge: "reviewer",
  },
  batchSize: 4,
  maxCalls: 32,
  maxTokens: 24000,
  maxOutputTokens: 1024,
  reserveTokens: 4000,
  countTokens: (text, model) => counters[model](text),
  provide(task, limits) {
    const client = task.stage === "classify" ? local : task.stage === "challenge" ? reviewer : primary
    return client.complete(JSON.stringify(task), limits)
  },
})

console.log(JSON.stringify(result, null, 2))
```

| Stage | Behavior and reserves |
| --- | --- |
| `plan` | Sees eligible unresolved fragments with local indices and reasons, and can request only `inspectScope` or `findReferences`. Under estimated output costs, over-budget plans retry fewer items, leaving omissions at `budget`. |
| `classify` | May include nearby resolved instructions. Batches shrink for full quotes, fragments quote in full, and oversized evidence fails independently. Reserves `2` calls and `reserveTokens`. |
| `escalate` | One pass with both tools for uncertain or dependent fragments (references never override independence). Reserves `2` calls and `reserveTokens`. |
| `propose` | Ready proposals review before the next batch. Reserves `1` call. |
| `challenge` | Gets the proposal task without the first answer and compares both readings with `compareReadings`. A different valid answer, part count or `null` gives `disputed`, and a differing answer adds `scenario`, the first assignment of conditions where they differ and what each says, invalid replies give `failed`, and only `proposed` exposes a candidate. |

Proposals or reviews can hit budget, failed transport keeps its full reservation, and reported overruns stop calls. The `usage` object counts charged calls and tokens, while `trace` logs anonymous indices, reasons, stage, model, status and accounting. Cache keys cover task, model, limit and context dependencies, and hits revalidate locally. Change namespaces on permission, provider or schema changes, and always request fresh approval.

### Classify the headings and introductions above a prerequisite

Pass a triage `start` from [Triage unresolved prerequisites](#triage-unresolved-prerequisites) with `consent: true` and `context: true` to `coordinateScope(entry, request, options?)`. Stub callback only:

```ts [example.mts]
import { coordinateScope } from "aunque"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "# Billing\nFor archived tickets:\n- Escalate the ticket only when the editor accepts the final response.",
}
const start = entry.text.indexOf("Escalate")
const runtime = {
  models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
  maxCalls: 4, maxTokens: 20000, maxOutputTokens: 512,
  countTokens: (text: string) => text.length,
  provide: async ({ kind, text }: { kind?: string, text?: string }) => JSON.stringify({ role: kind === "lead" ? "restriction" : "topic", evidence: text }),
}

const result = await coordinateScope(entry, { ...runtime, start, consent: true, context: true })
if (result.reading) {
  for (const { role, text, start, end } of result.reading.citations)
    console.log(role, text === entry.text.slice(start, end))
}
```

Hidden HTML, earlier markup (including closing tags or pre-body comments), brackets, angle brackets, backticks, common URLs or email links mark selection `ineligible` before calling. Each `classify` task sends one quote without sentence, list marker, location or authority, expecting exact `evidence` and `role` (`topic`, `restriction`, `uncertain`). Uncertainty stops at `abstained`, and invalid replies fail without partial readings.

### Review one prerequisite

Call `coordinatePrerequisite(entry, request, options?)` on an unresolved sentence `start` (top-level paragraph by default). Stub callback and reviewer only:

```ts [example.mts]
import { coordinatePrerequisite, approveDirective } from "aunque"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "Escalate the ticket only when the editor accepts the final response.",
}
const runtime = {
  models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
  maxCalls: 4, maxTokens: 20000, maxOutputTokens: 512,
  countTokens: (text: string) => text.length,
  provide: async () => JSON.stringify({ norm: "mustNot", action: "Escalate the ticket", conditions: [{ atom: "the editor accepts the final response", positive: false, exception: false }] }),
}
const reviewer = { accepts: async (_proposal: unknown) => true }

const result = await coordinatePrerequisite(entry, {
  ...runtime,
  consent: true,
  start: entry.text.indexOf("Escalate the ticket only when the editor accepts the final response."),
})
if (result.proposal && await reviewer.accepts(result.proposal)) {
  const rule = approveDirective(result.proposal, entry, { approved: true })
}

console.log(JSON.stringify(result, null, 2))
```

Proposals need a simple verb and object with one supported `only if` or `only when` guard opening a paragraph or list. Two independent readers must agree to propose a ban without creating a positive duty. Under `mode: "classify"`, one reader returns the exact sentence with labels or abstention (never a rule) and may follow an unconditional directive on that line. With `consent: true` and `context: true`, classification sends eligible headings and leads separately without markers or locations, while proposals send only the sentence and attach inherited `if`, `when` or `unless` guards locally. Missing citations, preambles, references or possible exceptions block sharing.

### Use a reviewed heading or list introduction

Pass the original `coordinateScope` reading as `scopeReading` to `coordinatePrerequisite` with matching entry, selection and options under separate consent and budgets. Stub omits a topic heading since topics block proposals.

```ts [example.mts]
import { coordinateScope, coordinatePrerequisite } from "aunque"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "For archived tickets:\n- Escalate the ticket only when the editor accepts the final response.",
}
const start = entry.text.indexOf("Escalate")
const headingRuntime = {
  models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
  maxCalls: 4, maxTokens: 20000, maxOutputTokens: 512,
  countTokens: (text: string) => text.length,
  provide: async ({ kind, text }: { kind?: string, text?: string }) => JSON.stringify({ role: kind === "lead" ? "restriction" : "topic", evidence: text }),
}
const sentenceRuntime = {
  models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
  maxCalls: 4, maxTokens: 20000, maxOutputTokens: 512,
  countTokens: (text: string) => text.length,
  provide: async () => JSON.stringify({ norm: "mustNot", action: "Escalate the ticket", conditions: [{ atom: "the editor accepts the final response", positive: false, exception: false }] }),
}

const selection = { start, consent: true, context: true } as const
const { reading } = await coordinateScope(entry, { ...headingRuntime, ...selection })
if (reading) {
  const result = await coordinatePrerequisite(entry, {
    ...sentenceRuntime, ...selection, scopeReading: reading,
  })
  console.log(JSON.stringify(result, null, 2))
}
```

A verified `restriction` like “For archived tickets” adds a positive guard to a matching action object while keeping nested guards. Following section prose withholds proposals. Under `mode: "classify"`, a reviewed `topic` may support a sentence after a plain sibling or semicolon without enabling proposals. Copied or stale readings, mismatched objects or possible exceptions stop sharing.

### Review a pronoun in a conditional instruction

Call `coordinateReference(entry, { ...runtime, consent: true, antecedentStart, start, compound? }, options?)` on two adjacent sentences within `4,096` UTF-16 units for independent object and pronoun citations or `null`. Stub callback and reviewer only:

```ts [example.mts]
import { coordinateReference, approveReference } from "aunque"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "Review the draft. Publish it only when the editor has approved the final copy.",
}
const runtime = {
  models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
  maxCalls: 4, maxTokens: 20000, maxOutputTokens: 512,
  countTokens: (text: string) => text.length,
  provide: async () => JSON.stringify({ antecedent: "a", reference: "b", object: "the draft", pronoun: "it" }),
}
const reviewer = { accepts: async (_proposal: unknown) => true }

const result = await coordinateReference(entry, {
  ...runtime,
  consent: true,
  antecedentStart: entry.text.indexOf("Review the draft."),
  start: entry.text.indexOf("Publish it"),
})
if (result.proposal && await reviewer.accepts(result.proposal)) {
  const rule = approveReference(result.proposal, entry, { approved: true })
}

console.log(JSON.stringify(result, null, 2))
```

Pairs must open a paragraph with an unconditional required action and recognized object followed by `it` or `them` under a supported English guard. Action and guards derive locally, rejecting adjacent unbound exceptions. Accept once with `approveReference(proposal, entry, { approved: true }, options?)` on unchanged entry and options.

Setting `compound: true` tries grouped prerequisites when simple reading fails. Parenthesize mixed connectors and expect repeated citations across `anyOf` groups. Controlled vocabulary allows up to `8` condition occurrences and `40` expression parts including parentheses. Grouped pairs must end the entry in a top-level paragraph after independent simple instructions, skipping extracted `AGENTS.md` sections.

### Explore unsettled interpretations and evaluate runs

Call `proposeHypotheses(pairs, { consent: true, maxCalls, provide })` for unsettled `phase` or `frequency` pairs with nonnegative safe integer `maxCalls`. Stub callback only:

```ts [example.mts]
import {
  analyzeInterpretations,
  compilePassages,
  proposeHypotheses,
  readInstructionTables,
} from "aunque"

const entry = {
  id: "review",
  kind: "instructions",
  holes: 0,
  source: { path: "review.md", line: 1, column: 1 },
  text: `Do not load the same reviewer twice per pass.

| Request | Starts at | Usual order |
| --- | --- | --- |
| New draft | 1 | Ada on the draft, edit, then Ada again |`,
}
const pairs = analyzeInterpretations(compilePassages(entry), readInstructionTables(entry), {
  bindings: [{ scope: "review", actor: "Ada", action: "load", object: "reviewer" }],
})

console.log(JSON.stringify(await proposeHypotheses(pairs, {
  consent: true,
  maxCalls: 1,
  provide: async task => JSON.stringify({ evidence: task.evidence, sequence: "binding", load: "fresh", pass: "same" }),
}), null, 2))
```

Call `evaluateReadings(reference, runs)` to compare recorded runs against annotated node indices and report accuracy and usage.

| Validation | Error |
| --- | --- |
| Unique annotated indices | `TypeError`: `Annotate each node index exactly once.` |
| Nonnegative safe integer `calls`, `tokens` | `RangeError`: `Expected nonnegative call and token counts.` |
| Each annotated index used once | `TypeError`: `Use each annotated index once.` |
| Proposals only on `proposed` nodes | `TypeError`: `Only proposed nodes must carry a proposal.` |
| Every annotated node present | `TypeError`: `Provide a result for every annotated node.` |

```ts [example.mts]
import { evaluateReadings } from "aunque"

const rule = { norm: "must", action: "read the draft", conditions: [] } as const
console.log(JSON.stringify(evaluateReadings(
  [{ index: 0, expected: rule }],
  [{ nodes: [{ index: 0, status: "proposed", labels: ["instruction"], proposal: rule }], usage: { calls: 1, tokens: 20 } }],
), null, 2))
```

## Verify a witness in a browser

Import `checkLeanWasm` and the `LeanWorker` type from `aunque/wasm` to generate anonymous Lean proofs locally without downloading a worker or runtime. Keep prompts and trees on the server.

| Parameter | Type | Default | Effect |
| --- | --- | --- | --- |
| `witness` | `Cycle \| ConflictGroup` | required | Cloned and encoded with `#print axioms`. |
| `createWorker` | `() => LeanWorker` | required | Fresh trusted worker per proof. |
| `timeoutMs` | `number` | `60,000` | Positive safe integer up to `2,147,483,647` ms (`RangeError`: `Expected a positive timer interval.`). |

The adapter posts `{ id: 1, source }` expecting `{ id: 1, ok, exitCode, messages }` (`severity`, `message`, one-based error `line`) or `{ id: 1, fatal: true }`. A `"verified"` verdict needs `ok: true`, `exitCode: 0` and one allowed axiom report per theorem (`propext` only). Type mismatches or false `decide` (`ok: false`, `exitCode: 1`) return `"rejected"`, even with `sorryAx` recovery. Unknown replies, incomplete success, protocol or worker errors and timeouts make the promise reject with `Error("Lean verification unavailable.")`, and cleanup terminates the worker. CI uses native Lean `4.35.0`, other runtimes may format diagnostics differently, and no worker, Wasm binary or remote service ships here.

Mock `Worker` parses protocol replies without running Lean:

```ts [example.mts]
import { analyzeProgram, compilePrompt } from "aunque"
import { checkLeanWasm } from "aunque/wasm"

const entry = {
  id: "example",
  kind: "prompt",
  holes: 0,
  source: { path: "example.md", line: 1, column: 1 },
  text: "Save. Never save.",
}
const witness = analyzeProgram(compilePrompt(entry).nodes).groups[0]

class MockWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onmessageerror: ((event: unknown) => void) | null = null
  postMessage({ id }: { id: number }) {
    const messages = ["extended", "covers", "exhaustive", "case_0"].map(name => ({
      severity: "information", message: "'" + name + "' does not depend on any axioms",
    }))
    this.onmessage?.({ data: { id, ok: true, exitCode: 0, messages } })
  }
  terminate() {}
}

const verdict = await checkLeanWasm(witness, () => new MockWorker() as never)
console.log(JSON.stringify(verdict))
```

## Review the seven ways and test a shorter edit

Call `reviewWays(compiled, readings)` on zero-based `compiled.nodes` indices (`TypeError`: `Use a known reading once per node.`). It verifies field presence without judging credibility or raising rank. Refresh annotations after edits.

| Reading | Requirement |
| --- | --- |
| `essence` | What must survive. |
| `accident` | Detail that may change. |
| `potency` | Possibility distinct from observed results. |
| `act` | At least one nonblank observation in `evidence`. |
| `habit` | At least two distinct trimmed job IDs in `evidence`. |
| `law` | Nonblank `authority` and `scope`. |
| `prudentialException` | Another valid `law` node plus nonblank `case`, `reason` and `approved: true`. |

```ts [example.mts]
import { compilePrompt, reviewWays } from "aunque";

const compiled = compilePrompt({
  id: "sign",
  kind: "prompt",
  holes: 0,
  source: { path: "sign.txt", line: 1, column: 1 },
  text: "Use one line.\nShow Tuesday on two lines.",
});

const review = reviewWays(compiled, [
  { node: 0, way: "law", authority: "owner", scope: "door sign" },
  { node: 1, way: "prudentialException", law: 0, case: "Tuesday", reason: "break" },
]);

console.log(review.findings);
```

The unapproved exception emits `ways.prudentialException` at node `1`.

```text [Output]
[ { node: 1, code: 'ways.prudentialException' } ]
```

Pass `qualityRule(annotate, record)` to Doctor for per-entry `(entry, compiled)` hooks.

```ts [example.mts]
import { doctor, qualityRule } from "aunque"

const rule = qualityRule(
  () => [
    { node: 0, way: "law", authority: "owner", scope: "door sign" },
    { node: 1, way: "accident" },
    { node: 1, way: "prudentialException", law: 0, case: "Tuesday", reason: "break" },
  ],
  summary => console.log(summary.counts, summary.findings),
)
const report = doctor([{ path: "sign.txt", text: "Use one line. Show Tuesday on two lines." }], { rules: [rule] })
```

Pass the model's `countTokens` to `suggestShorterPrompt(entry, options)` (tries removing opening “please” and “por favor” locally without editing files) and `checkPromptEdit(entry, replacement, options)` (tests any replacement in the same scope, rank and branch).

Layout comparison normalizes CRLF to LF for leading and line-break gaps while trimming same-line inter-unit whitespace, so same-line spacing changes need not fail. Ordered slots compare force, action, conditions, timing and frequency or exact approved facts. Scoring needs unique units with no unresolved spans, exclusions, holes, diagnostics or incomplete readings. Matching sequences score separate facts and instructions per 100 tokens, setting `recommend: true` only on positive savings.

```ts [example.mts]
import { checkPromptEdit, suggestShorterPrompt } from "aunque"
import { encode } from "gpt-tokenizer/encoding/o200k_base"

const fact = "The door opens at eight."
const entry = {
  id: "sign", kind: "prompt", holes: 0,
  source: { path: "sign.txt", line: 1, column: 1 },
  text: fact + "\nPlease read the draft.\nPor favor, guarda el informe.",
}
const options = { facts: [fact], countTokens: (text: string) => encode(text).length }
const suggestion = suggestShorterPrompt(entry, options)
const omission = checkPromptEdit(entry, "Read the draft.", options)

console.log(JSON.stringify({ suggestion, omission }, null, 2))
```

With `o200k_base`, `suggestion` keeps one fact and two instructions in `15` vs `18` tokens, while `omission` gets no density.

## Check a proposed merge

Call `checkPromptMerge(entry, options, replacement?)` with `scope`, `authority`, `rank`, `exceptions`, `tokenizer` and `countTokens`. Supply one pair with literal lowercase action and condition words plus optional reviewed facts (extra instructions, unknown text, holes or unsupported `replacement` lines return `null`).

```js [example.mjs]
import { checkPromptMerge, leanComparison } from "aunque"
import { encode } from "gpt-tokenizer/encoding/o200k_base"

const entry = {
  id: "report", kind: "prompt", holes: 0,
  source: { path: "report.txt", line: 1, column: 1 },
  text: `The report is a PDF.
You must not publish the report.
If the editor approves, you may publish the report.`,
}
const options = {
  facts: ["The report is a PDF."],
  scope: "review", authority: "policy", rank: 1,
  exceptions: [{ action: "publish the report", when: "the editor approves", authority: "editor", rank: 2 }],
  tokenizer: "gpt-tokenizer@3.4.0/o200k_base", countTokens: text => encode(text).length,
}
const merge = checkPromptMerge(entry, options)
console.log(merge.originals, merge.proposed, merge.check.saved, merge.recommend)
const proof = leanComparison(merge.reference, merge.candidate)
const loss = checkPromptMerge(entry, options, "Do not publish the report.")
console.log(loss.check.after.tokens, loss.decisions.witnesses)
```

The merge saves `2` of `24` tokens, while the `12`-token rewrite loses `may` and adds `mustNot` in `inside.true` with no density. Run `proof` in Lean to check all four cases.

```text [Output]
[
  'You must not publish the report.',
  'If the editor approves, you may publish the report.'
] Do not publish the report by default, but you may if the editor approves. 2 true
12 [ { id: 'inside.true', lost: [ 'may' ], added: [ 'mustNot' ] } ]
```

Either source order works, with the condition before or after permission. Replacements may omit “by default” or add an `otherwise` or `if not` fallback after a comma, semicolon or period. Without a matching higher-ranked exception, that fallback bans only when the condition fails. Repeated actions match literally, and both rules cite the replacement line. Using `unless` lifts the ban without granting permission (`clear` to `gap`). Zero savings set `recommend: false`. In Doctor rules, return directive indices only when `recommend` is `true`.

Call `proposePromptMerge(entry, options, { start, text, consent: true, provide })` with exact UTF-16 `start` and `text` covering both lines and their newline (`4096` UTF-16 units each way). Provider errors or invalid replies throw `TypeError("Invalid merge proposal.")` to hide private text. Call `approvePromptMerge(proposal, entry, options, { approved: true })` once after review on an unchanged recommended proposal with matching entry, options, counter and counts. Apply edits separately.

### Replay model proposals offline

```sh
node --test test/merge-replay.test.ts
```

Replays [recorded answers](../test/fixtures/merge-responses.ts) through `proposePromptMerge` offline without approval, separating unreadable proposals from changed decisions. Unrestricted `unless` rewrites lose permission. Try the local template first since this one-shape replay cannot rank models.
