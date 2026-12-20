---
title: Find and fix a conflict
seo.title: Aunque for TypeScript
description: Install Aunque, run a local Doctor check from stdin, add an exception, and verify the clean report and coverage.
navigation.title: Introduction
navigation.order: 1
---

Doctor is the local static checker that finds prompt conflicts and reports what it modeled.

> Agent prompt: Check my prompts for conflicting instructions using https://evenif.wordswithagents.com/docs

You need a writable Node.js 24+ project with `package.json`, `pnpm`, `npm` with `npx`, and `printf`.

## 1. Install

```sh
npm init -y # only in a new empty folder
pnpm add -D aunque
```

This installs `aunque` from npm as a development dependency. No guide, server, provider, Lean, or API key is needed.

## 2. Check two rules

The CLI takes file paths and supports standard input (`-`) in selected commands. Pipe two lines to `doctor`.

```sh
printf '%s\n' \
  'If approved, deploy the release.' \
  'If tests fail, never deploy the release.' \
  | npx aunque doctor -
```

```json [Output]
{"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":1,"pairs":1,"crossFilePairs":0,"scenarios":4,"conflicts":1,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[{"code":"logic.conflict","severity":"warning","message":"Check two incompatible instructions under the same conditions.","source":{"file":1,"line":1,"column":1},"related":{"file":1,"line":2,"column":1},"witness":{"group":0,"scenario":3,"values":[true,true]},"suggestion":"Specify when each instruction applies or identify the higher authority."}]}
```

`doctor` returns aggregate `coverage` and diagnostics with numbered locations (`file`, `line`, `column`) on stdout, with empty stderr.

- `coverage` counts how passages were classified. A directive is an instruction compiled into a formal rule (`coverage.directive` is `2`). An unresolved passage (`coverage.unresolved`, here `0`) is unclassified and does not enter logic checks.
- A diagnostic reports a warning or error. Here `logic.conflict` cites line `1` (`source`) and line `2` (`related`). A `logic.conflict` warning alone leaves the exit code at `0`.
- A `witness` is a specific condition assignment making two rules clash. Here `values` is `[true, true]` because approval and failing tests can coincide.

See [Coverage and proof limits](/docs/coverage) for `fidelity.pending`.

## 3. Add an exception

Add an `unless` clause to line `1` and rerun.

```sh
printf '%s\n' \
  'If approved, deploy the release unless tests fail.' \
  'If tests fail, never deploy the release.' \
  | npx aunque doctor -
```

```json [Output]
{"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":1,"pairs":1,"crossFilePairs":0,"scenarios":4,"conflicts":0,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[]}
```

`diagnostics` is now `[]`, stderr stays empty, and the exit code stays `0`. Both `coverage.directive` (`2`) and `coverage.unresolved` (`0`) stay unchanged, showing both instructions remained in the check.

The compiler reads English only, warning on other languages, and recognizes a limited set of directives and Markdown structures. A clean conflict report covers only modeled instructions, so inspect `coverage.unresolved` before trusting it. Use runtime tests for actual agent behavior and human review for policy intent.

Try the [interactive demo](/#demo) for a conflict, an order cycle, and a duplicate rule. For a checkout, see [checkout setup](/docs/cli#setup-from-a-checkout).

## Next

- [Coverage and proof limits](/docs/coverage), read `fidelity.pending` and proof limits
- [Commands and exit codes](/docs/cli), check real files with all flags and exit codes
- [Audit files and conversation logs](/docs/audit), check skills and conversation logs
- [Check rules across files](/docs/analysis), run Doctor across files in TypeScript
