import test from "node:test";
import assert from "node:assert/strict";
import { compilePrompt } from "../src/compiler.ts";
import { analyzeClauses } from "../src/clauses.ts";

function input(text: string) {
  return { id: "x", kind: "prompt", source: { path: "x", line: 4, column: 8 }, holes: 0, text };
}

test("recovers independent actions on either side of an opaque example", () => {
  for (const quote of [
    '"Never publish. Never save."',
    "«Borra. Envía.»",
    "`Send. Read.`",
    "'Save. Run.'",
    "“Revisa 🪄. Borra.”",
  ]) {
    const entry = input("Check the draft. Write " + quote + ". Publica la nota.");
    const { nodes, diagnostics } = compilePrompt(entry);
    const rules = nodes.filter((n) => n.kind === "directive");
    assert.deepEqual(
      rules.map((n) => n.action),
      ["check the draft", "publicar la nota"],
    );
    assert.equal(rules[1].source.column, entry.text.indexOf("Publica") + 8);
    assert.equal(entry.text.slice(rules[1].start, rules[1].end), "Publica la nota.");
    assert.equal(diagnostics[0]?.code, "compiler.review");
    assert.equal(analyzeClauses(entry).clauses.length, 2);
  }
});

test("never turns a fragment left by a quotation into a command or guard", () => {
  for (const text of [
    'Review "the file".',
    'If "approved", publish.',
    'Before opening "the store", write an invoice.',
    'If "approved":\n- Publish.',
    'Publish "when invited" and save.',
    'Save "example. Never send.',
    "Write `do not` publish.",
    '"Publish only if approved."',
    "“Only if approved” publish.",
    "Read ``Never publish. Publish.``.",
    "Save ‘Do not publish. Read.’.",
  ])
    assert.equal(compilePrompt(input(text)).coverage.directive, 0, text);
});

test("keeps escaped delimiters and contractions inside prose literals", () => {
  for (const text of [
    String.raw`Publish. Write "He said \"hello 🪄. Never publish. End\" out loud."`,
    "Publish. Write 'Don't publish.'",
    "Publish. Write ‘Don’t publish.’",
    String.raw`Publish. Write 'He said \'hello. Never publish. End\''`,
  ]) {
    const entry = input(text.replace(/\.?$/, ".") + " Save.");
    const { nodes } = compilePrompt(entry);
    const expected = [["publish", 8], ["save", entry.text.indexOf("Save.") + 8]];
    assert.deepEqual(
      analyzeClauses(entry).clauses.map(({ action, source }) => [action, source.column]),
      expected,
    );
    assert.deepEqual(
      nodes.filter((node) => node.kind === "directive").map(({ action, source }) => [action, source.column]),
      expected,
    );
  }
});

test("asks for review of ambiguous imperatives without treating descriptions as directives", () => {
  for (const text of [
    "Read the letter or the invoice.",
    "Revisa la nota y el pedido.",
    "Write this: a heading.",
  ]) {
    const result = compilePrompt(input(text));
    assert.equal(result.coverage.directive, 0);
    assert.equal(result.diagnostics[0]?.code, "compiler.review", text);
  }
  for (const text of [
    "There is one image for each result.",
    "Solo si se rompe, la puerta queda abierta.",
    "For every item, the app calculates the price.",
    "A new receipt appears only after checkout.",
    "El sistema envía un aviso por cada error.",
    "I may include a date.",
    "Read access is disabled.",
  ])
    assert.deepEqual(compilePrompt(input(text)).diagnostics, [], text);
});
