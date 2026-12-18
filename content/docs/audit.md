---
title: Audit files and conversation logs
description: Audit skill references, clauses, and conversation JSONL logs locally with anonymous JSON reports and explicit inventory limits.
navigation:
  title: Audit files and logs
  order: 2
  group: Guides
---

Audit files and conversation logs offline with anonymous JSON reports. Requires `aunque` on Node.js 24+ ([quick start](/docs)).

## Audit skills and prompts

Running `aunque audit <files...>` calls `audit(sources, options)`. It combines catalog extraction, clause analysis, skill reference checking, and conflict checks with clauses grouped by entry and action.

A **clause** is a parsed rule candidate, and an **abstention** is a passage left unclassified. A **reference status** marks each reference as `resolved`, `missing`, `unchecked`, `ignored` (external, absolute, self-anchor, or above the input base), or `ambiguous`.

```md [skills/review/SKILL.md]
---
name: review
description: Check the release.
---
Read [rules](references/rules.md).
```

```sh
npx aunque audit skills/*/SKILL.md
```

```json [Output]
{"files":1,"byFile":[{"file":1,"entries":2,"clauses":2,"abstentions":0}],"review":{"total":0,"counts":{"constraint":0,"guard":0,"timing":0,"compound":0},"items":[]},"entries":2,"partial":0,"clauses":2,"norms":{"must":2},"abstentions":{},"references":{"unchecked":1},"skills":[{"file":1,"initialBytes":88,"referenceBytes":0,"unmeasured":0}],"diagnostics":[]}
```

Redirect stdin with `npx aunque audit - < instruction.txt`. Plain `.txt` files, extensionless files, and stdin (`-`) each count as one prompt.

## Check links with an inventory

An **inventory** lists one nonempty path per line using the same path base as the inputs. The `--inventory` flag rejects an empty value or `-`.

```md [skills/review/references/rules.md]
Review the draft.
```

```txt [paths.txt]
skills/review/SKILL.md
skills/review/references/rules.md
```

```sh
npx aunque audit --inventory paths.txt --complete skills/*/SKILL.md
```

```json [Output]
{"files":1,"byFile":[{"file":1,"entries":2,"clauses":2,"abstentions":0}],"review":{"total":0,"counts":{"constraint":0,"guard":0,"timing":0,"compound":0},"items":[]},"entries":2,"partial":0,"clauses":2,"norms":{"must":2},"abstentions":{},"references":{"resolved":1},"skills":[{"file":1,"initialBytes":88,"referenceBytes":0,"unmeasured":1}],"diagnostics":[]}
```

Because the inventory supplies names only, `references` becomes `resolved: 1` while `unmeasured` is `1` and `referenceBytes` stays `0`. Pass target files to measure reference bytes.

Use `audit --complete` only when explicit inputs and inventory name every local target. Absent targets emit `skill.missing` errors (exit `1`), and absent local links in `AGENTS.md` or `CLAUDE.md` emit `guide.missing` errors. Omitting `--inventory` below leaves `references/rules.md` absent. Completeness checks local paths only, not language coverage.

```sh
npx aunque audit --complete skills/review/SKILL.md
```

```json [Output]
{"files":1,"byFile":[{"file":1,"entries":2,"clauses":2,"abstentions":0}],"review":{"total":0,"counts":{"constraint":0,"guard":0,"timing":0,"compound":0},"items":[]},"entries":2,"partial":0,"clauses":2,"norms":{"must":2},"abstentions":{},"references":{"missing":1},"skills":[{"file":1,"initialBytes":88,"referenceBytes":0,"unmeasured":0}],"diagnostics":[{"code":"skill.missing","severity":"error","message":"Local reference absent from the complete inventory.","source":{"file":1,"line":5,"column":14}}]}
```

| Field | Meaning |
| --- | --- |
| `byFile` | Entry, clause, and abstention counts per file |
| `skills` | `initialBytes`, `referenceBytes`, and `unmeasured` per skill |
| `references` | Reference status counts |
| `review` | Up to `20` unclassified cues (`constraint`, `guard`, `timing`, `compound`) |

## Review conversation logs

Running `aunque turns < conversation.jsonl` calls `auditConversation(jsonl)` on stdin with no flags or arguments. A **thread** groups turns sharing a `thread` ID in input order, so supply rows chronologically. Each line needs a JSON object with a nonblank string `thread` and string `role` and `text`, or it emits `turn.invalid` with a one-based line number and exits `2`.

```jsonl [conversation.jsonl]
{"thread":"A","role":"user","text":"You may publish the report."}
{"thread":"B","role":"user","text":"Do the same."}
{"thread":"A","role":"user","text":"Actually, never publish the report."}
```

```sh
npx aunque turns < conversation.jsonl
```

```json [Output]
{"analyzed":3,"review":{"total":0,"counts":{"constraint":0,"guard":0,"timing":0,"compound":0},"items":[]},"skipped":0,"threads":2,"signals":[{"turn":1,"line":1,"column":1,"kind":"permission"},{"turn":2,"line":1,"column":1,"kind":"reference"},{"turn":3,"line":1,"column":1,"kind":"correction"},{"turn":3,"line":1,"column":11,"kind":"constraint"}],"diagnostics":[{"code":"turn.reference","message":"Name the earlier task or include the missing context.","severity":"warning","turn":2,"line":1,"column":1},{"code":"turn.revision","message":"State which earlier instructions still apply after the correction.","severity":"warning","turn":3,"line":1,"column":1,"previous":1},{"code":"turn.permission","severity":"warning","message":"Check the change in authority for the same action and conditions.","turn":3,"line":1,"column":11,"previous":1}],"counts":{"permission":1,"reference":1,"correction":1,"constraint":1}}
```

The reader filters metadata without authenticating senders. Rows with `role: "user"` qualify without `createdBy` or `creationSource`, while `createdBy` other than `user` or `creationSource` outside `web` and `mobile` skips them. It skips known agent envelopes (including T3 messages) and strips appended skill and environment blocks.

Reports include `analyzed`, `skipped`, `threads`, `signals`, signal `counts`, `review`, and `diagnostics`. Here `Do the same.` starts thread B without thread A's permission, and turn 3 revises thread A's first message and authority.

| Diagnostic | Meaning |
| --- | --- |
| `turn.reference` | Leading reference on a thread's first analyzed turn |
| `turn.revision` | Explicit correction after an earlier analyzed turn |
| `turn.permission` | Changed authority for matching action and conditions |

## Next

- [Commands and exit codes](/docs/cli), exit codes, privacy, and `compare` flags
- [Score a shorter prompt](/docs/edits), revision scores and coverage
- [Keep a permission in a rewrite](/docs/permissions), permission changes with `compare`
