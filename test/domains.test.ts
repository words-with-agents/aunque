import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEach, compilePrompt, cycleProof } from "../src/index.ts";

function entry(text: string) {
  return {
    text,
    id: "guide",
    kind: "instructions",
    holes: 0,
    source: { path: "guide.md", line: 12, column: 7 },
    branches: [{ source: { path: "a.ts", line: 4, column: 5 }, when: true }],
  };
}

const item = { id: "private", facts: {} };

test("starts a new inline quantifier without requiring terminal punctuation", () => {
  for (const [domain, count] of [["task", 2], ["review", 1]] as const) {
    const input = entry(`For each task, save the report\nFor each ${domain}, never save the report`);
    const [result] = analyzeEach(input, { domain: "task", items: [item] });
    assert.equal(result.nodes.length, count);
    assert.equal(result.unresolved.length, 0);
    assert.equal(result.analysis.diagnostics.length, count - 1);
  }
});

test("keeps a wrapped necessary condition unresolved before a new inline quantifier", () => {
  const text = "For each task, save the report\nonly if approved.\nFor each task, never save the report.";
  const [result] = analyzeEach(entry(text), { domain: "task", items: [item] });
  assert.deepEqual(result.nodes.map((node) => node.norm), ["mustNot"]);
  assert.ok(result.unresolved.length);
});

test("keeps a quantified list active across a skipped checked item", () => {
  const input = entry("For each task:\n- Save the report.\n- [x] Note already done.\n- Never save the report.");
  const [result] = analyzeEach(input, { domain: "task", items: [item] });
  assert.equal(result.nodes.length, 2);
  assert.equal(result.unresolved.length, 0);
  assert.equal(result.analysis.diagnostics.length, 1);
});

test("specializes each exception without guessing unknown facts or exposing item data", () => {
  const input = entry(
    "For each task, save the report unless blocked.\r\nFor every task, never save the report.",
  );
  const results = analyzeEach(
    input,
    {
      domain: "task",
      items: [
        item,
        { id: "blocked", facts: { "blocked": true } },
        { id: "open", facts: { "blocked": false } },
      ],
    },
    { scope: "review", rank: 2 },
  );
  assert.equal(compilePrompt(input).coverage.directive, 0);
  assert.deepEqual(
    results.map((r) => r.nodes.length),
    [2, 1, 2],
  );
  assert.deepEqual(
    results.map((r) => r.analysis.diagnostics.length),
    [1, 0, 1],
  );
  const [node] = results[0].nodes;
  assert.deepEqual(node.conditions, [{ atom: "blocked", positive: false, exception: true }]);
  assert.deepEqual(results[2].nodes[0].conditions, []);
  assert.deepEqual(node.source, input.source);
  assert.deepEqual(node.branches, input.branches);
  assert.equal(node.scope, "review");
  assert.equal(node.rank, 2);
  assert.doesNotMatch(JSON.stringify(results[0].analysis), /private|blocked|report/);
});

test("binds a list across an indented quote while retaining outer and nested guards", () => {
  const input = entry(
    "## If ready\nFor every task:\n\n1. Unless blocked:\n   - Before publishing, review.\n2. **Check.** Notes.\n   > Do not publish.\n\n   Before reviewing, publish.\n\nElsewhere.\n- Save.",
  );
  const [unknown, blocked] = analyzeEach(input, {
    domain: "task",
    items: [item, { id: "other", facts: { blocked: true } }],
  });
  assert.deepEqual(
    unknown.nodes.map((n) => n.conditions.map((c) => c.atom)),
    [["ready", "blocked"], ["ready"]],
  );
  assert.deepEqual(
    unknown.nodes.map((n) => n.source.line),
    [16, 20],
  );
  assert.doesNotMatch(cycleProof(unknown.analysis.cycles[0]), /private|ready|review|task/);
  assert.equal(blocked.analysis.cycles.length, 0);
});

test("keeps a neighboring guard, a continued exception and a separate list out of unconditional conflicts", () => {
  for (const text of [
    "For each task:\n- Save the report.\n- Never save the report\n  unless blocked,\n  in which case you must review it.",
    "Unless blocked:\nFor each task:\n- Save the report.\n- Never save the report.",
    "For each task:\n- Save the report.\n\n> Another topic\n\n- Never save the report.",
  ]) {
    const [result] = analyzeEach(entry(text), {
      domain: "task",
      items: [{ id: "a", facts: { "blocked": true } }],
    });
    assert.equal(
      result.nodes.some((n) => n.norm === "mustNot"),
      false,
      text,
    );
  }
});

test("binds explicit inline rules after quantified lists without binding ordinary prose", () => {
  for (const text of [
    "For each task:\n- Save the report.\nFor each task, never save the report.\nPublish.",
    "For each task, save the report.\n## For each review:\n- Save the notes.\nFor each task, never save the report.\nPublish.",
  ]) {
    const input = entry(text);
    const [result] = analyzeEach(input, { domain: "task", items: [item] });
    assert.deepEqual(result.nodes.map((node) => node.norm), ["must", "mustNot"], text);
    assert.equal(result.analysis.diagnostics.length, 1, text);
    assert.equal(compilePrompt(input).coverage.directive, 0, text);
  }
});

test("does not inherit a deeper guard after a dedent", () => {
  const [result] = analyzeEach(entry("  Unless blocked:\nFor each task:\n- Save the report."), {
    domain: "task",
    items: [item],
  });
  assert.deepEqual(result.nodes[0].conditions, []);
});

test("keeps enclosing conditions and their sources when binding quantified rules", () => {
  const [list] = analyzeEach(entry("Unless blocked:\nFor each task:\n- Save the report."), {
    domain: "task",
    items: [item],
  });
  assert.deepEqual(list.nodes[0].conditions, [{ atom: "blocked", positive: false, exception: true }]);
  assert.equal(list.nodes[0].guardSource?.line, 12);

  const [inline, blocked] = analyzeEach(
    entry("## Unless blocked\n### For each review:\n- Save the notes.\nFor each task, save the report."),
    { domain: "task", items: [item, { id: "blocked", facts: { blocked: true } }] },
  );
  assert.deepEqual(inline.nodes[0].conditions, list.nodes[0].conditions);
  assert.equal(inline.nodes[0].guardSource?.line, 12);
  assert.deepEqual(blocked.nodes, []);
});

test("a separate quantified header does not wrap the preceding directive", () => {
  for (const text of [
    "For each task, save the report.\nFor each task, never save the report",
    "For each task:\n- Save the report.\n- Never save the report",
  ]) {
    const options = { domain: "task", items: [item] };
    const [separate] = analyzeEach(entry(`${text}\nFor each review:\n- Save the notes.`), options);
    assert.deepEqual(separate.nodes.map((node) => node.norm), ["must", "mustNot"], text);
    assert.equal(separate.analysis.diagnostics.length, 1, text);

    const [restricted] = analyzeEach(entry(`${text}\nUnless blocked:\n- Save the notes.`), options);
    assert.equal(restricted.nodes.some((node) => node.norm === "mustNot"), false, text);
  }
});

test("leaves uncertain instructions unresolved and ignores unrelated domains", () => {
  const input = entry(
    "For each review, save.\nSave.\nFor each task, before {{event}}, save.\nFor each task, if approved:\n- Save.\nFor each task:\n- **Show.** Ask if ready.\n- Read those files and save the report.\n- Publish it.",
  );
  const [{ nodes, unresolved }] = analyzeEach(input, { domain: "task", items: [item] });
  assert.deepEqual(nodes, []);
  assert.ok(unresolved.length);
});

test("only retains unresolved list introductions in the requested domain", () => {
  const options = { domain: "draft", items: [item] };
  const [unrelated] = analyzeEach(entry("Review. Never:\n- Save."), options);
  assert.deepEqual(unrelated.unresolved, []);

  const text = "For each draft:\n- Review. Never:\n  - Save.";
  const [related] = analyzeEach(entry(text), options);
  assert.deepEqual(related.nodes.map((node) => node.action), ["review"]);
  assert.deepEqual(
    related.unresolved.map(({ start, end }) => text.slice(start, end)),
    ["Never:", "Save."],
  );
});

test("checks bounds and identity before returning analyses", () => {
  const read = (items: (typeof item)[]) =>
    analyzeEach(entry("For each task, save."), { domain: "task", items });
  assert.deepEqual(read([]), []);
  assert.throws(() => read([item, item]), /distinct/);
  assert.throws(() => read([{ ...item, facts: { ready: "false" } }]), /boolean/);
  assert.throws(() => read(Array(65).fill(item)), RangeError);
});

test("ignores non-English per-item prefixes", () => {
  for (const text of ["Para cada task, save the report.", "Por cada task:\n- Save the report."]) {
    const [result] = analyzeEach(entry(text), { domain: "task", items: [item] });
    assert.equal(result.nodes.length, 0);
  }
});
