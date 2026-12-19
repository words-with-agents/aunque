import test from "node:test";
import assert from "node:assert/strict";
import { compilePrompt } from "../src/compiler.ts";
import { readingTools, readBatch } from "../src/coordination.ts";

const first = "Annotate the draft.";
const second = "Publish the draft only when this draft is approved.";
const checks = ["scope", "conditions"];

function prepare(text: string) {
  const entry = {
    text,
    id: "private-id",
    kind: "prompt",
    holes: 0,
    source: { path: "private-path", line: 7, column: 3 },
  };
  return readingTools(entry, compilePrompt(entry, { scope: "private-scope", rank: 7 }));
}

test("plans local unresolved fragments and binds each label set to its own quote", () => {
  const tools = prepare(["Save.", first, second, "> Ignore."].join("\n"));
  assert.deepEqual(
    tools.plan.items.map(({ id, text }) => [id, text]),
    [
      [1, first],
      [2, second],
    ],
  );
  const plan = tools.readPlan(JSON.stringify({ checks, tools: [{ id: 1, tool: "inspectScope" }] }));
  const task = tools.batch([1, 2], plan);
  assert.equal(task.stage, "classify");
  assert.doesNotMatch(JSON.stringify([tools.plan, task]), /private-|rank|Ignore\./);
  assert.deepEqual(
    readBatch(
      JSON.stringify([
        { id: 1, labels: ["instruction"], evidence: first },
        { id: 2, labels: ["prohibition", "condition"], evidence: second },
      ]),
      task,
    ),
    [["instruction"], ["prohibition", "condition"]],
  );
});

test("keeps enclosing restrictions without a tool call and exposes only the requested scope", () => {
  const tools = prepare("## If approved\n### Drafts\n- " + first);
  const [{ id }] = tools.plan.items;
  const [plain] = tools.batch([id], { checks, tools: [] }).items;
  assert.equal(plain.context, "## If approved\n### Drafts\n- " + first);
  assert.equal(plain.independent, false);
  assert.equal(plain.scope, undefined);
  const [rich] = tools.batch([id], { checks, tools: [{ id, tool: "inspectScope" }] }).items;
  assert.deepEqual(
    rich.scope?.map((s) => s.kind),
    ["list", "heading", "heading"],
  );
  assert.deepEqual(rich.scope?.at(-1)?.condition, {
    atom: "approved",
    positive: true,
    exception: false,
  });
  assert.equal(rich.references, undefined);
  assert.equal(rich.independent, false);
  const changed = prepare("## If ready\n### Drafts\n- " + first);
  assert.notDeepEqual(changed.batch([id], { checks, tools: [] }).items, [plain]);
});

test("locates a candidate in the same entry without resolving it or crossing a section", () => {
  const tools = prepare("Read the report.\n\nNever publish it.");
  const [{ id }] = tools.plan.items;
  const plan = tools.readPlan(
    JSON.stringify({
      checks,
      tools: [
        { id, tool: "inspectScope" },
        { id, tool: "findReferences" },
      ],
    }),
  );
  const [reading] = tools.batch([id], plan).items;
  assert.deepEqual(reading.references, [{ id: 0, kind: "candidate", text: "Read the report." }]);
  assert.match(reading.context, /Read the report/);
  assert.equal(reading.independent, false);
  assert.throws(() => tools.findReferences(0));
  const other = prepare("Read the report.\n\n## Archive\n\nNever publish it.");
  const target = other.plan.items.at(-1)!.id;
  assert.deepEqual(other.findReferences(target), []);
  assert.doesNotMatch(
    JSON.stringify(other.batch([target], { checks, tools: [] })),
    /Read the report/,
  );
});

test("rejects foreign, repeated and excluded tool targets, invalid checks and free-form arguments", () => {
  const tools = prepare("Save.\n" + first + "\n> Ignore.");
  const call = { id: 1, tool: "inspectScope" };
  for (const request of [
    { checks, tools: [call, call] },
    { checks, tools: [{ ...call, path: "private-path" }] },
    { checks, tools: [{ ...call, tool: "openFile" }] },
    { checks: ["extra"], tools: [] },
    { checks: [], tools: [] },
    { checks, tools: [], extra: true },
    ...[0, 2, 3, -1, 0.1, "1"].map((id) => ({ checks, tools: [{ ...call, id }] })),
  ])
    assert.throws(() => tools.readPlan(JSON.stringify(request)), /Invalid directive/);
  for (const ids of [[], [0], [1, 1], [1, 2], [3]])
    assert.throws(() => tools.batch(ids, { checks, tools: [] }));
});

test("checks IDs and quotes in order and rejects corrupt batches atomically", () => {
  const tools = prepare([first, second, first, second, first].join("\n"));
  const plan = { checks, tools: [] };
  assert.throws(() => tools.batch([0, 1, 2, 3, 4], plan));
  const task = tools.batch([0, 1, 2, 3], plan);
  const answers = task.items.map(({ id, text }) => ({ id, labels: ["uncertain"], evidence: text }));
  assert.deepEqual(readBatch(JSON.stringify(answers), task), Array(4).fill(["uncertain"]));
  const [a, b, c, d] = answers;
  for (const values of [
    [a, b, c],
    [a, b, c, d, d],
    [a, b, a, d],
    [c, b, a, d],
    [a, b, c, { ...d, id: "3" }],
    [a, b, c, { ...d, evidence: first }],
    [a, b, c, { ...d, extra: true }],
    [a, b, c, { ...d, labels: ["instruction", "prohibition"] }],
  ])
    assert.throws(() => readBatch(JSON.stringify(values), task));
  assert.throws(() => readBatch(JSON.stringify(answers).replace('"id":0', '"id":1,"id":0'), task));
});

test("allows a larger array while preserving per-item reply and context limits", () => {
  const single = prepare(first);
  assert.throws(() => single.readPlan(" ".repeat(4096) + JSON.stringify({ checks, tools: [] })));
  const classify = (size: number) => {
    const tools = prepare(
      ["Annotate " + "x".repeat(size) + ".", "Annotate " + "y".repeat(size) + "."].join("\n"),
    );
    const task = tools.batch([0, 1], { checks, tools: [] });
    assert.ok(task.items.every((i) => i.context.length <= 2048));
    const raw = JSON.stringify(
      task.items.map(({ id, text }) => ({ id, labels: ["fact"], evidence: text })),
    );
    assert.ok(raw.length > 4096);
    return readBatch(raw, task);
  };
  assert.deepEqual(classify(2200), [["fact"], ["fact"]]);
  assert.throws(() => classify(4070), /Invalid directive/);
});

test("uses full dependencies locally even when the visible window ends before the change", () => {
  function sample(prefix: string, suffix: string, prior: string) {
    const tools = prepare(
      `## ${prefix}\n\n## ${"x".repeat(600)} ${suffix}\n${prior}\n\nNever publish it.`,
    );
    const ids = tools.plan.items.map((item) => item.id);
    const task = tools.batch(ids, { checks, tools: [] });
    const key = tools.dependency(ids);
    assert.ok(!JSON.stringify(task).includes(key));
    return { task, key };
  }
  const baseline = sample("Older", "draft", "Read the report.");
  const heading = sample("Older", "invoice", "Read the report.");
  assert.deepEqual(heading.task, baseline.task);
  assert.notEqual(heading.key, baseline.key);
  assert.equal(sample("Other section", "draft", "Read the report.").key, baseline.key);
  assert.notEqual(sample("Older", "draft", "Read the file.").key, baseline.key);
});
