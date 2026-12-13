import assert from "node:assert/strict";
import test from "node:test";
import { compilePassages, compileSequences, type Entry } from "../src/index.ts";

const entry = (text: string): Entry => ({
  text,
  id: "guide#body",
  kind: "instructions",
  source: { path: "guide.md", line: 8, column: 3 },
  holes: 0,
});

test("distinguishes an extra action from a restated requirement and cites its full guard", () => {
  const again = "If approved, load Ada again in pass A.";
  const first = "Load Ada once in pass A.";
  const text = "Save 🧪. " + first + " " + first + " " + again;
  const events = compileSequences(entry(text), { scope: "review", rank: 2 });
  assert.deepEqual(
    events.map((e) => e.additive),
    [false, false, true],
  );
  const event = events[2];
  assert.ok(event.kind === "occurrences");
  assert.deepEqual(event.counts, [{ id: "A", count: 1 }]);
  assert.deepEqual([event.action, event.object, event.per], ["load", "Ada", "pass"]);
  assert.deepEqual([event.scope, event.rank, event.entryId], ["review", 2, "guide#body"]);
  assert.deepEqual(event.conditions, [{ atom: "approved", positive: true, exception: false }]);
  assert.equal(text.slice(event.start, event.end), again);
  assert.deepEqual(event.source, { path: "guide.md", line: 8, column: 3 + text.indexOf(again) });
});

test("keeps the polarity and exception marker on limits, counts and extra actions", () => {
  const events = compileSequences(
    entry(
      [
        "Unless approved, load Ada at most once per pass.",
        "When not approved, load Ada twice in pass A.",
        "Load Ada once in pass A if not approved.",
        "Load Ada again in pass A unless not approved.",
      ].join("\n"),
    ),
  );
  assert.deepEqual(
    events.map((e) => [e.kind, e.additive, e.conditions]),
    [
      ["limit", false, [{ atom: "approved", positive: false, exception: true }]],
      ["occurrences", false, [{ atom: "approved", positive: false, exception: false }]],
      ["occurrences", false, [{ atom: "approved", positive: false, exception: false }]],
      ["occurrences", true, [{ atom: "approved", positive: true, exception: true }]],
    ],
  );
});

test("inherits supported heading and list conditions and stops at sibling headings", () => {
  const action = "Open Ben again in session B unless paused.";
  const text = [
    "## When requested",
    "If ready:",
    "- " + action,
    "## Next",
    "Open Ben once in session C.",
  ].join("\r\n");
  const [first, second] = compileSequences(entry(text));
  assert.deepEqual(first.conditions, [
    { atom: "requested", positive: true, exception: false },
    { atom: "ready", positive: true, exception: false },
    { atom: "paused", positive: false, exception: true },
  ]);
  assert.equal(first.source.line, 10);
  assert.equal(first.source.column, 3);
  assert.equal(text.slice(first.start, first.end), action);
  assert.deepEqual(second.conditions, []);
  assert.deepEqual(
    compilePassages(entry(text)).map((r) => r.source.line),
    [12],
  );
});

test("abstains on ambiguous continuations, unsupported guards and examples", () => {
  const action = "Load Ada again in pass A.";
  for (const text of [
    "Load Ada once in pass A and again in pass B.",
    "If approved and signed, load Ada again in pass A.",
    "If {{approved}}, load Ada again in pass A.",
    action + "\n{{dynamic}}",
    "If ready:\n- " + action + "\n  unless approved.",
    "## When ready\n- " + action + "\n  - unless approved.",
    "Load Ada again in pass A unless approved but paused.",
    "Load Ada again in pass A unless it.",
    "If ready, load Ada again in pass A unless paused.",
    "Load Ada again in pass A only if approved.",
    "## When ready or approved\n" + action,
    "If ready:\n- " + action + "\n  - unless approved.",
    "Never:\n- " + action,
    "For example:\n" + action,
    "~~~\n" + action + "\n~~~",
    "> " + action,
    "If `unknown`, load Ada again in pass A.",
  ])
    assert.deepEqual(compileSequences(entry(text)), [], text);
  assert.deepEqual(compileSequences({ ...entry(action), holes: 1 }), []);
  assert.deepEqual(compileSequences({ ...entry(action), kind: "skill", id: "x#description" }), []);
  assert.throws(() => compileSequences(entry(action), { rank: -1 }), RangeError);
});
