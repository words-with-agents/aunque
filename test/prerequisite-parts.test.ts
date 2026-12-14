import assert from "node:assert/strict";
import { test } from "node:test";
import { decomposePrerequisite, scan } from "../src/index.ts";

function entry(text: string) {
  return scan([{ path: "rules.md", text }]).entries[0];
}

function split(sentence: string, prefix = "") {
  const source = entry(prefix + sentence);
  const { text } = source;
  const result = decomposePrerequisite(source, prefix.length);
  assert.ok(result, sentence);
  assert.equal(result.start, prefix.length);
  assert.equal(result.end, text.length);
  let cursor = result.start;
  for (const part of result.parts) {
    assert.equal(part.start, cursor);
    assert.ok(part.text.length);
    assert.equal(part.text, text.slice(part.start, part.end));
    cursor = part.end;
  }
  assert.equal(cursor, result.end);
  return result;
}

test("withholds a fragment before a wrapped condition or exception", () => {
  for (const text of [
    "Send it only if signed\nand paid.",
    "Send it only if signed\nunless waived.",
    "- Send it only if signed  \r\n  and paid.",
    "Review the draft. Send it only if signed\nand paid.",
  ]) {
    assert.equal(decomposePrerequisite(entry(text), text.indexOf("Send")), undefined, text);
  }
});

test("decomposes a complete prerequisite before unrelated prose", () => {
  const sentence = "Send it only if signed.";
  for (const separator of ["\n", "\n\n"]) {
    const result = decomposePrerequisite(entry(sentence + separator + "Review the invoice."), 0);
    assert.ok(result);
    assert.equal(result.end, sentence.length);
    assert.deepEqual(result.issues, []);
  }
});

test("cites the action, object and grouped conditions without dropping the exception", () => {
  const { parts, issues } = split(
    "Publish it only when (tests pass or checks pass) and the draft is ready unless waived.",
    "Review the 🐱. ",
  );
  assert.deepEqual(issues, []);
  assert.deepEqual(
    parts.filter((p) => p.kind !== "space").map((p) => [p.kind, p.text]),
    [
      ["action", "Publish"],
      ["pronoun", "it"],
      ["marker", "only when"],
      ["open", "("],
      ["condition", "tests pass"],
      ["or", "or"],
      ["condition", "checks pass"],
      ["close", ")"],
      ["and", "and"],
      ["condition", "the draft is ready"],
      ["unless", "unless"],
      ["condition", "waived"],
      ["end", "."],
    ],
  );
});

test("keeps a leading condition, negation, spacing and the plural object", () => {
  const { parts, issues } = split("Only  if checks pass AND the draft isn't ready, send them!");
  assert.deepEqual(issues, []);
  assert.deepEqual(
    parts.filter((p) => p.kind !== "space").map((p) => [p.kind, p.text]),
    [
      ["marker", "Only  if"],
      ["condition", "checks pass"],
      ["and", "AND"],
      ["condition", "the draft isn't ready"],
      ["separator", ","],
      ["action", "send"],
      ["pronoun", "them"],
      ["end", "!"],
    ],
  );
});

test("only separates a leading condition from its action outside parentheses", () => {
  for (const punctuation of [",", ":"]) {
    const condition = `signature status${punctuation} confirmed`;
    const { parts, issues } = split(`Only if (${condition}) and paid, send it unless waived.`);
    assert.deepEqual(issues, ["ambiguous-boundary"]);
    assert.deepEqual(
      parts.filter((part) => part.kind !== "space").map(({ kind, text }) => [kind, text]),
      [
        ["marker", "Only if"],
        ["open", "("],
        ["condition", condition],
        ["close", ")"],
        ["and", "and"],
        ["condition", "paid"],
        ["separator", ","],
        ["action", "send"],
        ["pronoun", "it"],
        ["unless", "unless"],
        ["condition", "waived"],
        ["end", "."],
      ],
    );
  }
  const { parts, issues } = split("Only if (signed, dated and paid).");
  assert.ok(issues.includes("missing-operand"));
  assert.ok(!parts.some((part) => part.kind === "separator" || part.kind === "action"));
});

test("does not split an action or a hyphenated word at a conjunction", () => {
  const { parts } = split("Review and send it only if the read-and-write check passes.");
  assert.deepEqual(
    parts.filter((p) => p.kind === "action" || p.kind === "condition").map((p) => p.text),
    ["Review and send", "the read-and-write check passes"],
  );
});

test("preserves ambiguous fragments and flags their boundaries", () => {
  for (const [condition, issue] of [
    ["signed or paid and ready", "mixed-connectors"],
    ["(signed or paid) and (ready or late", "unbalanced"],
    ["signed and or ready", "missing-operand"],
    ["signed unless waived unless late", "multiple-exceptions"],
    ["signed only when paid", "multiple-markers"],
    ["not (signed and paid)", "ambiguous-boundary"],
    ["signed (or paid)", "ambiguous-boundary"],
    ["signed and (paid unless waived)", "ambiguous-boundary"],
    ["signed, paid", "ambiguous-boundary"],
    ["signed and ()", "missing-operand"],
  ]) {
    const { issues } = split("Send it only when " + condition + ".");
    assert.ok(
      issues.some((i) => i === issue),
      condition,
    );
  }
});

test("markup cannot manufacture a connective", () => {
  for (const text of [
    "Send it only when `paid or waived`.",
    "Send it **only when** ready.",
    "Send it only when 'paid or waived'.",
  ]) {
    const { parts, issues } = split(text);
    assert.deepEqual(issues, ["opaque"]);
    assert.deepEqual(
      parts.map((p) => p.kind),
      ["opaque"],
    );
  }
});

test("only decomposes unresolved prerequisites with literal source positions", () => {
  const text = "Send it only when signed and ready.";
  const row = entry(text);
  for (const source of [
    entry("Publish the draft only if approved."),
    entry("This rule does not apply when waived."),
    { ...row, holes: 1 },
    { ...row, origins: [] },
    { ...row, kind: "skill" as const, id: "s#description" },
  ])
    assert.equal(decomposePrerequisite(source, 0), undefined);
  assert.equal(decomposePrerequisite(row, 1), undefined);
});

test("rejects decoded TypeScript prompts and folded workflow scalars", () => {
  const sentence = "Send it only if signed.";
  const yaml = "jobs:\n  review:\n    steps:\n      - with:\n          prompt: ";
  for (const source of [
    { path: "prompt.ts", text: 'generateText({prompt: ["Send it only if", "signed."].join(" ")})' },
    { path: "escaped.ts", text: String.raw`generateText({prompt: "Send it only if \u0073igned."})` },
    { path: "workflow.yml", text: yaml + ">\n            Send it only if\n            signed.\n" },
  ]) {
    const [row] = scan([source]).entries;
    assert.equal(row.text.trim(), sentence);
    assert.equal(decomposePrerequisite(row, 0), undefined, source.path);
    assert.equal(decomposePrerequisite(row, 0, source), undefined, source.path);
  }
  const [plain] = scan([{ path: "workflow.yml", text: yaml + sentence + "\n" }]).entries;
  assert.ok(decomposePrerequisite(plain, 0));
});

test("verifies copied entries against the supplied source at the cited position", () => {
  const text = "Send it only if signed.";
  const source = { path: "rules.txt", text: `Header\n  ${text}` };
  const row = { ...entry(text), source: { path: source.path, line: 2, column: 3 } };
  assert.equal(decomposePrerequisite(row, 0), undefined);
  assert.ok(decomposePrerequisite(row, 0, source));
  assert.equal(decomposePrerequisite(row, 0, { ...source, text: "Header\n" + text }), undefined);
  const scanned = entry(text);
  scanned.text = "Send it only if paid.";
  assert.equal(decomposePrerequisite(scanned, 0), undefined);
});

test("warns when conjunctions may belong to a single condition or exception", () => {
  for (const sentence of [
    "Send it only if approved on or after Monday.",
    "Send it only if a signed copy and an invoice are on file.",
    "Send it only if signed unless approved on or after Monday.",
  ]) {
    assert.deepEqual(split(sentence).issues, ["ambiguous-boundary"], sentence);
  }
  assert.deepEqual(split("Send it only if signed and paid.").issues, []);
});

test("each group and the exception have independent connectives", () => {
  const { parts, issues } = split(
    "Send it only if (signed and paid) or (approved and verified) UNLESS blocked and late.",
  );
  assert.deepEqual(issues, []);
  assert.deepEqual(
    parts.filter((p) => p.kind === "unless").map((p) => p.text),
    ["UNLESS"],
  );
});

test("keeps an exception after the action of a leading prerequisite", () => {
  const { parts, issues } = split("Only if signed, send it unless waived.");
  assert.deepEqual(issues, []);
  assert.deepEqual(
    parts.filter((p) => p.kind !== "space").map((p) => [p.kind, p.text]),
    [
      ["marker", "Only if"],
      ["condition", "signed"],
      ["separator", ","],
      ["action", "send"],
      ["pronoun", "it"],
      ["unless", "unless"],
      ["condition", "waived"],
      ["end", "."],
    ],
  );
  assert.deepEqual(split("Only if signed, send it unless waived unless late.").issues, [
    "multiple-exceptions",
  ]);
  assert.deepEqual(split("Only if signed: send them unless (waived and paid) or late.").issues, []);
});

test("keeps nested exception cues inside the action and reports ambiguous scope", () => {
  const { parts, issues } = split("Only if signed, send (a receipt unless waived) unless blocked.");
  assert.deepEqual(issues, ["ambiguous-boundary"]);
  assert.deepEqual(parts.filter((p) => p.kind === "action").map((p) => p.text), [
    "send (a receipt unless waived)",
  ]);
  assert.deepEqual(parts.filter((p) => p.kind === "condition").map((p) => p.text), [
    "signed",
    "blocked",
  ]);
  assert.equal(parts.filter((p) => p.kind === "unless").length, 1);
});

test("reports unbalanced action parentheses on either side of the marker", () => {
  for (const sentence of [
    "Only if signed, send (a receipt unless waived.",
    "Send (a receipt only if signed.",
    "Send a receipt) only if signed.",
  ]) {
    assert.ok(split(sentence).issues.includes("unbalanced"), sentence);
  }
});

test("a parenthesized prerequisite has an ambiguous boundary but balanced parentheses", () => {
  assert.deepEqual(split("Send it (only if signed).").issues, ["ambiguous-boundary"]);
});

test("a nested exception does not reset its enclosing group's connective", () => {
  const { issues } = split("Send it only if signed and (paid unless waived) or late.");
  assert.deepEqual(issues, ["ambiguous-boundary", "mixed-connectors"]);
});

test("flags exceptions before the prerequisite and missing commands", () => {
  assert.ok(split("Send it unless waived only if signed.").issues.includes("ambiguous-boundary"));
  for (const text of [
    "Only if signed.",
    "Only if signed, unless waived.",
    "Only if signed, it unless waived.",
  ]) {
    assert.ok(split(text).issues.includes("missing-operand"), text);
  }
});

test("hyphenated words are not prerequisite markers", () => {
  for (const text of ["Keep files read-only when tests pass.", "Send it only if-needed."]) {
    const source = entry(text);
    assert.equal(decomposePrerequisite(source, 0), undefined);
  }
});
