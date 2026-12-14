import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinateScope, scan, type ScopeRequest, type RuntimeTask } from "../src/index.ts";
import { verifiedScope } from "../src/scope-reading.ts";

const target = "Escalate the ticket only when the editor accepts the final response.";

function example(prefix: string) {
  const entry = {
    id: "private-id",
    kind: "prompt",
    holes: 0,
    source: { path: "private.md", line: 12, column: 1 },
    text: prefix + target + "\n- Hidden sibling.",
  };
  const calls: RuntimeTask[] = [];
  const request: ScopeRequest = {
    context: true,
    consent: true,
    start: prefix.length,
    models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
    maxCalls: 2,
    maxTokens: 10000,
    maxOutputTokens: 256,
    countTokens: (t) => t.length,
    async provide(task) {
      calls.push(task);
      return JSON.stringify({
        role: task.kind === "lead" ? "restriction" : "topic",
        evidence: task.text,
      });
    },
  };
  return { entry, request, calls };
}

test("classifies only the enclosing title and introduction, one exact quote per task", async () => {
  const { entry, request, calls } = example("# Billing\r\nFor archived tickets:\r\n- ");
  const result = await coordinateScope(entry, request, { scope: "private-scope", rank: 6 });
  assert.equal(result.status, "classified");
  assert.deepEqual(
    calls.map(({ stage, kind, text }) => [stage, kind, text]),
    [
      ["classify", "heading", "Billing"],
      ["classify", "lead", "For archived tickets:"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(calls), /private|sibling|escalate|final response|rank/i);
  assert.doesNotMatch(JSON.stringify(result.trace), /Billing|archived/);
  assert.equal("proposal" in result, false);
  assert.deepEqual(result.reading, {
    start: request.start,
    citations: [
      { kind: "heading", text: "Billing", start: 2, end: 9, role: "topic" },
      { kind: "lead", text: "For archived tickets:", start: 11, end: 32, role: "restriction" },
    ],
  });
});

test("binds a frozen reading to its entry, selected offset and authority", async () => {
  const { entry, request } = example("# Billing\n- ");
  const { reading } = await coordinateScope(entry, request);
  assert.ok(reading);
  assert.ok([reading, reading.citations, ...reading.citations].every(Object.isFrozen));
  assert.ok(verifiedScope(reading, entry, request.start, {}));
  assert.ok(!verifiedScope(structuredClone(reading), entry, request.start, {}));
  assert.ok(!verifiedScope(reading, entry, request.start + 1, {}));
  assert.ok(!verifiedScope(reading, entry, request.start, { rank: 7 }));
  entry.text = entry.text.replace("Billing", "Finance");
  assert.ok(!verifiedScope(reading, entry, request.start, {}));
});

test("abstains on uncertainty and fails closed on fabricated evidence or authority", async () => {
  const { entry, request } = example("# Billing\n- ");
  const unsure = await coordinateScope(entry, {
    ...request,
    provide: async () => '{"role":"uncertain","evidence":"Billing"}',
  });
  assert.equal(unsure.status, "abstained");
  assert.equal(unsure.reading, undefined);
  for (const raw of [
    '{"role":"topic","evidence":"billing"}',
    '{"role":"topic","evidence":"Billing","rank":9}',
    '{"role":"topic","role":"restriction","evidence":"Billing"}',
    '{"role":"instruction","evidence":"Billing"}',
    "null",
    "private response",
  ]) {
    const result = await coordinateScope(entry, { ...request, provide: async () => raw });
    assert.equal(result.status, "failed");
    assert.equal(result.reading, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private|Billing/);
  }
});

test("stops at the first uncertain role before sending another quote", async () => {
  const { entry, request } = example("# Workflow\n## Billing\n- ");
  const sent: unknown[] = [];
  const result = await coordinateScope(entry, {
    ...request,
    provide: async ({ text }) => {
      sent.push(text);
      return JSON.stringify({ role: "uncertain", evidence: text });
    },
  });
  assert.equal(result.status, "abstained");
  assert.deepEqual(sent, ["Workflow"]);
  assert.equal(result.reading, undefined);
});

test("requires explicit consent, full context and a reply that can fit", async () => {
  const { entry, request, calls } = example("# Billing\n- ");
  await assert.rejects(coordinateScope(entry, { ...request, consent: false as true }));
  for (const change of [
    { context: false as true },
    { start: 0 },
    { outputAccounting: "raw" as const, maxOutputTokens: 10 },
  ])
    assert.equal((await coordinateScope(entry, { ...request, ...change })).status, "ineligible");
  for (const prefix of ["- ", "# {{unknown}}\n- ", "# " + "x".repeat(4096) + "\n- "]) {
    const fixture = example(prefix);
    assert.equal((await coordinateScope(fixture.entry, fixture.request)).status, "ineligible");
    assert.equal(fixture.calls.length, 0);
  }
  assert.equal(calls.length, 0);
});

test("withholds partial readings and revalidates the private cache", async () => {
  const { entry, request, calls } = example("# Workflow\n## Billing\n- ");
  const store = new Map<string, string>();
  request.cache = { project: "p", permissions: "read", schema: "one", store };
  const partial = await coordinateScope(entry, { ...request, maxCalls: 1 });
  assert.equal(partial.status, "budget");
  assert.equal(partial.reading, undefined);
  const completed = await coordinateScope(entry, request);
  assert.deepEqual(
    completed.trace.map((event) => event.status),
    ["cached", "ok"],
  );
  const replay = { ...request, maxCalls: 0 };
  assert.equal((await coordinateScope(entry, replay)).status, "classified");
  const changed = { ...entry, text: entry.text.replace("ticket", "report") };
  assert.equal((await coordinateScope(changed, replay)).status, "budget");
  for (const key of store.keys()) store.set(key, '{"role":"topic","evidence":"invented"}');
  assert.equal((await coordinateScope(entry, replay)).status, "failed");
  assert.equal(calls.length, 2);
});

test("checks every original line for markup before sharing even a clean parent", async () => {
  for (const fragment of [
    "## Billing <!-- hidden -->",
    "## [Billing](private.md)",
    "## [Billing][account]",
    "## <span hidden>Billing</span>",
    "## Billing https://example.test/x",
    "## Billing billing@example.test",
    "## Billing `file.md`",
    "For [archived](private.md) tickets:",
    "For archived tickets: <!-- hidden -->",
  ]) {
    const { entry, request, calls } = example("# Workflow\r\n" + fragment + "\r\n- ");
    const result = await coordinateScope(entry, request);
    assert.equal(result.status, "ineligible", fragment);
    assert.equal(calls.length, 0, fragment);
  }
});

test("withholds headings inside HTML blocks before sharing even a clean parent", async () => {
  for (const fragment of [
    "</div>\n## Billing",
    "<div hidden>\n\n## Billing\n\n</div>",
    "<details>\n\n## Billing\n\n</details>",
    "<div\n  hidden>\n\n## Billing\n\n</div>",
  ]) {
    const { entry, request, calls } = example("# Workflow\n\n" + fragment + "\n\n- ");
    assert.equal((await coordinateScope(entry, request)).status, "ineligible", fragment);
    assert.equal(calls.length, 0, fragment);
  }
});

test("withholds cataloged prompt quotes when discarded source can hide them", async () => {
  for (const markup of ["<div hidden>", "</div>", "<!--"]) {
    const { entry, request, calls } = example("# Internal billing\n- ");
    const { entries } = scan([
      { path: ".agents/prompts/ops.md", text: `${markup}\n## operations\n${entry.text}` },
    ]);
    assert.equal(entries.length, 1, markup);
    assert.equal(entries[0].text, entry.text, markup);
    const result = await coordinateScope(entries[0], request);
    assert.equal(result.status, "ineligible", markup);
    assert.equal(calls.length, 0, markup);
  }
});

test("classifies a cataloged prompt after a closed comment", async () => {
  const { entry, request, calls } = example("# Billing\r\n- ");
  const { entries } = scan([
    { path: ".agents/prompts/ops.md", text: `<!-- notes -->\r\n## operations\r\n${entry.text}` },
  ]);
  const result = await coordinateScope(entries[0], request);
  assert.equal(result.status, "classified");
  assert.deepEqual(calls.map(({ text }) => text), ["Billing"]);
});

test("classifies a cataloged prompt after a fenced example in another prompt", async () => {
  for (const fence of ["```", "~~~~"]) {
    const { entry, request, calls } = example("# Billing\r\n- ");
    const { entries } = scan([
      {
        path: ".agents/prompts.md",
        text: `## format\r\n${fence}xml\r\n<result>ok</result>\r\n<!-- literal\r\n${fence} \r\n## operations\r\n${entry.text}`,
      },
    ]);
    assert.equal(entries.length, 2);
    assert.equal((await coordinateScope(entries[1], request)).status, "classified");
    assert.deepEqual(calls.map(({ text }) => text), ["Billing"]);
  }
});

test("classifies a heading after a fenced example in the same prompt", async () => {
  const { entry, request, calls } = example("```xml\n<result>ok</result>\n```\n# Billing\n- ");
  assert.equal((await coordinateScope(entry, request)).status, "classified");
  assert.deepEqual(calls.map(({ text }) => text), ["Billing"]);
});

test("withholds a quote that is still in a fence in the default Markdown scan", async () => {
  const { entry, request, calls } = example(
    "Intro paragraph.\n2. Example\n   ```\n    ```\n# Sample heading\n- ",
  );
  assert.equal((await coordinateScope(entry, request)).status, "ineligible");
  assert.equal(calls.length, 0);
});

test("ignores markup in fences implicitly closed at a container boundary", async () => {
  for (const fence of ["> ```xml\n> <result>ok</result>", "- ```xml\n  <result>ok</result>"]) {
    const { entry, request, calls } = example("# Billing\n- ");
    const { entries } = scan([
      { path: ".agents/prompts.md", text: `## example\n${fence}\n## operations\n${entry.text}` },
    ]);
    assert.equal(entries.length, 2);
    assert.equal((await coordinateScope(entries[1], request)).status, "classified", fence);
    assert.deepEqual(calls.map(({ text }) => text), ["Billing"]);
  }
});

test("withholds a partial lead before sharing any citation", async () => {
  for (const [lead, status] of [
    ["Do not use the following steps for archived tickets. If approved:", "ineligible"],
    ["If approved:", "classified"],
  ]) {
    const { entry, request, calls } = example(`# Workflow\n${lead}\n- `);
    assert.equal((await coordinateScope(entry, request)).status, status);
    assert.deepEqual(calls.map(({ text }) => text), status === "classified" ? ["Workflow", lead] : []);
  }
});

test("does not trust an apparent fence starting inside a comment", async () => {
  const { entry, request, calls } = example("# Internal billing\n- ");
  const { entries } = scan([
    {
      path: ".agents/prompts.md",
      text: `<!--\n\`\`\`\n-->\n<div hidden>\n\`\`\`\n## operations\n${entry.text}`,
    },
  ]);
  assert.equal((await coordinateScope(entries[0], request)).status, "ineligible");
  assert.equal(calls.length, 0);
});
