# Test a hypothetical reading

`analyzeInterpretations` already compares the modeled cases locally. Use
`proposeHypotheses` to see which assumptions a provider would choose to stress a pair.
The provider sees abstract facts. It cannot infer the author's intent from the original prose.

```ts
import {
  analyzeInterpretations,
  compilePassages,
  proposeHypotheses,
  readInstructionTables,
} from "aunque";

const pairs = analyzeInterpretations(compilePassages(entry), readInstructionTables(entry));
const result = await proposeHypotheses(pairs, {
  consent: true,
  maxCalls: 2,
  async provide({ instructions, ...data }) {
    // Your client returns the raw response string, including any duplicate keys.
    return complete(instructions, JSON.stringify(data));
  },
});
```

Consent covers each call to the supplied callback up to `maxCalls`. Up to ten calls can
overlap, and after a callback error the rest go one at a time. The library sends
fixed English instructions, the pair kind, the available sequence readings and two IDs.
The IDs identify the guard (`pairs[index].source`) and sequence (`pairs[index].related`)
in this batch only. Paths, names, quotations, source text and local decisions stay local.
The caller controls the callback, including any network traffic and logs.

For a transition restricted by a prerequisite, a provider might return
`{"evidence":["guard-0","sequence-0"],"sequence":"binding","satisfied":false}`.
The local checker reports `conditional_conflict`. Change only `sequence` to `usual`
when that reading exists, and the same blocked transition is `compatible`.
For a repeated actor, replace `satisfied` with `"load":"fresh","pass":"same"`.
The other choices are `reuse` and `different`. Return JSON `null` to abstain.

Each item records its input index and state. Only `proposed` items carry a locally
computed status. No proposal adds rules, changes priority or settles a source ambiguity.
Settled cases and unmodeled pairs cost zero calls. A failed call, an abstention or an
invalid response consumes one call. The report omits raw replies and provider errors.
Text outside the parser's grammar produces no pair and gets no provider review.
