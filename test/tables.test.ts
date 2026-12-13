import assert from "node:assert/strict";
import test from "node:test";
import { readInstructionTables } from "../src/tables.ts";

function entry(text: string) {
  return {
    id: "guide#body",
    kind: "instructions",
    source: { path: "guide.md", line: 8, column: 5 },
    holes: 0,
    text,
  };
}

const orders = [
  "| Request | Starts at | Usual order |",
  "| :--- | :---: | ---: |",
  "| A review | 3 | Luna on the initial draft, Nova, the edit, then Luna again |",
  "| A release | 1 | Sol if approved, Luna when ready; then 2 and 3 |",
].join("\r\n");

test("keeps a suggested sequence and its source cells separate from requirements", () => {
  const rows = readInstructionTables(entry(orders), { scope: "review", rank: 3 });
  assert.equal(rows.length, 2);
  const [first, second] = rows;
  assert.equal(first.scope, "review");
  assert.equal(first.rank, 3);
  assert.equal(first.kind, "order");
  assert.equal(first.modality, "usual");
  assert.equal(first.condition, "A review");
  assert.equal(first.startsAt, 3);
  assert.deepEqual(
    first.steps.map((s) => s.text),
    ["Luna on the initial draft", "Nova", "the edit", "Luna again"],
  );
  assert.deepEqual(
    second.steps.map((s) => s.text),
    ["Sol if approved", "Luna when ready", "2", "3"],
  );
  for (const row of rows)
    for (const span of [...row.headers, ...row.cells, ...row.steps]) {
      assert.equal(orders.slice(span.start, span.end), span.text);
      const column = span.source.column - (span.source.line === 8 ? 5 : 1);
      assert.equal(
        orders.split("\r\n")[span.source.line - 8].slice(column, column + span.text.length),
        span.text,
      );
    }
});

const action = "Condition | Required action\n--- | ---\nReady | Publish.";

test("preserves literal escaped pipes, UTF-16 offsets and required modality", () => {
  const text = action.replace("Ready", "🍐 A \\| B");
  const [row] = readInstructionTables(entry(text));
  assert.equal(row.condition, "🍐 A \\| B");
  assert.equal(row.modality, "required");
  assert.equal(row.kind, "action");
  assert.equal(row.scope, "guide#body");
  assert.equal(row.rank, 0);
  assert.equal(row.startsAt, undefined);
  assert.equal(text.slice(row.start, row.end), text.split("\n")[2]);
  assert.equal(row.steps[0].start, text.indexOf("Publish."));
  assert.deepEqual(row.steps[0].source, { path: "guide.md", line: 10, column: 13 });
  assert.equal(
    readInstructionTables(entry(orders.replace("Usual", "Required")))[0].modality,
    "required",
  );
});

test("abstains on malformed or dynamic rows while preserving adjacent valid rows", () => {
  const rows = readInstructionTables(
    entry(
      orders +
        "\n" +
        [
          "| Request | x | Read |",
          "| Request | 2 | |",
          "| Request | 2 | Wait,, Read |",
          "| Request | 2 | Wait | Read |",
          "| Request | 2 | Wait, {{ action }} |",
          "| Request | 2 | Wait, ${action} |",
          "| Request | 2 | Wait, `Read` |",
          "| Request | 2 | Wait, `Read |",
          "| Request | 2 | Wait |",
        ].join("\n"),
    ),
  );
  assert.equal(rows.length, 3);
  assert.equal(rows[2].steps[0].text, "Wait");
  assert.deepEqual(readInstructionTables({ ...entry(action), holes: 1 }), []);
  assert.deepEqual(
    readInstructionTables({
      ...entry(action),
      branches: [{ source: entry(action).source, when: true }],
    }),
    [],
  );
  assert.throws(() => readInstructionTables(entry(action), { rank: -1 }), RangeError);
});

test("does not turn examples, code, comments or unrelated columns into rules", () => {
  for (const text of [
    "# Examples\n## One\n" + action,
    "Examples\n---\n" + action,
    "For example:\n\n" + action,
    "# If approved\n" + action,
    "If approved:\n" + action,
    "~~~md\n" + action + "\n~~~",
    "<!--\n" + action + "\n-->",
    action.replace(/^/gm, "> "),
    action.replace(/^/gm, "    "),
    action.replace("Required action", "Action"),
    action.replace("--- | ---", "--- | --- | ---"),
    action.replace("--- | ---", "--- | ..."),
    action.replace("Ready", "\nReady"),
    action.replace("Ready", "Example"),
    "|Condition|Required action|\n|---|---|\n|Ready|For example, print.|",
  ])
    assert.deepEqual(readInstructionTables(entry(text)), [], text);
  const resumed = "# Examples\n" + action + "\n# Rules\n" + action;
  assert.equal(readInstructionTables(entry(resumed)).length, 1);
});

test("skips example cells without ending a table that omits outer pipes", () => {
  const text = action.replace("Ready", "Example | Skip.\nReady");
  const rows = readInstructionTables(entry(text));
  assert.deepEqual(rows.map((row) => row.condition), ["Ready"]);
  assert.equal(rows[0].start, text.indexOf("Ready"));
});

test("resumes reading after a labelled fenced example or an example list item", () => {
  for (const prefix of ["Example:\n\n```md\n" + action + "\n```\n\n", "- Example:\n\n"]) {
    const text = prefix + action;
    const [row] = readInstructionTables(entry(text));
    assert.equal(row?.condition, "Ready", text);
    assert.equal(row.start, text.lastIndexOf("Ready"), text);
  }
});

test("only splits numeric phase lists when they stand alone", () => {
  const text = orders.replace(
    "Sol if approved, Luna when ready; then 2 and 3",
    "Check items 2 and 3 then 4 and 5",
  );
  const [, row] = readInstructionTables(entry(text));
  assert.deepEqual(
    row.steps.map((s) => s.text),
    ["Check items 2 and 3", "4", "5"],
  );
});
