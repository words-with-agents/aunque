import assert from "node:assert/strict";
import test from "node:test";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { readPromptMeaning, comparePromptMeaning, type Entry } from "../src/index.ts";

const fact = "The report is a PDF.";
const ban = "You must not publish the report.";
const permission = "If the editor approves, you may publish the report.";
const original = `${fact}\n${ban}\n${permission}`;
const merged = `${fact}\nDo not publish the report by default, but you may if the editor approves.`;
const entry = (text: string): Entry => ({
  text,
  kind: "prompt",
  id: "p",
  holes: 0,
  source: { path: "report.txt", line: 7, column: 3 },
});
const exception = {
  action: "publish the report",
  when: "the editor approves",
  authority: "editor",
  rank: 2,
};
const options = {
  facts: [fact],
  scope: "review",
  authority: "owner",
  rank: 1,
  exceptions: [exception],
};
const read = (text: string) => readPromptMeaning(entry(text), options);
const checks = {
  tokenizer: "gpt-tokenizer@3.4.0/o200k_base",
  countTokens: (text: string) => encode(text).length,
  caseIds: ["pending", "approved"],
  examples: [
    { id: "pending", expected: ["mustNot"], observed: ["mustNot"] },
    { id: "approved", expected: ["may"], observed: ["may"] },
  ],
};

test("a reviewed exception keeps its source and authority across a shorter sentence", () => {
  const before = read(original);
  const after = read(merged);
  const [, base, rule] = after.units;
  assert.equal(rule.kind, "instruction");
  assert.equal(rule.exceptionTo, base.key);
  assert.equal(rule.authority, "editor");
  assert.equal(rule.rank, 2);
  assert.deepEqual(rule.conditions, [
    { atom: exception.when, key: "editor approves", positive: true, exception: false },
  ]);
  assert.deepEqual(rule.cites, base.cites);
  assert.equal(rule.cites[0].source.line, 8);
  assert.equal(rule.cites[0].quote, merged.slice(fact.length + 1));
  assert.deepEqual(after.coverage, { modeled: 2, total: 2, holes: 0 });
  const result = comparePromptMeaning(before, after, checks);
  assert.deepEqual(
    [result.before.tokens, result.after.tokens, result.saved, result.charactersSaved],
    [24, 22, 2, 11],
  );
  assert.equal(result.fidelity, 100);
  assert.deepEqual(result.density, {
    per100Tokens: { facts: 100 / 22, instructions: 200 / 22 },
    per100Characters: { facts: 100 / 94, instructions: 200 / 94 },
  });
});

test("deduplicates meaning while retaining each UTF-16 span, even after an astral character", () => {
  const title = "The label is 🍐.";
  const text = `${title}\r\n${title}\r\n${ban}\r\n${ban}`;
  const result = readPromptMeaning(entry(text), { ...options, facts: [title] });
  assert.deepEqual(
    result.units.map((u) => u.cites.length),
    [2, 2],
  );
  for (const unit of result.units)
    for (const cite of unit.cites) assert.equal(text.slice(cite.start, cite.end), cite.quote);
  assert.equal(result.units[0].cites[0].source.column, 3);
  assert.equal(result.units[1].cites[0].source.line, 9);
  const check = comparePromptMeaning(result, result, checks);
  assert.equal(check.after.characters, text.length - 2);
  assert.equal(check.after.instructions, 1);
  assert.equal(check.density?.per100Characters.facts, 100 / (text.length - 2));
});

test("behavioral fidelity alone cannot compensate for missing, added or reordered units", () => {
  const before = read(original);
  for (const text of [
    merged.slice(fact.length + 1),
    merged + "\nRead the draft.",
    `${fact}\n${permission}\n${ban}`,
  ]) {
    const result = comparePromptMeaning(before, read(text), checks);
    assert.equal(result.fidelity, 100, text);
    assert.equal(result.density, null, text);
  }
  for (const delta of [{ scope: "draft" }, { authority: "reviewer" }, { rank: 0 }]) {
    const after = readPromptMeaning(entry(original), { ...options, ...delta });
    assert.equal(comparePromptMeaning(before, after, checks).density, null);
  }
  const short = read(fact + "\nDo not publish the report.");
  const loss = comparePromptMeaning(before, short, {
    ...checks,
    examples: [checks.examples[0], { ...checks.examples[1], observed: ["mustNot"] }],
  });
  assert.equal(loss.after.tokens, 12);
  assert.equal(loss.fidelity, 50);
  assert.equal(loss.density, null);
  assert.equal(
    comparePromptMeaning(before, read(merged.replace("may", "must")), checks).density,
    null,
  );
});

test("abstains on unsupported passages, code branches and unreviewed precedence", () => {
  const before = read(original);
  for (const extra of [
    "What now?",
    "Read {{data}}.",
    "Read the draft before publishing.",
    "Always read files.",
    "Read. Save.",
    "1. Publish.",
    "> Save.",
    "~~~\n" + merged + "\n~~~",
  ]) {
    const after = read(merged + "\n" + extra);
    assert.ok(after.coverage.total > after.coverage.modeled, extra);
    assert.equal(comparePromptMeaning(before, after, checks).fidelity, null, extra);
    assert.equal(comparePromptMeaning(after, before, checks).density, null, extra);
  }
  for (const change of [{ holes: 1 }, { branches: [{ source: entry("").source, when: true }] }]) {
    const after = readPromptMeaning({ ...entry(merged), ...change }, options);
    assert.equal(comparePromptMeaning(before, after, checks).density, null);
  }
  for (const exceptions of [[], [{ ...exception, rank: 1 }]]) {
    const unresolved = readPromptMeaning(entry(merged), { ...options, exceptions });
    assert.ok(unresolved.diagnostics.some((d) => d.code === "logic.conflict"));
    assert.equal(comparePromptMeaning(unresolved, unresolved, checks).density, null);
  }
  assert.throws(() =>
    readPromptMeaning(entry(merged), { ...options, exceptions: [exception, exception] }),
  );
});

test("requires explicit tokenization and a complete set of independent cases", () => {
  const before = read(original);
  const check = (patch: Partial<typeof checks>) =>
    comparePromptMeaning(before, before, { ...checks, ...patch });
  for (const examples of [
    [],
    checks.examples.slice(1),
    [checks.examples[0], { id: "extra", expected: ["may"], observed: ["may"] }],
  ]) {
    assert.equal(check({ examples }).density, null);
  }
  assert.equal(check({ caseIds: [], examples: [] }).density, null);
  for (const expected of [[], ["outside"]]) {
    assert.equal(
      check({ caseIds: ["draft"], examples: [{ id: "draft", expected, observed: expected }] })
        .density,
      null,
    );
  }
  assert.throws(() => check({ examples: [checks.examples[0], checks.examples[0]] }));
  assert.throws(() => check({ caseIds: ["pending", "pending"] }));
  assert.throws(() => check({ tokenizer: " " }));
  assert.throws(() => check({ countTokens: () => 0 }));
});

test("preserves the position of a repeated step", () => {
  const before = read("Read files.\nSave files.\nRead files.");
  const after = read("Read files.\nRead files.\nSave files.");
  const result = comparePromptMeaning(before, after, checks);
  assert.equal(result.sameUnits, true);
  assert.equal(result.sameOrder, false);
  assert.equal(result.density, null);
});

test("keeps an expanded ban before its exception even when the exception repeats", () => {
  const after = read(`${permission}\n${merged.slice(fact.length + 1)}`);
  const preserved = comparePromptMeaning(
    read(`${permission}\n${ban}\n${permission}`),
    after,
    checks,
  );
  assert.equal(preserved.sameOrder, true);
  assert.notEqual(preserved.density, null);

  const reordered = comparePromptMeaning(
    read(`${permission}\n${permission}\n${ban}`),
    after,
    checks,
  );
  assert.equal(reordered.sameUnits, true);
  assert.equal(reordered.sameOrder, false);
  assert.equal(reordered.density, null);
});

test("keeps literal operands and qualifiers that the clause parser normalizes", () => {
  for (const [source, edit] of [
    ["Read src/**/README.", "Read src//README."],
    ["Print exactly A  B.", "Print exactly A B."],
    ["Print the word please.", "Print the word."],
    ["Print the word!", "Print the word."],
    ["Print exactly A.", "Print exactly a."],
    ["You must not print the word please.", "Do not print the word."],
    ["If the editor  approves, you may publish the report.", permission],
  ]) {
    const before = read(source);
    const after = read(edit);
    assert.equal(before.units.length, 1, source);
    assert.equal(comparePromptMeaning(before, after, checks).density, null, source);
    assert.notEqual(before.units[0].key, after.units[0].key, source);
  }
});

test("explicit fallbacks keep opposite guards without a higher-ranked exception", () => {
  const condition = { ...exception, when: "approved", rank: options.rank };
  for (const exceptions of [undefined, [condition], [exception]]) {
    for (const norm of ["may", "must"]) {
      for (const text of [
        `If approved, you ${norm} publish the report. Otherwise, do not.`,
        `You ${norm} publish the report if approved; if not, you must not publish the report.`,
        `You ${norm} publish the report if approved, otherwise do not.`,
      ]) {
        const result = readPromptMeaning(entry(text), { ...options, exceptions });
        assert.deepEqual(result.diagnostics, [], text);
        assert.equal(result.coverage.modeled, 1, text);
        const [negative, positive] = result.units;
        assert.equal(negative.kind, "instruction");
        assert.equal(positive.kind, "instruction");
        assert.equal(negative.norm, "mustNot");
        assert.equal(positive.norm, norm);
        assert.deepEqual(negative.conditions, [
          { atom: "approved", positive: false, exception: false },
        ]);
        assert.deepEqual(positive.conditions, [
          { atom: "approved", positive: true, exception: false },
        ]);
        assert.equal(positive.exceptionTo, undefined);
        assert.equal(positive.authority, exceptions?.[0] === condition ? "editor" : "owner");
      }
    }
  }
});
