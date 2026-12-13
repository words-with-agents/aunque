import assert from "node:assert/strict";
import test from "node:test";
import { readGuard } from "../src/guards.ts";

function read(text: string) {
  return readGuard(
    {
      id: "guide",
      kind: "instructions",
      source: { path: "guide.md", line: 1, column: 1 },
      text,
      holes: 0,
    },
    text,
  );
}

test("a prerequisite prohibits outside the guard without granting anything inside", () => {
  for (const text of [
    "Only if reviewed, send the draft.",
    "Send the draft only when reviewed.",
    "Only when reviewed, then send the draft.",
  ]) {
    const rule = read(text);
    assert.ok(rule, text);
    assert.equal(rule.action, "send the draft");
    assert.equal(rule.norm, "mustNot");
    const [{ atom, positive, exception, start, end }] = rule.conditions;
    assert.deepEqual(
      { atom, positive, exception },
      { atom: "reviewed", positive: false, exception: false },
    );
    assert.equal(text.slice(start, end), atom);
  }
  assert.equal(read("Send the draft only if not blocked.")?.conditions[0].positive, true);
});

test("negates the whole prerequisite or exception and retains the force of ordinary commands", () => {
  for (const [text, norm, polarity, alternative, exception] of [
    ["If ready and not blocked, send.", "must", [true, false], false, false],
    ["Send when ready or not blocked.", "must", [true, false], true, false],
    ["Only when ready and not blocked, send.", "mustNot", [false, true], true, false],
    ["Send only if ready or not blocked.", "mustNot", [false, true], false, false],
    ["Never send unless ready and not blocked.", "mustNot", [false, true], true, true],
    ["Unless ready or not blocked, never send.", "mustNot", [false, true], false, true],
    ["When ready or not blocked, you may send.", "may", [true, false], true, false],
  ] as const) {
    const rule = read(text);
    assert.ok(rule, text);
    assert.equal(rule.norm, norm);
    assert.deepEqual(
      rule.conditions.map((c) => c.atom),
      ["ready", "blocked"],
    );
    assert.deepEqual(
      rule.conditions.map((c) => c.positive),
      polarity,
    );
    assert.deepEqual(
      rule.conditions.map((c) => text.slice(c.start, c.end)),
      ["ready", "not blocked"],
    );
    for (const c of rule.conditions) {
      assert.equal(c.anyOf, alternative ? 0 : undefined);
      assert.equal(c.exception, exception);
    }
  }
});

test("locates repeated atoms and explicit subjects without equating different objects", () => {
  const text = "Save 🧪 unless the task is ready and the job isn't ready and the task is ready.";
  const rule = read(text);
  assert.ok(rule);
  assert.deepEqual(
    rule.conditions.map((c) => [c.atom, c.positive, text.slice(c.start, c.end)]),
    [
      ["the task is ready", false, "the task is ready"],
      ["the job is ready", true, "the job isn't ready"],
      ["the task is ready", false, "the task is ready"],
    ],
  );
  assert.equal(rule.conditions[2].start, text.lastIndexOf("the task"));
  assert.deepEqual(
    read("Merge only if tests pass and CI succeeds.")?.conditions.map((c) => c.atom),
    ["tests pass", "CI succeeds"],
  );
});

test("abstains when conditions or commands are ambiguous", () => {
  for (const text of [
    "You may publish only when ready.",
    "Publish the draft subject to review only if ready.",
    "Publish only if approved and nothing fails.",
    "Publish only if the job is ready or nobody is available.",
    "You must publish only if approved.",
    "Only if ready, must publish the draft.",
    "Never forget to publish only if signed.",
    "Ask if ready or blocked.",
    "Check if approved and signed.",
    "If not verified and signed, publish.",
    "Never publish unless not verified or signed.",
    "Publish only if approved or if not.",
    "Publish only if approved or before.",
    "Publish only if ready and",
    "Review comments appear only if ready.",
    "Only if approved, publish the note then send the report.",
    "Never publish only if approved.",
    "Only if ready, you need not send.",
    "Only if ready, send it.",
    "Only if ready, publish the draft?",
    "Only if ready, publish the draft and send the report.",
    "Publish only if approved and send.",
    "Publish only if approved or signed and ready.",
    "Publish only if approved by them.",
    "Publish only if the draft is ready and signed.",
    "Publish only if they are ready.",
    "Publish only if approved unless paused.",
    "Publish only if not not ready.",
    "Read access is disabled only when offline.",
    "Publish only when {{ready}}.",
    "Publish only if ready or.",
    "Publish only if ready, unless blocked.",
    "Publish the draft when approved or if ready.",
    "Publish the draft and send the note only when ready.",
    "Publish if ready or signed?",
    "Publish only if ready or not.",
    "Publish only if approved. Send.",
    "Only if ready, send. Publish.",
    "Only if ready, send this.",
    "Only if ready, publish for each team.",
  ])
    assert.equal(read(text), undefined, text);
});
