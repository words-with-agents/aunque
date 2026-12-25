---
title: Score a shorter prompt
description: Check edit fidelity, coverage, step order, and formal policy diffs before trusting token savings on a shorter prompt.
navigation:
  title: Score shorter prompts
  order: 7
  group: TypeScript
---

Check fidelity and coverage before counting savings ([quick start](/docs), Node.js 24+).

For scored edits, **fidelity** is the percentage of cases with matching expected and observed outcome sets, or `null` with none. **Density** (`per100`) counts retained facts and instructions per `100` tokens, staying `null` in `score(tokens, units, examples)` unless fidelity is `100`, at least one unit exists, and none are lost.

## Score edits

| Function | Behavior |
| --- | --- |
| `compareRevisions(before, after, options)` | Compares directives, approved facts, numbered step order, and unmatched wording |
| `checkRewrite(before, after)` | Lists sentences whose words no longer appear, or whose closest match lost a condition or a qualifier or added a strict word |
| `compactPrompt(source, options)` | Asks a reader for a shorter version of one file and returns it with those warnings |
| `checkPromptEdit(entry, replacement, options)` | Checks ordered facts and directives in one source, scope, rank, and branch. Recommends only faithful token savings. |
| `suggestShorterPrompt(entry, options)` | Strips leading `please` or `por favor`, capitalizes next letter, returns only recommended edits |
| `checkPromptMerge(entry, options, replacement?)` | Checks merging two adjacent English instructions (default ban, reviewed higher-ranked conditional permission) across four scope and condition cases |

Supply your model's tokenizer as `countTokens` (the example counts words).

```ts [example.mts]
import { checkPromptEdit, checkPromptMerge, score } from "aunque";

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
```

```sh
node example.mts
```

```text [Output]
true 1 true 100 { facts: 0, instructions: 10 }
```

Here the merge saves `1` word and removing `Please` from `Please read the draft.` passes, both recommended. One matching case and one retained instruction over `10` tokens yield `100` fidelity and `10` instructions per `100` tokens.

In `compareRevisions` and `aunque compare` (`auditRevision`), `before` and `after` count facts, instructions, and abstentions. Non-null `score` holds `fidelity`, `per100`, and `failed`/`lost` IDs (counts in `auditRevision`). Missing `tokens` (`--tokens`), moved steps, ambiguous matches, or abstentions leave `score` `null`. Unmatched originals emit `revision.removed`, and reordered numbered steps emit `revision.sequence`. `aunque compare` also runs `checkRewrite`, which reads any sentence, and warns with `revision.missing` and `revision.force`.

See [seven ways](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#review-the-seven-ways-and-test-a-shorter-edit) and [proposed merges](https://github.com/words-with-agents/aunque/blob/main/docs/reference.md#check-a-proposed-merge) for annotations and proposals.

## Compare policies

Function `comparePolicies(reference, candidate)` requires the same `action`, scenario IDs, and `inScope` flags, with all reference scenarios `clear` or `outside` (no gaps, leaks, or conflicts). Each `Example` compares expected and observed statuses and effective modalities.

Function `diffPolicies(reference, candidate)` lists changed scenario IDs in `witnesses` with `lost` and `added` outcomes, including status changes. Both `preserved` (none lost) and `noAdditions` (none added) must hold for equal outcome sets.

```ts [example.mts]
import { comparePolicies, diffPolicies, evaluate, type Policy } from "aunque";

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
```

```sh
node example.mts
```

```text [Output]
clear 2 false [ { id: 'approved', lost: [ 'may' ], added: [ 'mustNot' ] } ]
```

Dropping the higher-ranked permission leaves two cases, changing only `approved` (losing `may`, adding `mustNot`) while both decisions stay `clear`.

## Next

- [Keep a permission](/docs/permissions), failed merges and `revision.strengthened`
- [Commands](/docs/cli), `compare --tokens` and [`compact`](/docs/cli#suggest-a-shorter-file)
- [Coverage](/docs/coverage), `fidelity.pending` versus edit fidelity
