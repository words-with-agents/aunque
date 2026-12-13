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
    user(" \n Haz lo mismo."),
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
  assert.doesNotMatch(JSON.stringify(report), /secret|private-thread|Haz lo mismo|Do that/);
});

test("identifies each cue once per turn and points to the nearest human turn in that thread", () => {
  const report = analyzeTurns([
    user("Prepara la entrega."),
    user("Earlier change", "other"),
    user("Me arrepiento.\nPrimero verifica el resultado, luego no publiques si falla."),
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
    { ...user("No puedes publicar el informe."), creationSource: "mobile" },
    user("Puedes publicar el informe."),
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
  assert.doesNotMatch(JSON.stringify(report), /private|informe|publicar/);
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
    user("Puedes publicar el informe.", "B"),
    user("Mejor dicho, no publiques el informe.", "B"),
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
      [4, 5, 14],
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
    user("¿Puedes publicar el informe?"),
    user("Puedes publicar el informe?"),
    user("Can you publish the report?"),
    user("Could you publish the report"),
    user("I wonder if you can publish the report."),
    user("A lo mejor puedes publicar el informe."),
    user("No estoy seguro de si puedes hacerlo."),
    user("Quiero que publiques el informe."),
    user("Me gustaría que publicaras el informe."),
    user("Maybe you can publish the report. You may publish the notes."),
  ]);
  const where = (kind: string) => report.signals.filter((s) => s.kind === kind).map((s) => s.turn);
  assert.deepEqual(where("permission"), [10]);
  assert.deepEqual(where("request"), [1, 2, 3, 4, 8, 9]);
  assert.deepEqual(where("idea"), [5, 6, 7, 10]);
  assert.deepEqual(report.diagnostics, []);
});

test("recognizes accented Spanish hedges without suppressing a later grant", () => {
  const mixed = "Quizá puedes publicar el informe. Puedes publicar las notas.";
  const report = analyzeTurns([
    user("Quizá puedes publicar el informe."),
    user("Quizás puedes publicar el informe."),
    user(mixed),
  ]);
  assert.deepEqual(report.signals, [
    { turn: 1, line: 1, column: 1, kind: "idea" },
    { turn: 2, line: 1, column: 1, kind: "idea" },
    { turn: 3, line: 1, column: 1, kind: "idea" },
    { turn: 3, line: 1, column: mixed.indexOf("Puedes") + 1, kind: "permission" },
  ]);
  assert.deepEqual(report.diagnostics, []);
});
