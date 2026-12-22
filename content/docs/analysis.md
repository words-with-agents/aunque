---
title: Check rules across files
description: Configure shared policy scopes, ranks, custom Doctor rules, reviewed condition relations, and reviewed action wordings in TypeScript.
navigation:
  title: Check across files
  order: 6
  group: TypeScript
---

Group entries into a **shared policy scope** with `doctor(sources, options)` to compile authored prompts and check conflicts and action order in one report. Requires `aunque` on Node.js 24+ ([quick start](/docs)).

By default, each entry uses its own ID as its scope and rank `0`, keeping entries isolated. Use Doctor's TypeScript options for custom scopes, ranks, or actor bindings.

## Configure scopes and custom rules

| Option | Effect |
| --- | --- |
| `configure(entry)` | Supplies `scope`, `rank`, and approved `facts` per entry |
| `rules` | Synchronous `(entry, compiled)` callbacks returning zero-based node indices |
| `semantics` | Pass `{}` (or `{ bindings }`) for passage, table, exception, and sequence checks on eligible entries |
| `triage` | Set `true` for semantic checks and [unresolved prerequisites and exceptions](/docs/cli#find-prerequisites-that-need-review) |

Doctor passes cloned inputs to hooks. Throwing in either hook or returning an invalid index aborts the run. Each distinct index from a rule emits an anonymous `doctor.rule` warning with a one-based `rule` number and fixed message.

```ts [example.mts]
import { doctor } from "aunque";

const report = doctor(
  [
    { path: "base.txt", text: "Never publish the report." },
    { path: "release.txt", text: "Publish the report.\nCoordinate with legal." },
  ],
  {
    configure: () => ({ scope: "release", rank: 1 }),
    rules: [
      (_entry, compiled) => compiled.nodes.flatMap((n, i) => (n.kind === "unresolved" ? [i] : [])),
    ],
    semantics: {},
  },
);

console.log(
  report.coverage,
  report.diagnostics.map((d) => d.code),
);
```

```sh
node example.mts
```

```text [Output]
{ directive: 2, fact: 0, excluded: 0, unresolved: 1, holes: 0 } [ 'doctor.rule', 'logic.conflict' ]
```

In scope `release`, both files yield two directives, one unresolved passage, `doctor.rule`, and `logic.conflict`. Removing `configure` separates them and clears the conflict, so group only instructions that can apply together. For quantified per-item checks (`analyzeEach`), see [per-item rules](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#check-rules-for-each-item).

## Relate conditions in `analyzeConflicts`

A **condition atom** is one elementary boolean condition in a clause. Distinct atoms vary independently by default, so `If approved, publish. Never publish unless ready.` conflicts on approval without readiness.

Pass `reviewedRelations` to `analyzeConflicts(clauses, options)` to declare a **reviewed relation**. Each entry requires `approved: true`, `kind`, and `left`/`right` endpoints naming distinct atoms of the same action and scope, with zero-based `clause` and `condition` indices and the exact `atom`.

| `kind` | Cases excluded from the domain |
| --- | --- |
| `implies` | Left atom is true and right atom is false |
| `equivalent` | Only one atom holds |
| `excludes` | Both atoms hold |

Approval implying readiness via `implies` removes the conflict, while the reverse leaves it. Recheck cited conditions after editing because stale indices or atoms fail validation. Neither `doctor` nor `analyzeProgram` applies reviewed relations automatically. See the [reviewed relation example](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#review-a-relation-between-conditions).

## Compare two wordings of one action

Rules group by exact action text, so `Run the unit tests` and `Never execute the test suite` never meet. Pass `sameActions` (API) or `--same-actions <file.json>` (CLI) with lists of action texts you reviewed as one action, such as `[["run the unit tests", "execute the test suite"]]`. The report then flags the conflict and says it rests on a reviewed equivalence. See the [reference](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#compare-actions-reviewed-as-the-same).

To get the lists, run `aunque review --suggest-actions`. A model proposes groups, you check them and save the `suggestedActions` field as the JSON file. See [suggest actions](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#suggest-actions-that-mean-the-same).

## Next

- [Score a shorter prompt](/docs/edits), compare policy tables and score prompt revisions
- [Order and repetition](/docs/sequences), configure actor bindings and sequence limits
- [Rules and decisions](/docs/rules), review modalities, ranks, and decision statuses
