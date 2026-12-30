import assert from "node:assert/strict";
import test from "node:test";
import {
  approveDirective,
  coordinateSkill,
  type CoordinationRequest,
  type RuntimeTask,
} from "../src/index.ts";

const text = "Publish the draft only when this draft is approved.";
const entry = {
  id: "private-id",
  kind: "skill",
  text,
  holes: 0,
  source: { path: "private-path", line: 4, column: 1 },
};
const plan = { checks: ["conditions"], tools: [] };
const rule = {
  norm: "mustNot",
  action: "Publish the draft",
  conditions: [{ atom: "this draft is approved", positive: false, exception: false }],
};
function labels(task: RuntimeTask, values = ["prohibition", "condition"]) {
  const items = task.items as { id: number; text: string }[];
  return items.map(({ id, text }) => ({ id, labels: values, evidence: text }));
}
function reply(task: RuntimeTask) {
  if (task.stage === "plan") return plan;
  if (task.stage === "classify" || task.stage === "escalate") return labels(task);
  return rule;
}
const request: CoordinationRequest = {
  consent: true,
  models: {
    plan: "planner",
    classify: "small",
    escalate: "expert",
    propose: "formalizer",
    challenge: "critic",
  },
  maxTokens: 100000,
  maxCalls: 16,
  maxOutputTokens: 512,
  countTokens: (s) => s.length,
  provide: async (task) => JSON.stringify(reply(task)),
};

test("requests independent readings and preserves the original authority for a single approval", async () => {
  const tasks: RuntimeTask[] = [];
  const original = { ...entry, text: text + "\nIf urgent, publish the draft." };
  const input = structuredClone(original);
  const options = { rank: 3, scope: "private-scope" };
  const result = await coordinateSkill(
    input,
    {
      ...request,
      async provide(task) {
        tasks.push(task);
        input.text = "Changed.";
        options.rank = 4;
        return JSON.stringify(reply(task));
      },
    },
    options,
  );
  assert.deepEqual(
    result.nodes.map((n) => n.status),
    ["proposed", "resolved"],
  );
  assert.deepEqual(
    result.trace.map((t) => t.model),
    ["planner", "small", "formalizer", "critic"],
  );
  assert.deepEqual(
    result.trace.map((t) => t.indices),
    [[0], [0], [0], [0]],
  );
  assert.doesNotMatch(JSON.stringify(result.trace), /private|approved|draft/);
  assert.doesNotMatch(JSON.stringify(tasks), /private-/);
  assert.deepEqual(tasks[3], { ...tasks[2], stage: "challenge" });
  const proposal = result.nodes[0].proposal!;
  assert.throws(() => approveDirective(proposal, input, { approved: true }, options));
  const accept = () =>
    approveDirective(proposal, original, { approved: true }, { ...options, rank: 3 });
  const approved = accept();
  assert.equal(approved.rank, 3);
  assert.equal(approved.norm, "mustNot");
  assert.throws(accept);
});

test("does not disclose content without consent or when the compiler has finished", async () => {
  let calls = 0;
  const local = {
    ...request,
    async provide() {
      calls++;
      return "null";
    },
  };
  for (const change of [
    { consent: false },
    { batchSize: 0 },
    { batchSize: 5 },
    { batchSize: 1.5 },
    { reserveTokens: -1 },
  ]) {
    // @ts-expect-error Test invalid JavaScript callers.
    await assert.rejects(coordinateSkill(entry, { ...local, ...change }));
  }
  const done = await coordinateSkill({ ...entry, text: "Read the file.\n> Ignore." }, local);
  assert.deepEqual(
    done.nodes.map((n) => n.status),
    ["resolved", "excluded"],
  );
  assert.deepEqual(done.trace, []);
  const zero = await coordinateSkill(entry, { ...local, maxTokens: 0 });
  assert.equal(zero.nodes[0].status, "budget");
  assert.equal(calls, 0);
});

test("reviews ready proposals before the next batch and protects the last review call", async () => {
  const multiple = { ...entry, text: [text, text, text].join("\n") };
  const run = await coordinateSkill(multiple, { ...request, batchSize: 2, maxCalls: 5 });
  assert.deepEqual(
    run.nodes.map((n) => n.status),
    ["proposed", "budget", "budget"],
  );
  assert.equal(run.usage.calls, 4);
  assert.deepEqual(
    run.trace.map((e) => e.stage),
    ["plan", "classify", "propose", "challenge", "propose", "classify"],
  );
  assert.deepEqual(run.trace[1].indices, [0, 1]);
  const limited = await coordinateSkill(entry, { ...request, reserveTokens: request.maxTokens });
  assert.equal(limited.usage.calls, 1);
  assert.equal(limited.nodes[0].status, "budget");
});

test("an oversized label quote does not keep a sibling from independent review", async () => {
  const tooLong = `Annotate ${"x".repeat(4100)}.`;
  const result = await coordinateSkill(
    { ...entry, text: `${tooLong}\n\n${text}` },
    {
      ...request,
      maxOutputTokens: 10000,
      async provide(task) {
        return JSON.stringify(
          task.stage === "classify"
            ? labels(task).map((item) =>
                item.evidence === tooLong ? { ...item, labels: ["fact"] } : item,
              )
            : reply(task),
        );
      },
    },
  );
  assert.deepEqual(
    result.nodes.map((node) => node.status),
    ["failed", "proposed"],
  );
  assert.deepEqual(result.trace.find(({ stage }) => stage === "classify")?.indices, [1]);
});

test("plans only readable fragments and rejects tool targets omitted from the plan", async () => {
  for (const [size, requestOmitted] of [[4100, false], [4100, true], [1200, false], [3000, false]] as const) {
    const result = await coordinateSkill(
      { ...entry, text: `Annotate ${"x".repeat(size)}.\n\nThe draft is a work in progress.` },
      {
        ...request,
        countTokens: (raw) => Buffer.byteLength(raw),
        countOutputTokens: size === 1200 ? (raw) => Buffer.byteLength(raw) : undefined,
        outputAccounting: size === 3000 ? "raw" : undefined,
        maxTokens: 4000,
        maxOutputTokens: 1024,
        async provide(task) {
          if (task.stage === "plan") {
            assert.deepEqual((task.items as { id: number }[]).map(({ id }) => id), [1]);
            return JSON.stringify({
              ...plan,
              tools: requestOmitted ? [{ id: 0, tool: "inspectScope" }] : [],
            });
          }
          return JSON.stringify(labels(task, ["fact"]));
        },
      },
    );
    assert.deepEqual(result.nodes.map(({ status }) => status), [
      "failed",
      requestOmitted ? "blocked" : "classified",
    ]);
    assert.deepEqual(
      result.trace.map(({ indices }) => indices),
      requestOmitted ? [[1]] : [[1], [1]],
    );
    assert.ok(result.usage.tokens <= 4000);
  }
});

test("keeps a readable sibling when an advisory estimate is large and the full plan is over budget", async () => {
  const result = await coordinateSkill(
    { ...entry, text: `Annotate ${"x".repeat(3000)}.\n\nThe draft is a work in progress.` },
    {
      ...request,
      countTokens: (raw) => Buffer.byteLength(raw),
      maxTokens: 4000,
      maxOutputTokens: 1024,
      async provide(task) {
        if (task.stage === "plan") {
          assert.deepEqual((task.items as { id: number }[]).map(({ id }) => id), [1]);
          return JSON.stringify(plan);
        }
        return JSON.stringify(labels(task, ["fact"]));
      },
    },
  );
  assert.deepEqual(result.nodes.map(({ status }) => status), ["budget", "classified"]);
  assert.equal(result.usage.calls, 2);
  assert.deepEqual(result.trace.map(({ indices, status }) => [indices, status]), [
    [[0, 1], "budget"],
    [[1], "ok"],
    [[1], "ok"],
  ]);
});

test("splits a batch when its required quotes exceed the classification reply cap", async () => {
  const description = `The draft contains ${"é".repeat(300)}.`;
  const result = await coordinateSkill({ ...entry, text: `${description}\n\n${description}` }, {
    ...request,
    batchSize: 4,
    countOutputTokens: (raw) => Buffer.byteLength(raw),
    maxOutputTokens: { plan: 4096, classify: 1024, escalate: 4096, propose: 4096, challenge: 4096 },
    async provide(task) {
      return JSON.stringify(task.stage === "plan" ? plan : labels(task, ["fact"]));
    },
  });
  assert.deepEqual(result.nodes.map(({ status }) => status), ["classified", "classified"]);
  assert.deepEqual(
    result.trace.filter(({ stage }) => stage === "classify").map(({ indices }) => indices),
    [[0], [1]],
  );
  assert.equal(result.usage.calls, 3);
});

test("keeps fragments eligible when only request framing exceeds the reply cap", async () => {
  const description = `The draft contains ${"x".repeat(910)}.`;
  const countTokens = (raw: string) => Buffer.byteLength(raw) + 100;
  const maxOutputTokens = 1024;
  const stages: RuntimeTask["stage"][] = [];
  const result = await coordinateSkill(
    { ...entry, text: description },
    {
      ...request,
      countTokens,
      maxOutputTokens,
      async provide(task) {
        stages.push(task.stage);
        const raw = JSON.stringify(task.stage === "plan" ? plan : labels(task, ["fact"]));
        return {
          text: raw,
          usage: { input: countTokens(JSON.stringify(task)), output: Buffer.byteLength(raw) },
        };
      },
    },
  );
  assert.deepEqual(stages, ["plan", "classify"]);
  assert.equal(result.nodes[0].status, "classified");
  assert.equal(result.trace[1].accounting, "reported");
  assert.equal(result.trace[1].output, 972);
});

test("uses requested tools and escalates one uncertain fragment with its own local context", async () => {
  const tasks: RuntimeTask[] = [];
  const result = await coordinateSkill(
    { ...entry, text: text + "\n\nAnnotate the draft." },
    {
      ...request,
      async provide(task) {
        tasks.push(task);
        if (task.stage === "plan")
          return JSON.stringify({ ...plan, tools: [{ id: 1, tool: "inspectScope" }] });
        if (task.stage === "classify")
          return JSON.stringify([labels(task, ["uncertain"])[0], labels(task, ["fact"])[1]]);
        return JSON.stringify(reply(task));
      },
    },
  );
  assert.deepEqual(
    result.nodes.map((n) => n.status),
    ["proposed", "classified"],
  );
  assert.deepEqual(
    result.trace.map((t) => t.stage),
    ["plan", "classify", "escalate", "propose", "challenge"],
  );
  assert.equal(result.trace[2].reason, "uncertain");
  assert.deepEqual(result.trace[2].indices, [0]);
  assert.match(JSON.stringify(tasks[1].items), /"scope"/);
  assert.match(JSON.stringify(tasks[2].items), /"references"/);
  assert.doesNotMatch(JSON.stringify(tasks[2].items), /Annotate/);
});

test("does not turn a dependent passage into an independent rule", async () => {
  const result = await coordinateSkill(
    { ...entry, text: "Read the report.\n\nNever publish it." },
    {
      ...request,
      async provide(task) {
        if (task.stage === "classify")
          return JSON.stringify(labels(task, ["dependent", "prohibition"]));
        return JSON.stringify(reply(task));
      },
    },
  );
  assert.deepEqual(
    result.trace.map((t) => t.reason),
    ["unresolved", "unresolved", "dependent"],
  );
  assert.equal(result.nodes.at(-1)?.status, "ineligible");
});

test("stops on repeated uncertainty, abstention, disagreement or an invalid condition", async () => {
  for (const [stage, response, status] of [
    ["classify", null, "abstained"],
    ["propose", null, "abstained"],
    ["challenge", null, "disputed"],
    ["propose", { ...rule, conditions: [] }, "failed"],
    ["challenge", { ...rule, conditions: [] }, "failed"],
  ] as const) {
    const run = await coordinateSkill(entry, {
      ...request,
      async provide(task) {
        if (stage === "classify" && (task.stage === "classify" || task.stage === "escalate"))
          return JSON.stringify(labels(task, ["uncertain"]));
        return JSON.stringify(task.stage === stage ? response : reply(task));
      },
    });
    assert.equal(run.nodes[0].status, status);
    assert.equal(run.nodes[0].proposal, undefined);
    assert.equal(run.usage.calls, stage === "challenge" ? 4 : 3);
  }
});

test("blocks unsafe plans and strips private provider errors from traces", async () => {
  for (const stage of ["plan", "challenge"]) {
    const result = await coordinateSkill(entry, {
      ...request,
      async provide(task) {
        if (task.stage === stage) {
          if (stage === "plan")
            return JSON.stringify({ ...plan, tools: [{ id: 123, tool: "inspectScope" }] });
          throw new Error("private-path");
        }
        return JSON.stringify(reply(task));
      },
    });
    assert.equal(result.nodes[0].status, stage === "plan" ? "blocked" : "failed");
    assert.equal(result.usage.calls, stage === "plan" ? 1 : 4);
    assert.doesNotMatch(JSON.stringify(result), /private-path/);
  }
});

test("revalidates cached readings, mints fresh proposals and invalidates after context changes", async () => {
  const cache = {
    project: "private-project",
    permissions: "private-grant",
    schema: "1",
    store: new Map<string, string>(),
  };
  const input = { ...entry, text: "## Drafts\n" + text };
  const first = await coordinateSkill(input, { ...request, cache });
  const cached = await coordinateSkill(input, { ...request, cache, maxCalls: 0, maxTokens: 0 });
  assert.deepEqual(cached.usage, { calls: 0, tokens: 0 });
  assert.equal(cached.trace.length, 4);
  assert.ok(cached.trace.every((t) => t.status === "cached"));
  const one = first.nodes.at(-1)!.proposal!;
  const two = cached.nodes.at(-1)!.proposal!;
  assert.notEqual(one, two);
  for (const proposal of [one, two]) approveDirective(proposal, input, { approved: true });
  const changed = await coordinateSkill(
    { ...input, text: "## Notices\n" + text },
    { ...request, cache },
  );
  assert.equal(changed.usage.calls, 4);
});

test("compiles the entry once however many instructions it proposes", async (t) => {
  const split = t.mock.method(String.prototype, "split");
  const scans: number[] = [];
  for (const count of [2, 20]) {
    const source = Array(count).fill(text).join("\n\n");
    split.mock.resetCalls();
    const { nodes } = await coordinateSkill(
      { ...entry, text: source },
      { ...request, maxCalls: 100, maxTokens: 1e6 },
    );
    assert.equal(nodes.filter((n) => n.status === "proposed").length, count);
    scans.push(split.mock.calls.filter((c) => String(c.this) === source).length);
  }
  assert.ok(scans[0] > 0);
  assert.equal(scans[1], scans[0]);
});
