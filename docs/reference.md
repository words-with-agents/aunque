# EvenIf reference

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

Include `initialize.instructions` alongside `tools` to check backticked calls and action names in task lists. A warning means the current view lacks the tool. A filter may explain the difference. Keep `nextCursor` on incomplete lists so the scanner skips this check.

The scanner also compares explicit numeric and boolean defaults in top-level input descriptions and indented `Args:` entries with the matching schema `default`. It cannot tell what the handler does when an argument is omitted. For a tool that forwards an omitted argument, supply the verified downstream default in a separate copy of the capture to check that contract.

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

For `@vite-hub/markdown-template@0.0.4`, pass `renderMarkdownTemplate(summary.text, { data: { data } })` to resolve `{{ data.title }}`. The inline runtime tag uses normal string interpolation and does no escaping. Keep untrusted values separate from instructions.

## Inspect existing sources

When a prompt expression uses a ternary, the scanner records each alternative separately.
For `instructions: draft ? "Write a draft" : "Publish"`, both entries point to their own
literal. Each has a `branches` array with the condition's location and the boolean
`when` that selects it, ordered from outermost to innermost. The scanner never evaluates
the condition. Treat these entries as alternatives when checking for contradictions.
An imported value still appears as a hole.

- The scanner reads skill front matter and body separately. It splits AGENTS.md at level two headings. Other Markdown files count as instructions. Include a single project glossary to check vocabulary across the batch.
- JS and TS support named `prompt` imports and aliases, unbound tags, calls to common agent and MCP builders, `v.description`, `.describe` and direct prompt handler returns. It recognizes literal joins inside these contexts. The scanner replaces dynamic values with `{{…}}` and records a hole count. It never runs project code. Builder and method names are syntactic hints and can match unrelated APIs. Imported constants, computed keys, spreads and shell commands need review.
- Workflow YAML supports `jobs.*.steps[].with.prompt`. JSON files are saved MCP captures, except for project manifests named `package.json` outside `.agents`. Source positions for transformed strings point to the owning expression or scalar. Code offsets and JSON array indexes can move after an edit.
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

## Find a contradiction

Choose one action. Give each rule the cases where it applies, a rank and one of four readings. A higher rank overrides a conflicting lower rank only in their shared cases. Equal ranks leave the conflict visible. An explicit permission (`may`) conflicts with a prohibition (`mustNot`). An exemption (`needNot`) conflicts with a duty (`must`). Silence creates neither permission nor exemption.

```ts
import { evaluate, leanCheck } from '@words-with-agents/prompts'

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
```

The witness is `detail`. The two rules disagree on the same action. Remove `detail` from the guide's cases to make the permission local to summaries. Keep the entry's `source` on each rule to trace the conflicting IDs back to the original passage.

A decision also reports missing coverage (`gap`), a rule applying beyond its scope (`leak`), an excluded case (`outside`) or covered, compatible rules (`clear`). A clear result says nothing about unlisted cases. If two readings are plausible, evaluate both and compare witnesses. A person still has to decide which reading the author intended.

`leanCheck(policy)` generates a standalone Lean file that checks the status and surviving rule indexes against TypeScript. For an independent check pass an array of expected `{ status, effective }` answers in scenario order. Run Lean on the returned string saved as a .lean file. No prompt text or user identifiers enter the proof. Set `LEAN` to the Lean 4.35.0 executable when running `pnpm test` to run the compiler and negative controls. The normal scan requires neither Lean nor a language model.

## Compare two versions

```ts
import { score } from '@words-with-agents/prompts'

const result = score(12, [
  { id: 'U1', kind: 'instruction', kept: false }
], [
  { id: 'summary', expected: ['omit:may'], observed: ['omit:must'] }
])
```

Fidelity is the percentage of cases with exactly the expected set of outcomes. It is null with no cases. Keep the same cases and the same annotated facts and instructions across versions. Mark every dropped or changed unit as lost. Include conditions, authority and exceptions in that review. The example fails the summary case, so density is null. A passing candidate needs every annotation and every case before the report shows facts and instructions per 100 tokens. Supply the actual token count for the model you use.

These numbers depend on the answer key. Missing examples, mistaken annotations and a poor interpretation can all hide an error. Hold back cases when editing, and change a permission or remove a condition to check that the tests notice.

For two formal readings use `score(tokens, units, comparePolicies(original, revision))`. The comparison checks the same action, scope and scenario ids, then compares effective modalities. Changing a rule id alone is harmless. Changing `may` to `must` fails the case even if both policies are internally consistent.

Use `diffPolicies(original, revision)` to see which decisions changed. Removing a higher-ranked exception can lose `may` and add `mustNot` in the same scenario. Each entry in `witnesses` lists the scenario id and its `lost` and `added` outcomes, including status changes. `matched` and `total` count every scenario so a leak stays visible. `inScope` reports the same counts for active scenarios. The original needs at least one active scenario and no gaps, leaks or conflicts.

`leanComparison(original, revision)` generates a standalone Lean file. It recomputes whether the revision keeps every original outcome (`preserved`) and whether every revised outcome was present before (`noAdditions`). Both must be true for equivalence on this domain. Lean can also confirm a difference by proving a result false. The caller supplies the interpretation of the text and the domain.

### Count unique facts and instructions

`readPromptMeaning(entry, { scope, authority, rank, facts, exceptions })` reads one standalone sentence or a controlled pair per nonblank line. Supply exact reviewed facts. Each exception names an `action`, a positive condition (`when`), its `authority` and its `rank`. A higher-ranked conditional permission or requirement links back to a default ban on the same action. The reader also expands “Do not X by default, but you may if Y.” Both rules cite that sentence. Repeated units keep every quote with UTF-16 offsets into the entry. Keep these results private.

`comparePromptMeaning(before, after, { tokenizer, countTokens, caseIds, examples })` takes those two readings, a tokenizer name and function, independent case IDs and the observed comparisons from `comparePolicies` or your own tests. The [example](../test/meaning.test.ts) uses `gpt-tokenizer@3.4.0` with `o200k_base`. Coverage counts fully read lines. Fidelity counts matching cases, so losing a fact can leave fidelity at 100%. Density counts unique facts and instructions per 100 tokens and per 100 Unicode code points. It stays null for a missing case, changed unit, reordered step, failed comparison, unresolved conflict, interpolation or unsupported line. You still need to review the reading and choose cases that exercise each rule.

## Audit a skill collection

```ts
import { analyzeSkills } from "@words-with-agents/prompts"

const result = analyzeSkills(
  [{ path: "review/SKILL.md", text: "Read [rules](references/rules.md)." }],
  { inventory: ["review/references/rules.md"], complete: true }
)
```

Pass paths relative to one root. The library uses only the supplied files and paths. It never opens a link, resolves a symlink or fetches a URL. An absent path is `unchecked` unless you explicitly mark the inventory complete. Only a missing local file in a complete inventory is an error. Include any linked directories in that inventory.

`references` records each inline Markdown link, recognized `$skill` invocation or direct resource instruction with its location and status. Skill names come from parent folders. Invocation cues include a line start, “use” and “usa”. Unknown names are skipped. The scanner ignores external URLs and same-page anchors. It skips fenced code, comments, quotes and explicit Example or Ejemplo sections. Inline code is ignored except for direct resource instructions in `SKILL.md`. Reference-style links, multi-line syntax and implicit examples can escape this line-based check.

A direct step can name several files. For example, “**Read `references/intro.md` and `references/api.md`.** See `assets/map.png`.” creates three references with separate source columns. The scanner recognizes bold labels such as “**See:**” and “**Reference:** See”. It skips explicit alternatives such as “Read `references/a.md` or `references/b.md`” and common conditional or optional wording. These checks identify files a step refers to. They cannot establish whether the agent must run that step on every task.

Each entry in `skills` measures the initial SKILL.md and its reachable files separately in UTF-8 bytes. Each file counts once per root, even in a cycle. `unmeasured` counts known targets without supplied contents. Reachability estimates potential reading, not actual token usage.

Review cycles, ambiguous names and repeated links as suggestions. `repetitions` pairs a long line in one skill with its first copy in another. The threshold is 80 characters of prose. The comparison normalizes list markers and whitespace, preserves inline identifiers and link targets, and skips headings and pipe-led tables. Shared instructions may be intentional. The API returns paths and locations, so redact those before sharing results.

## Read instructions as candidate rules

```ts
import { analyzeClauses, scan } from "@words-with-agents/prompts"

const { entries } = scan([{
  path: "review.md",
  text: "If approved, publish the report. Never publish the report unless approved.",
}])
const { clauses, abstentions } = analyzeClauses(entries[0])
```

Both clauses have action `publish the report`. The first requires publication when approval is present. The prohibition applies when approval is absent. Each condition has an `atom`, the `positive` truth value required for the clause to apply and an `exception` flag for wording such as “unless”. Each ungrouped condition must hold. Conditions with the same `anyOf` number on a clause are alternatives. At least one condition in each group must hold. The four modalities are `must`, `mustNot`, `may` and `needNot`.

The parser recognizes a subset of direct instructions in English and Spanish. It normalizes verb case, whitespace and common Spanish imperatives. Objects and conditions keep their case, so `Call getUser` and `Call getuser` remain distinct. It skips marked examples, quoted lines and code. Unsupported sentences, ambiguous conditions, questions and unresolved slots can produce abstentions with a reason and a position. A missing clause does not establish that the text contains no instruction.

A leading condition can apply to two commands joined by “and” or “y”. Each has its own span. Shared objects, trailing exceptions, uncertain negation and conditional list headers can leave both commands unclassified. “Never forget to publish” requires publication. “Never publish without approval” forbids publication when approval is absent. “You can publish” may describe ability and needs review.

Review the reading before using it as a contract. The parser cannot infer authority, resolve pronouns, infer equivalent conditions from different wording or reconstruct every scope across lines. Offsets in ids are UTF-16 positions within the entry. Locations use the entry's starting position and are approximate for decoded or transformed strings. Actions, conditions and the lines returned by `proseLines(entry)` may contain private input. Keep them local.

## Review a conversation

Pass records in chronological order. Threads can be interleaved.

```ts
import { analyzeTurns } from "@words-with-agents/prompts"

const report = analyzeTurns([
  { thread: "A", role: "user", text: "Puedes publicar el informe." },
  { thread: "B", role: "user", text: "Do the same." },
  { thread: "A", role: "user", text: "Mejor dicho, no publiques el informe." },
])
```

Turn 2 refers to missing context. Turn 3 revises the permission in turn 1. Check whether the later instruction replaces the earlier one. The warnings never decide which action is authorized.

Only nonblank `user` messages with a thread id count. Supply human records from a trusted source. If present, `createdBy` must be `user` and `creationSource` must be `web` or `mobile`. The reader skips familiar T3 agent envelopes and cuts off appended skill or environment blocks. Role labels alone cannot authenticate a sender.

The report counts analyzed and skipped records and distinct analyzed threads. It returns the first cue of each kind per turn, including requests, tentative ideas, constraints, conditions, permissions, order and verification. These English and Spanish cues can overlap. A question or tentative suggestion can contain the word “can” without granting permission.

- `turn.reference` flags a leading reference in the first analyzed message of a thread. Earlier history may be missing from the input.
- `turn.revision` links an explicit correction cue to the preceding human turn. The actual target can be older.
- `turn.permission` compares the latest comparable clauses within the same thread. Both the normalized action and the conditions must match. Paraphrases and unsupported clauses can escape detection.

Turn numbers count all input records from 1, including skipped rows. Lines and UTF-16 columns also start at 1. The report contains fixed categories, advice and positions. It omits text, actions, thread identifiers and attachments. Each call keeps its own history in memory.

## Find a case where two instructions disagree

```ts
import { analyzeClauses, analyzeConflicts, conflictProof } from "@words-with-agents/prompts"

const clauses = analyzeClauses(entry).clauses
const { groups, diagnostics } = analyzeConflicts(clauses)
for (const diagnostic of diagnostics) {
  if (!diagnostic.witness) continue
  const { group, values } = diagnostic.witness
  const proof = conflictProof(groups[group])
  // Inspect values alongside groups[group].atoms, then check proof with Lean.
}
```

“If approved, publish. Never publish unless ready.” conflicts when approval is true and readiness is false. Each pair gets one witness with both locations. The boolean values follow the group's atom order. Each atom points to `clauses[clause].conditions[condition]` using zero-based indexes. The group policy uses indexes local to this analysis. Keep the input order when comparing a proof with a revised answer.

`analyzeConflicts`, `analyzeProgram` and Doctor (even without `--semantics`) prefer a witness that avoids simultaneous success and failure for the same subject. If every witness for a pair requires both “tests pass” and “tests fail”, `logic.uncertainOutcome` asks you to check whether the rules describe different attempts. This check recognizes `pass` or `succeed` paired with `fail`, including singular verb forms, for matching one-word subjects with an optional “the”. The table still includes all assignments. A pending result can make both conditions false.

The default scope is the entry. Pass `scope: c => scopeByEntry.get(c.entryId)` to combine only entries that actually apply together. Matching action strings share a truth table within that scope. `rank: c => ranks.get(c.entryId) ?? 0` supplies authority. A higher rank overrides a conflicting instruction where both apply. An exception changes applicability, never rank.

The checker flags repeated rules and impossible guards separately. By default, distinct atoms vary independently. Review witnesses against the real domain and the original wording. `conflictProof` passes anonymous predicates and reviewed domain constraints to Lean. Lean evaluates the conditions, checks which rules apply before and after priorities, and checks the status in each row. A separate theorem proves that the rows cover every Boolean assignment of the declared atoms, including cases ruled out by the constraints. The choice of atoms, actions, scope and priority still depends on the reading of the text.

The default ceiling is eight independent atoms per group. Lower it with `maxAtoms`. Groups exceeding that ceiling or the work budget (`scenarioCount * ruleCount ** 2 > 65536`) emit `logic.limit` and skip evaluation entirely. A skipped group has no verdict.

### Review a relation between conditions

Suppose the project guarantees that approval implies readiness. For the two clauses above, record that decision explicitly.

```ts
const checked = analyzeConflicts(clauses, {
  reviewedRelations: [{
    approved: true,
    kind: "implies",
    left: { clause: 0, condition: 0, atom: "approved" },
    right: { clause: 1, condition: 0, atom: "ready" },
  }],
})
```

The conflict disappears because approval without readiness falls outside the domain. Reversing the implication keeps the conflict. Each endpoint names the exact underlying atom, even for a negative condition like “unless ready”. Both must identify distinct atoms in the same action and scope. Check the original citations again after edits. Matching indexes and atom strings cannot detect every change of meaning.

Use `equivalent` for implication both ways or `excludes` to forbid both atoms being true together. All reviewed relations must hold. The all-false assignment always remains possible, so equivalence plus exclusion forces both atoms false and can leave a guard unreachable. Excluded scenarios keep their indexes with status `outside`. Lean checks the resulting policy. The reviewer owns the assumptions.

Only `analyzeConflicts` accepts these relations. Doctor and `analyzeProgram` never infer or apply them automatically. When passing plain, untimed `DirectiveNode` inputs directly, supply `scope` and `rank` callbacks to preserve their scope and authority. Use `analyzeProgram` for branches and temporal constraints.

## Compare two prompt entries

```ts
import { compareRevisions } from "@words-with-agents/prompts"

const result = compareRevisions(before, after, {
  tokens: 24,
  facts: ["The catalog contains twelve entries."],
})
```

Pass two catalog entries and the revised token count from your tokenizer. Without `tokens` you still get counts and diagnostics. `source` points to the revision for changes and additions, or to the original for removals. `related` points to the earlier occurrence of a repetition or the earlier version of a changed instruction. Clause and abstention spans use one-based columns and an exclusive `endColumn`.

The comparison first matches identical normalized instructions, then unique pairs with the same action and conditions. One remaining pair can show a changed condition. Multiple competing matches produce an ambiguity warning. A repeated instruction counts once. The check compares written conditions and exceptions, so equivalent paraphrases may need review.

Order matters in numbered procedures. If recognized steps trade places or lose their numbering, the comparison flags the sequence and withholds the score. Unordered checks can still move freely.

The comparison highlights timing, restrictions and conditions in unmatched passages that the parser could not classify. These warnings point to wording for review. They do not pair uncertain passages or prove a change of meaning. A recognized addition or removal still appears. If its object also appears in unmatched prose on the other side, the finding becomes a warning. A missing annotation or any gap in coverage keeps the score empty.

`facts` is a list of exact standalone lines you reviewed as facts. It only classifies otherwise unsupported single sentences. An abstention, missing coverage (including examples or code), an interpolation hole or an ambiguous pairing leaves `score` null. Each matched pair, addition or removal gets one vote. A change to a unit or its removal prevents a density score, as does a new unit. Fidelity measures agreement on the extracted units. It cannot certify that the original instructions are correct or that all meaning survives.

## Run a private audit

These commands print one JSON report. Use the input order to find a warning. Files, lines and columns start at 1. The output omits file paths, thread ids and prompt text, including on input errors. The original `prompts <files...>` command still shows file paths.

```sh
prompts audit skills/*/SKILL.md
prompts audit --inventory paths.txt --complete skills/*/SKILL.md
prompts audit - < instruction.txt
prompts turns < conversation.jsonl
prompts compare --tokens 38 original.md revision.md
```

- `audit` combines the catalog, clause analysis, skill references and conflict checks. Each catalog entry has its own scope. Clause diagnostics point to the extracted entry when its text is not verbatim, such as a JavaScript string with escaped newlines. The report counts recognized clauses and abstentions per input file. A file with zero entries has no coverage. Text files ending in `.txt`, extensionless files and stdin count as one prompt each.
- A step such as “Read `references/styles.md`” or “Run `scripts/render.py`” checks the literal path relative to the skill. Start a sentence or list item with read, open, load, see, refer to, run or execute and enclose each path under `references/`, `scripts/` or `assets/` in backticks. Template paths are skipped. With a complete inventory, `audit` also reports broken local Markdown links in `AGENTS.md` and `CLAUDE.md` as `guide.missing`. Standalone guides contribute no skill counts or bytes.
- In a step such as “Run `node scripts/check.js --config settings.json` and `python3 scripts/report.py`”, only the two scripts count. Start a sentence or list item with run or execute, then put each command in backticks. Use `node`, `python`, `python3`, `sh` or `bash` followed immediately by a literal path under `scripts/` or `./scripts/`, with or without a file extension. The check skips alternatives, quoted arguments, variables and shell operators. It never runs the commands.
- The inventory lists one path per line, in the same coordinate system as the file arguments. The command never opens the listed paths or follows links. Pass `--complete` only if the supplied sources and inventory together contain every possible local reference. Other missing targets remain unchecked. Only files passed as arguments contribute measured byte counts.
- `turns` reads chronological JSON Lines. Each row needs string fields `thread`, `role` and `text`. Pass human authorship metadata when available. Use the turn number to find the original row.
- `compare` reads two prompt bodies. Supply the actual token count of the second version for scoring. A change from permission to obligation reports `revision.strengthened`. The score stays null without tokens or with incomplete coverage.

Use `-` once to read a prompt from stdin in `audit` or `compare`. Warnings alone exit 0. An error in the report exits 1. Invalid arguments, unreadable sources and malformed JSONL exit 2. A clean run cannot establish that the analyzer understood every instruction.

The corresponding in-memory functions are `audit(sources, { inventory, complete })`, `auditConversation(jsonl)` and `auditRevision(before, after, { tokens, facts })`. Options are optional. The first takes an array of `{ path, text }` objects. The others take strings.

Both `audit` and `turns` include a `review` queue for unclassified directives in verbatim prose. `total` and `counts` cover all cues. `items` shows up to 20 locations, with restrictions first, then conditions, timing and joined commands. A sentence may contribute several cues. Use the file or turn number, line and column to review the original locally. The queue skips transformed code strings, questions and unresolved slots. A cue is a suggestion for review and grants no authority.

## Author prompts in Markdown

Use one `.agents/prompts.md` or split sections into `.agents/prompts/*.md`. Give each prompt a unique level-two heading within its file. Keep `#` out of file paths.

```md
## review
Read {{ data.title }}.
@#limit

## limit
Give {{ data.count: number }} examples.
```

A standalone `@#limit` includes the body of another section in this file. Use `@./prompts/checks.md#limit` for another file. Only supplied files in the same project can be included. Include all files in one call.

```ts
import { readFile } from "node:fs/promises"
import { compilePrompts, renderPrompt } from "@words-with-agents/prompts"
import { renderMarkdownTemplate } from "@vite-hub/markdown-template"

const path = ".agents/prompts.md"
const result = compilePrompts([{ path, text: await readFile(path, "utf8") }])
if (result.diagnostics.length) throw Error(result.diagnostics[0].code)
const review = result.prompts.find(p => p.id === path + "#review")!
const markdown = await renderPrompt(review, { title: "Changes", count: 3 },
  (template, { data }) => renderMarkdownTemplate(template, { data: { data } }))
```

The example uses `@vite-hub/markdown-template@0.0.4`. In ViteHub at `ea33181`, pass `renderMarkdownTemplate` directly.

Bindings default to strings. Declare `number` or `boolean` explicitly. After `data.`, use an ASCII letter followed by zero or more ASCII letters or digits. `constructor` and `prototype` are reserved. The renderer receives only declared, own scalar properties. Treat templates as trusted Markdown. Validating values cannot prevent prompt injection.

Compilation reads no files and evaluates no expressions. It skips fenced and indented code blocks and single-line inline code. Indented lines that continue a paragraph can contain bindings. A diagnostic invalidates the batch, including generated TypeScript. Save `result.types` to a declaration file to use `PromptInputs[".agents/prompts.md#review"]`. Each origin gives the starting line and column in a source file for a half-open UTF-16 range of the composed template before rendering. Expansion permits 32 nested sections and caps a batch at 65,536 visited parts and 4,194,304 UTF-16 code units.

## Compile a prompt

```ts
import { compilePrompt } from "@words-with-agents/prompts"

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
```

The review is required before publication only when both `approved` and `paid` hold.
The rule creates no obligation to publish. Conflict and order checks use all of
`rule.conditions`, from the outermost heading through any conditions on the action.
The two entries in `guards` point to the scopes on lines 12 and 13.
`rule.guardSource` points to the innermost guard on line 13.
Only recognized action forms, such as `before running tests`,
`after you review the report` or `antes de publicar`, become action references.

`result.scopes` contains headings, list items and paragraphs. A node's `parent`
identifies its enclosing scope. Follow each scope's `parent` to walk up the tree.
The separate policy option `scope` groups rules for comparison and defaults to
the entry ID. The default `rank` is zero. Branches come from extraction.

Each relation in `result.relations` starts at a node ID in `from`.

| Kind | What `to` identifies |
| --- | --- |
| `inherits` | A scope that supplies a guard. A node can inherit several. |
| `continues` | The preceding node across a line break within an unfinished sentence. |
| `candidate` | A possible object in the preceding paragraph. Doctor shows both locations for review. |
| `refers` | The preceding node that might explain a reference. The referent remains uncertain. |
| `follows` | The preceding node in the same passage. Text order alone imposes no action order. |

Source lines and columns start at one. Slice the original entry with the zero-based
UTF-16 offsets `start` and `end` (exclusive). Keep the tree private. Even masked
scope text, IDs and conditions can reveal source material. Share aggregate coverage
and anonymous Doctor diagnostics.

Coverage counts directives, approved facts, unresolved spans, excluded regions and
interpolation holes separately. An excluded heading can still supply a guard.
Use `options.facts` for exact, otherwise unsupported fact sentences.

A single instruction can span two lines when its first line already names an action
and the next line starts with a recognized restriction or object fragment.
`endColumn` then belongs to the second line. “Never publish” followed by “without
approval” keeps the exception. A possible second action, a split negation or a
necessary condition split across lines still needs review.

“Publish the draft only if approved” blocks publication when approval is absent.
Approval alone leaves publication unspecified. Add “If urgent, publish the draft”
and `analyzeProgram` finds a conflict when `urgent` is true and `approved` is false.
Both lines compile locally, so `readSkill` in its default mode makes zero calls.

The local reader accepts an independent imperative with a known verb and one
trailing `only if`, `solo si`, `sólo si`, `únicamente si` or `solamente si` condition.
“Publica el informe únicamente si está aprobado” and “Si no está aprobado, no
publiques el informe” both prohibit publication without approval. The compiler
treats the condition as a single proposition. [Semantic mode](#check-a-prerequisite)
also reads leading prerequisites, negations and certain compound conditions in English.

A completed instruction before a list keeps its own scope. In “No adivines.
Revisa:” the prohibition applies to guessing. A list introduced by “Nunca:” or
“Puedes hacer lo siguiente:” needs review because the introduction changes the
force of its items.

“Confirm the report before saving it” binds both actions to the report. English
object binding uses a limited vocabulary when the sentence itself does not
establish number. In
“Si menciona una carpeta, ábrela desde el editor”, the compiler reads
`abrir la carpeta desde el editor` under the condition `menciona una carpeta`.
This requires a recognized condition with one simple noun and an imperative
whose attached pronoun agrees with the article. Competing objects, mismatched
pronouns and trailing exceptions leave this construction unresolved.

Across one blank line, “Lee el informe” followed by “No lo publiques” gives a candidate
for review. The pronoun stays unresolved and cannot be proposed in isolation.
The compiler leaves other uncertain references and instructions under unreadable
guards unresolved. This can prevent a false conflict and can also hide
a real one when a valid directive drops out of analysis. Review unresolved spans
even when checks pass. The grammar recognizes a subset of English, Spanish and
Markdown, tracks context within one entry and handles one temporal reference per
directive. A target with `event: true` names an opaque event outside the action graph.
Cross-entry scope, general pronoun resolution and open-ended verb recognition are outside
its guarantees. Review cues for restrictions such as necessary conditions or
distributive phrases are heuristic; a clean report does not prove that the tree
captures every sentence faithfully.

### Check the compiler against fixed readings

Run `node --test test/corpus.test.ts` with Node 24. The 60 synthetic rows in
`test/fixtures/directives.ts` were labeled before testing the compiler. Each
language has 20 instructions and 10 passages that should produce no directive.
Each passage gets one vote, even when it contains several actions. An exact
match requires all actions in order, with the expected force, conditions,
polarity, exceptions and any temporal relation, target and event flag.

For a positive row without a directive, `review` means the compiler asked
a person to check the passage. A `miss` means it stayed silent. For a negative
row, those outcomes are a false alarm and a clean result respectively.
The test requires at least 15 exact rows per language and rejects every
wrong or invented directive.

The compiler matched 18 of 20 instructions in each language, requested
review for the remaining four and left all
20 negatives clear. The two harder readings per language model “only if”
as a prohibition outside the prerequisite and “for each chapter” as an
opaque guard. The latter is a placeholder for scope and cannot prove that
every chapter was covered. These handpicked examples test regressions.
They cannot estimate performance on a team's prompts.

## Check rules for each item

```ts
import { analyzeEach } from "@words-with-agents/prompts"

const results = analyzeEach({
  id: "guide", kind: "instructions", holes: 0,
  source: { path: "guide.md", line: 1, column: 1 },
  text: "Para cada tarea, guarda el informe salvo si está bloqueada.\nPara cada tarea, nunca guardes el informe.",
}, {
  domain: "tarea",
  items: [
    { id: "a", facts: { "está bloqueada": true } },
    { id: "b", facts: { "está bloqueada": false } },
  ],
})
```

Only item `b` has a conflict. Supply up to 64 distinct nonempty item IDs.
Facts match condition atoms exactly. Missing facts and code branches remain
symbolic. Each result has the item ID, active `nodes`, their `analysis` from
`analyzeProgram` and `unresolved` spans for review. Keep IDs and nodes private.

Use “For each”, “For every”, “Para cada” or “Por cada” with the exact single-word
domain followed by a comma and one instruction, or a colon and a Markdown list.
Other domains and general instructions are excluded. The optional third argument
accepts the same scope and rank as `compilePrompt`. Ordinary compilation leaves
quantified instructions unresolved. These checks cover only the supplied items
and the rules the compiler could read.

## Check whether the steps can run in order

```ts
import { analyzeProgram, compilePrompt, cycleProof } from "@words-with-agents/prompts"

const { nodes } = compilePrompt({
  id: "review", kind: "prompt", holes: 0,
  source: { path: "guide.md", line: 1, column: 1 },
  text: "Before publishing the report, review the report. Before reviewing the report, publish the report.",
})
const { cycles, diagnostics } = analyzeProgram(nodes)
if (cycles.length) {
  const proof = cycleProof(cycles[0])
}
```

Both steps cannot happen exactly once in the specified order. A reference to publishing does not require the agent to publish. The check compares exact action and object strings within one scope. It treats a mandatory `before` or `after` as a strict order when both steps occur. It leaves opaque events, `until`, permissions and prohibitions with timing for manual review (`logic.temporal`).

The analyzer looks for one cycle per scope under a single assignment of all conditions and code branches. Opposite arms at the same path, line and column are mutually exclusive. Higher priority overrides an opposite order or blocks a step through a prohibition on either endpoint or an exemption on the commanded action. These overrides apply only where their conditions hold. A search above eight atoms or 65,536 combinations of assignments and rule pairs reports `logic.limit`.

A `logic.cycle` diagnostic points to `cycles[diagnostic.cycle]`. Each step's `node` indexes the input. Its `from` and `to` are anonymous action numbers. `values` follows `atoms`, whose condition indexes count the node's conditions first, then its branches. Lean checks the selected guards and blockers and proves that no assignment of times satisfies the inequalities. TypeScript chooses the readings, ranks and blockers. The proof cannot establish whether those choices match the author's intent.

Untimed instructions and the commanded actions of strict orders use `analyzeConflicts`. A reference action adds no obligation. The result maps each group's clause index back to the input through `indices`. Pass a group to `conflictProof` to check its decisions with Lean.

## Run Doctor

```sh
node dist/cli.js doctor .agents/prompts.md .agents/prompts/checks.md
node dist/cli.js doctor AGENTS.md package.json
printf '%s\n' 'Publish.' 'Never publish.' | node dist/cli.js doctor -
```

Doctor prints JSON. Pass each source once. Use `-` once for plain text on stdin. The command returns 0 for warnings, 1 for error diagnostics and 2 for invalid arguments or unreadable files. A clean exit can still include unresolved instructions. Check `coverage` alongside `diagnostics`.

### Check the reading and the proof separately

```sh
printf '%s\n' 'Publish the report only if approved.' 'If urgent, publish the report.' | node dist/cli.js doctor --lean -
```

Doctor keeps three results separate.

- `coverage` counts the text that compiled, unresolved passages, exclusions and holes.
- `fidelity.pending` counts directives awaiting an independent reading. Doctor runs locally and sends nothing to a provider.
- `logic` counts conflict groups, scenarios, conflicting pairs, uncertain outcomes, order cycles and skipped checks. `--lean` uses the trusted executable at `LEAN` or `lean` on PATH. The API accepts `doctor(files, { lean: executable })`. A successful check of the emitted groups and cycles gives `verified`. A skipped analysis stays visible even when the remaining proofs pass. The separate sequence and interpretation diagnostics stay outside this proof.

`logic.pairs` counts unordered pairs in groups that share an action and scope. `logic.crossFilePairs` counts the subset from different files. With zero pairs, `logic.warning` explains that no pair was checked for conflicts. Lean can still verify a single rule's decisions.

The example has four scenarios and one conflict. Lean can verify that conflict while both readings still await review. `notRun` means verification was omitted, `empty` means there was nothing to prove, and `failed` or `unavailable` gives CLI exit code 2. Verification needs a zero exit and a permitted axiom report for each theorem within 60 seconds.

Use `reviewPrompt` with a [configured reader](#coordinate-several-readers) after authorizing the provider to read the entry and its context.

```ts
import { reviewPrompt } from "@words-with-agents/prompts"

const { coverage, fidelity, logic } = await reviewPrompt(entry, {
  ...reader, consent: true, arbitrate: true, lean: process.env.LEAN,
})
```

For each directive from `compileExceptions`, the challenge model gets the selected text and nearby context, without the compiler's answer. It returns a normalized action, modality and conditions in source order, including alternative groups, exceptions, timing and frequency where applicable. A match earns `agreed`. With `arbitrate`, a dispute gets a fresh reading from the distinct propose model within the same budget. Both statuses compare with the compiler. A dispute remains visible for human review even if the third reading agrees. Neither reading edits a rule. `fidelity.results` uses zero-based node indexes and distinguishes abstentions, failures and budget limits. Check unresolved text separately with `coordinateSkill`.

The reader keeps the source language. It receives JSON Schema in `task.responseSchema`. Pass the schema to your provider with the instructions and input. The reviewer validates the reply locally and accepts a single outer Markdown fence. `fidelity.differences` lists the node index, stage and changed fields without quoting either reading. Exact agreement can miss a shared error. A paraphrase can also trigger a dispute.

### Compare guides from the same project

```sh
git ls-files > paths.txt
node dist/cli.js doctor --project --semantics --lean --complete --inventory paths.txt AGENTS.md CONTRIBUTING.md package.json
```

Use `--project` or `doctor(files, { project: true })` when adjacent guides apply to the same audience. Doctor shares a scope across `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md` in each directory. Explicit scopes take precedence. Other files retain their own scopes.

Only add `--complete --inventory paths.txt` if the list includes all relevant scripts. Use one path per line relative to the same root as the inputs. Doctor checks literal script invocations in inline code and shell blocks, resolving simple `cd` commands from the guide directory within a shell block or a single line of inline instructions. `guide.missingScript` means the file is absent from that inventory. Generated files may be missing from Git.

Pass any of these guides alongside a `package.json` in the same directory to check the package manager. If a standalone line like `Package manager: pnpm 10.15.0` disagrees with the exact `packageManager` pin, `guide.packageManager` points to the guide and `related` points to the manifest. The check recognizes npm, pnpm, Yarn and Bun. A standalone requirement such as “Development requires pnpm v11” checks only the major version. It skips ranges and prereleases and never searches parent directories or runs a command.

For an independent comparison, select related lines from at least two files and authorize one challenge call.

```ts
import { reviewGuides } from "@words-with-agents/prompts"

const review = await reviewGuides([
  { path: "AGENTS.md", text: agents, lines: [37, 38] },
  { path: "CONTRIBUTING.md", text: contributing, lines: [66] },
], { ...reader, consent: true })
```

Omitting `lines` sends the entire file. The provider receives numbered passages without paths. Each candidate cites two different files by one-based input number and original line number. Check `review.status` for failures, abstentions and budget limits. The reviewer validates the citations. A person still needs to check whether the rules apply together and actually disagree. These candidates never enter a Lean proof.

The report counts directives, approved facts, exclusions, unresolved spans and holes across the compiled entries. A fragment included twice counts twice, plus its own definition. A broken authored batch contributes diagnostics only. Reports refer to files by argument number starting at 1. Composed instructions point to their original file. Decoded strings without a direct source match point to the expression. Some warnings include a suggested edit strategy. Doctor never applies edits.

For “Read the draft. Never publish it.” a `compiler.review` warning points
to “Never” in `source` and “Read” in `related`. The suggestion asks the author
to name the object. When Doctor flags a split instruction, it suggests joining
the continuation in `source` to the preceding line in `related`. Both locations follow includes
back to their original files. The report omits the words and paths.

```ts
import { doctor } from "@words-with-agents/prompts"

const totals = { directives: 0 }
const report = doctor([{ path: "review.txt", text: "Publish. Never publish." }], {
  rules: [(_entry, compiled) => {
    totals.directives += compiled.coverage.directive
    return compiled.nodes.flatMap((node, i) => node.kind === "unresolved" ? [i] : [])
  }],
})
```

Each entry has its own scope by default. To compare entries that actually run together, pass `configure: entry => ({ scope: "review", rank: 0 })`. It can also supply approved `facts`. Hooks are trusted local code. They receive private copies of input data and can keep their own metrics. Each synchronous rule returns zero-based node indices. The report uses a fixed warning and a one-based rule number, so callback text and paths stay out of JSON. A callback that throws or returns an invalid index stops the check.

### Check a prerequisite

“If approved, publish” requires publication when approval holds. “Publish only if approved”
forbids publication without approval. Approval alone grants no permission and creates
no obligation in the second instruction.

```sh
printf '%s\n' 'Publish only if approved and signed.' 'If approved, publish.' | node dist/cli.js doctor --semantics -
```

Doctor reports one `logic.conflict` with witness values `[true, false]`. Approval is present
and the signature is missing. Change `and` to `or` and approval satisfies the prerequisite.

Use `compileExceptions(entry)` to inspect the reading locally. In the first instruction
either missing condition activates the prohibition, so both negative terms have
`anyOf: 0`. Inherited conditions and a separate exception still apply to the whole rule.
When a condition has `start` and `end`, recover its original wording with
`entry.text.slice(rule.start + condition.start, rule.start + condition.end)`.
These UTF-16 offsets can reach into a following exception sentence.

“This rule does not apply when urgent or waived” suspends the preceding rule in
either case. Read the full `conditions` array on the exception. Its `condition`
field gives just the first term. If the attachment is clear but the expression is
ambiguous, Doctor leaves the target unresolved and reports `semantic.unboundException`.

This mode reads short English states with `if`, `when`, `unless`, `only if` or `only when`.
A condition may use `and` or `or` throughout. Mixed connectors, uncertain negation and
explicit permissions with prerequisites need review. The extra readings apply only to
complete instructions in entries without dynamic holes or branches.

### Triage unresolved prerequisites

```sh
printf '%s\n' 'Review the draft. Send it only when the editor signs the form.' | node dist/cli.js doctor --triage -
```

`--triage` enables semantic mode and adds a `triage` list. Here the second sentence
looks like an `instruction`. Its `related` position points to the first sentence.
The object of “it” still needs review. `hasReview` records whether Doctor emitted
`compiler.review` for that sentence. Sentences decoded from one expression can
share its location. They keep separate rows in reading order. The list omits paths and text.

Doctor looks for unresolved English “only if” and “only when” clauses and separate
exception sentences. A row can also be a `description`, an `exception` or
`uncertain`. A label never creates a rule or changes semantic coverage. Questions,
examples, entries with holes or branches and already modeled prerequisites stay out.

Use `doctor(files, { triage: true })` for the report. Locally,
`triagePrerequisites(entry, compileExceptions(entry))` returns zero-based node
indices in `index` and optional `related`. Check the node's `independent` flag
separately before considering a reading in isolation.

### Inspect a compound prerequisite

For a local triage row, call `decomposePrerequisite(entry, compiled.nodes[row.index].start)`.
For “Publish it only when (tests pass or checks pass) and the draft is ready unless waived.”
the parts separate “Publish”, “it” and “only when”. They preserve parentheses, both
connectives, “unless” and the exception condition “waived”. Negation stays in the
condition text. In “Only if signed, send it.” a separator marks the comma.

Each part has a `kind`, literal `text` and UTF-16 offsets `start` and `end`
(exclusive) into `entry.text`. Joining the parts, including spaces, restores the
sentence exactly. Keep these quotes local. The function returns `undefined` for
a nonmatching start, a separate exception, a fragment of a wrapped sentence,
or text that does not occur verbatim at `entry.source` (such as a decoded
expression). Scanned entries retain this
provenance; for a manually constructed or copied entry, pass the original
`{ path, text }` as a third argument to verify its source position.

Check `issues` before using the parts. Mixed “and” and “or” in one group, missing
operands, unbalanced parentheses and repeated markers need review. Conjunctions
whose adjacent phrases do not clearly read as separate conditions are marked
`ambiguous-boundary`. Markup or masked code can leave the entire sentence as one
`opaque` part. Even an empty
issue list only describes the split. Check the command, referent, scope and
meaning of each condition before making a rule.

### Trace inherited conditions

```sh
printf '%s\n' '## If approved' '- Escalate the ticket only when the editor accepts the final response.' | node dist/cli.js doctor --context -
```

`--context` enables triage and shows how to find the enclosing heading and list
marker. Each `context` item contains a kind, an anonymous position and a
`modeled` flag. The flag identifies list markers and conditions the compiler
could interpret. A heading like “Notes” stays unmodeled. An empty array means
there are no ancestors or list markers. A null value means Doctor could not
verify the complete chain. This includes decoded string expressions and later
`AGENTS.md` sections that may inherit a heading from a separate entry.

Use `doctor(files, { context: true })` for the same report. For local inspection,
`scopeContext(entry, compiled, node)` returns the outermost heading first,
then nested headings, list markers and introductions in source order. Each
citation includes the literal `text`, its `source` position in the original
file, and UTF-16 offsets `start` and `end` into `entry.text` (exclusive end).
Pass the original entry from `scan` or `compilePrompts` so the function can check
its source mapping. For an entry you construct yourself, `source` must point to
the start of literal `text` in the file. A `guarded` citation without a
`condition` needs interpretation. The function returns `undefined` for an
incomplete chain. The local citations can contain private text.

### Check a limit against a sequence

```sh
printf '%s\n' 'Load Ada at most once per pass.' 'Load Ada twice in pass A.' | node dist/cli.js doctor --semantics -
```

Doctor reports one `semantic.frequencyConflict` with both locations. Change the second line to “Load Ada once in pass A and once in pass B.” and the same pair is compatible. Counts apply within one named pass.

“Load Ada once in pass A.” followed by “Load Ada again in pass A.” requires two loads. Repeating the first sentence verbatim adds no obligation. Doctor links `again` to an earlier explicit action in the same entry when the actor, verb, interval unit and interval name match. A shared scope can supply the limit from another entry. The repeated action carries the lower rank of its two premises.

A `semantic.sequenceConflict` occurs in every modeled case. A `semantic.conditionalSequence` occurs in some cases. Both point to the limit in `source`, the earlier action in `first` when needed and the excess in `related`. The CLI gives a witness without naming private conditions. To interpret it locally, compile the same entries in the same order with the same configuration and bindings.

```ts
import { doctor, scan, compileSequences, analyzeSequences } from "@words-with-agents/prompts"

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
  // ["waived"] [false] "conflict" "clear"
}
```

`group` and `scenario` are zero-based. Each `values[i]` gives the truth of `atoms[i]`. Keep the group data local because it contains source text. Here, the limit applies when `waived` is false. When true, the exception removes the limit without granting permission. A standalone exception narrows the immediately preceding instruction in the same paragraph. Doctor reports the link as `semantic.exception` and flags ambiguous attachments as `semantic.unboundException`.

Doctor checks up to eight distinct conditions per group. A `semantic.sequenceLimit` warning means the check exceeded a condition or work limit. The result remains unknown.

What if Ada reviews the draft and returns after an edit?

```ts
import { doctor } from "@words-with-agents/prompts"

const text = `Do not load the same reviewer twice per pass.

| Request | Starts at | Usual order |
| --- | --- | --- |
| New draft | 1 | Ada on the draft, edit, then Ada again |`

const report = doctor([{ path: "review.txt", text }], {
  semantics: {
    bindings: [{ scope: "review.txt", actor: "Ada", action: "load", object: "reviewer" }],
  },
})
```

With `semantics: {}`, Doctor asks whether Ada is the reviewer (`semantic.missingBinding`). The binding above confirms that identity. Doctor now reports one `semantic.interpretationSensitive` warning and zero explicit conflicts. A usual order creates no duty by itself. Even under “Required order”, a second review exceeds the limit only if it requires a fresh load in the same pass. Reusing the reviewer or starting a new pass avoids that conflict. A phase prerequisite works similarly. “Advance to the next phase only when approved.” conflicts with a required advance only while approval is missing.

The optional `semantics` summary counts recognized passages, table rows, compared pairs, explicit conflicts and conditional warnings. When present, `sequences` counts the groups checked together. `unpaired` counts missing identity links. `unmodeled` counts entries with unresolved text and no compiler directive, recognized passage, sequence event or row. These are review signals. Check the original `coverage` separately. Entries with dynamic holes or branches skip the semantic pass. The CLI keeps entry scopes separate. Use the API for reviewed bindings, shared scopes and ranks.

To inspect the evidence locally, pass `compilePassages(entry)` and `readInstructionTables(entry)` to `analyzeInterpretations`. Its results can contain private text. `interpretationStatus(pair, { sequence: "binding", load: "fresh", pass: "same" })` tests one reading of the repeat. Omit assumptions to keep competing readings open. For actual events, `frequencyViolation(limit, trace)` returns the first violating index or `undefined`. Doctor runs offline. To check a finite policy separately, generate Lean source with `leanCheck(pair.readings[0].policy)` and run Lean on it. That checks the policy under its assumptions. The author still has to confirm the reading.

## Ask for a reading of one unresolved passage

The compiler and Doctor run locally without a provider. To ask for help, show the person the exact unresolved text and get consent to send that text. The adapter receives a single string. It configures its own model, instructions and timeout. Use a provider you trust with the selected words.

```ts
import { proposeDirective, approveDirective, analyzeProgram, conflictProof } from "@words-with-agents/prompts"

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
```

The example uses a fake provider. Return a JSON string with exactly those fields. Use `must`, `mustNot`, `may` or `needNot`. The action and each condition atom point to nonoverlapping words in the selected text with zero-based UTF-16 offsets, end exclusive. Conditions form a conjunction. A negative condition applies when its atom is false. Use `exception` to record an explicit exception. Up to eight conditions and 4096 UTF-16 units each for the selection and response are allowed.

Use a standalone sentence. Before calling the provider, `proposeDirective` checks the compiler's `independent` flag. Inherited guards, suspected references and split instructions block the request. Questions, template holes and temporal markers are also ineligible. Known verbs use the same canonical spelling as the compiler.

Both offsets and literal quotes go through the same checks. Every gap between
quotes must explain a connector, punctuation, polarity or the force of the action.
For “Para cambios urgentes, avisa al responsable.” use “cambios urgentes” as a
positive condition. The reader accepts a limited vocabulary of case and target
phrases after “For” or “Para” followed by a comma. It rejects ambiguous scopes
and accepts “while” or “mientras” as conditions only for recognized states such
as “offline” or “haya cobertura”, not for instructions about how to act. A
validated leading conditional clause can be followed by “then” or “entonces”.
For “Para cada tarea” keep the entire phrase as one opaque condition. This
reading cannot verify coverage per task.

Both calls accept the same optional compiler options as their last parameter. Approval is single-use and requires the original in-memory proposal, an unchanged entry and the same options. The application collects consent and human approval. A valid range proves where words came from. A reviewer still needs to check whether the proposed action, modality and conditions convey the whole instruction. Lean checks the resulting policy.

## Classify a skill before proposing rules

Use `readSkill` when you want to find instructions that Doctor missed. Doctor still works offline.
Choose one catalog entry and get consent to send its **entire text** to your provider.
For a skill, choose the body or description separately. The plan includes code and examples.
Source paths, IDs, branches, scope and rank stay local unless the author wrote them in the text.

```ts
import { approveDirective, readSkill } from "@words-with-agents/prompts"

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
    // Include the approved rule in local policy analysis.
  }
}
```

Supply your own `askForRawJSON` and review UI. Keep tools disabled and set a timeout.
Pass any compiler options as the last argument to both `readSkill` and `approveDirective`.
The adapter returns a raw JSON string of up to 4096 UTF-16 units. The library rejects
duplicate keys, unknown fields, incomplete quotes and inconsistent modalities.

1. The plan chooses checks such as ordering, scope or exceptions from a fixed list.
2. Each selected span gets labels and a verbatim quote. For example, "Solo si hay permiso, abre la carpeta." is a prohibition with a condition. A dependent instruction keeps its labels for review.
3. Only independent unresolved candidates can reach the proposal step. The example prohibits opening the folder without permission. It creates no obligation to open it. A reviewer checks the meaning against the full entry before approving.

By default, only unresolved spans are selected. `mode: "all"` also labels facts and
existing directives. Excluded spans stay out of sentence tasks. For classification and
proposals, `readSkill` sends the target text and up to 2048 UTF-16 units of context
from the compiler's scopes, including up to 512 for ancestor headings and list items.
It applies the same independence check as `proposeDirective`. The reader skips proposals
for later sentences on the same line, wrapped restrictions and list items with a lead-in
or other recognized inherited context, such as an indented continuation. Explicit
permissions with an `only if` prerequisite stay classified without a proposal because a
single rule cannot preserve both the permission
and its restriction. These checks can skip valid commands and miss dependencies across
paragraphs. A label alone never changes a policy.

Calls run in order, classification first. The default budget of 64 includes the plan and
failed attempts. A long skill can spend it all on classification. Zero or an empty selection
makes no calls. Only `report` contains anonymous counts. Keep `nodes` and `checks` private.
Node indices match `compilePrompt(entry, options).nodes`.

| Status | Meaning |
| --- | --- |
| `excluded`, `resolved` | Skipped by the compiler or the selected mode |
| `classified` | Labels recorded without a proposal request |
| `ineligible` | Local checks blocked the proposal |
| `proposed` | A validated candidate awaits individual approval |
| `abstained` | The provider returned uncertainty or a null proposal |
| `failed` | A call or validation failed. Earlier labels survive |
| `budget` | A classification or proposal could not run within the budget |
| `blocked` | Planning failed and no later calls ran |

Run `node --test test/readings.test.ts test/protocol.test.ts` on Node 24 to replay
the workflow and invalid responses without network access. The tests check what
the library accepts. Measure your provider separately on unseen text.

## Coordinate several readers

Use `coordinateSkill` when you want a planner to request evidence, a small model to classify passages and a separate reader to check each proposed rule. The caller supplies the adapters. Each adapter must start a fresh conversation, treat the text as data and enforce the output limit. The example uses model aliases from the host application.

```ts
import { coordinateSkill } from "@words-with-agents/prompts"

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
```

Consent covers the selected entry. The plan receives eligible unresolved fragments with local indices and reasons. It chooses checks and may request `inspectScope` or `findReferences` for each supplied fragment. Only those two local tools are available. Classification includes nearby text, which can include resolved instructions. The compiler retains authority, locations and branch data.

The classifier reads up to four fragments per batch by default, with smaller batches when the required quotes are estimated to exceed the classification reply limit. Each label set must cite its own fragment in full. A fragment that exceeds the evidence limit or cannot fit by a declared raw output counter is marked `failed` without blocking the others. If the full plan is over budget and output counts are only estimates, the coordinator retries with the fragments estimated to fit; omitted fragments stay at `budget`. An uncertain or dependent fragment gets one more reading with both tools. A reference can supply context but cannot override the compiler's independence check. Ready proposals get reviewed before the next batch.

The `challenge` model receives the same source task as `propose`, without the first answer. Keep their histories separate even when using one provider. Both readings must pass local validation and agree on the exact quoted spans in the same order. A different valid reading or a reviewer returning `null` leaves the node `disputed`. An invalid response leaves it `failed`. Only `proposed` nodes expose a candidate for individual approval with `approveDirective`. Agreement alone grants no authority.

Return the raw JSON reply or `{ text, usage: { input, output } }` from the adapter. Count the serialized task conservatively with `countTokens`, including provider overhead. Reported usage takes precedence over output estimates. If you return raw strings, set `outputAccounting: "raw"` to check output fit before planning. Supply `countOutputTokens` if `countTokens` adds request framing; otherwise raw replies use `countTokens`. Without an explicit accounting mode, supplying `countOutputTokens` also enables that preflight check. Set `outputAccounting: "reported"` to keep any counter advisory for preflight when replies report usage. Use a single output limit or a map of limits keyed by stage. Classification and escalation hold back two calls and `reserveTokens` (default zero). Proposal holds one call for review. The token reserve applies to the whole remaining budget, so a large proposal or a later review can still hit `budget`.

`usage` counts calls and tokens charged to the budget. Transport failures keep their full reservation. A reported overrun stops further calls. `trace` records indices, reasons, stage, model, status and accounting without source text. Costs depend on the adapter's counter, reported usage and enforcement of limits.

To reuse validated replies, supply `cache: { project, permissions, schema, store: new Map() }` and retain the same store between runs. Keep it private. It contains raw answers. Change the namespace when access, provider configuration or schema changes. The key also covers the task, model, output limit and local context dependencies. Cache hits spend no calls and undergo validation again. Each proposal still needs a fresh approval against the unchanged input.

### Classify the headings and introductions above a prerequisite

A heading such as “Billing” names a topic. “For archived tickets” restricts
which tickets the instruction applies to. To inspect that distinction before
sharing a sentence, choose its UTF-16 start from [local triage](#triage-unresolved-prerequisites)
and check the quotes with `scopeContext`.

```ts
import { coordinateScope } from "@words-with-agents/prompts"

const result = await coordinateScope(entry, { ...runtime, start, consent: true, context: true })
if (result.reading) {
  for (const { role, text, start, end } of result.reading.citations)
    console.log(role, text === entry.text.slice(start, end))
}
```

Before the first call, the coordinator checks the original line of every
heading and introduction. Brackets, angle brackets, backticks, common URL
prefixes and bare email links make the entire selection `ineligible`, even in a
trailing HTML comment.
The coordinator also rejects earlier HTML tags, including closing tags, rather
than assuming a cited line is visible outside an HTML block. For cataloged
prompts this check includes the source before the prompt body, where an
unclosed HTML comment can also hide the selection.

Each `classify` task sends one enclosing heading or list introduction. The
sentence, list markers, file locations and authority stay local. The reader
returns `{"role":"topic","evidence":"Billing"}` with the full quote, including
any punctuation. A role of `restriction` identifies a possible limit. A role of
`uncertain` stops the run at once with status `abstained`. A changed quote or
unexpected field fails the whole reading. Only a complete classification
returns a reading. A classification grants no authority
to change a rule.

### Review one prerequisite

Select the UTF-16 start of an unresolved sentence from [local triage](#triage-unresolved-prerequisites).
The caller supplies the same runtime options as above. By default, each reader
sees only the chosen sentence in a top-level paragraph.

```ts
import { coordinatePrerequisite, approveDirective } from "@words-with-agents/prompts"

const result = await coordinatePrerequisite(entry, {
  ...runtime,
  consent: true,
  start: entry.text.indexOf("Escalate the ticket only when the editor accepts the final response."),
})
if (result.proposal && await reviewer.accepts(result.proposal)) {
  const rule = approveDirective(result.proposal, entry, { approved: true })
  // Replace the unresolved node at rule.start before running analyzeProgram.
}
```

By default, two readers independently quote the action and condition of an
`instruction`. Both readings must pass local validation and agree. In this example,
the rule forbids escalation without acceptance. Acceptance creates no duty to escalate.
Each approval requires the unchanged entry, compile options and original proposal.

Use `mode: "classify"` to ask one reader about an `uncertain` sentence such as
“Reconcile the invoice only when finance approves the adjustment.” The reader
must quote the entire sentence. This mode returns labels or abstains and never
proposes a rule.

The proposal path starts at the beginning of a paragraph or list item and accepts
a simple verb and object followed by one supported `only when` or `only if`
condition. Classification can also follow a complete, unconditional directive
on the same line.

Set `context: true` alongside `consent: true` to use the enclosing headings and
list introductions. Check their citations with `scopeContext` before sharing.

- Classification sends the selected sentence and eligible heading and introduction
  text as separate fields. List markers, adjacent sentences and file locations
  stay local. The reader must still quote the exact sentence, including punctuation.
- Proposals send only the selected sentence to each reader. The coordinator adds
  inherited conditions locally after the readers agree. By default, each heading and introduction
  must express one supported `if`, `when` or `unless` condition.

For example, place the escalation sentence above under `## If approved` as a
bullet. The approved rule forbids escalation when approval is present and the
editor has yet to accept the final response. Without approval the rule stays
silent. A heading such as `## Billing` can inform classification but cannot
authorize a proposal.

An uncited preamble before the first heading leaves a heading-scoped sentence
`ineligible` with zero calls. Incomplete citations, detected references and nearby
exception cues can also keep a sentence local. Check the original context before
approval.

### Use a reviewed heading or list introduction

Pass the original reading from `coordinateScope` to `coordinatePrerequisite`
with the same selection, entry and compile options. Both requests require
consent and have separate budgets.

```ts
const selection = { start, consent: true, context: true } as const
const { reading } = await coordinateScope(entry, { ...headingRuntime, ...selection })
if (reading) {
  const result = await coordinatePrerequisite(entry, {
    ...sentenceRuntime, ...selection, scopeReading: reading,
  })
  // Inspect result.proposal and its inherited conditions before approval.
}
```

With a verified `restriction`, “For archived tickets” above “Escalate the
ticket only when the editor accepts the final response” adds the positive
condition `archived tickets`. The same introduction ending in a colon works
above a list. A small English vocabulary and a matching action object are
required. Neither sentence reader receives the heading. The coordinator
retains any supported nested conditions and exceptions. It withholds a
proposal when prose follows the sentence within the same section, since a
separate sentence can qualify the rule.

With `mode: "classify"`, a reviewed `topic` such as “Billing” can also
support a sentence after a plain sibling or a simple clause ending in a
semicolon. The reader receives the sentence and its headings. A topic never
authorizes a proposal. A copied or stale reading, a mismatched object or a
potential exception can stop the request before any sentence leaves the device.

### Review a pronoun in a conditional instruction

For “Review the draft. Publish it only when the editor has approved the final copy.”, select the two sentences by their UTF-16 offsets. Supply the same runtime options as above. Only the two sentences go to the readers as evidence. Each reader independently cites the object and pronoun or returns `null`.

```ts
import { coordinateReference, approveReference } from "@words-with-agents/prompts"

const result = await coordinateReference(entry, {
  ...runtime,
  consent: true,
  antecedentStart: entry.text.indexOf("Review the draft."),
  start: entry.text.indexOf("Publish it"),
})
if (result.proposal && await reviewer.accepts(result.proposal)) {
  const rule = approveReference(result.proposal, entry, { approved: true })
  // Replace the unresolved node at rule.start before running analyzeProgram.
}
```

The pair must open one paragraph. The first instruction must require an unconditional action with a recognized direct object. The next must use “it” or “them” with a supported English guard. The compiler derives the action and conditions locally. An unbound adjacent exception blocks the proposal. Each approval requires the original entry and compile options and works once. Keep both cited sentences and the proposal private.

Set `compound: true` on the same request to try grouped prerequisites when
the simple reading fails. Consider “Review the draft. Publish it only when
(tests pass or checks pass) and the draft is ready unless waived.” Both
readers check what “it” refers to. The local parser prohibits publication
when neither check passes or the draft is unready, unless the rule is waived.
A waiver removes this prohibition. It grants no permission on its own.

Use parentheses when combining “and” with “or”. The parser can repeat a
condition in different `anyOf` groups. Each copy cites the same original
phrase. It accepts a limited vocabulary of states such as “ready”, “paid”
and “approved”, plus supported checks. It allows up to eight condition
occurrences and 40 expression parts, including parentheses.
The grouped pair must end the entry in a top-level paragraph. Earlier
paragraphs must contain independent, simple instructions. With this option
the coordinator skips extracted AGENTS.md sections because a following
section could contain an exception.

## Verify a witness in a browser

Pass a cycle or conflict group from `analyzeProgram` and a factory for a fresh, trusted Lean worker. Use the browser entry point so the bundle only imports the proof generators and their logic. Keep the original prompts and compiler tree on the server.

```ts
import { checkLeanWasm } from "@words-with-agents/prompts/wasm"

const verdict = await checkLeanWasm(witness, () => new Worker("/lean-worker.js"))
```

The caller supplies the worker and its Lean runtime. The adapter sends one `{ id: 1, source }` request containing generated Lean with anonymous indices, flags and axiom checks. The worker compiles the source and replies with `{ id: 1, ok, exitCode, messages }`. Each message has `severity`, `message` and a one-based `line` for errors. Report runtime failures with `{ id: 1, fatal: true }`.

A verified result requires exit code zero and one Lean axiom report per theorem, allowing only propositional extensionality (`propext`). A type mismatch or false proposition reported by `decide` in a generated theorem yields `"rejected"`, even if Lean reports `sorryAx` while recovering from that theorem's error. Unknown diagnostics, incomplete success replies, protocol errors, worker failures and timeouts reject the promise. The adapter terminates the worker after each proof. The optional third argument sets the timeout in milliseconds, defaulting to 60,000.

The browser test used Chromium 159, cross-origin isolation (COOP `same-origin`, COEP `require-corp`) and a separately hosted Lean 4.33.0 Wasm fork with Init. Both a cycle and a conflict passed. Changing the final edge or the expected decision failed. CI uses native Lean 4.35.0. Other runtimes may format diagnostics differently. The package ships no worker, Wasm binary or remote service.

## Review the seven ways and test a shorter edit

Use the seven readings from *Seven ways to say a prompt* as human annotations. A sentence may carry several. `reviewWays(compiled, readings)` counts the readings and checks what supports them. Each `node` is a zero-based index into that entry's `compilePrompt(entry).nodes`.

| Reading | What to check |
| --- | --- |
| `essence` | Name what must survive the edit. |
| `accident` | Mark a detail that can change. |
| `potency` | Keep a possibility distinct from an observed result. |
| `act` | Supply at least one observation in `evidence`. |
| `habit` | Give distinct job IDs in `evidence` for at least two jobs. |
| `law` | Name the `authority` and `scope`. |
| `prudentialException` | Link `law` to another node annotated with a complete law. Give the `case`, `reason` and explicit `approved: true`. |

The check can verify that the evidence fields are present. A person decides whether the evidence is credible. Adding a reading never gives a directive higher authority.

```ts
import { doctor, qualityRule } from "@words-with-agents/prompts"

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

This flags the missing approval at the second sentence. For multiple entries, use the hook's `(entry, compiled)` arguments to return readings for each entry. Refresh the annotations when the source changes.

```ts
import { checkPromptEdit, suggestShorterPrompt } from "@words-with-agents/prompts"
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
```

The example keeps one approved fact and two instructions in 15 tokens, down from 18 with `o200k_base`. The omission earns no density. Bring a tokenizer for your target model. The generator only tries removing opening “please” and “por favor”. It returns private text for local review and never edits a file. Use `checkPromptEdit` to test any candidate in the same scope, rank and code branch.

Each slot in source order tests one recognized unit, including the line breaks, list markers and spacing before it, as well as its force, action, conditions, timing and explicit frequency or the exact approved fact. Unknown or excluded content, holes, repeated units, program warnings and incomplete supplied readings block scoring. A matching sequence earns separate facts and instructions per 100 tokens. Recommendation also requires a token saving. Even a perfect match only covers the distinctions that the compiler preserved.

## Check a proposed merge

Two adjacent English instructions can share a verb when a reviewed permission overrides a default prohibition. Declare the scope, both authorities and their ranks. This example uses `gpt-tokenizer@3.4.0`.

```js
import { checkPromptMerge, leanComparison } from "@words-with-agents/prompts"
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

The proposed line is “Do not publish the report by default, but you may if the editor approves.” It saves two of 24 tokens. The 12-token alternative loses `may` and adds `mustNot` in `inside.true`, where the scope applies and `when` holds. Its density is null. Lean checks the four combinations of scope and condition after you run the generated proof.

The two source lines can appear in either order. The permission can also end with the condition, as in “You may publish the report if the editor approves.” Precedence comes from the declared rank. The reader accepts “Do not publish the report, but you may if the editor approves.” It also reads an explicit fallback such as “If the editor approves, you may publish the report. Otherwise, do not.” The second clause can start with `otherwise` or `if not` after a comma, a semicolon or a full stop. Without a matching higher-ranked exception, the fallback ban applies only when the condition is false. A repeated action must match exactly. Both rules cite the complete replacement line. Equivalent rewrites that save no tokens get no recommendation.

“Do not publish the report unless the editor approves.” lifts the ban after approval but grants no explicit permission. Under this model the result changes from `clear` with `may` to a `gap`. The checker reports that difference and withholds the recommendation.

Pass only the replacement line as the third argument. The checker returns null outside its controlled grammar. Use one pair of instructions with literal lowercase action and condition text, plus any reviewed facts. Other instructions, unknown text or interpolations block the suggestion. In a Doctor rule, run `checkPromptMerge(entry, options)` locally and return the corresponding directive node indexes only when `recommend` is true.

For a model-assisted edit, call `await proposePromptMerge(entry, options, { start, text, consent: true, provide })`. Select the exact two lines by UTF-16 offset and text, including their line break. The callback receives only those lines and returns a single replacement line. Each direction allows up to 4096 UTF-16 code units. A provider can also write “Do not publish the report, but you may publish the report if the editor approves.” The checker reparses both clauses and requires a literal match when the verb phrase repeats.

After human review, `approvePromptMerge(proposal, entry, options, { approved: true })` returns the checked recommendation once. Keep the same input, options, token counter and proposal. A rejected edit cannot be approved. The caller handles consent, provider access and any file edits. Keep the report private because it contains the source and replacement.

### Replay model proposals offline

Run `node --test test/merge-replay.test.ts` on Node 24. The test passes the
[recorded answers](../test/fixtures/merge-responses.ts) through `proposePromptMerge`
without making network requests or approving edits. It counts unreadable lines
separately from changes to the decisions.

On 13 December 2026, each of two models received the same four synthetic pairs
with each of two instructions. Each request used low reasoning effort, a 512-token
output limit and no tools. All 16 returned a line and the requested model ID.
Rows record that ID, instruction, pair, input and output token usage, and reply.

| Instruction | Replies | Input tokens | Output tokens | Recommended | Tokens saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| Free wording | 8 | 408 | 114 | 0 | 0 |
| Explicit permission and fallback | 8 | 624 | 168 | 8 | 8 |

Every free rewrite used `unless` and lost the explicit permission. The prescribed
form kept it, saving one token per pair with `o200k_base`. Generating those eight
lines cost 792 reported tokens. Try the local template first. These examples test
one rule shape and cannot rank the models.

## Load prompts and tool descriptions on the server with Vite

Register the plugin in the Vite config. List each source relative to the project root, including every Markdown file referenced by another section.

```ts
import { defineConfig } from "vite"
import { promptPlugin } from "@words-with-agents/prompts"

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

Omit files you do not use. JSON files directly under `.agents` must hold MCP captures. The plugin accepts regular files without symbolic links. Use letters from the English alphabet, digits, underscores, dots or hyphens in prompt and capture filenames.

Import the fixed module from server code. With the review template above and a server that documents `read`, the server can use both kinds of copy.

```js
import { prompts, mcp, report } from "virtual:agent-prompts"
import { renderPrompt } from "@words-with-agents/prompts"
import { renderMarkdownTemplate } from "@vite-hub/markdown-template"

const review = prompts.find(p => p.id === ".agents/prompts.md#review")
const tool = mcp.read
const diagnostics = report.diagnostics
const markdown = await renderPrompt(review, { title: "Changes", count: 3 },
  (template, { data }) => renderMarkdownTemplate(template, { data: { data } }))
```

The example targets `@vite-hub/markdown-template@0.0.4`, which resolves paths from the supplied data object. Its adapter puts variables under the `data` key so `{{ data.title }}` works. On [ViteHub main at ea33181](https://github.com/vite-hub/vitehub/tree/ea33181f93b2381252108c3a63590a5e18d4ea90/packages/markdown-template), pass `renderMarkdownTemplate` directly.

Loading the module runs Doctor. Pass its options through `promptPlugin({ files, doctor })`. Errors stop the load. Warnings remain available in `report`. Each tool has a `description` and an `inputs` record from the Markdown. Include a capture to check tool and field names against a real schema. The capture itself stays out of the bundle. Vite watches all listed files and recompiles the module after a change.

The plugin requires a Vite server environment. It rejects client imports of the module and listed files, and returns 404 for direct requests for those files through the Vite dev middleware. Unlisted files, other applications and other static servers retain their own access rules. Keep prompt files out of public directories, keep the SSR bundle private and avoid serializing its exports to a browser.
