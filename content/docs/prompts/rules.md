---
title: Rules and decisions
description: Understand the four rule modalities, scope boundaries, priority ranks, scenarios, and how conflicts differ from coverage gaps.
navigation:
  title: Rules and decisions
  order: 3
  group: Concepts
---

Can the agent publish a report? The answer might depend on who approved it, whether the report is still a draft, or whether the policy even covers that report.

A `Policy` describes one action. Each scenario is a case you want to test, with an `inScope` flag that says whether the policy should cover it. Each rule names the cases it applies to, what it requires or allows, and its priority.

## Four modalities

Every rule assigns one of four modalities (`Norm`) to its matching scenarios.

| Modality  | Meaning              | Clashes with         |
| --------- | -------------------- | -------------------- |
| `must`    | Required             | `mustNot`, `needNot` |
| `mustNot` | Forbidden            | `must`, `may`        |
| `may`     | Explicitly permitted | `mustNot`            |
| `needNot` | Explicitly exempted  | `must`               |

Permission (`may`) and exemption (`needNot`) never clash with each other. Silence creates neither permission nor exemption. Removing a prohibition does not automatically grant `may`, and removing a duty does not grant `needNot`.

## Conditions and prerequisites

An `if` clause can make an action mandatory. An `only if` clause sets a prerequisite. The position of that one word changes both cases.

| Approval | `If approved, publish.`            | `Publish only if approved.`        |
| -------- | ---------------------------------- | ---------------------------------- |
| Present  | Publication is required            | No rule decides whether to publish |
| Absent   | No rule decides whether to publish | Publication is forbidden           |

Read each column as a separate policy. Combine the two instructions and the policy covers both cases. Add `If urgent, publish.` and an urgent, unapproved report becomes a **witness**. It is a specific case where one instruction requires what another forbids.

A prerequisite can also depend on several facts. [Doctor in semantic mode](/docs/prompts/cli) can distinguish requiring every condition from requiring any one of them.

## Scope, rank, and override

Each rule carries a nonnegative safe integer `rank`. When two active rules clash in the same scenario, the higher rank suppresses the lower-ranked rule only in that shared scenario. Equal ranks suppress nothing and leave the conflict visible. An exception narrows the cases a rule covers. It leaves the rank unchanged. Reordering the text cannot break a tie.

## Conflicts versus gaps

Evaluating a policy returns one `Decision` per scenario with a `status`, surviving `effective` rule IDs, `suppressed` rule IDs, and unresolved `conflicts` pairs.

| Status     | In scope | Meaning                                              |
| ---------- | -------- | ---------------------------------------------------- |
| `clear`    | Yes      | At least one rule survives with no clashing pairs    |
| `gap`      | Yes      | No rule applies to this scenario                     |
| `conflict` | Yes      | Two surviving rules of equal rank clash              |
| `outside`  | No       | No rule applies outside the declared scope           |
| `leak`     | No       | At least one rule applies outside the declared scope |

A `conflict` means surviving instructions actively contradict each other. A `gap` means the policy says nothing for an in-scope case. Both need human review, though for different reasons.

```ts
import { evaluate } from "@words-with-agents/prompts";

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
// [
//   ["approved", "clear", ["editor-ok"]],
//   ["draft", "gap", []],
//   ["urgent", "conflict", ["default-ban", "rush-ok"]],
//   ["archived", "outside", []],
// ]
```

In `approved`, the editor’s permission overrides the ban. In `urgent`, the two rules tie. Raising only the rank of `rush-ok` to 2 resolves that conflict while leaving the gap for `draft` untouched.

A `clear` verdict only covers listed scenarios. To learn how compiler coverage and Lean proofs relate to these decisions, read [Coverage](/docs/prompts/coverage) and [Analysis](/docs/prompts/analysis).
