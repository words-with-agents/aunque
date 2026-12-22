# Annotating the reading benchmark

The benchmark scores Aunque's own reading of real instructions against rules
you annotate by hand. Run it with `pnpm bench --split dev`. Nothing here is
published: the package ships only `dist`.

## One case

A case is one line of `bench/data/<source>.jsonl`, written in English. See
`bench/schema.ts` for the exact shape.

- Annotate before you look at the parser's output. Run `pnpm bench` only
  after the file is done, or the gold copies the parser's mistakes.
- Record where the text came from: `repo`, `path`, `commit`, SPDX `license`
  and `url`. Text you wrote yourself uses `{ "origin": "authored" }`. Use text
  whose license lets you copy it.
- `split` is `dev` for tuning the reader and `test` for the final number. Do
  not tune on `test`.
- The test split is locked. Its files live in `bench/data/test`, nobody reads
  or edits them while tuning, and `pnpm bench:test` scores them only before a
  release. `pnpm bench` scores `dev` unless you pass `--split test`.
- Offsets are UTF-16 positions in `text`, end exclusive. Items must not
  overlap. Cover every rule, and mark each other sentence that looks like one
  with an `abstain` item.

## Rules

A rule has a `norm` (`must`, `mustNot`, `may`, `needNot`), an `action`, and
its `conditions`. A condition is the proposition that must hold, with
`positive: false` when the rule applies if it does not hold. Set
`exception: true` for `unless`. Conditions that share an `anyOf` number are
alternatives. Add `temporal` for before, after and until, and
`frequency: "always"` for a standing rule.

Give each rule a `shape`, as the next section says.

Every `action` and condition has a `text` and an `id`. Give the same `id` to
two phrasings of the same proposition in one case, and different ids to
propositions that merely sound alike. The scorer then checks identity without
requiring equal wording.

## Shape

`shape` says what a checker must remember to judge a rule. It is never scored.
Authored cases also have their own breakdown in the report.
The report shows how many rules fall in each shape, over every case and over
the real cases alone, so you can see how much of the benchmark needs more than
a norm on one action. Choose the simplest shape that still preserves the rule.
Ask in this order and stop at the first yes:

1. `static`: can you judge a violation from the present moment alone? The
   action is allowed or not, and each condition is a fact that is true or false
   now: what the user asked, what the file or system is, what a response says,
   what exists. A limit on the size of one thing (15 lines, 24 hours) is static.
2. `order`: do you also need to know that one named action did or did not
   happen before another? Before, after, until, and "confirm first" are order.
   Only the sequence matters, not how many times or with what outcome.
3. `count`: do you need how many times something happens? A cap, "once", "at
   most 2 repairs", "at every handoff", or a step that starts after N attempts.
4. `state`: does the answer depend on a result or status that later work can
   change? An approval that later work invalidates, a retry that depends on how
   an earlier attempt ended, a hand-off, a status that decides who may act, or
   a record of which items already appeared.

A rule that needs both order and count is `count`. When two careful readers
would pick different shapes, take the lower one only if it keeps the whole rule;
otherwise the higher. Judge the sentence the rule sits in: a step that starts
after a failure inherits what that sentence needs.

`shape` is required on the `dev` split. The locked `test` split may leave it
out, because nobody reads or edits it while tuning, so the shapes of its rules
are not annotated until a release check; a shape that is present is still
validated.

## What to abstain on

Mark text as `abstain` when no one could pin one rule on it. These are valid
answers, not gaps. Prefer abstaining to guessing when two careful readers
would disagree.

| Reason | Use it for |
| --- | --- |
| `ambiguous` | Two readings with different norms or guards |
| `question` | A question |
| `dynamic` | A rule that depends on state read at run time |
| `unsupported` | A rule outside what Aunque can express |
| `fact` | A statement about the world |
| `example` | Sample text, such as a quoted instruction |

## Conflicts

Cases read together as one file go in a group, declared on its first case:
`{ id, cases: [...], conflicts: [[{ case, item }, { case, item }]] }`. `item`
is the index in that case's `gold`. List every pair of rules that cannot both
hold. A case outside a group is read alone and expects no conflict. A group with an
empty `conflicts` list is a control: its rules look like a conflict but can all
hold, because they differ in object or condition, one grants a permission next
to a duty, one is an exception, or the order can be satisfied. Write the reason
in the case's `tags` (for example `control-exception`). A pair that phrases the
same action in different words gets the same action `id` in both cases.

`bench/data/dev-conflicts.jsonl` holds cases written for this. A case with a
`repo` source is text copied unchanged from a public file, and its conflict is
one a maintainer left in. Never edit real text to create a conflict. A case with
`{ "origin": "authored" }` is invented and is reported apart. Annotate conflicts
before running the parser on the cases, and do not change gold afterwards to
make the parser look better.

## Hard types

Tag an item with `tags` when it is one of: `nested-exception`, `any-of`,
`pronoun`, `inherited-scope`, `order`, `numeric-cap`. Tags are for slicing the
results later.

## What the numbers mean

A compiled node answers a gold item when their spans overlap by an
intersection over union of at least 0.5. Every rate shows its counts and a 95%
Wilson interval.

- Detection: precision and recall of rules.
- Structure, over detected rules: norm, action, order, frequency and the guard
  as a Boolean function once atoms are aligned by shared words. The scorer rejects
  comparisons above 16 distinct atoms. Actions and temporal targets must match
  after lowercasing, trimming and collapsing whitespace. Counters for a
  `must`/`mustNot` inversion, a dropped condition and a flipped exception.
  A condition the reader left inside the action ("use tabs in tests") costs
  the action and guard, but is not dropped.
- Identity: pairwise F1 over atoms and actions. A pair is the same proposition
  when the gold ids match. The checker treats it as the same only when the
  strings are equal, so a false merge and a missed merge are counted apart.
- Abstention: coverage is detected rules over gold rules. Selective precision
  is exact rules over all rules answered, and is the headline number. Correct
  abstention is the share of gold abstentions left unanswered. An unnecessary
  abstention is a gold rule the reader abstained on, by the reader's reason.
- Conflicts: pairs found against pairs in `groups`, with the counts split into
  real cases and authored ones. A group is real only when every case in it is.
  The gate holds conflict false positives from rising and conflicts found from
  falling.

## Scoring a model reader

The same annotations score a model that reads with the review prompt. The text
is cut into sentences, the model answers for each one, and a sentence becomes
a node over its own span. A gold rule that is only a clause of a longer
sentence cannot align, so the model's recall has a ceiling below the parser's.

```sh
node bench/run.ts --split dev --reader claude --record bench/readings/claude.jsonl
node bench/run.ts --split dev --replay bench/readings/claude.jsonl
```

`--reader claude` or `codex` uses the local subscription login and never an API
key. `--rounds 2` also records a second blind reading, and the report then adds
a column where a rule counts only when both readings match. `--limit 20` reads
the first 20 cases. A recording keeps the raw replies, so `--replay` scores it
with no network, and CI never calls a model. A call that fails or returns an
invalid reply makes the whole case abstain. Model readings use the `dev` split
only.
