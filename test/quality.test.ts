import test from "node:test";
import assert from "node:assert/strict";
import { doctor } from "../src/doctor.ts";
import { compilePrompt } from "../src/compiler.ts";
import {
  checkPromptEdit,
  qualityRule,
  reviewWays,
  suggestShorterPrompt,
  type PromptReading,
} from "../src/quality.ts";

function input(text: string) {
  return { id: "café", kind: "prompt", source: { path: "x", line: 1, column: 1 }, holes: 0, text };
}

const fact = "The door opens at eight.";
const options = { facts: [fact], countTokens: (text: string) => text.trim().split(/\s+/).length };
const entry = input(
  [
    fact,
    "The sign could be wider.",
    "We usually print the hours.",
    "Use one line.",
    "Show Tuesday on two lines.",
  ].join("\n"),
);
const readings: PromptReading[] = [
  { node: 0, way: "essence" },
  { node: 0, way: "act", evidence: ["opening hours"] },
  { node: 1, way: "potency" },
  { node: 2, way: "habit", evidence: ["week 1", "week 2"] },
  { node: 3, way: "law", authority: "owner", scope: "door sign" },
  { node: 4, way: "accident" },
  {
    node: 4,
    way: "prudentialException",
    law: 3,
    case: "this Tuesday",
    reason: "break",
    approved: true,
  },
];

test("several readings can describe one passage without promoting a habit or possibility", () => {
  const compiled = compilePrompt(entry, options);
  const review = reviewWays(compiled, readings);
  assert.deepEqual(review.findings, []);
  assert.deepEqual(Object.values(review.counts), Array(7).fill(1));
  assert.equal(compiled.coverage.directive, 2);
  assert.equal(compiled.coverage.fact, 1);
  assert.throws(() => reviewWays(compiled, [...readings, readings[0]]), TypeError);
  assert.throws(() => reviewWays(compiled, [{ node: 5, way: "act" }]), TypeError);
});

test("Doctor reports missing evidence by source, with no free text in either report", () => {
  const reports: unknown[] = [];
  const rule = qualityRule(
    () => [
      { node: 0, way: "act" },
      { node: 2, way: "habit", evidence: ["same", " same "] },
      { node: 3, way: "law", authority: "owner" },
      { node: 4, way: "prudentialException", law: 3, case: "Tuesday", reason: "break" },
    ],
    (report) => reports.push(report),
  );
  const result = doctor([{ path: "owner.txt", text: entry.text }], { rules: [rule] });
  assert.deepEqual(
    result.diagnostics.filter((d) => d.rule).map((d) => d.source.line),
    [1, 3, 4, 5],
  );
  assert.doesNotMatch(JSON.stringify({ reports, result }), /same|owner|Tuesday|break/);
  const compiled = compilePrompt(entry);
  for (const change of [
    { law: 0 },
    { law: 4 },
    { reason: "" },
    { case: " " },
    { approved: false },
  ]) {
    const invalid = [...readings.slice(0, -1), { ...readings.at(-1)!, ...change }];
    assert.deepEqual(reviewWays(compiled, invalid).findings, [
      { node: 4, code: "ways.prudentialException" },
    ]);
  }
});

test("counts approved facts and directives separately with the supplied tokenizer", () => {
  const original = input(fact + "\nPlease read the draft.\nPor favor, guarda el informe.");
  const suggestion = suggestShorterPrompt(original, options);
  assert.ok(suggestion);
  assert.equal(suggestion.text, fact + "\nRead the draft.\nGuarda el informe.");
  assert.equal(suggestion.check.score?.fidelity, 100);
  assert.equal(suggestion.check.before.tokens, 14);
  assert.equal(suggestion.check.after.tokens, 11);
  assert.deepEqual(suggestion.check.score?.per100, { facts: 100 / 11, instructions: 200 / 11 });
  assert.equal(suggestShorterPrompt(input(suggestion.text), options), null);
  assert.throws(
    () => checkPromptEdit(original, suggestion.text, { ...options, countTokens: () => 0 }),
    RangeError,
  );
});

test("a shorter edit must preserve authority, force, conditions, timing and order", () => {
  for (const [before, after] of [
    ["Please do not publish.", "Publish."],
    ["Puedes omitir el título.", "Omite el título."],
    ["If approved, please publish.", "Publish."],
    ["Please publish unless offline.", "Publish."],
    ["Please always publish.", "Publish."],
    ["Please review before publishing.", "Review after publishing."],
    ["Please read. Save.", "Save. Read."],
    ["1. Please read.\n2. Save.", "1. Read.\n3. Save."],
    ["Please read. Read.", "Read."],
    [fact + "\nPlease read.", "Read."],
    ["Please read.", "Save."],
  ]) {
    const check = checkPromptEdit(input(before), after, options);
    assert.equal(check.recommend, false, before);
    assert.notEqual(check.score?.fidelity, 100, before);
    assert.ok(!check.score?.per100, before);
  }
  assert.equal(
    checkPromptEdit(input("Please publish."), "Publish.", { ...options, countTokens: () => 1 })
      .recommend,
    false,
  );
});

test("frequency modifiers are separate from words in actions and guards", () => {
  for (const [before, after] of [
    [
      "Always save the draft if the always-on service is ready.",
      "Save the draft if the always-on service is ready.",
    ],
    ["Always save the always-current draft.", "Save the always-current draft."],
    ["Siempre guarda el registro siempre vigente.", "Guarda el registro siempre vigente."],
    [
      "If the always-on service is ready, you must always save the draft.",
      "If the always-on service is ready, save the draft.",
    ],
    [
      "Always save the always-current draft before publishing.",
      "Save the always-current draft before publishing.",
    ],
  ]) {
    const check = checkPromptEdit(input(before), after, options);
    assert.equal(check.score?.fidelity, 0, before);
    assert.equal(check.score?.per100, null, before);
    assert.equal(check.recommend, false, before);
  }
  assert.equal(
    suggestShorterPrompt(input("Please always save the always-current draft."), options)?.text,
    "Always save the always-current draft.",
  );
});

test("shortening a list must preserve its nesting", () => {
  const before = input("- Please review the draft.\n  - Remove the appendix.\n- Publish the report.");
  const flattened = "- Review the draft.\n- Remove the appendix.\n- Publish the report.";
  const check = checkPromptEdit(before, flattened, options);
  assert.deepEqual(check.score?.lost, ["1"]);
  assert.equal(check.score?.per100, null);
  assert.equal(check.recommend, false);
  assert.equal(
    suggestShorterPrompt(before, options)?.text,
    "- Review the draft.\n  - Remove the appendix.\n- Publish the report.",
  );
});

test("shortening a list must preserve marker padding and item boundaries", () => {
  for (const [before, after] of [
    [
      "- Please review the draft.\n  - Remove the appendix.",
      "-  Review the draft.\n  - Remove the appendix.",
    ],
    ["- Please use YAML.\n\nSave the draft.", "- Use YAML. Save the draft."],
    ["1. Please use YAML.\n\n   Save the draft.", "1. Use YAML.\n\nSave the draft."],
  ]) {
    const original = input(before);
    const check = checkPromptEdit(original, after, options);
    assert.notEqual(check.score?.fidelity, 100, after);
    assert.equal(check.score?.per100, null, after);
    assert.equal(check.recommend, false, after);
    assert.equal(suggestShorterPrompt(original, options)?.check.recommend, true, before);
  }
});

test("unknown, excluded, interpolated and conflicting texts cannot earn a score", () => {
  for (const extra of [
    "There may be a problem.",
    "\n> Publish.",
    "\n~~~\nSave.\n~~~",
    "Read {{ data.body }}.",
    "Never publish.",
    "Review before saving. Save before reviewing.",
    "Do not move until Monday.",
  ]) {
    const original = input("Please publish. " + extra);
    const check = checkPromptEdit(original, "Publish. " + extra, options);
    assert.equal(check.score, null, extra);
    assert.equal(suggestShorterPrompt(original, options), null, extra);
  }
});

test("neither repeated units nor unverified readings earn a density", () => {
  const request = "Please read the draft.";
  const replacement = "Read the draft.";
  for (const repeated of [fact, "Save before publishing."]) {
    const suffix = "\n" + repeated + "\n" + repeated;
    const result = checkPromptEdit(input(request + suffix), replacement + suffix, options);
    assert.equal(result.score, null);
  }
  assert.equal(
    checkPromptEdit(input(request), replacement, {
      ...options,
      readings: [{ node: 0, way: "law" }],
    }).score,
    null,
  );
  assert.equal(
    checkPromptEdit(input(request), replacement, {
      ...options,
      readings: [{ node: 0, way: "law", scope: "weekly", authority: "editor" }],
    }).recommend,
    true,
  );
});
