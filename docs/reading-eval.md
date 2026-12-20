# Compare readers on the same skill

Annotate the compiled nodes before looking at model replies. Use the same input,
compiler settings and references for every run. Keep a separate set of skills
for the final comparison.

```ts
import {
  coordinateSkill,
  evaluateReadings,
  type ReadingReference,
  type ReadingRuntimeOptions,
} from "aunque"

const entry = {
  id: "draft",
  kind: "skill",
  text: `Publish the draft only when this draft is approved.
If urgent, publish the draft.
A draft is a work in progress.`,
  source: { path: "SKILL.md", line: 1, column: 1 },
  holes: 0,
}

const reference: ReadingReference[] = [
  {
    index: 0,
    expected: {
      action: "publish the draft",
      norm: "mustNot",
      conditions: [{ atom: "this draft is approved", positive: false, exception: false }],
    },
  },
  { index: 1, expected: null }, // The compiler already handles this order.
  { index: 2, expected: null }, // A fact should never produce a rule.
]

// Call only after authorizing both providers to read the entry.
export async function compare(reader: ReadingRuntimeOptions, otherClassifier: string) {
  const request = { ...reader, consent: true as const, cache: undefined }
  const single = await coordinateSkill(entry, { ...request, batchSize: 1 })
  const batch = await coordinateSkill(entry, { ...request, batchSize: 4 })
  const other = await coordinateSkill(entry, {
    ...request,
    batchSize: 4,
    models: { ...reader.models, classify: otherClassifier },
  })
  return evaluateReadings(reference, [single, batch, other])
}
```

The three reports follow the input order. Compare the first two to measure
batching and the last two to compare classifiers. A call to an independent
reviewer counts toward the total. Configure each model's tokenizer and limits
in the adapter. Token counts across providers do not directly measure price.

`coverage` is the fraction of expected proposals recovered with the same
action, modality and conditions. An exception marker and its polarity both
matter. A missing proposal counts as an omission even when the reader
abstained. A proposal at a node marked `expected: null` counts as
a false positive. The evaluator rejects duplicate, extra or missing indices.

`tokensPerFaithful` is available only when at least one proposal was expected,
all match and the run has no false positives or unfinished nodes. A reader
cannot improve its cost score by running out of budget before the negatives.
The reports contain counts and rates. Keep the original runs private.

The [offline example](../test/reading-proof.test.ts) uses fixed replies and
counts UTF-8 bytes to compare request sizes. It also checks the conflict on
an urgent, unapproved draft after explicit approval of the proposed rule.
Set `LEAN` to the Lean 4.35.0 executable to check the four scenarios and the
altered verdict. These checks cover the formalized cases. A human still has
to verify the interpretation of the text.
