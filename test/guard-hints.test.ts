import assert from "node:assert/strict";
import { test } from "node:test";
import { doctor } from "../src/index.ts";

const path = "private-marker.md";
const rule = "Publish the private draft only when signed and ready or waived.";

function reviews(text: string, semantic = true) {
  const report = doctor([{ path, text }], semantic ? { semantics: {} } : {});
  assert.doesNotMatch(JSON.stringify(report), /private|draft|signed|waived/i);
  return report.diagnostics.filter((d) => d.code === "compiler.review");
}

test("suggests a way to clarify a prerequisite without treating it as a command", () => {
  for (const sentence of [rule, "Only if signed or ready and urgent, publish the private draft."]) {
    const hints = reviews(sentence);
    assert.equal(hints.length, 1);
    assert.match(hints[0].suggestion!, /all.*any/i);
    assert.match(hints[0].suggestion!, /does not require/i);
    assert.doesNotMatch(reviews(sentence, false)[0].suggestion!, /does not require/i);
  }
});

test("uses visible prose and leaves examples, questions and dynamic entries alone", () => {
  for (const text of [
    "> " + rule,
    "## Examples\n" + rule,
    "For example:\n" + rule,
    "Never print `only if ready` and send the draft.",
    "Publish the words “only when ready” or leave.",
    "Publish the private draft only when signed and ready or waived?",
    rule + "\nPrint {{ data.value }}.",
  ])
    assert.ok(
      reviews(text).every((d) => !d.suggestion?.includes("does not require")),
      text,
    );
  const [outside] = reviews("Publish `output` only when signed and ready or waived.");
  assert.match(outside.suggestion!, /does not require/);
});

test("keeps a more specific suggestion about the referenced object", () => {
  const hints = reviews("Read the draft. Publish it only if signed and ready or waived.");
  assert.equal(hints.length, 1);
  assert.match(hints[0].suggestion!, /pronoun/);
  assert.equal(hints[0].related?.column, 1);
});

test("shows one hint at the original location when a fragment is included twice", () => {
  const result = doctor(
    [
      {
        path: ".agents/prompts.md",
        text: "## main\n@./prompts/more.md#ref\n@./prompts/more.md#ref",
      },
      { path: ".agents/prompts/more.md", text: "## ref\r\n" + rule },
    ],
    { semantics: {} },
  );
  assert.equal(result.coverage.unresolved, 3);
  const hints = result.diagnostics.filter((d) => d.code === "compiler.review");
  assert.deepEqual(
    hints.map((d) => d.source),
    [{ file: 2, line: 2, column: 1 }],
  );
  assert.match(hints[0].suggestion!, /does not require/);
});
