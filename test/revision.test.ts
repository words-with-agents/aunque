import test from "node:test";
import assert from "node:assert/strict";
import { compareRevisions } from "../src/revision.ts";
import { analyzeClauses } from "../src/clauses.ts";

const entry = (text: string, path = "after") => ({
  text,
  id: "private-name",
  kind: "prompt",
  holes: 0,
  source: { path, line: 3, column: 7 },
});

const compare = (a: string, b: string) =>
  compareRevisions(entry(a, "before"), entry(b), { tokens: 10 });

test("distinguishes a hardened permission, a reversed ban and an ordinary modality change", () => {
  for (const [a, b, code] of [
    ["You may omit the notes.", "You must omit the notes.", "strengthened"],
    ["Never publish the report.", "Publish the report.", "inverted"],
    ["Publish the report.", "Do not publish the report.", "inverted"],
    ["You must read the form.", "You may read the form.", "modality"],
  ]) {
    const result = compare(a, b);
    assert.deepEqual(
      result.diagnostics.map((d) => d.code),
      ["revision." + code],
    );
    assert.deepEqual(result.diagnostics[0].source, entry(b).source);
    assert.deepEqual(result.diagnostics[0].related, entry(a, "before").source);
    assert.equal(result.score?.fidelity, 0);
    assert.equal(result.score?.per100, null);
  }
});

test("matches multiple clauses by scope instead of order", () => {
  const x = "If approved, publish the form.";
  const y = "If blocked, do not publish the form.";
  const same = compare(x + "\n" + y, y + "\n" + x);
  assert.deepEqual(same.diagnostics, []);
  assert.equal(same.score?.fidelity, 100);
  assert.deepEqual(same.score?.per100, { facts: 0, instructions: 20 });
  const changed = compare(
    x + "\n" + y,
    "If blocked, publish the form.\nIf approved, do not publish the form.",
  );
  assert.deepEqual(
    changed.diagnostics.map((d) => d.code),
    ["revision.inverted", "revision.inverted"],
  );
  assert.equal(changed.diagnostics[0].related?.line, 3);
  assert.equal(changed.diagnostics[0].source.line, 4);
  const unknown = compare(
    x + "\n" + y,
    "If ready, publish the form.\nIf cancelled, publish the form.",
  );
  assert.ok(unknown.diagnostics.every((d) => d.code === "revision.ambiguous" && !d.related));
  assert.equal(unknown.diagnostics.length, 4);
  assert.equal(unknown.score, null);
});

test("tracks omissions, new instructions and duplicates independently", () => {
  const result = compare("Run tests.\nRead the form.", "Run tests.\nRun tests.\nDelete the form.");
  assert.deepEqual(result.diagnostics.map((d) => d.code).sort(), [
    "revision.added",
    "revision.removed",
    "revision.repeated",
  ]);
  const duplicate = result.diagnostics.find((d) => d.code === "revision.repeated");
  assert.equal(duplicate?.source.line, 4);
  assert.equal(duplicate?.related?.line, 3);
  assert.equal(result.score?.per100, null);
  assert.equal(result.score?.lost.length, 1);
  assert.equal(result.after.instructions, 2);
  assert.equal(compare("Run tests.", "Run tests.\nRun tests.").score?.per100?.instructions, 10);
});

test("preserves explicit exceptions and detects edits to guards", () => {
  for (const [a, b, code] of [
    ["Publish the form unless blocked.", "Publish the form.", "exception"],
    ["Unless in doubt, publish the report.", "Publish the report.", "exception"],
    ["If allowed, publish the report.", "If not allowed, publish the report.", "condition"],
    ["Read the report.", "If needed, read the report.", "condition"],
  ]) {
    const result = compare(a, b);
    assert.deepEqual(
      result.diagnostics.map((d) => d.code),
      ["revision." + code],
    );
    assert.equal(result.score?.per100, null);
  }
});

test("distinguishes edits to conditions from edits to exceptions on the same instruction", () => {
  const original = "If ready, publish the form unless blocked.";
  for (const [revised, codes] of [
    ["If approved, publish the form unless blocked.", ["revision.condition"]],
    ["If ready, publish the form unless delayed.", ["revision.exception"]],
    ["If approved, publish the form unless delayed.", ["revision.condition", "revision.exception"]],
    ["Unless blocked, publish the form if ready.", []],
  ] as const) {
    const result = compare(original, revised);
    assert.deepEqual(result.diagnostics.map(({ code }) => code), codes);
    assert.equal(result.score?.fidelity, codes.length ? 0 : 100);
  }
});

test("only caller-confirmed facts count, and deleting one suppresses density", () => {
  const fact = "The catalog has twelve entries.";
  const base = entry(fact + "\nReview the text.", "before");
  const revised = entry("Review the text.\n" + fact);
  assert.equal(compareRevisions(base, revised, { tokens: 9 }).score, null);
  const options = { tokens: 20, facts: [fact] };
  const compared = compareRevisions(base, revised, options);
  assert.deepEqual(compared.before, { facts: 1, instructions: 1, abstentions: 0 });
  assert.deepEqual(compared.score?.per100, { facts: 5, instructions: 5 });
  const loss = compareRevisions(base, entry("Review the text."), options);
  assert.equal(loss.score?.fidelity, 50);
  assert.equal(loss.score?.per100, null);
  assert.equal(loss.diagnostics[0].code, "revision.removed");
  assert.doesNotMatch(JSON.stringify(loss), /catalog|private-name/);
});

test("unknown, skipped and dynamic content disqualifies both versions", () => {
  for (const hidden of [
    "Only if ready, send a message.",
    "This is unclassified.",
    "```\nPublish the form.\n```",
    "Example: Publish the form.",
    "`Never send it.`",
    "Send {{…}}.",
    "# Draft",
  ]) {
    const raw = "Run tests.\n" + hidden;
    for (const [a, b] of [
      [raw, "Run tests."],
      ["Run tests.", raw],
    ]) {
      const result = compare(a, b);
      assert.equal(result.score, null);
      assert.ok(result.diagnostics.some((d) => d.code === "revision.unclassified"));
    }
  }
  assert.equal(compare("Run tests. Example: Read a sample.", "Run tests.").score, null);
  const same = entry("Run tests.");
  assert.equal(compareRevisions(same, { ...same, holes: 1 }, { tokens: 1 }).score, null);
});

test("numbered and bold instructions preserve origin, only the caller supplies tokens", () => {
  const original = entry("1. **Run tests.** Read the report.", "before");
  const revised = entry("1. **Run tests.** Never read the report.");
  const result = compareRevisions(original, revised);
  assert.equal(result.score, null);
  assert.deepEqual(
    result.diagnostics.map(({ code, source, related }) => [code, source.column, related?.column]),
    [["revision.inverted", 25, 25]],
  );
  assert.equal(compareRevisions(original, revised, { tokens: 9 }).score?.fidelity, 50);
  assert.throws(() => compareRevisions(original, revised, { tokens: 0 }), RangeError);
});

test("endColumn is exclusive for instructions and abstentions on the original line", () => {
  const source = entry("- **Run tests.** Maybe later.\r\nOpen the file.");
  const { clauses, abstentions } = analyzeClauses(source);
  assert.deepEqual(
    clauses.map((c) => [c.source.column, c.endColumn]),
    [
      [11, 23],
      [1, 15],
    ],
  );
  assert.deepEqual(
    abstentions.map((c) => [c.source.column, c.endColumn]),
    [[24, 36]],
  );
});

test("numbered steps retain order while unordered checks can move freely", () => {
  const x = "Check the report.",
    y = "Publish the report.";
  const moved = compare("1. " + x + "\n2. " + y, "1. " + y + "\n2. " + x);
  assert.equal(moved.score, null);
  assert.deepEqual(
    moved.diagnostics.map((d) => [d.code, d.severity, d.source.path, d.source.line]),
    [["revision.sequence", "warning", "after", 3]],
  );
  assert.equal(compare("1. " + x + "\n2. " + y, "1. " + x + "\n2. " + y).score?.fidelity, 100);
  assert.equal(compare("- " + x + "\n- " + y, "- " + y + "\n- " + x).score?.fidelity, 100);
  assert.equal(compare("1. " + x + "\n2. " + y, x + "\n" + y).score, null);
});

test("removing the numbering from a lone step withholds the score", () => {
  const result = compare("1. Run tests.", "Run tests.");
  assert.equal(result.score, null);
  assert.deepEqual(
    result.diagnostics.map(({ code, severity, source }) => [code, severity, source.path]),
    [["revision.sequence", "warning", "before"]],
  );
  assert.equal(compare("1. Run tests.", "1. Run tests.").score?.fidelity, 100);
});

test("changes to unparsed cues are review locations, never proven differences", () => {
  for (const [a, b, code] of [
    ["Before publication, review the draft.", "After publication, review the draft.", "timing"],
    ["If signed and verified, publish it.", "If signed or verified, publish it.", "guard"],
    [
      "Never publish the report before approval.",
      "Never publish the report after approval.",
      "constraint",
    ],
  ]) {
    const result = compare(a, b);
    assert.equal(result.score, null);
    const notes = result.diagnostics.filter((d) => d.code === "revision." + code);
    assert.deepEqual(
      notes.map((d) => d.source.path),
      ["before", "after"],
    );
    assert.ok(notes.every((d) => !d.related && d.severity === "warning"));
  }
});

test("matches unchanged unresolved wording exactly, including where two versions reorder it", () => {
  const a = "Before publication, notify the editor.";
  const b = "If verified and signed, publish it.";
  const same = compare(a + "\n" + b, b + "\n" + a);
  assert.equal(same.score, null);
  assert.ok(same.diagnostics.every((d) => d.code === "revision.unclassified"));
  const lost = compare(a + "\nRun tests.", a);
  assert.ok(lost.diagnostics.some((d) => d.code === "revision.removed" && d.severity === "error"));
  const uncertain = compare("Publish it.", "Before approval, publish it.");
  assert.equal(uncertain.score, null);
  assert.ok(uncertain.diagnostics.every((d) => d.severity === "warning"));
  assert.ok(uncertain.diagnostics.some((d) => d.code === "revision.removed"));
});

test("never compares example and code text as if it were an unresolved constraint", () => {
  const raw = "Before publication, never expose ExamplePrivateValue.";
  for (const text of [
    "```\n" + raw + "\n```",
    "## Example\n" + raw,
    "Example: " + raw,
    "> " + raw,
  ]) {
    const result = compare(text, "");
    assert.equal(result.score, null);
    assert.ok(result.diagnostics.every((d) => d.code === "revision.unclassified"));
    assert.doesNotMatch(JSON.stringify(result), /ExamplePrivateValue/);
  }
});

test("clock changes identify the cue without leaking the value or guessing a pair", () => {
  const result = compare("Publish the report at 05:00.", "Publish the report at 06:00.");
  assert.equal(result.score, null);
  const cues = result.diagnostics.filter((d) => d.code === "revision.timing");
  assert.deepEqual(
    cues.map((d) => [d.source.path, d.source.column]),
    [
      ["before", 26],
      ["after", 26],
    ],
  );
  assert.doesNotMatch(JSON.stringify(result), /05:00|06:00/);
});

test("an unrelated unresolved phrase cannot downgrade a lost instruction", () => {
  const result = compare("Run tests.", "Before publishing, review contests.");
  assert.ok(
    result.diagnostics.some((d) => d.code === "revision.removed" && d.severity === "error"),
  );
});

test("two unresolved phrases cannot join up to downgrade a lost instruction", () => {
  const removed = (after: string) =>
    compare("Publish the report.", after).diagnostics.find((d) => d.code === "revision.removed");
  assert.equal(removed("Maybe the report\nis late, perhaps.")?.severity, "warning");
  assert.equal(removed("Maybe the\nreport is late, perhaps.")?.severity, "error");
});

test("recognized command joins count both instructions without claiming unknown operators", () => {
  const split = "Review the report. Publish the update.";
  assert.equal(compare(split, "Review the report and publish the update.").score?.fidelity, 100);
  assert.equal(compare(split, "Review the report or publish the update.").score, null);
});
