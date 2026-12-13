---
title: Preserving permissions in rewrites
description: See how shortening a rule pair can turn an explicit permission into an obligation or a gap, and how to catch both offline.
navigation:
  title: Preserve permissions
  order: 12
  group: Examples
---

Tightening wording often looks harmless while quietly changing what an agent is allowed or required to do. Consider an original prompt with one fact, a default prohibition, and a higher-ranked conditional permission.

```text
The report is a PDF.
You must not publish the report.
If the editor approves, you may publish the report.
```

In scope when the editor approves (`inside.true`), the effective outcome is `clear` with `may`. The agent can still choose to wait.

## Three ways to shorten the pair

Compare three one-line rewrites against that original policy.

| Candidate line                                                               | Outcome in `inside.true` | Witness diff                        | Recommended |
| ---------------------------------------------------------------------------- | ------------------------ | ----------------------------------- | ----------- |
| `Do not publish the report by default, but you may if the editor approves.`  | `clear`, `may`           | None                                | Yes         |
| `Do not publish the report by default, but you must if the editor approves.` | `clear`, `must`          | Lost `may`, added `must`            | No          |
| `Do not publish the report unless the editor approves.`                      | `gap`                    | Lost `clear` and `may`, added `gap` | No          |

The second rewrite is internally consistent on its own, yet it turns a permission into a mandatory duty. The third rewrite removes the prohibition after approval without granting explicit permission, leaving a [policy gap](/docs/prompts/rules).

## Catch the change in TypeScript

`checkPromptMerge` checks all four scope and condition scenarios, withholds density and recommendation on any mismatch, and builds policies you can verify with `leanComparison`. `compareRevisions` catches the same strengthening directly on the prose and emits `revision.strengthened`.

```ts
import { checkPromptMerge, compareRevisions, leanComparison } from "@words-with-agents/prompts";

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
// true false [{ id: "inside.true", lost: ["may"], added: ["must"] }]
console.log(gap.recommend, gap.decisions.witnesses);
// false [{ id: "inside.true", lost: ["clear", "may"], added: ["gap"] }]
console.log(
  rev.diagnostics.map((d) => d.code),
  leanComparison(duty.reference, duty.candidate).includes("= false"),
);
// ["revision.strengthened"] true
```

On the command line, running `node dist/cli.js compare original.md rewritten.md` on that permission-to-obligation edit emits `revision.strengthened` with exit code `1`. See [Edits](/docs/prompts/edits) and [Audit](/docs/prompts/audit) for the scoring rules and CLI options.
