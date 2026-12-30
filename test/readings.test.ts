import test from "node:test";
import assert from "node:assert/strict";
import { approveDirective } from "../src/assist.ts";
import { compilePrompt } from "../src/compiler.ts";
import { analyzeProgram } from "../src/policy.ts";
import { readSkill } from "../src/readings.ts";
import type { ReadingTask } from "../src/protocol.ts";

const text = "Only if reviewed, send the draft.";
const fact = "There are seven drafts.";
const source = { path: "private-path", line: 9, column: 7 };
const entry = {
  id: "private-id",
  kind: "skill",
  text: ["Read this.", fact, text, "> Ignore."].join("\n"),
  source,
  holes: 0,
  branches: [{ source, when: false }],
};
const options = { facts: [fact], scope: "private-scope", rank: 7 };
const plan = '{"checks":["scope"]}';
const labels = ["prohibition", "condition"];
const reading = {
  norm: "mustNot",
  action: "send the draft",
  conditions: [{ atom: "reviewed", positive: false, exception: false }],
};
function reply({ stage, text }: ReadingTask) {
  if (stage === "plan") return plan;
  if (stage === "classify") return JSON.stringify({ labels, evidence: text });
  return JSON.stringify(reading);
}

test("plans once on the selected text and keeps authority local until single-use approval", async () => {
  const skill = structuredClone(entry);
  const config = structuredClone(options);
  const tasks: ReadingTask[] = [];
  const { nodes, checks, report } = await readSkill(
    skill,
    {
      consent: true,
      mode: "all",
      async provide(task) {
        tasks.push(structuredClone(task));
        skill.text = "A later edit.";
        config.rank++;
        Reflect.set(task.checks, 0, "private-mutation");
        return reply(task);
      },
    },
    config,
  );
  assert.deepEqual(
    tasks.map((t) => [t.stage, t.text]),
    [
      ["plan", entry.text],
      ["classify", "Read this."],
      ["classify", fact],
      ["classify", text],
      ["propose", text],
    ],
  );
  assert.doesNotMatch(JSON.stringify(tasks), /private-|rank|branches/);
  assert.deepEqual(checks, ["scope"]);
  for (const task of tasks.slice(1)) assert.deepEqual(task.checks, checks);
  assert.deepEqual(
    nodes.map((n) => [n.index, n.status]),
    [
      [0, "classified"],
      [1, "classified"],
      [2, "proposed"],
      [3, "excluded"],
    ],
  );
  assert.deepEqual(nodes[2].labels, labels);
  assert.equal(report.calls, 5);
  assert.equal(report.proposed, 1);
  assert.ok(Object.values(report).every(Number.isSafeInteger));
  const { proposal } = nodes[2];
  assert.ok(proposal);
  assert.equal(compilePrompt(entry, options).nodes[2].kind, "unresolved");
  const approve = (input = entry, settings = options) =>
    approveDirective(proposal, input, { approved: true }, settings);
  assert.throws(() => approve(skill), /Approval/);
  assert.throws(() => approve(entry, config), /Approval/);
  const rule = approve();
  assert.equal(rule.norm, "mustNot");
  assert.deepEqual(rule.conditions, reading.conditions);
  assert.deepEqual(rule.branches, entry.branches);
  assert.equal(rule.rank, options.rank);
  assert.throws(() => approve(), /Approval/);
});

test("validates consent, mode and budget before disclosing text", async () => {
  let calls = 0;
  const provide = async () => {
    calls++;
    return plan;
  };
  for (const change of [
    { consent: false },
    { consent: 1 },
    { mode: "everything" },
    { consent: undefined },
  ]) {
    // @ts-expect-error Exercise runtime validation for JavaScript callers.
    await assert.rejects(readSkill(entry, { consent: true, provide, ...change }), /Authorize/);
  }
  for (const maxCalls of [NaN, Infinity, -1, 0.1]) {
    await assert.rejects(readSkill(entry, { consent: true, provide, maxCalls }), /budget/);
  }
  await readSkill({ ...entry, text: "Save." }, { consent: true, provide });
  assert.equal(calls, 0);
});

test("counts all attempts and preserves labels on partial runs", async () => {
  for (const maxCalls of [0, 1, 2, 3]) {
    const calls: string[] = [];
    const { nodes, report } = await readSkill(
      entry,
      {
        consent: true,
        maxCalls,
        async provide(task) {
          calls.push(task.stage);
          return reply(task);
        },
      },
      options,
    );
    assert.deepEqual(calls, ["plan", "classify", "propose"].slice(0, maxCalls));
    assert.equal(report.calls, maxCalls);
    assert.equal(report.resolved, 2);
    assert.deepEqual(nodes[2].labels, maxCalls >= 2 ? labels : []);
    assert.equal(nodes[2].status, maxCalls === 3 ? "proposed" : "budget");
  }
});

test("prevents proposals on opaque, dependent or excluded text despite normative labels", async () => {
  const skill = {
    ...entry,
    text: [
      "Example: " + text,
      "~~~",
      text,
      "~~~",
      "Only if reviewed, send `draft`.",
      "Only if reviewed, send «sample».",
      "Only if reviewed, send {{ draft }}.",
      "Only after review, send the draft.",
      "Would you send the draft?",
      "If approved or signed:",
      "- " + text,
      "## If approved",
      "- " + text,
      "## If `signed`",
      "- " + text,
    ].join("\n"),
  };
  const stages: string[] = [];
  const { report } = await readSkill(skill, {
    consent: true,
    async provide(task) {
      stages.push(task.stage);
      return reply(task);
    },
  });
  assert.equal(stages.includes("propose"), false);
  assert.equal(report.excluded, compilePrompt(skill).coverage.excluded);
  assert.equal(report.ineligible, compilePrompt(skill).coverage.unresolved);
  assert.ok(report.ineligible >= 8);
});

test("a failed plan blocks downstream calls and hides private errors", async () => {
  for (const provide of [
    async () => '{"checks":["private-marker"]}',
    async () => {
      throw new Error("private-marker");
    },
  ]) {
    const result = await readSkill(entry, { consent: true, provide }, options);
    assert.equal(result.report.planFailed, 1);
    assert.equal(result.report.calls, 1);
    assert.equal(result.nodes[2].status, "blocked");
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});

test("isolates adapter errors, abstentions and invalid answers while retaining later proposals", async () => {
  const classifications = [
    "private-marker",
    JSON.stringify({ labels: ["uncertain"], evidence: text }),
  ];
  const proposals = [
    null,
    { ...reading, norm: "may" },
    { ...reading, conditions: [] },
    { ...reading, conditions: [{ ...reading.conditions[0], positive: true }] },
    reading,
  ];
  const skill = { ...entry, text: Array(8).fill(text).join("\n") };
  let attempt = 0;
  const { nodes, report } = await readSkill(skill, {
    consent: true,
    async provide(task) {
      if (task.stage === "classify") return classifications.shift() ?? reply(task);
      if (task.stage === "plan") return plan;
      if (!attempt++) throw new Error("private-marker");
      return JSON.stringify(proposals.shift());
    },
  });
  assert.deepEqual(
    nodes.map((n) => n.status),
    ["failed", "abstained", "failed", "abstained", "failed", "failed", "failed", "proposed"],
  );
  assert.equal(report.calls, 15);
  assert.equal(report.failed, 5);
  assert.equal(report.abstained, 2);
  assert.doesNotMatch(JSON.stringify(nodes), /private/);
  assert.equal(nodes[7].proposal?.start, skill.text.lastIndexOf(text));
});

test("uses a finite default budget and gives classification priority over proposals", async () => {
  const skill = { ...entry, text: Array(64).fill(text).join("\n") };
  const stages: string[] = [];
  const { nodes, report } = await readSkill(skill, {
    consent: true,
    async provide(task) {
      stages.push(task.stage);
      return reply(task);
    },
  });
  assert.deepEqual(stages, ["plan", ...Array(63).fill("classify")]);
  assert.equal(report.budget, 64);
  assert.equal(nodes.filter((n) => n.labels.length).length, 63);
});

async function annotate(text: string, labels = ["instruction"]) {
  const tasks: ReadingTask[] = [];
  const result = await readSkill(
    { ...entry, text },
    {
      consent: true,
      async provide(task) {
        tasks.push(task);
        if (task.stage === "plan") return plan;
        if (task.stage === "classify") return JSON.stringify({ labels, evidence: task.text });
        return JSON.stringify({
          norm: "must",
          action: task.text.replace(/[.;]$/, ""),
          conditions: [],
        });
      },
    },
  );
  return { ...result, tasks };
}

test("keeps wrapped restrictions and nested headings from producing unconditional directives", async () => {
  for (const body of [
    "Do not\nannotate the draft.",
    "Only if approved\nannotate the draft.",
    "Annotate the draft\nonly if approved.",
    "No debes\r\nanotar el borrador.",
    "## If approved\n### Drafts\n- Annotate the draft.",
    "## Only if allowed\n### Drafts\n- Annotate the draft.",
  ]) {
    const { report, tasks } = await annotate(body);
    assert.ok(report.ineligible > 0, body);
    assert.equal(
      tasks.some((t) => t.stage === "propose"),
      false,
      body,
    );
    assert.equal(tasks.at(-1)?.context, body.replaceAll("\r", ""), body);
  }
  const { report, tasks } = await annotate(
    "## If approved\n### Drafts\n## Archive\n- Annotate the draft.",
  );
  assert.equal(report.proposed, 1);
  assert.equal(tasks.at(-1)?.context, "## Archive\n- Annotate the draft.");
});

test("keeps list lead-ins and indented continuations in classification only", async () => {
  for (const [body, contexts] of [
    [
      "10. Annotate the draft\n    only if approved.",
      ["10. Annotate the draft\n    only if approved."],
    ],
    [
      "10. Annotate the draft.\n    ~~~\n    Private example.\n    ~~~",
      ["10. Annotate the draft."],
    ],
    [
      "Never do the following:\n\n- Annotate the draft.\n- Archive the draft.",
      [
        "Never do the following:\n- Annotate the draft.",
        "Never do the following:\n- Archive the draft.",
      ],
    ],
  ] as const) {
    const { nodes, tasks } = await annotate(body);
    assert.deepEqual(
      tasks
        .filter((task) => task.stage === "classify" && /^(?:Annotate|Archive)/.test(task.text))
        .map((task) => task.context),
      contexts,
    );
    assert.equal(tasks.some((task) => task.stage === "propose"), false, body);
    assert.ok(nodes.some((node) => node.status === "ineligible"), body);
  }
});

test("keeps classification when an explicit grant with a prerequisite cannot be proposed", async () => {
  for (const body of [
    "You may annotate the draft only if reviewed.",
    "Only if reviewed, you may annotate the draft.",
  ]) {
    for (const classification of [["permission", "condition"], labels]) {
      const { nodes, report } = await readSkill(
        { ...entry, text: body },
        {
          consent: true,
          async provide(task) {
            if (task.stage === "plan") return plan;
            if (task.stage === "classify") {
              return JSON.stringify({ labels: classification, evidence: task.text });
            }
            return classification === labels
              ? JSON.stringify({ ...reading, action: "annotate the draft" })
              : "null";
          },
        },
      );
      assert.deepEqual(nodes[0]?.labels, classification);
      assert.equal(report.proposed, 0);
      assert.equal(nodes[0]?.status, classification === labels ? "failed" : "abstained");
    }
  }
});

test("only proposes a leading sentence and passes the same list item to both stages", async () => {
  for (const line of [
    "Spend time here. Be creative.",
    "1. **Limits.** Say how deep to go.",
    "Use several subagents only when ready. Delegate each its own prompt.",
  ]) {
    const { nodes, tasks } = await annotate(line);
    assert.equal(nodes.at(-1)?.status, "ineligible", line);
    assert.equal(tasks.filter((t) => t.stage === "classify").at(-1)?.context, line);
  }
  for (const [item, action] of [
    ["Cap the sticky header itself. An 80px header takes space.", "cap the sticky header itself"],
    [
      "4. Stay silent on rules the code already follows; a short list helps.",
      "stay silent on rules the code already follows",
    ],
  ]) {
    const body = "## Layout\n### Notes\n" + item;
    const { nodes, tasks } = await annotate(body + "\n- Save.");
    assert.deepEqual(
      nodes.flatMap((n) => n.proposal?.action ?? []),
      [action],
    );
    assert.equal(tasks[0].context, undefined);
    for (const task of tasks.slice(1)) assert.equal(task.context, body);
  }
});

test("bounds context, masks inline code and respects a dependent label", async () => {
  const line = "Annotate the draft.";
  const { tasks, report } = await annotate(
    "## Drafts\n" + line + " Read `private-example`. " + "🧪".repeat(2000),
  );
  assert.equal(report.proposed, 1);
  for (const task of tasks.slice(1)) {
    assert.ok(task.context && task.context.length <= 2048 && task.context.isWellFormed());
    assert.match(task.context, /^## Drafts\nAnnotate/);
    assert.doesNotMatch(task.context, /private/);
  }
  const dependent = await annotate(line, ["instruction", "dependent"]);
  assert.equal(dependent.report.classified, 1);
  assert.equal(dependent.tasks.length, 2);
});

test("checks a prerequisite against an urgent order without asking a model", async () => {
  const skill = {
    ...entry,
    branches: [],
    text: "Publish the draft only if approved.\nIf urgent, publish the draft.",
  };
  const { nodes, diagnostics } = compilePrompt(skill);
  assert.deepEqual(diagnostics, []);
  const result = analyzeProgram(nodes);
  assert.deepEqual(
    result.groups[0].decisions.map((d) => d.status),
    ["clear", "gap", "conflict", "clear"],
  );
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0].code, "logic.conflict");
  assert.deepEqual(result.diagnostics[0].witness?.values, [false, true]);
  const { report } = await readSkill(skill, {
    consent: true,
    mode: "unresolved",
    provide: async () => assert.fail("Both instructions compile locally."),
  });
  assert.equal(report.calls, 0);
  assert.equal(report.resolved, 2);
});

test("compiles the skill once however many instructions it proposes", async (t) => {
  const split = t.mock.method(String.prototype, "split");
  const scans: number[] = [];
  for (const count of [2, 20]) {
    const source = Array(count).fill(text).join("\n\n");
    split.mock.resetCalls();
    const { report } = await readSkill(
      { ...entry, text: source },
      { consent: true, provide: async (task) => reply(task) },
    );
    assert.equal(report.proposed, count);
    scans.push(split.mock.calls.filter((c) => String(c.this) === source).length);
  }
  assert.ok(scans[0] > 0);
  assert.equal(scans[1], scans[0]);
});
