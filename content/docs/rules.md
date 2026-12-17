---
title: Rules and decisions
description: Understand policies, modalities, conditions and prerequisites, rank suppression, and all five scenario decision statuses.
navigation:
  title: Rules and decisions
  order: 9
  group: Concepts
---

A **policy** (`Policy`) describes one `action` over a declared list of scenarios and rules. Each **scenario** has an `id` and an `inScope` boolean stating whether the policy should cover it. Each rule names scenario IDs in `cases`, its **modality** in `norm`, and its priority in `rank`.

`evaluate(policy)` returns a `Decision` per scenario with `scenario`, `status`, `effective` and `suppressed` rule IDs, and `conflicts` pairs.

```ts [example.mts]
import { evaluate } from "aunque";

const decisions = evaluate({
  action: "publish the report",
  scenarios: [
    { id: "approved", inScope: true },
    { id: "draft", inScope: true },
    { id: "urgent", inScope: true },
    { id: "archived", inScope: false },
  ],
  rules: [
    { id: "default-ban", norm: "mustNot", rank: 1, cases: ["approved", "urgent"] },
    { id: "editor-ok", norm: "may", rank: 2, cases: ["approved"] },
    { id: "rush-ok", norm: "may", rank: 1, cases: ["urgent"] },
  ],
});

console.log(decisions.map((d) => [d.scenario, d.status, d.effective]));
```

```sh
node example.mts
```

```text [Output]
[
  [ 'approved', 'clear', [ 'editor-ok' ] ],
  [ 'draft', 'gap', [] ],
  [ 'urgent', 'conflict', [ 'default-ban', 'rush-ok' ] ],
  [ 'archived', 'outside', [] ]
]
```

In `approved`, `editor-ok` (rank `2`) overrides `default-ban` (rank `1`). `draft` gets a gap, `archived` stays outside, and `urgent` ties at rank `1` in conflict. Raising only `rush-ok` to `2` clears `urgent` while `draft` remains a gap.

```ts [example.mts]
import { evaluate } from "aunque";

const decisions = evaluate({
  action: "publish the report",
  scenarios: [
    { id: "approved", inScope: true },
    { id: "draft", inScope: true },
    { id: "urgent", inScope: true },
    { id: "archived", inScope: false },
  ],
  rules: [
    { id: "default-ban", norm: "mustNot", rank: 1, cases: ["approved", "urgent"] },
    { id: "editor-ok", norm: "may", rank: 2, cases: ["approved"] },
    { id: "rush-ok", norm: "may", rank: 2, cases: ["urgent"] },
  ],
});

console.log(decisions.map((d) => [d.scenario, d.status, d.effective]));
```

```sh
node example.mts
```

```text [Output]
[
  [ 'approved', 'clear', [ 'editor-ok' ] ],
  [ 'draft', 'gap', [] ],
  [ 'urgent', 'clear', [ 'rush-ok' ] ],
  [ 'archived', 'outside', [] ]
]
```

A `clear` decision says nothing about unlisted scenarios.

## Four modalities

| Modality | Meaning | Clashes with |
| --- | --- | --- |
| `must` | Requires the action | `mustNot`, `needNot` |
| `mustNot` | Forbids the action | `must`, `may` |
| `may` | Explicitly permits the action | `mustNot` only |
| `needNot` | Explicitly exempts the action | `must` only |

Silence grants neither `may` nor `needNot`, even when a ban or duty no longer applies.

## Conditions and prerequisites

A **guard** (`if`) activates a rule when its condition holds. A **prerequisite** (`only if`) forbids the action when the condition is absent. An **exception** (`unless`) narrows covered cases without changing rank.

| Approval | `If approved, publish.` | `Publish only if approved.` |
| --- | --- | --- |
| Present | Requires publication | Creates no duty |
| Absent | Leaves case undecided | Forbids publication |

Combining both instructions covers both approval cases. Adding `If urgent, publish.` produces a conflict when a report is urgent and unapproved.

In [semantic mode](/docs/cli), Doctor distinguishes a prerequisite requiring all named conditions (`and`) from one requiring any (`or`).

```sh
printf '%s\n' 'Publish only if approved and signed.' 'If approved, publish.' | npx aunque doctor --semantics -
```

```json [Output]
{"semantics":{"passages":0,"rows":0,"pairs":0,"conflicts":0,"conditional":0,"unpaired":0,"unmodeled":0},"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":1,"pairs":1,"crossFilePairs":0,"scenarios":4,"conflicts":1,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[{"code":"logic.conflict","severity":"warning","message":"Check two incompatible instructions under the same conditions.","source":{"file":1,"line":1,"column":1},"related":{"file":1,"line":2,"column":1},"witness":{"group":0,"scenario":1,"values":[true,false]},"suggestion":"Specify when each instruction applies or identify the higher authority."}]}
```

With `and`, `logic.conflict` fires for `[true, false]` (approval without a signature). Changing `and` to `or` lets approval meet the prerequisite and leaves the separate duty in place.

```sh
printf '%s\n' 'Publish only if approved or signed.' 'If approved, publish.' | npx aunque doctor --semantics -
```

```json [Output]
{"semantics":{"passages":0,"rows":0,"pairs":0,"conflicts":0,"conditional":0,"unpaired":0,"unmodeled":0},"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":1,"pairs":1,"crossFilePairs":0,"scenarios":4,"conflicts":0,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[]}
```

Mixed connectors, ambiguous negation, or dynamic content can leave a compound prerequisite unresolved.

## Rank, suppression, and five statuses

A **rank** must be a nonnegative safe integer. **Suppression** lets a higher-ranked active rule override a clashing lower-ranked rule only in scenarios where both apply. Equal ranks stay in conflict regardless of text order.

| Status | In scope | Meaning |
| --- | --- | --- |
| `clear` | Yes | Surviving rules with no surviving clash |
| `gap` | Yes | No rule applies |
| `conflict` | Yes | Equal-ranked clashing rules survive |
| `outside` | No | No rule applies outside scope |
| `leak` | No | At least one rule applies outside scope |

A `gap` concerns an in-scope scenario. An unresolved sentence concerns the [reading of the text](/docs/coverage).

## Related

- [Coverage and proof limits](/docs/coverage)
- [Keep a permission in a rewrite](/docs/permissions)
- [Check rules across files](/docs/analysis)
