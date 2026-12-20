---
title: Coverage and proof limits
description: Interpret coverage counters, `fidelity.pending`, unresolved passages, approval gates, and what generated Lean source checks.
navigation:
  title: Coverage and proofs
  order: 8
  group: Concepts
---

A clean conflict report covers only modeled rules. Check `coverage` and `fidelity.pending` before relying on zero diagnostics. Aunque reads English only; for any other language it warns with `compiler.language` and leaves the instructions unread.

The warning is heuristic. It requires at least 12 words of prose and reports the number of unresolved instructions.

```ts [example.mts]
import { analyzeProgram, compilePrompt, conflictProof } from "aunque";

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
console.log(
  program.diagnostics.map((d) => d.code),
  leanSource.includes("theorem case_"),
);
```

```sh
node example.mts
```

```text [Output]
{ directive: 2, fact: 0, excluded: 0, unresolved: 1, holes: 0 }
[ 'logic.conflict' ] true
```

Two directives enter logic checks while `Coordinate with ops.` contributes one unresolved passage. The check reports `logic.conflict` for an approved draft that is not ready. Calling `conflictProof` emits Lean source containing `theorem case_` for the first group.

## Coverage and `fidelity.pending`

Both `compilePrompt` and `doctor` return `coverage` alongside `diagnostics`.

| Field | What it counts |
| --- | --- |
| `coverage.directive` | Compiled directive nodes with a modality and conditions |
| `coverage.fact` | Otherwise unsupported, unguarded sentences matching caller-supplied approved `facts` |
| `coverage.excluded` | Skipped spans such as headings, examples, quotes, and code fences |
| `coverage.unresolved` | Passages the compiler could not classify safely |
| `coverage.holes` | Larger of extracted hole count and detected prompt placeholders |
| `fidelity.pending` | `doctor` count of directives awaiting independent review (distinct from [edit fidelity](/docs/edits)) |

Each diagnostic carries `code`, `severity` (`error` or `warning`), `message`, and `source`. An optional `related` location cites a second passage, and Doctor can add a `suggestion`.

## Unresolved passages and approval

In `Read the draft. Never publish it.`, the unresolved pronoun calls for `compiler.review` on the second sentence. Write `Never publish the draft.` if you meant the draft.

An unresolved passage can emit no warning and exit `0`. It concerns reading the text, while a [policy gap](/docs/rules) concerns an in-scope scenario.

Use [`doctor --triage`](/docs/cli#find-prerequisites-that-need-review) for a local queue. Model-assisted readers require `consent: true` before sharing text with your provider. Approval requires the original proposal, unchanged inputs, and a separate `approved: true` decision, consuming the proposal so it works once. See [single-passage review](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#ask-for-a-reading-of-one-unresolved-passage) and [coordinated readers](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#coordinate-several-readers).

## Proof source versus checked proofs

Generating Lean source does not check it. Run it through Lean to verify the modeled claim. Lean checks rely on the reading, domain, scope, and ranks chosen outside Lean, which remain human decisions. See [separate checks](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#check-the-reading-and-the-proof-separately) and [browser Worker verification](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#verify-a-witness-in-a-browser).

## Related

- [Rules and decisions](/docs/rules)
- [Check rules across files](/docs/analysis)
- [Score a shorter prompt](/docs/edits)
