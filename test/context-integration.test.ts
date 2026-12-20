import test from "node:test";
import assert from "node:assert/strict";
import { proposeDirective } from "../src/assist.ts";
import { doctor } from "../src/doctor.ts";
import { readSkill } from "../src/readings.ts";

test("keeps dependencies in classification and rejects isolated proposals before disclosure", async () => {
  for (const [prefix, target] of [
    ["## Drafts\n- If approved:\n  - ", "Annotate the draft."],
    ["Read the draft.\n", "Never publish it."],
    ["Save the receipt.\n", "Publish it."],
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

test("finds list conflicts after comments or fences and inside nested guards", () => {
  for (const [text, lines] of [
    ["- Save.\n  <!-- editor note -->\n  Never save.", [1, 3]],
    ["10. Save.\n    ~~~\n    Publish.\n    ~~~\n    Never save.", [1, 5]],
    ["## If approved\n- Review.\n  - If paid:\n    - Save.\n    - Never save.", [4, 5]],
  ] as const) {
    const { diagnostics, coverage } = doctor([{ path: "guide.md", text }]);
    const conflicts = diagnostics.filter((finding) => finding.code === "logic.conflict");
    assert.equal(conflicts.length, 1, text);
    assert.deepEqual([conflicts[0].related?.line, conflicts[0].source.line].sort(), lines);
    assert.equal(coverage.directive, lines[0] === 4 ? 3 : 2, text);
  }
});

test("locates a restriction aligned with a numbered list item's text", () => {
  const { diagnostics } = doctor([{ path: "guide.md", text: "10. Publish\n    only if approved." }]);
  const [review] = diagnostics;
  assert.equal(diagnostics.length, 1);
  assert.equal(review.code, "compiler.review");
  assert.deepEqual(review.source, { file: 1, line: 2, column: 5 });
  assert.deepEqual(review.related, { file: 1, line: 1, column: 5 });
});

test("keeps lazy continuations in their list paragraph until a blank line", () => {
  for (const [paragraph, line, column, continuationColumn] of [
    ["- Do not\nsave the draft.", 1, 3, 1],
    ["10. Do not\nsave the draft.", 1, 5, 1],
    ["- Review.\n  - Do not\n  save the draft.", 2, 5, 3],
  ] as const) {
    const text = `${paragraph}\n\nNever save the draft.`;
    const { diagnostics, coverage } = doctor([{ path: "guide.md", text }]);
    assert.equal(coverage.directive, line);
    assert.deepEqual(diagnostics.map(({ code }) => code), ["compiler.review"]);
    assert.deepEqual(diagnostics[0].source, { file: 1, line: line + 1, column: continuationColumn });
    assert.deepEqual(diagnostics[0].related, { file: 1, line, column });
  }

  const { diagnostics, coverage } = doctor([{
    path: "guide.md",
    text: "- Do not\n\nSave the draft.\n\nNever save the draft.",
  }]);
  assert.equal(coverage.directive, 2);
  assert.ok(diagnostics.some(({ code }) => code === "logic.conflict"));
});

test("applies a list-relative heading without leaking it to a sibling item", () => {
  const text = "10. Review.\n\n    ## If approved\n    - Save.\n\n## If not approved\n- Never save.";
  const scoped = doctor([{ path: "guide.md", text }]);
  assert.equal(scoped.coverage.directive, 3);
  assert.deepEqual(scoped.diagnostics, []);

  const sibling = doctor([{ path: "guide.md", text: text.replace("## If not approved\n- ", "11. ") }]);
  assert.equal(sibling.diagnostics.length, 1);
  assert.equal(sibling.diagnostics[0].code, "logic.conflict");
  assert.deepEqual(sibling.diagnostics[0].source, { file: 1, line: 4, column: 7 });
  assert.deepEqual(sibling.diagnostics[0].related, { file: 1, line: 6, column: 5 });
});

test("does not interpret comment markers in code as Markdown comments", () => {
  const fence = doctor([{ path: "guide.md", text: "Never save.\n\n~~~md <!-- example -->\nSave.\n~~~" }]);
  assert.equal(fence.coverage.directive, 1);
  assert.deepEqual(fence.diagnostics, []);

  const indented = doctor([{ path: "guide.md", text: "Never save.\n\n    <!--\n\nSave." }]);
  assert.deepEqual(indented.diagnostics.map(({ code }) => code), ["logic.conflict"]);
  assert.deepEqual(indented.diagnostics[0].related, { file: 1, line: 5, column: 1 });
});

test("does not model temporal headings as independent conditions", () => {
  for (const title of ["If approved after review", "When approved before checkout", "After review"]) {
    const text = `## ${title}\n- Save.\n## If not approved\n- Never save.`;
    const { diagnostics, coverage } = doctor([{ path: "guide.md", text }]);
    assert.deepEqual(diagnostics.map(({ code }) => code), ["compiler.review"], title);
    assert.equal(coverage.directive, 1, title);
  }
});

test("reports a reference in the local guard of a timed instruction", () => {
  const text = "Read the draft.\nIf it is ready, publish until the timer expires.";
  const { diagnostics, coverage } = doctor([{ path: "guide.md", text }]);
  assert.equal(coverage.directive, 1);
  assert.equal(diagnostics.length, 1);
  const [review] = diagnostics;
  assert.equal(review.code, "compiler.review");
  assert.deepEqual(review.source, { file: 1, line: 2, column: 1 });
  assert.deepEqual(review.related, { file: 1, line: 1, column: 1 });
});
