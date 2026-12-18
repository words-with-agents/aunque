---
title: Keep a permission in a rewrite
description: Check candidate rewrites of a prohibition and conditional permission so shortening never creates a duty or policy gap.
navigation:
  title: Keep a permission
  order: 4
  group: Guides
---

Shortening a rule pair can turn an optional permission (`may`) into a mandatory duty (`must`) or a [policy gap](/docs/rules). Both `may` and `must` can give a clear decision, but only `may` leaves the action optional. Requires `aunque` on Node.js 24+ ([quick start](/docs)).

## Test three candidate merges

Start with one approved fact, a rank-`1` ban, and a rank-`2` permission on editor approval, where `inside.true` yields `clear` and `may`. Run `checkPromptMerge` on the default rewrite and two explicit candidates. Pass `reference` and `candidate` policies to `leanComparison` for two-way checks, and compare the two standalone conditional sentences with `compareRevisions`.

```ts [example.mts]
import { checkPromptMerge, compareRevisions, leanComparison } from "aunque";

const countWords = (text: string) => text.trim().split(/\s+/).length;
const fact = "The report is a PDF.";
const entry = {
  id: "report",
  kind: "prompt",
  holes: 0,
  source: { path: "report.md", line: 1, column: 1 },
  text: `${fact}\nYou must not publish the report.\nIf the editor approves, you may publish the report.`,
};
const options = {
  scope: "review",
  authority: "owner",
  rank: 1,
  facts: [fact],
  exceptions: [
    { action: "publish the report", when: "the editor approves", authority: "editor", rank: 2 },
  ],
  tokenizer: "words",
  countTokens: countWords,
};

const ok = checkPromptMerge(entry, options)!;
const duty = checkPromptMerge(
  entry,
  options,
  "Do not publish the report by default, but you must if the editor approves.",
)!;
const gap = checkPromptMerge(
  entry,
  options,
  "Do not publish the report unless the editor approves.",
)!;
const rev = compareRevisions(
  { ...entry, text: "If the editor approves, you may publish the report." },
  { ...entry, text: "If the editor approves, you must publish the report." },
  { tokens: 10 },
);

console.log(ok.recommend, duty.recommend, duty.decisions.witnesses);
console.log(gap.recommend, gap.decisions.witnesses);
console.log(
  rev.diagnostics.map((d) => d.code),
  leanComparison(duty.reference, duty.candidate).includes("= false"),
);
```

```sh
node example.mts
```

```text [Output]
true false [ { id: 'inside.true', lost: [ 'may' ], added: [ 'must' ] } ]
false [ { id: 'inside.true', lost: [ 'clear', 'may' ], added: [ 'gap' ] } ]
[ 'revision.strengthened' ] true
```

| Candidate line | `inside.true` | Witness diff | Recommended |
| --- | --- | --- | --- |
| `Do not publish the report by default, but you may if the editor approves.` | `clear`, `may` | None | Yes |
| `Do not publish the report by default, but you must if the editor approves.` | `clear`, `must` | Lost `may`, added `must` | No |
| `Do not publish the report unless the editor approves.` | `gap` | Lost `clear`, `may`, added `gap` | No |

Any mismatched merge gets neither a density nor a recommendation. `countWords` is illustrative here, so pass your model's tokenizer in real checks. Generating Lean source does not run Lean.

## Check the standalone sentences

Save only the two conditional sentences and run `compare`.

```md [original.md]
If the editor approves, you may publish the report.
```

```md [rewritten.md]
If the editor approves, you must publish the report.
```

```sh
npx aunque compare original.md rewritten.md
```

```json [Output]
{"before":{"facts":0,"instructions":1,"abstentions":0},"after":{"facts":0,"instructions":1,"abstentions":0},"score":null,"diagnostics":[{"code":"revision.strengthened","severity":"error","message":"A permission became a requirement.","source":{"file":2,"line":1,"column":1},"related":{"file":1,"line":1,"column":1}}]}
```

`revision.strengthened` flags a permission changed to a duty and exits `1`.

## Next

- [Rules and decisions](/docs/rules), read formal definitions of modalities, ranks, and gaps
- [Score a shorter prompt](/docs/edits), review fidelity, density, and token recommendations
- [Commands and exit codes](/docs/cli), inspect `compare` flags and exit codes
