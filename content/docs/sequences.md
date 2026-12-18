---
title: Order and repetition
description: Check strict action order cycles, frequency caps per interval, actor bindings, and competing workflow table interpretations.
navigation:
  title: Order and repetition
  order: 10
  group: Concepts
---

Instructions can agree on steps yet require an impossible order or too many repeats in one **interval** (a named window such as a pass).

## Strict action order and cycles

A **cycle** is a strict loop (`A < B < A`): requiring review before publication and publication before review makes performing both once impossible.

```md [order.md]
Before publishing the report, review the report.
Before reviewing the report, publish the report.
```

```mermaid
flowchart TD
  A["Review the report"] -->|before| B["Publish the report"]
  B -->|before| A
```

```sh
npx aunque doctor order.md
```

```json [Output]
{"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":2,"pairs":0,"crossFilePairs":0,"warning":"No pair of rules was checked for conflicts.","scenarios":2,"conflicts":0,"uncertain":0,"cycles":1,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[{"code":"logic.cycle","severity":"warning","message":"These steps cannot all run once in the specified order.","source":{"file":1,"line":1,"column":1},"related":{"file":1,"line":2,"column":1},"suggestion":"Choose one order for the steps or name the condition for each order."}]}
```

The `analyzeProgram` pass models recognized mandatory `before` and `after` relations as a strict order on exact actions and objects per scope when both occur. It finds one cycle per scope across joint condition and branch assignments.

Higher-ranked opposite orders, prohibitions on either endpoint, or exemptions on the commanded action can block an edge where they apply. Warning `logic.cycle` indexes `result.cycles[diagnostic.cycle]`, while Doctor reports locations and a count without cycle data. Opaque events, `until`, or nonmandatory timed rules emit `logic.temporal` for review.

## Repeated actions and caps

Semantic mode runs `compileSequences` and `analyzeSequences` to check frequency caps against explicit counts and repeats.

```sh
printf '%s\n' 'Load Ada at most once per pass.' 'Load Ada twice in pass A.' | npx aunque doctor --semantics -
```

```json [Output]
{"semantics":{"passages":2,"rows":0,"pairs":1,"conflicts":1,"conditional":0,"unpaired":0,"unmodeled":0},"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":2,"pairs":0,"crossFilePairs":0,"warning":"No pair of rules was checked for conflicts.","scenarios":2,"conflicts":0,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[{"code":"semantic.frequencyConflict","severity":"warning","message":"The required count exceeds the limit in one interval.","source":{"file":1,"line":1,"column":1},"related":{"file":1,"line":2,"column":1},"suggestion":"Reduce the count or specify separate intervals."}]}
```

Here `Load Ada twice in pass A.` exceeds `Load Ada at most once per pass.`, emitting `semantic.frequencyConflict` with both locations (exit `0`). Single loads in pass A and pass B pass. Repeating an identical single-action instruction adds no duty. Adding `again` extends a prior matching request in the same entry and interval, citing both premises at their lower rank.

| Diagnostic | Meaning |
| --- | --- |
| `semantic.frequencyConflict` | Explicit count exceeds a cap in one interval |
| `semantic.sequenceConflict` | Sequence exceeds the limit in every modeled case |
| `semantic.conditionalSequence` | Sequence exceeds the limit under some conditions only |
| `semantic.exception` | Recognized standalone same-paragraph exception narrows the immediately preceding instruction without granting permission |
| `semantic.missingBinding` | Requests a reviewed actor-to-role identity link instead of assuming one |

## Bindings and interpretations

A **binding** links `actor` to `object` for one `scope` and `action` in `bindings`. Helper `readInstructionTables` distinguishes `Usual order` (no duty) from `Required order` in Markdown tables. A required repeat breaks a once-per-pass cap only when demanding a fresh action in the same pass.

Use `analyzeInterpretations(compilePassages(entry), readInstructionTables(entry), options)` locally to keep competing **interpretations** (readings of force, freshness, and pass) explicit and evidence private, filtering assumptions with `interpretationStatus(pair, assumptions)`.

```ts [example.mts]
import {
  analyzeInterpretations,
  compilePassages,
  interpretationStatus,
  readInstructionTables,
} from "aunque";

const entry = {
  id: "review",
  kind: "instructions",
  holes: 0,
  source: { path: "review.md", line: 1, column: 1 },
  text: `Do not load the same reviewer twice per pass.

| Request | Starts at | Usual order |
| --- | --- | --- |
| New draft | 1 | Ada on the draft, edit, then Ada again |`,
};

const pairs = analyzeInterpretations(compilePassages(entry), readInstructionTables(entry), {
  bindings: [{ scope: "review", actor: "Ada", action: "load", object: "reviewer" }],
});

console.log(
  interpretationStatus(pairs[0]),
  interpretationStatus(pairs[0], { sequence: "binding", load: "fresh", pass: "same" }),
  interpretationStatus(pairs[0], { sequence: "usual" }),
);
```

```sh
node example.mts
```

```text [Output]
undetermined conditional_conflict compatible
```

With Ada bound to `reviewer`, omitting assumptions gives `undetermined`. Setting `sequence: "binding"`, `load: "fresh"`, and `pass: "same"` gives `conditional_conflict`, while `sequence: "usual"` gives `compatible`.

Call `frequencyViolation(limit, trace)` for the zero-based index of the first excess in a trace, or `undefined` if none exists.

```ts [example.mts]
import { compilePassages, frequencyViolation } from "aunque";

const entry = {
  id: "review",
  kind: "instructions",
  holes: 0,
  source: { path: "review.md", line: 1, column: 1 },
  text: `Do not load the same reviewer twice per pass.

| Request | Starts at | Usual order |
| --- | --- | --- |
| New draft | 1 | Ada on the draft, edit, then Ada again |`,
};

const limit = compilePassages(entry).find((rule) => rule.kind === "limit")!;
console.log(
  JSON.stringify(
    frequencyViolation(limit, [
      { actor: "Ada", pass: "A" },
      { actor: "Ada", pass: "A" },
    ]),
    null,
    2,
  ),
);
```

```sh
node example.mts
```

```text [Output]
1
```

## Related

- [Check rules across files](/docs/analysis)
- [Commands and exit codes](/docs/cli)
