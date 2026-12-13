import test from "node:test";
import assert from "node:assert/strict";
import { proposeDirective } from "../src/assist.ts";
import { doctor } from "../src/doctor.ts";
import { readSkill } from "../src/readings.ts";

test("keeps dependencies in classification and rejects isolated proposals before disclosure", async () => {
  for (const [prefix, target] of [
    ["## Drafts\n- If approved:\n  - ", "Annotate the draft."],
    ["Read the draft.\n", "Never publish it."],
    ["Guarda el recibo.\n", "Publícalo."],
    ["Do not\n", "annotate the draft."],
  ]) {
    const entry = {
      text: prefix + target,
      id: "guide",
      kind: "skill",
      holes: 0,
      source: { path: "guide.md", line: 7, column: 5 },
    };
    let attempts = 0;
    await assert.rejects(
      proposeDirective(entry, {
        consent: true,
        start: prefix.length,
        text: target,
        async provide() {
          attempts++;
          return "{}";
        },
      }),
      /independent/,
    );
    const contexts: (string | undefined)[] = [];
    const { nodes } = await readSkill(entry, {
      consent: true,
      async provide({ stage, text, context }) {
        if (stage === "plan") return '{"checks":["scope"]}';
        if (stage === "propose") attempts++;
        if (text === target) contexts.push(context);
        return JSON.stringify({ labels: ["instruction"], evidence: text });
      },
    });
    assert.equal(nodes.at(-1)?.status, "ineligible");
    assert.deepEqual(contexts, [entry.text]);
    assert.equal(attempts, 0);
  }
});

test("projects a pronoun and its possible referent across an include and typed binding", () => {
  const title = "Review {{ data.count: number }}. Read the private_marker.";
  const { diagnostics } = doctor([
    { path: ".agents/prompts.md", text: "## main\n@./prompts/more.md#ref\nNever publish it." },
    { path: ".agents/prompts/more.md", text: "## ref\r\n" + title },
  ]);
  assert.equal(diagnostics.length, 1);
  const [review] = diagnostics;
  assert.equal(review.code, "compiler.review");
  assert.deepEqual(review.source, { file: 1, line: 3, column: 1 });
  assert.deepEqual(review.related, { file: 2, line: 2, column: title.indexOf("Read") + 1 });
  assert.match(review.suggestion!, /pronoun/);
  assert.doesNotMatch(JSON.stringify(review), /private_marker|\.agents|publish/i);
});

test("reports a wrapped instruction once whichever half triggered review", () => {
  for (const text of ["Do not\npublish.", "Publish\nonly if paid.", "Publish\nsave."]) {
    const { diagnostics } = doctor([{ path: "private.txt", text }]);
    assert.equal(diagnostics.length, 1);
    const [review] = diagnostics;
    assert.equal(review.code, "compiler.review");
    assert.deepEqual(review.source, { file: 1, line: 2, column: 1 });
    assert.deepEqual(review.related, { file: 1, line: 1, column: 1 });
    assert.match(review.suggestion!, /one line/);
  }
});

test("anchors both ends of a decoded reference at the original expression", () => {
  const text = 'defineAgent({ instructions: "Read the private_marker.\\nNever publish it." })';
  const { diagnostics } = doctor([{ path: "private.ts", text }]);
  assert.equal(diagnostics.length, 1);
  const [review] = diagnostics;
  assert.deepEqual(review.source, { file: 1, line: 1, column: text.indexOf('"') + 1 });
  assert.deepEqual(review.related, review.source);
  assert.doesNotMatch(JSON.stringify(review), /private/);
});
