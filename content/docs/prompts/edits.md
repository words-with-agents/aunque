---
title: Edits and fidelity
description: Score prompt rewrites, check token-saving edits and merges, and validate human evidence annotations with reviewWays.
navigation:
  title: Edits and merges
  order: 8
  group: TypeScript
---

Shortening a prompt only helps if its facts, obligations, and permissions survive intact. The edit and scoring APIs measure fidelity before reporting token density.

## Score revisions and edits

`score(tokens, units, examples)` computes `fidelity` as the percentage of cases whose observed and expected outcome sets match, or `null` when no cases are supplied. It returns `per100` (`facts` and `instructions` per 100 tokens) only when `fidelity` is 100, at least one unit is present, and zero units are lost.

| Function                                         | What it checks                                                                                                  |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `compareRevisions(before, after, options)`       | Matches directives and approved facts, checks numbered step order, and flags unmatched wording                  |
| `checkPromptEdit(entry, replacement, options)`   | Verifies slot-ordered directives and facts in the same scope and recommends only if tokens drop                 |
| `suggestShorterPrompt(entry, options)`           | Removes leading `please` or `por favor` and returns a suggestion only when `checkPromptEdit` recommends it      |
| `checkPromptMerge(entry, options, replacement?)` | Tests merging a default ban and higher-ranked conditional permission against all four scope and condition cases |

Supply your target model's real tokenizer to `countTokens`. The example below uses a simple local word counter so it runs standalone without extra dependencies.

```ts
import { checkPromptEdit, checkPromptMerge, score } from "@words-with-agents/prompts";

const countWords = (text: string) => text.trim().split(/\s+/).length;
const entry = {
  id: "report",
  kind: "prompt",
  holes: 0,
  source: { path: "report.txt", line: 1, column: 1 },
  text: "The report is a PDF.\nYou must not publish the report.\nIf the editor approves, you may publish the report.",
};

const merge = checkPromptMerge(entry, {
  scope: "review",
  authority: "policy",
  rank: 1,
  facts: ["The report is a PDF."],
  exceptions: [
    { action: "publish the report", when: "the editor approves", authority: "editor", rank: 2 },
  ],
  tokenizer: "words",
  countTokens: countWords,
});

const edit = checkPromptEdit({ ...entry, text: "Please read the draft." }, "Read the draft.", {
  countTokens: countWords,
});
const summary = score(
  10,
  [{ id: "U1", kind: "instruction", kept: true }],
  [{ id: "approved", expected: ["clear", "may"], observed: ["clear", "may"] }],
);

console.log(merge?.recommend, merge?.check.saved, edit.recommend, summary.fidelity, summary.per100);
// true 1 true 100 { facts: 0, instructions: 10 }
```

For model-assisted rewrites, `proposePromptMerge` requires explicit consent and the exact UTF-16 slice of the two lines, and `approvePromptMerge` confirms the unchanged recommendation once. See [Permissions](/docs/prompts/permissions) for a full walkthrough of a failed merge.

## Check human evidence annotations

`reviewWays(compiled, readings)` checks human annotations across the seven readings (`essence`, `accident`, `potency`, `act`, `habit`, `law`, and `prudentialException`). It verifies that `act` cites evidence, `habit` cites at least two distinct job IDs, `law` names an `authority` and `scope`, and `prudentialException` points to an annotated `law` with a `case`, `reason`, and `approved` set to `true`. Wrap it in `qualityRule` to run inside `doctor`. Readings verify structural completeness and never raise a directive's authority.

```ts
import { compilePrompt, reviewWays } from "@words-with-agents/prompts";

const compiled = compilePrompt({
  id: "sign",
  kind: "prompt",
  holes: 0,
  source: { path: "sign.txt", line: 1, column: 1 },
  text: "Use one line.\nShow Tuesday on two lines.",
});

const review = reviewWays(compiled, [
  { node: 0, way: "law", authority: "owner", scope: "door sign" },
  { node: 1, way: "prudentialException", law: 0, case: "Tuesday", reason: "break" },
]);

console.log(review.findings);
// [{ node: 1, code: "ways.prudentialException" }]
```
