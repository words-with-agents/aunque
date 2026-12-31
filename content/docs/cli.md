---
title: Commands and exit codes
description: Reference every Aunque CLI command, Doctor flag, stdin rule, exit code, and stream privacy contract.
navigation:
  title: Commands and exit codes
  order: 12
  group: Reference
---

Run `aunque` on Node.js 24+ via `npx` when installed (such as `npx aunque doctor AGENTS.md`). Every command reads only the files you name and opens no linked Markdown targets. Without files, `npx aunque` looks for the nearest `AGENTS.md` or `CLAUDE.md`, from this folder up to the repository root, prints the `doctor` command for it and exits `2`.

```sh
npx aunque --help
```

```text [Output]
aunque <files...>
aunque review --reader <claude|codex> --consent [--max-calls <count>] [--show-readings] [--lean] [--project] [--same-actions <file.json>] [--suggest-actions] <files...>
aunque review --reader local --base-url <url> --model <name> [--allow-remote] --consent [--max-calls <count>] [--show-readings] [--lean] [--project] [--same-actions <file.json>] [--suggest-actions] <files...>
aunque doctor [--semantics] [--triage] [--context] [--lean] [--project] [--same-actions <file.json>] [--complete --inventory <paths.txt>] <files...>
aunque audit [--complete] [--inventory <paths.txt>] <files...>
aunque turns < conversation.jsonl
aunque compare [--tokens <count>] <before> <after>
aunque compact --reader <claude|codex> --consent <file>
aunque compact --reader local --base-url <url> --model <name> [--allow-remote] --consent <file>
Use - once for stdin in review, doctor, audit, compare or compact. Only pass --complete with a complete inventory.
```

## Setup from a checkout

In a checkout without a consumer install, follow [checkout setup](https://github.com/words-with-agents/aunque/blob/main/README.md#checkout-setup) and run `node dist/cli.js` instead of `npx aunque`.

## Flags and stdin

The **base scan** (`aunque <files...>`) runs `scan` over explicit files. It checks source and workflow syntax, skill YAML headers, MCP captures, glossary terms, and package manager pins in adjacent `AGENTS.md`, `CLAUDE.md`, or `CONTRIBUTING.md` against `package.json`. Base scan has no option parser and treats `-` and unknown flags as filenames.

Subcommands `review`, `doctor`, `audit`, `compare`, and `compact` accept `-` at most once for plain text on stdin. In **semantic mode** (`--semantics`), Doctor enables passage, table, exception, sequence, and compound prerequisite checks. With **triage** (`--triage`), Doctor enables semantic mode and lists unresolved items.

| Command | Inputs and flags | Guide |
| --- | --- | --- |
| `aunque <files...>` | Files only. No flags or stdin. | [MCP docs](/docs/tools) |
| `aunque doctor [flags] <files...>` | One or more files (`-` once). Flags below. | [Analysis](/docs/analysis) |
| `aunque review --reader <claude\|codex> --consent [flags] <files...>` | One or more files (`-` once). `--max-calls` (default `2`), `--show-readings`, `--lean`, `--project`. | [Review](#review-readings-with-your-subscription) |
| `aunque review --reader local --base-url <url> --model <name> --consent [flags] <files...>` | The same flags, plus `--allow-remote` for a server outside this machine. | [Local reader](#review-readings-with-a-local-model) |
| `aunque audit [flags] <files...>` | `--inventory <paths.txt>`, `--complete`, `-` once. Explicit inputs suffice for `--complete`. | [Audit](/docs/audit) |
| `aunque turns < conversation.jsonl` | Stdin JSONL only. No flags or arguments. | [Audit](/docs/audit) |
| `aunque compare [--tokens <count>] <before> <after>` | Calls `auditRevision`. Two inputs (`-` once). Positive safe integer `--tokens` for `<after>`. | [Edits](/docs/edits), [Permissions](/docs/permissions) |
| `aunque compact --reader <claude\|codex\|local> --consent <file>` | One file or `-`. The reader flags of `review`. | [Compact](#suggest-a-shorter-file) |

| Doctor flag | Effect | See |
| --- | --- | --- |
| `--semantics` | Enables semantic checks | [Sequences](/docs/sequences), [Prerequisites](/docs/rules#conditions-and-prerequisites) |
| `--triage` | Enables semantic mode and review list | [Triage](#find-prerequisites-that-need-review) |
| `--context` | Enables triage and inherited context | [Inherited context](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#trace-inherited-conditions) |
| `--lean` | Runs proofs with `LEAN` or `lean` | [Coverage](/docs/coverage) |
| `--project` | Shares scope across sibling `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` (isolated otherwise) | [Project guides](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#compare-guides-from-the-same-project) |
| `--same-actions <file.json>` | JSON list of action-text lists reviewed as one action (`review` too) | [Analysis](/docs/analysis#compare-two-wordings-of-one-action) |
| `--suggest-actions` | `review` only. Suggests such lists, using two more calls. | [Analysis](/docs/analysis#compare-two-wordings-of-one-action) |
| `--inventory <paths.txt>` | Project paths for `--complete` | [Audit](/docs/audit) |
| `--complete` | Checks guide scripts against inputs and inventory. Rejected without `--inventory`. | [Guides](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#compare-guides-from-the-same-project) |

```sh
# Run on your matching project files:
npx aunque .agents/mcp.md tools.json .agents/glossary.md
npx aunque doctor .agents/prompts.md .agents/prompts/checks.md
npx aunque doctor AGENTS.md package.json
npx aunque audit --complete AGENTS.md
```

Example `compare --tokens 24` (exit `1`):

```md [original.md]
If the editor approves, you may publish the report.
```

```md [revision.md]
If the editor approves, you must publish the report.
```

```sh
npx aunque compare --tokens 24 original.md revision.md
```

```json [Output]
{"before":{"facts":0,"instructions":1,"abstentions":0},"after":{"facts":0,"instructions":1,"abstentions":0},"score":{"tokens":24,"facts":0,"instructions":0,"fidelity":0,"failed":1,"lost":1,"per100":null},"diagnostics":[{"code":"revision.strengthened","severity":"error","message":"A permission became a requirement.","source":{"file":2,"line":1,"column":1},"related":{"file":1,"line":1,"column":1}}]}
```

## Find prerequisites that need review

Locate unresolved prerequisites and exceptions with `doctor --triage`.

```sh
printf '%s\n' 'Review the draft. Send it only when the editor signs the form.' | npx aunque doctor --triage -
```

```json [Output]
{"semantics":{"passages":0,"rows":0,"pairs":0,"conflicts":0,"conditional":0,"unpaired":0,"unmodeled":0},"triage":[{"kind":"instruction","source":{"file":1,"line":1,"column":19},"related":{"file":1,"line":1,"column":1},"hasReview":true}],"files":1,"entries":1,"fidelity":{"pending":1},"logic":{"groups":1,"pairs":0,"crossFilePairs":0,"warning":"No pair of rules was checked for conflicts.","scenarios":1,"conflicts":0,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":1,"fact":0,"excluded":0,"unresolved":1,"holes":0},"diagnostics":[{"code":"compiler.review","severity":"warning","message":"Review the unclassified instruction.","source":{"file":1,"line":1,"column":19},"related":{"file":1,"line":1,"column":1},"suggestion":"Name the object the pronoun refers to."}]}
```

Here `Send it only when the editor signs the form.` appears as `instruction`, with `related` pointing to `Review the draft.` because `it` may refer to the draft. Triage leaves the object unresolved, adds no directive, and sets `hasReview` when `compiler.review` matches.

## Review readings with your subscription

`review` and `compact` are the only commands that send text to a model. `review` sends every non-empty line, with its headings and the three lines before it, to the Claude Code or Codex CLI signed in on your machine, using Haiku 5.5 or GPT 6 Luna. It refuses API-key logins and runs nothing without `--consent`.

Each batch of 12 lines is read twice, blind. A rule enters the `hypothetical` logic report only when both readings agree, so a disputed or abstained line never reaches a proof. Each result also says whether the local compiler read the line the same way (`local`). The first batch runs alone, then up to ten run at once. When a call fails, no new batch starts, and up to 18 other calls can be wasted. The command exits `2` when a call fails or `--max-calls` runs out before every line is read.

With `--suggest-actions`, after all batches succeed, two more calls compare the action texts of the agreed rules and print `suggestedActions`, which includes action text. Raise `--max-calls` above the default `2`, or the suggestion call runs out of budget.

## Review readings with a local model

`--reader local` sends the same lines to an OpenAI-compatible server on your machine, such as llama.cpp, Ollama, vLLM or LM Studio. Pass the server root, without `/v1`, and a model name it serves.

```sh
aunque review --reader local --base-url http://127.0.0.1:8080 --model qwen3 --consent AGENTS.md
```

Each call posts to `/v1/chat/completions` with a strict `json_schema` response format, so the server limits decoding to the reading format. Only `localhost`, `127.0.0.0/8` and `::1` are accepted; `--allow-remote` lifts that limit and sends the text to the host you name. The server must report token usage. Batches run one at a time, because many local servers handle one request at a time. Budget, consent and the exit code work as for the subscription readers. In code, call `localReader({ baseUrl, model, maxCalls })` and spread it into the `reviewSources` options with `consent: true`.

## Suggest a shorter file

`compact` sends one file to the reader you choose, in one call. It prints the suggested file on stdout, and on stderr the passages to check. It never changes your file.

```sh
npx aunque compact --reader claude --consent AGENTS.md > shorter.md
```

```text [stderr]
AGENTS.md:7:3 may be missing: Ask the security team before you rotate a signing key.
AGENTS.md:9:1 lost a qualifier: New metadata should usually use a backfill.
  closest, new line 6: New metadata should use a backfill.
2140 characters before, 1985 after. Passages to check: 2.
```

Write to a new file, because `> AGENTS.md` empties the input before the command reads it. Read every listed passage before you accept the suggestion. Aunque compares words, not meaning, so a listed passage may survive in other words, and a changed rule that keeps its words is not listed.

On ten public files, Haiku 5.5 saved 1% to 35% of the characters, 3% on the median file. A review by Opus 5.5 found ten changes of meaning in them, and the warnings covered six.

## Exit codes and streams

| Exit | Meaning |
| --- | --- |
| `0` | Success, including warnings only or unresolved passages |
| `1` | Error diagnostic unless an input or proof failure takes precedence |
| `2` | Missing arguments, unreadable files, invalid options, malformed JSONL, or `logic.lean` `unavailable`/`failed` |

If `--lean` fails or is unavailable, Doctor prints the full report to stdout before exiting `2`, even alongside errors.

| Mode | stdout | stderr |
| --- | --- | --- |
| Base scan | JSON `entries`, `partial` (entries with holes), `diagnostics` | Codes, messages, path, line, column (no prompt bodies). Failed reads print `Cannot read input file:` and the path, then continue with readable inputs. |
| `compact` | The suggested file, or nothing on failure | Path, line, column and text of the passages to check, and the size before and after |
| JSON subcommands | Anonymous report (no paths, thread IDs, or prompt text, with one-based file/turn numbers) or `{"error": ...}` | Unused |

Invalid subcommand input (like `doctor --complete` without `--inventory`) prints `input.invalid` with a fixed message (no raw error) and exits `2`. Bad JSONL in `turns` prints `turn.invalid` with its one-based line number and exits `2`.

```md [AGENTS.md]
If approved, deploy the release.
If tests fail, never deploy the release.
```

```sh
npx aunque doctor --complete AGENTS.md
```

```json [Output]
{"error":{"code":"input.invalid","message":"Check the command options and explicit input files."}}
```

```sh
printf '%s\n' '{"thread":"a","role":"user","text":"Read."}' '{' | npx aunque turns
```

```json [Output]
{"error":{"code":"turn.invalid","line":2,"message":"Supply one JSON object with thread, role and text strings per line."}}
```
