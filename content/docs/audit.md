---
title: Audits and conversations
description: Run private JSON audits across skills, conversation JSONL logs, and prompt revisions without exposing paths or source text.
navigation:
  title: Audits and logs
  order: 10
  group: Command line
---

The `audit`, `turns`, and `compare` subcommands run offline checks and print one anonymous JSON report to stdout. They correspond to the in-memory TypeScript functions `audit`, `auditConversation`, and `auditRevision`.

## Audit skills and prompts

`prompts audit` combines catalog extraction, clause analysis, skill reference checking, and conflict checks across explicit files. Text files ending in `.txt`, extensionless files, and stdin (`-`) each count as one prompt.

```sh
node dist/cli.js audit skills/*/SKILL.md
node dist/cli.js audit --inventory paths.txt --complete skills/*/SKILL.md
node dist/cli.js audit - < instruction.txt
```

Pass `--inventory` with a plain-text file listing one relative path per line in the same coordinate system as the file arguments. Do not pass `-` or an empty value to `--inventory`. The inventory supplies names only. The command reads content from the explicit file arguments. Add `--complete` only when the supplied files and inventory together cover every local target, which upgrades missing local files and broken links in `AGENTS.md` or `CLAUDE.md` (`guide.missing`) to errors.

The report includes per-file `byFile` counts, `skills` byte measurements (`initialBytes`, `referenceBytes`, `unmeasured`), `references` statuses, and a `review` queue of up to 20 unclassified directive cues (`constraint`, `guard`, `timing`, `compound`).

## Review conversation logs

`prompts turns` reads chronological JSON Lines from stdin with no positional arguments. Each line must be a JSON object with non-empty string `thread`, string `role`, and string `text`, plus optional `createdBy` (`user`) and `creationSource` (`web` or `mobile`).

```jsonl
{"thread":"A","role":"user","text":"You may publish the report."}
{"thread":"B","role":"user","text":"Do the same."}
{"thread":"A","role":"user","text":"Actually, never publish the report."}
```

```sh
node dist/cli.js turns < conversation.jsonl
```

The reader filters by the supplied role and metadata; it does not authenticate the sender. A row with `role: "user"` can count without either optional field. If present, `createdBy` must be `user` and `creationSource` must be `web` or `mobile`. The reader skips familiar agent envelopes and strips appended skill or environment blocks. It reports `analyzed`, `skipped`, `threads`, signal `counts`, a `review` queue, and diagnostics for missing context (`turn.reference`), explicit corrections (`turn.revision`), and changed authority on matching actions (`turn.permission`).

In this log, “Do the same” starts thread B. The preceding permission belongs to thread A and cannot supply the missing context. The third message returns to A and revises the earlier instruction.

## Compare two prompt revisions

`prompts compare` takes two prompt files (using `-` at most once for stdin) and an optional positive integer `--tokens` count for the revised version.

```sh
node dist/cli.js compare --tokens 24 original.md revision.md
```

It prints `before` and `after` unit counts, optional `score` (`fidelity`, `failed`, `lost`, `per100`), and `revision.*` diagnostics such as `revision.strengthened`, `revision.removed`, or `revision.sequence`. Without `--tokens`, or when coverage is incomplete, `score` stays `null`.

## Privacy guarantees

All three commands omit file paths, thread IDs, prompt text, and raw errors from stdout, even on `input.invalid` or `turn.invalid` failures (exit `2`). Reports identify locations only by one-based `file` or `turn` number, `line`, and `column`, so you can share aggregate reports while inspecting originals locally. See [CLI](/docs/cli) for exit codes and stream rules.
