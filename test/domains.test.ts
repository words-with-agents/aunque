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

test("specializes each exception without guessing unknown facts or exposing item data", () => {
  const input = entry(
    "Para cada tarea, guarda el informe salvo si está bloqueada.\r\nPor cada tarea, nunca guardes el informe.",
  );
  const results = analyzeEach(
    input,
    {
      domain: "tarea",
      items: [
        item,
        { id: "blocked", facts: { "está bloqueada": true } },
        { id: "open", facts: { "está bloqueada": false } },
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
  assert.deepEqual(node.conditions, [{ atom: "está bloqueada", positive: false, exception: true }]);
  assert.deepEqual(results[2].nodes[0].conditions, []);
  assert.deepEqual(node.source, input.source);
  assert.deepEqual(node.branches, input.branches);
  assert.equal(node.scope, "review");
  assert.equal(node.rank, 2);
  assert.doesNotMatch(JSON.stringify(results[0].analysis), /private|bloqueada|informe/);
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
    "Para cada tarea:\n- Guarda el informe.\n- Nunca guardes el informe\n  salvo si está bloqueada,\n  en cuyo caso debes revisarlo.",
    "Salvo si está bloqueada:\nPara cada tarea:\n- Guarda el informe.\n- Nunca guardes el informe.",
    "Para cada tarea:\n- Guarda el informe.\n\n> Otro tema\n\n- Nunca guardes el informe.",
  ]) {
    const [result] = analyzeEach(entry(text), {
      domain: "tarea",
      items: [{ id: "a", facts: { "está bloqueada": true } }],
    });
    assert.equal(
      result.nodes.some((n) => n.norm === "mustNot"),
      false,
      text,
    );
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

test("checks bounds and identity before returning analyses", () => {
  const read = (items: (typeof item)[]) =>
    analyzeEach(entry("For each task, save."), { domain: "task", items });
  assert.deepEqual(read([]), []);
  assert.throws(() => read([item, item]), /distinct/);
  assert.throws(() => read([{ ...item, facts: { ready: "false" } }]), /boolean/);
  assert.throws(() => read(Array(65).fill(item)), RangeError);
});
