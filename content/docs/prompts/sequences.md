---
title: Sequences and timing
description: Model strict action orders, repeated actions within intervals, explicit actor bindings, and competing table interpretations.
navigation:
  title: Order and repetition
  order: 5
  group: Concepts
---

Two instructions can agree on which steps are required and still describe an impossible workflow. Order checks ask whether all the steps can happen in time. Frequency checks ask how many times a step must happen within one interval.

## Strict action order

Consider these instructions together.

```text
Before publishing the report, review the report.
Before reviewing the report, publish the report.
```

```mermaid
flowchart TD
  A["Review the report"] -->|before| B["Publish the report"]
  B -->|before| A
```

Each line on its own orders two steps if both occur. Together they require each step to happen first. There is no way to perform both exactly once.

When `compilePrompt` reads mandatory `before` or `after` phrasing between two recognized actions in the same scope, `analyzeProgram` models each requirement as a strict inequality between action times. It searches for one cycle per scope under a joint assignment of conditions and code branches. A higher-ranked opposite order, a higher-ranked prohibition on either endpoint, or a higher-ranked exemption on the commanded action can block an edge where its conditions hold.

When a cycle exists, `analyzeProgram` emits `logic.cycle` and indexes the cycle in `result.cycles[diagnostic.cycle]`. Pass that object to `cycleProof` for Lean source. Doctor reports the locations and keeps the cycle data out of its JSON. Opaque `event` targets, `until` clauses, permissions, and timed prohibitions cannot be reduced to a strict order graph and emit `logic.temporal` for manual review.

## Repeated actions and limits

With `semantics` enabled, `doctor` runs `compileSequences` and `analyzeSequences` to compare frequency caps against explicit action counts and additive repeats.

| Pattern                                                           | How the analyzer handles it                                                               |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Explicit count exceeding a cap in one named interval              | Reports `semantic.frequencyConflict`                                                      |
| Earlier action followed by `again` in the same entry and interval | Links both premises, keeps their lower rank, and checks against the cap                   |
| Always-exceeded sequence versus guarded sequence                  | Reports `semantic.sequenceConflict` or `semantic.conditionalSequence`                     |
| Standalone exception sentence in the same paragraph               | Narrows the immediately preceding rule (`semantic.exception`) without granting permission |

With `Load Ada at most once per pass.`, the instruction `Load Ada twice in pass A.` exceeds the cap. One load in pass A and another in pass B respect it. Repeating an identical instruction adds no new duty. Adding `again` explicitly calls for another load.

## Binding identity and interpretations

A cap often names a role such as `reviewer`, while a sequence or table names an actor such as `Ada`. The analyzer never assumes they are the same entity. Without a reviewed binding, it reports `semantic.missingBinding`. Passing an entry in `bindings` confirms that identity for one `scope`, `action`, `actor`, and `object`.

Markdown workflow tables also distinguish `Usual order` from `Required order`. A usual order creates no duty by itself. Even under a required order, repeating an actor violates a once-per-pass cap only if the repeat requires a fresh load in the same pass. `analyzeInterpretations` keeps those competing readings explicit, `interpretationStatus` tests specific assumptions, and `frequencyViolation` finds the first violating index in a concrete trace.

```ts
import {
  analyzeInterpretations,
  compilePassages,
  interpretationStatus,
  readInstructionTables,
} from "@words-with-agents/prompts";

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
// "undetermined" "conditional_conflict" "compatible"
```

See [Analysis](/docs/prompts/analysis) for running these checks through `doctor`, and [CLI](/docs/prompts/cli) for the `--semantics` flag.
