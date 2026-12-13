import assert from "node:assert/strict";
import test from "node:test";
import {
  approveDirective,
  coordinatePrerequisite,
  type PrerequisiteRequest,
  type RuntimeTask,
} from "../src/index.ts";

const action = "Escalate the ticket";
const atom = "the editor accepts the final response";
const sentence = action + " only when " + atom + ".";
const entry = {
  id: "private-id",
  kind: "prompt",
  holes: 0,
  source: { path: "private.md", line: 4, column: 1 },
  text: "Private prefix.\n\n" + sentence + "\nYou must escalate the ticket.",
};
const reply = JSON.stringify({
  norm: "mustNot",
  action,
  conditions: [{ atom, positive: false, exception: false }],
});
const request: PrerequisiteRequest = {
  start: entry.text.indexOf(sentence),
  consent: true,
  models: {
    plan: "plan",
    classify: "small",
    escalate: "specialist",
    propose: "reader",
    challenge: "reviewer",
  },
  maxCalls: 2,
  maxTokens: 10000,
  maxOutputTokens: 256,
  countTokens: (text) => text.length,
  provide: async () => reply,
};

test("only the chosen sentence goes to two independent readers before approval", async () => {
  const calls: RuntimeTask[] = [];
  const result = await coordinatePrerequisite(entry, {
    ...request,
    async provide(task) {
      calls.push(task);
      return reply;
    },
  });
  assert.equal(result.status, "proposed");
  assert.equal(calls[0].stage, "propose");
  assert.equal(calls[0].text, sentence);
  assert.deepEqual(calls[1], { ...calls[0], stage: "challenge" });
  assert.doesNotMatch(JSON.stringify(calls), /private|You must escalate the ticket\./i);
  const proposal = result.proposal!;
  const rule = approveDirective(proposal, entry, { approved: true });
  assert.equal(rule.norm, "mustNot");
  assert.equal(rule.action, action.toLowerCase());
  assert.deepEqual(rule.conditions, [{ atom, positive: false, exception: false }]);
  assert.throws(() => approveDirective(proposal, entry, { approved: true }));
});

test("classifies a single uncertain sentence with exact evidence and never proposes", async () => {
  for (const [subject, label] of [
    ["Reconcile the invoice", "instruction"],
    ["Invoices appear", "fact"],
  ]) {
    const text = subject + " only when finance approves the adjustment.";
    const source = { ...entry, text: entry.text.replace(sentence, text) };
    const mode = "classify";
    const tasks: RuntimeTask[] = [];
    const result = await coordinatePrerequisite(source, {
      ...request,
      mode,
      maxCalls: 1,
      async provide(task) {
        tasks.push(task);
        return JSON.stringify({ labels: [label, "condition"], evidence: text });
      },
    });
    assert.equal(result.status, "classified");
    assert.deepEqual(result.labels, [label, "condition"]);
    assert.equal(result.proposal, undefined);
    assert.deepEqual(
      tasks.map((t) => [t.stage, t.text]),
      [["classify", text]],
    );
    assert.doesNotMatch(JSON.stringify(tasks), /private|You must escalate the ticket\./i);
    for (const [labels, evidence, status] of [
      [["uncertain"], text, "abstained"],
      [["fact"], subject, "failed"],
      [["fact", "uncertain"], text, "failed"],
    ]) {
      const reading = await coordinatePrerequisite(source, {
        ...request,
        mode,
        provide: async () => JSON.stringify({ labels, evidence }),
      });
      assert.equal(reading.status, status);
      assert.equal(reading.proposal, undefined);
    }
  }
});

test("declines descriptions, fragments and context-dependent sentences before calling a reader", async () => {
  let calls = 0;
  const local = {
    ...request,
    start: 0,
    provide: async () => {
      calls++;
      return reply;
    },
  };
  await assert.rejects(coordinatePrerequisite(entry, { ...request, consent: false as true }));
  for (const text of [
    ...[
      "Build logs appear",
      "Review comments appear",
      "Open tickets appear",
      "You may escalate the ticket",
      "Never escalate the ticket",
      "Escalate the ticket twice",
      "Escalate the ticket for each message",
      "Escalate the ticket during outages",
    ].map((s) => sentence.replace(action, s)),
    ...[
      "the editor does not agree",
      "the editor",
      "editor",
      "the editor agrees and sends the reply",
      "signed or approved",
      "the editor accepts the",
      "they agree",
    ].map((s) => sentence.replace(atom, s)),
    sentence + " Except when waived.",
    sentence + "\n- **Unless** waived.",
    sentence + "\n<!-- note -->\n_This rule_ does not apply when waived.",
    sentence.replace(action, "Escalate it"),
    sentence.replace(atom, "the editor accepts " + '"draft"'),
    sentence.replace(atom, "{{approval}}"),
  ]) {
    const r = await coordinatePrerequisite({ ...entry, text }, local);
    assert.equal(r.status, "ineligible", text);
  }
  for (const mode of ["classify", "propose"] as const) {
    for (const text of [
      "Reconcile it only when finance approves the adjustment.",
      "## Examples\n" + sentence,
      "If required:\n- " + sentence,
    ]) {
      const r = await coordinatePrerequisite(
        { ...entry, text },
        { ...local, mode, start: Math.max(text.indexOf(sentence), 0) },
      );
      assert.equal(r.status, "ineligible", text);
    }
    const input = {
      ...entry,
      text: mode === "classify" ? sentence.replace(action, "Reconcile the invoice") : sentence,
    };
    for (const text of [
      "## For archived tickets\n" + input.text,
      "### Bad example\n" + input.text,
      input.text + "\n\n## Exceptions\nThis rule does not apply when waived.",
      input.text + "\n- [ ] Unless waived.",
      input.text + " Exception: emergencies.",
      input.text + " This rule doesn't apply if waived.",
      input.text + " This  rule doesn’t  apply if waived.",
      ...["him", "her", "us", "me", "them"].map((pronoun) =>
        input.text.replace(" only", " for " + pronoun + " only"),
      ),
    ]) {
      const start = Math.max(0, text.indexOf(input.text));
      const r = await coordinatePrerequisite({ ...input, text }, { ...local, start, mode });
      assert.equal(r.status, "ineligible", text);
    }
    for (const source of [
      { ...input, holes: 1 },
      { ...input, branches: [{ source: entry.source, when: true }] },
      { ...input, origins: [] },
      { ...input, kind: "skill", id: "a#description" },
    ])
      assert.equal((await coordinatePrerequisite(source, { ...local, mode })).status, "ineligible");
  }
  assert.equal(calls, 0);
});

test("requires both independent readings to preserve the entire restriction", async () => {
  for (const [first, second, status] of [
    ["null", reply, "abstained"],
    [reply, "null", "disputed"],
    [reply, reply.replace("mustNot", "must"), "failed"],
    [reply, reply.replace("false", "true"), "failed"],
    [reply, reply.replace(action, "Escalate"), "failed"],
    [reply, reply.replace(atom, "the editor accepts"), "failed"],
    [reply, "private junk", "failed"],
  ]) {
    const r = await coordinatePrerequisite(entry, {
      ...request,
      provide: async (t) => (t.stage === "propose" ? first : second),
    });
    assert.equal(r.status, status);
    assert.equal(r.proposal, undefined);
    assert.doesNotMatch(JSON.stringify(r), /private|ticket|editor/i);
  }
});

test("protects the review budget and binds cached proposals to the original authority", async () => {
  const cache = {
    project: "p",
    permissions: "read",
    schema: "one",
    store: new Map<string, string>(),
  };
  const source = structuredClone(entry);
  const options = { scope: "team", rank: 2 };
  for (const limit of [{ maxCalls: 1 }, { maxTokens: 0 }]) {
    const r = await coordinatePrerequisite(source, { ...request, ...limit }, options);
    assert.equal(r.status, "budget");
    assert.equal(r.usage.calls, 0);
  }
  const fresh = await coordinatePrerequisite(source, { ...request, cache }, options);
  assert.equal(fresh.usage.calls, 2);
  const replay = { ...request, cache, maxCalls: 0 };
  const r = await coordinatePrerequisite(source, replay, options);
  assert.deepEqual(r.usage, { calls: 0, tokens: 0 });
  assert.deepEqual(
    r.trace.map((event) => event.status),
    ["cached", "cached"],
  );
  const yes = { approved: true } as const;
  const p = r.proposal!;
  assert.throws(() => approveDirective(p, source, yes, { ...options, rank: 3 }));
  source.text += " Changed.";
  assert.throws(() => approveDirective(p, source, yes, options));
  assert.equal((await coordinatePrerequisite(source, replay, options)).status, "budget");
  assert.equal(approveDirective(p, entry, yes, options).rank, 2);
});

test("classification can select a complete second sentence without sending its predecessor", async () => {
  const target = "Reconcile the invoice only when finance approves the adjustment.";
  const prefix = "Review the ledger. ";
  const calls: RuntimeTask[] = [];
  const local: PrerequisiteRequest = {
    ...request,
    start: prefix.length,
    mode: "classify",
    async provide(task) {
      calls.push(task);
      return JSON.stringify({ labels: ["instruction", "condition"], evidence: target });
    },
  };
  const r = await coordinatePrerequisite({ ...entry, text: prefix + target }, local);
  assert.equal(r.status, "classified");
  assert.equal(calls[0].text, target);
  assert.doesNotMatch(JSON.stringify(calls), /ledger|private/i);
  for (const previous of [
    "If required. ",
    "Unless waived. ",
    "For archived cases. ",
    "Review the ledger; ",
    "Example: ",
    "## Bills\nReview the ledger. ",
  ]) {
    const run = await coordinatePrerequisite(
      { ...entry, text: previous + target },
      { ...local, start: previous.length },
    );
    assert.equal(run.status, "ineligible", previous);
  }
  assert.equal(
    (
      await coordinatePrerequisite(
        { ...entry, text: prefix + sentence },
        { ...local, mode: "propose" },
      )
    ).status,
    "ineligible",
  );
  assert.equal(calls.length, 1);
});
