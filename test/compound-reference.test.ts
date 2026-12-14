import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeProgram,
  approveReference,
  coordinateReference,
  scan,
  type ReferenceRequest,
} from "../src/index.ts";

const first = "Review the draft.";
const second =
  "Publish it only when (tests pass or checks pass) and the draft is ready unless waived.";
const entry = {
  id: "p",
  kind: "prompt",
  holes: 0,
  source: { path: "rules.md", line: 9, column: 1 },
  text: first + " " + second,
};
const request: ReferenceRequest = {
  consent: true,
  compound: true,
  antecedentStart: 0,
  start: first.length + 1,
  maxCalls: 2,
  maxTokens: 4096,
  maxOutputTokens: 128,
  models: {
    plan: "plan",
    classify: "classify",
    escalate: "escalate",
    propose: "one",
    challenge: "two",
  },
  countTokens: (text) => text.length,
  provide: async () =>
    JSON.stringify({
      antecedent: "a",
      reference: "b",
      object: "the draft",
      pronoun: "it",
    }),
};

test("binds the pronoun only after both readers see the same two citations", async () => {
  for (const [options, status] of [
    [{ compound: false }, "ineligible"],
    [{ maxCalls: 1 }, "budget"],
  ] as const) {
    const r = await coordinateReference(entry, { ...request, ...options });
    assert.equal(r.status, status);
    assert.equal(r.usage.calls, 0);
  }
  const prefix = "Save the log.\n\n";
  const input = { ...entry, text: prefix + entry.text };
  const r = await coordinateReference(
    input,
    {
      ...request,
      antecedentStart: prefix.length,
      start: prefix.length + request.start,
      provide: async (task, limits) => {
        assert.deepEqual(task.evidence, { a: first, b: second });
        return request.provide(task, limits);
      },
    },
    { rank: 3 },
  );
  assert.equal(r.status, "proposed");
  assert.equal(r.usage.calls, 2);
  assert.throws(() => approveReference(r.proposal!, input, { approved: true }));
  const rule = approveReference(r.proposal!, input, { approved: true }, { rank: 3 });
  assert.equal(rule.action, "publish the draft");
  assert.equal(rule.norm, "mustNot");
  for (const c of rule.conditions) {
    assert.equal(second.slice(c.start, c.end), c.atom);
    assert.equal(c.exception, c.atom === "waived");
  }
  const group = analyzeProgram([rule]).groups[0];
  const atoms = group.atoms.map((p) => rule.conditions[p.condition].atom);
  assert.equal(group.decisions.length, 16);
  for (const [i, d] of group.decisions.entries()) {
    const holds = (atom: string) => !!(i & (1 << atoms.indexOf(atom)));
    const exempt =
      ((holds("tests pass") || holds("checks pass")) && holds("the draft is ready")) ||
      holds("waived");
    assert.equal(d.status, exempt ? "gap" : "clear");
  }
});

test("leading alternatives and the trailing exception have separate citations and groups", async () => {
  const b = "Only if (ready and not blocked) or approved, publish it unless paid and signed.";
  const input = { ...entry, text: first + " " + b };
  const r = await coordinateReference(input, request);
  assert.equal(r.status, "proposed");
  assert.deepEqual(
    r.proposal!.conditions.map((c) => [
      b.slice(c.start, c.end),
      c.atom,
      c.positive,
      c.exception,
      c.anyOf,
    ]),
    [
      ["ready", "ready", false, false, 0],
      ["not blocked", "blocked", true, false, 0],
      ["approved", "approved", false, false, undefined],
      ["paid", "paid", false, true, 2],
      ["signed", "signed", false, true, 2],
    ],
  );
});

test("uses the grouped state grammar for compound connector boundaries", async () => {
  const sentence = "Publish it only when (ready or active) unless pending and incomplete.";
  const input = { ...entry, text: first + " " + sentence };
  const result = await coordinateReference(input, request);
  assert.equal(result.status, "proposed");
  assert.equal(result.usage.calls, 2);
  const rule = approveReference(result.proposal!, input, { approved: true });
  assert.deepEqual(
    rule.conditions.map(({ atom, exception, start, end }) => [
      atom, exception, sentence.slice(start, end),
    ]),
    [
      ["ready", false, "ready"],
      ["active", false, "active"],
      ["pending", true, "pending"],
      ["incomplete", true, "incomplete"],
    ],
  );
});

test("keeps a previously supported pair before a separate instruction", async () => {
  const text =
    first +
    " Publish it only when the editor has approved the final copy.\nPublish the draft.\n\nPrivate appendix.";
  assert.equal((await coordinateReference({ ...entry, text }, request)).status, "proposed");
});

test("reads open as a grouped state in prerequisites and waivers", async () => {
  for (const [sentence, atom, positive, exception] of [
    [
      "Publish it only when (tests pass or checks pass) and the draft is open unless waived.",
      "the draft is open",
      false,
      false,
    ],
    ["Publish it only when (ready or signed) and open.", "open", false, false],
    [
      "Publish it only when (ready or signed) unless the draft is open.",
      "the draft is open",
      false,
      true,
    ],
  ] as const) {
    const input = { ...entry, text: first + " " + sentence };
    const result = await coordinateReference(input, request);
    assert.equal(result.status, "proposed", sentence);
    assert.equal(result.usage.calls, 2);
    const rule = approveReference(result.proposal!, input, { approved: true });
    const condition = rule.conditions.find((term) => term.atom === atom);
    assert.ok(condition, sentence);
    assert.equal(condition.positive, positive);
    assert.equal(condition.exception, exception);
    assert.equal(sentence.slice(condition.start, condition.end), atom);
  }
});

test("withholds compound readings with inconsistent capitalization of one atom", async () => {
  const input = {
    ...entry,
    text: first + " Publish it only when (the draft is open and tests pass) unless (the draft is OPEN or checks pass).",
  };
  const result = await coordinateReference(input, request);
  assert.equal(result.status, "ineligible");
  assert.equal(result.usage.calls, 0);
});

test("does not treat an action verb as a state outside the grouped allowlist", async () => {
  for (const [sentence, compound] of [
    ["Publish it only when open.", false],
    ["Publish it only when (ready or signed) and close.", true],
  ] as const) {
    const input = { ...entry, text: first + " " + sentence };
    const result = await coordinateReference(input, { ...request, compound });
    assert.equal(result.status, "ineligible", sentence);
    assert.equal(result.usage.calls, 0);
  }
});

test("withholds partial inputs and ambiguous compounds before sending either sentence", async () => {
  const p = first + " Publish it only if ";
  const [section] = scan([
    {
      path: "AGENTS.md",
      text: entry.text + "\n## Exceptions\nThis rule does not apply when blocked.",
    },
  ]).entries;
  for (const input of [
    section,
    ...[
      entry.text + "\n> [!NOTE]\n> Unless waived.",
      p + "(ready or signed) and yet.",
      p + "(ready or signed) and it is valid.",
      p + "(ready or signed) and the draft is valid.",
      p + "(not blocked or ready) and approved.",
      p + "(ready or signed) and approved unless waived unless late.",
      p + "ready or signed and approved.",
      p +
        "(ready and paid) or (late and pending) or (active and archived) or (verified and signed) unless waived.",
      p + "(".repeat(32) + "ready" + ")".repeat(32) + ".",
    ].map((text) => ({ ...entry, text })),
  ]) {
    const r = await coordinateReference(input, request);
    assert.equal(r.status, "ineligible", input.text);
    assert.equal(r.usage.calls, 0);
  }
});
