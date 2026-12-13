---
title: Doctor and policy analysis
description: Configure doctor scopes, custom rules, and semantic checks, or evaluate and compare formal policies directly in TypeScript.
navigation:
  title: Doctor and policies
  order: 7
  group: TypeScript
---

Use `doctor` when you want one pass over files that compiles authored prompts, runs conflict and order checks, and returns anonymous diagnostics alongside `coverage`. Use `evaluate`, `comparePolicies`, and `diffPolicies` when you want direct control over formal policy tables.

## Configure doctor

`doctor(sources, options)` accepts these optional settings in `DoctorOptions`.

| Option             | Purpose                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `configure(entry)` | Returns `{ scope, rank, facts }` for each entry instead of isolated default scopes and rank 0                                                    |
| `rules`            | Synchronous `(entry, compiled) => readonly number[]` checks returning zero-based node indices                                                    |
| `semantics`        | Enables passage, table, exception, and sequence checks with optional reviewed `bindings`                                                         |
| `triage`           | Set to `true` for semantic checks and a list of [unresolved prerequisites and exceptions](/docs/prompts/cli#find-prerequisites-that-need-review) |

Every hit from `rules` becomes an anonymous `doctor.rule` warning carrying a one-based `rule` number so callback strings stay out of reports. Hooks receive cloned copies of inputs, and throwing or returning an out-of-range index aborts the run.

```ts
import { doctor } from "@words-with-agents/prompts";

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
// { directive: 2, fact: 0, excluded: 0, unresolved: 1, holes: 0 }
// ["doctor.rule", "logic.conflict"]
```

The two files above govern the same release. Remove `configure` and the conflict disappears because each entry gets its own scope by default. Share a scope only for instructions that can actually run together.

When an instruction quantifies over a named single-word domain such as `For each task, ...`, ordinary compilation leaves it unresolved. Call `analyzeEach(entry, { domain, items }, options)` with up to 64 distinct items and exact condition `facts` to run `analyzeProgram` per item. For inspecting sequence witnesses locally, pair `compileSequences` with `analyzeSequences` as explained in [Sequences](/docs/prompts/sequences).

## Which conditions can occur together?

By default, the conflict checker treats distinct conditions as independent. In `If approved, publish. Never publish unless ready.`, the conflicting case is approval without readiness. If your process guarantees that approval implies readiness, that case cannot occur.

Starting with revision `278e358`, you can pass `reviewedRelations` to `analyzeConflicts(clauses, options)`. Each relation needs `approved: true` and two endpoints. Each endpoint identifies a clause and condition by zero-based index and names the exact underlying condition in `atom`.

| Relation     | Cases the checker sets outside the domain           |
| ------------ | --------------------------------------------------- |
| `implies`    | The left condition holds and the right one does not |
| `equivalent` | Exactly one condition holds                         |
| `excludes`   | Both conditions hold                                |

Direction matters. Readiness implying approval still allows approval without readiness. Check the original sentences after every edit. Only `analyzeConflicts` accepts these relations directly. `doctor` and `analyzeProgram` do not apply them automatically.

## Evaluate and compare policies

For hand-modeled rules or generated policy tables, `evaluate` returns one `Decision` per scenario. `comparePolicies(reference, candidate)` checks that both policies share the same `action`, scenario IDs, and `inScope` flags and that every reference scenario is `clear` or `outside`, then returns `Example` rows comparing effective modalities. `diffPolicies(reference, candidate)` summarizes every changed scenario in `witnesses` along with `preserved` and `noAdditions`.

```ts
import { comparePolicies, diffPolicies, evaluate, type Policy } from "@words-with-agents/prompts";

const scenarios = [
  { id: "approved", inScope: true },
  { id: "unapproved", inScope: true },
] as const;

const original: Policy = {
  action: "publish",
  scenarios,
  rules: [
    { id: "ban", norm: "mustNot", rank: 1, cases: ["approved", "unapproved"] },
    { id: "ok", norm: "may", rank: 2, cases: ["approved"] },
  ],
};

const tightened: Policy = {
  action: "publish",
  scenarios,
  rules: [{ id: "ban", norm: "mustNot", rank: 1, cases: ["approved", "unapproved"] }],
};

const decisions = evaluate(original);
const examples = comparePolicies(original, tightened);
const diff = diffPolicies(original, tightened);

console.log(decisions[0].status, examples.length, diff.preserved, diff.witnesses);
// "clear" 2 false [{ id: "approved", lost: ["may"], added: ["mustNot"] }]
```

Both policies give a clear answer after approval, but the answer changes from permission to prohibition. `preserved` checks for lost outcomes. `noAdditions` checks for new ones. To require equality, check both.

See [Rules](/docs/prompts/rules) for decision semantics and [Edits](/docs/prompts/edits) to combine policy comparisons with token budgets and revision scoring.
