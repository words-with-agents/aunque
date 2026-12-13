---
title: Coverage and proofs
description: Interpret coverage counts, diagnostics, and unresolved spans, and see what generated Lean proofs check versus human review.
navigation:
  title: Coverage and proofs
  order: 4
  group: Concepts
---

Zero conflict diagnostics do not guarantee that a prompt is consistent. The prompt compiler recognizes a controlled subset of English, Spanish, and Markdown instructions. Anything outside that grammar stays unresolved, so a dropped directive can hide a real contradiction.

## Coverage and diagnostics

Both `compilePrompt` and `doctor` report a `coverage` summary alongside `diagnostics`.

| Counter      | What it tracks                                                         |
| ------------ | ---------------------------------------------------------------------- |
| `directive`  | Sentences compiled into formal rules with modality and conditions      |
| `fact`       | Standalone sentences matching caller-supplied approved `facts`         |
| `excluded`   | Examples, quoted blocks, code fences, and headings excluded from rules |
| `unresolved` | Passages the compiler could not classify safely                        |
| `holes`      | Dynamic interpolation placeholders from source extraction              |

A diagnostic has a `code`, a `severity` (`error` or `warning`), a `message`, and a `source` location. A second location in `related` points to the other passage. A conflict can include a `witness`, a concrete assignment of conditions that makes the rules clash. Doctor uses file numbers in place of paths and may add a `suggestion`.

## Reviewing unresolved spans

Consider `Read the draft. Never publish it.` The compiler recognizes the first action. Resolving “it” would require a guess about its object, so Doctor flags the second sentence with `compiler.review`. If you meant the draft, write `Never publish the draft.` and check again.

Inspect `coverage.unresolved` even when the command exits with status 0. A passage can remain unresolved without generating a warning. A missing rule in the compiled input and a [gap in a policy](/docs/prompts/rules) are different problems.

For a local review queue, use [`doctor --triage`](/docs/prompts/cli#find-prerequisites-that-need-review). The optional model-assisted functions require consent before sending text to the provider you configure.

| Function                 | Text supplied for review                    | Approval                                  |
| ------------------------ | ------------------------------------------- | ----------------------------------------- |
| `proposeDirective`       | One independent unresolved instruction      | `approveDirective`                        |
| `coordinatePrerequisite` | One eligible sentence with a prerequisite   | `approveDirective` for an agreed proposal |
| `coordinateReference`    | Two adjacent sentences to resolve a pronoun | `approveReference`                        |

Consent to share text and approval of a proposed rule are separate decisions. Review the cited passages before accepting a proposal. Each approval requires the original input and works once.

## What Lean proves

Functions such as `leanCheck`, `leanComparison`, `conflictProof`, and `cycleProof` emit standalone Lean 4 files, and `@words-with-agents/prompts/wasm` provides `checkLeanWasm` for a caller-supplied browser worker. Generated proofs contain only numeric indices, boolean flags, and fixed theorems, with no prompt text or identifiers.

```ts
import { analyzeProgram, compilePrompt, conflictProof } from "@words-with-agents/prompts";

const compiled = compilePrompt({
  id: "release",
  kind: "instructions",
  holes: 0,
  source: { path: "release.md", line: 1, column: 1 },
  text: "If approved, publish the draft.\nNever publish the draft unless ready.\nCoordinate with ops.",
});
const program = analyzeProgram(compiled.nodes);
const leanSource = conflictProof(program.groups[0]);

console.log(compiled.coverage);
// { directive: 2, fact: 0, excluded: 0, unresolved: 1, holes: 0 }
console.log(
  program.diagnostics.map((d) => d.code),
  leanSource.includes("theorem case_"),
);
// ["logic.conflict"] true
```

Here the conflicting case is a draft that is approved but not ready. The last line contributes to `unresolved` and plays no part in the proof.

The example generates Lean source. Run it through a Lean checker to verify that the finite decision table, set inclusion between two policies, or strict inequality cycle holds under the compiled rules. TypeScript and the human reviewer still own the prose interpretation, scenario domain, scope boundaries, and priority ranks. See [Analysis](/docs/prompts/analysis) for configuring checks and [Edits](/docs/prompts/edits) for scoring revisions.
