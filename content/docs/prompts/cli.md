---
title: CLI reference
description: Set up the private Node 24 package and run base scanning and doctor checks with flags, stdin, exit codes, and stream rules.
navigation:
  title: CLI reference
  order: 9
  group: Command line
---

`@words-with-agents/prompts` is a private Node 24 project that runs locally from a checkout.

## Setup from the private repository

From the repository root, use the pinned pnpm version (`12.28.0`) to install dependencies and compile TypeScript into `dist/`.

```sh
pnpm install --frozen-lockfile
pnpm build
```

Invoke the CLI with `node dist/cli.js` or the package `prompts` binary. Pass `--help` to print the supported subcommands and flags to stdout.

## Base scan and doctor

Pass explicit file paths. The CLI reads each named file without searching the directory or opening Markdown links.

```sh
node dist/cli.js .agents/mcp.md tools.json .agents/glossary.md
node dist/cli.js doctor .agents/prompts.md .agents/prompts/checks.md
node dist/cli.js doctor AGENTS.md package.json
printf '%s\n' 'Load Ada at most once per pass.' 'Load Ada twice in pass A.' | node dist/cli.js doctor --semantics -
```

The base command runs `scan` over explicit files to check code syntax, skill headers, MCP docs against captures, sibling `AGENTS.md` or `CLAUDE.md` package manager pins against `package.json`, and glossary terms.

`prompts doctor` compiles prompts, aggregates `coverage`, checks conflicts and strict action order, and adds edit suggestions. Pass `--semantics` for passage, table, exception, and sequence checks. Each CLI entry keeps its own scope, so use [Analysis](/docs/prompts/analysis) when you need shared scopes, ranks, or actor bindings.

The last command reports `semantic.frequencyConflict`. The two loads occur in the same pass, which exceeds the limit of one. This is a warning, so the process exits with code `0`.

## Check a compound prerequisite

Semantic mode also checks short English prerequisites joined by `and` or `or`. This example needs both approval and a signature.

```sh
printf '%s\n' 'Publish only if approved and signed.' 'If approved, publish.' | node dist/cli.js doctor --semantics -
```

Doctor reports `logic.conflict` with witness values `[true, false]`. Approval is present and the signature is missing. Changing `and` to `or` makes approval sufficient to satisfy the prerequisite. The second sentence still supplies the duty to publish. See [Conditions and prerequisites](/docs/prompts/rules#conditions-and-prerequisites).

Mixed connectors, ambiguous negation, and dynamic entries can leave text unresolved. Check `coverage` before relying on the result.

## Find prerequisites that need review

`--triage` enables semantic mode and lists unresolved prerequisites and exceptions for review.

```sh
printf '%s\n' 'Review the draft. Send it only when the editor signs the form.' | node dist/cli.js doctor --triage -
```

The second sentence appears in `triage` as an `instruction`. Its `related` location points back to the first sentence because “it” might refer to the draft. The label helps you find the passage. It leaves the object unresolved and adds no rule. Check `hasReview` to see whether Doctor also issued `compiler.review`.

## Flags and stdin

Use `-` at most once in `doctor`, `audit`, or `compare` to read plain text from stdin. Base scan does not accept `-`.

| Command                                                   | Supported flags                    | Stdin (`-`)             |
| --------------------------------------------------------- | ---------------------------------- | ----------------------- |
| `prompts <files...>`                                      | None                               | Not supported           |
| `prompts doctor <files...>`                               | `--semantics`, `--triage`          | Once as a file argument |
| [`prompts audit <files...>`](/docs/prompts/audit)         | `--inventory <file>`, `--complete` | Once as a file argument |
| [`prompts turns`](/docs/prompts/audit)                    | None                               | Reads JSONL directly    |
| [`prompts compare <before> <after>`](/docs/prompts/audit) | `--tokens <count>`                 | Either file             |
| `prompts --help`                                          | `--help`                           | Not used                |

## Exit codes and streams

| Exit code | Meaning                                                                |
| --------- | ---------------------------------------------------------------------- |
| `0`       | Success, including warnings only or unresolved spans                   |
| `1`       | One or more diagnostics with `severity` equal to `error`               |
| `2`       | Invalid flags, missing arguments, unreadable files, or malformed JSONL |

| Mode             | stdout                                                | stderr                                            | Privacy                                                           |
| ---------------- | ----------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------- |
| Base scan        | JSON counts (`entries`, `partial`, `diagnostics`)     | Formatted diagnostics with path, line, and column | Shows paths, never prints prompt text                             |
| JSON subcommands | Single JSON report, or `{ "error": ... }` on exit `2` | Unused                                            | Omits paths, thread IDs, and prompt text, indexing files from `1` |

For `audit`, `turns`, and `compare`, see [Audit](/docs/prompts/audit). For a worked base scan, see [MCP drift](/docs/prompts/tools).
