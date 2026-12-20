import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeTurns, type Turn } from "../src/turns.ts";

function user(text: string, thread = "private-thread"): Turn {
  return { thread, role: "user", text };
}

test("filters non-human records before grouping and keeps original coordinates", () => {
  const turns = [
    { ...user("Same as before"), role: "assistant" },
    { ...user("Same as before"), role: "system" },
    user("[T3 Code: the agent sent this message, not the user.]\nDo that."),
    user("Delegated task node:secret [completed]:\nFirst, verify it."),
    user("<environment_context>secret</environment_context>"),
    user(" \n Do the same."),
    user("As before.", "B"),
    user("Do that again."),
  ];
  const report = analyzeTurns(turns);
  assert.equal(report.analyzed, 3);
  assert.equal(report.skipped, 5);
  assert.equal(report.threads, 2);
  assert.deepEqual(
    report.diagnostics.map(({ code, turn, line, column }) => [code, turn, line, column]),
    [
      ["turn.reference", 6, 2, 2],
      ["turn.reference", 7, 1, 1],
    ],
  );
  assert.doesNotMatch(JSON.stringify(report), /secret|private-thread|Do the same|Do that/);
});

test("identifies each cue once per turn and points to the nearest human turn in that thread", () => {
  const report = analyzeTurns([
    user("Prepare the delivery."),
    user("Earlier change", "other"),
    user("I changed my mind.\nFirst verify the result, then do not publish if it fails."),
    user("Actually, check the tests before you publish.", "other"),
  ]);
  assert.deepEqual(
    report.diagnostics.map(({ code, turn, previous }) => [code, turn, previous]),
    [
      ["turn.revision", 3, 1],
      ["turn.revision", 4, 2],
    ],
  );
  assert.deepEqual(
    report.signals
      .filter((s) => s.turn === 3)
      .map((s) => s.kind)
      .sort(),
    ["condition", "constraint", "correction", "order", "verification"],
  );
});

test("skips quoted examples, fenced code and attached skill text", () => {
  const report = analyzeTurns([
    user("Plan it.\n<skill>\nFirst, verify the result.\n</skill>"),
    user("> Actually, don't publish.\n~~~md\nNo publiques.\n~~~\n`check`"),
    user("For example, first run the tests."),
  ]);
  assert.deepEqual(report.signals, []);
  assert.deepEqual(report.diagnostics, []);
});

test("uses authorship if present and redacts identifiers in diagnostic output", () => {
  const report = analyzeTurns([
    { ...user("Don't publish."), createdBy: "agent" },
    { ...user("Check."), creationSource: "server" },
    { ...user("Do not publish the report."), creationSource: "mobile" },
    user("You may publish the report."),
    user("Never publish private-name.", ""),
  ]);
  assert.equal(report.skipped, 3);
  assert.deepEqual(
    report.diagnostics.map(({ code, turn, previous }) => [code, turn, previous]),
    [["turn.permission", 4, 3]],
  );
  assert.deepEqual(
    report.signals.map(({ kind, turn }) => [kind, turn]),
    [
      ["constraint", 3],
      ["permission", 4],
    ],
  );
  assert.doesNotMatch(JSON.stringify(report), /private|report|publish/);
});

test("compares the same action and scope across turns, without promoting a correction to a conflict", () => {
  const report = analyzeTurns([
    user("You may publish the report if approved."),
    user("You must not publish the report if approved.", "other"),
    user("You must not publish the report unless approved."),
    user("You must publish the notes if approved."),
    user("You must publish the report if approved."),
    user("You must publish the report if approved."),
  ]);
  assert.deepEqual(
    report.diagnostics.map(({ code, turn, previous }) => [code, turn, previous]),
    [["turn.permission", 5, 1]],
  );
  assert.equal(
    analyzeTurns([user("You must publish the report if approved.")]).diagnostics.length,
    0,
  );
});

test("a reference later in the same prompt may have an antecedent", () => {
  const report = analyzeTurns([
    user("Review file A. Do the same for file B."),
    user("You may save the file. You must not save the file."),
  ]);
  assert.deepEqual(report.diagnostics, []);
});

test("links corrected permissions without treating a negated permission as a grant", () => {
  const report = analyzeTurns([
    user("You may deploy the site."),
    user("Actually, do not deploy the site."),
    user("You can't deploy it."),
    user("You may publish the report.", "B"),
    user("Actually, do not publish the report.", "B"),
  ]);
  assert.deepEqual(
    report.signals.filter((s) => s.kind === "permission").map((s) => s.turn),
    [1, 4],
  );
  assert.deepEqual(
    report.diagnostics
      .filter((d) => d.code === "turn.permission")
      .map((d) => [d.previous, d.turn, d.column]),
    [
      [1, 2, 11],
      [4, 5, 11],
    ],
  );
});

test("excludes examples under headings and indented code", () => {
  const report = analyzeTurns([
    user("## Ejemplos\nPrimero prueba el cambio.\n## Actual\n\tDo not publish."),
    user("<!-- Actually, check the tests. -->"),
  ]);
  assert.deepEqual(report.signals, []);
});

test("ignores inline examples without dropping earlier cues or shifting their positions", () => {
  const report = analyzeTurns([
    user("Plan it. E.g. you may publish."),
    user("**Check the notes.** **For example:** Actually, you may publish."),
    user("Plan it. **You may publish.**"),
  ]);
  assert.deepEqual(report.signals, [
    { turn: 2, line: 1, column: 3, kind: "verification" },
    { turn: 3, line: 1, column: 12, kind: "permission" },
  ]);
  assert.deepEqual(report.diagnostics, []);
});

test("keeps questions and tentative ideas distinct from grants", () => {
  const report = analyzeTurns([
    user("Can you publish the report?"),
    user("Could you publish the report"),
    user("I wonder if you can publish the report."),
    user("I am not sure you can do it."),
    user("I want you to publish the report."),
    user("Maybe you can publish the report. You may publish the notes."),
  ]);
  const where = (kind: string) => report.signals.filter((s) => s.kind === kind).map((s) => s.turn);
  assert.deepEqual(where("permission"), [6]);
  assert.deepEqual(where("request"), [1, 2, 5]);
  assert.deepEqual(where("idea"), [3, 4, 6]);
  assert.deepEqual(report.diagnostics, []);
});

test("only direct grants of a known action signal permission", () => {
  const turns = [
    "If you can publish, review it first.",
    "I don't think you can publish.",
    "You may have seen the report.",
    "You may be right.",
    "You can publish.",
    "You may not publish.",
    "For example, you may publish.",
    "You may publish.",
    "Feel free to review it.",
  ].map((text) => user(text));
  assert.deepEqual(
    analyzeTurns(turns)
      .signals.filter((s) => s.kind === "permission")
      .map((s) => s.turn),
    [8, 9],
  );
});

test("locates untranslated directive cues, without treating facts or ideas as orders", async () => {
  const { reviewCues } = await import("../src/turns.ts");
  for (const text of [
    "Can you tell me when to publish?",
    "Maybe publish before tomorrow.",
    "Review is due by Friday.",
    "The report is only available after approval.",
    "Publish, for example, before noon.",
    "Check the notes and the report.",
  ])
    assert.deepEqual(reviewCues(text), [], text);
  for (const [text, kind, word] of [
    ["Run 🧪 before publishing.", "timing", "before"],
    ["Publish the report by Friday.", "timing", "by"],
    ["If the build passes, publish only after approval.", "guard", "If"],
    ["Do not publish without permission.", "constraint", "Do"],
    ["Update and then publish the notes.", "compound", "and"],
  ])
    assert.ok(
      reviewCues(text).some((cue) => cue.kind === kind && cue.offset === text.indexOf(word)),
      text,
    );
});

test("uses the original turn and column when an unresolved directive corrects earlier advice", () => {
  const text = "Actually, don't publish private-canary before review.";
  const report = analyzeTurns([
    user("Review the draft."),
    { ...user(text), role: "assistant" },
    user(text),
  ]);
  assert.deepEqual(
    report.review.items.map((item) => [item.kind, item.source]),
    [
      ["constraint", { turn: 3, line: 1, column: text.indexOf("don't") + 1 }],
      ["timing", { turn: 3, line: 1, column: text.indexOf("before") + 1 }],
    ],
  );
  assert.doesNotMatch(JSON.stringify(report), /private-canary|publish|don't/);
});

test("counts Spanish turns as analyzed but reads no cue or directive in them", () => {
  const report = analyzeTurns([
    user("Por favor, no publiques el informe sin permiso."),
    user("Puedes publicar el informe."),
    user("No publiques el informe."),
    user("No publicar antes de revisar."),
    user("Quizás puedes publicar el informe."),
    user("No use el informe."),
  ]);
  assert.equal(report.analyzed, 6);
  assert.deepEqual(report.signals, []);
  assert.deepEqual(report.review.items, []);
  assert.deepEqual(report.diagnostics, []);
});

test("only English directives contribute to permission history", () => {
  const report = analyzeTurns([
    user("Puedes publish the report."),
    user("Do not publish the report."),
    user("Debes publish the report."),
    user("Publish the report."),
  ]);
  assert.deepEqual(
    report.diagnostics.map(({ code, turn, previous }) => [code, turn, previous]),
    [["turn.permission", 4, 2]],
  );
});
